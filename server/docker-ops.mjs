import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join,posix,win32} from 'node:path';
import {promisify} from 'node:util';

const wsl=win32.join(process.env.SystemRoot||'C:\\Windows','System32','wsl.exe');
const prefix=['--distribution','Ubuntu','--user','root','--exec','/usr/bin/env','-i',
  'HOME=/nonexistent','PATH=/usr/bin:/bin','/usr/bin/docker','--host','unix:///var/run/docker.sock'];
const actions=new Map([['containerStart','start'],['containerStop','stop'],['containerRestart','restart']]);
const unavailable=()=>new Error('노트북에서 Docker 연결과 등록한 컨테이너 상태를 다시 확인해 주세요.');
const uncertain=()=>new Error('처리 결과를 확인하지 못했어요. 다시 요청하기 전에 Docker 상태를 확인해 주세요.');
const keyFor=id=>'ct'+createHash('sha256').update(id).digest('hex').slice(0,12);
const projection=fields=>'['+fields.map(field=>'{{json .'+field+'}}').join(',')+']';
const counts=projection(['Containers','ContainersRunning','ContainersPaused','ContainersStopped']);
// Ask Docker only for the identity, state and isolation checks needed below.
// No image names, process arguments, labels, environment, or logs.
const fields=projection(['Id','State.Status','State.StartedAt','Mounts',
  ...['Privileged','AutoRemove','CapAdd','Devices','DeviceRequests','DeviceCgroupRules','VolumesFrom',
    'SecurityOpt','PidMode','IpcMode','NetworkMode','UTSMode'].map(field=>'HostConfig.'+field)]);
const states=new Set(['created','running','paused','restarting','removing','exited','dead']);
const empty=value=>value===null||Array.isArray(value)&&!value.length;

function permittedMount(mount){
  const {Type,Source,Destination,Driver,RW}=mount??{};
  const path=value=>typeof value==='string'&&value.startsWith('/')&&value!=='/'&&
    posix.normalize(value)===value&&!/[\\\x00-\x1f]|\.sock(?:et)?(?:\/|$)|docker_engine/i.test(value);
  if(!path(Destination)||!path(Source)||typeof RW!=='boolean')return false;
  if(Type==='volume')return Driver==='local'&&/^\/var\/lib\/docker\/volumes\/[a-zA-Z0-9][\w.-]*\/_data$/.test(Source);
  if(Type!=='bind'||RW)return false;
  // Read-only does not make a Unix socket safe. Limit binds to project
  // locations, excluding host system trees, credentials and whole profiles.
  if(/\/(?:\.ssh|\.aws|\.docker|\.kube|\.gnupg|\.local|\.env(?:\.[^/]*)?|credentials|secrets?|windows|program files(?: \(x86\))?|programdata|appdata|system32)(?:\/|$)/i.test(Source))return false;
  return /^\/(?:home\/[^/]+|srv|opt|mnt\/[a-z]\/(?:users\/[^/]+|(?!users(?:\/|$))[^/]+))\/[^/]+/i.test(Source);
}

function parseContainer(data,id){
  if(!Array.isArray(data)||data.length!==16||data[0]!==id||!states.has(data[1]))throw unavailable();
  const [,state,started,mounts,privileged,autoRemove,caps,devices,requests,rules,from,security,pid,ipc,network,uts]=data;
  const isolated=privileged===false&&autoRemove===false&&[caps,devices,requests,rules,from].every(empty)&&
    (empty(security)||Array.isArray(security)&&security.every(s=>s==='no-new-privileges'||s==='no-new-privileges:true'))&&
    pid===''&&uts===''&&['','private','shareable','none'].includes(ipc)&&typeof network==='string'&&
    !!network&&network!=='host'&&!network.startsWith('container:')&&
    Array.isArray(mounts)&&mounts.every(permittedMount)&&typeof started==='string'&&!!started;
  const offered=isolated?(state==='running'?['containerStop','containerRestart']:
    ['exited','created'].includes(state)?['containerStart']:[]):[];
  return {state,started,actions:offered};
}

function configuration(value){
  if(!value||Object.keys(value).length!==3||value.distro!=='Ubuntu'||value.useRoot!==true||
     !Array.isArray(value.containers)||!value.containers.length||value.containers.length>12||
     value.containers.some(id=>typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id)))return null;
  const ids=[...value.containers];
  return new Set(ids.map(keyFor)).size===ids.length?ids:null;
}

// The owner selects immutable IDs locally. The caller obtains a separate
// Windows approval before invoking any state change on a listed target.
export function createDockerOps({directory,readJSON,run=promisify(execFile)}){
  const read=()=>{
    try{return configuration(readJSON(join(directory,'docker.json'),null))}catch{return null}
  };
  const ids=read();
  const targets=(ids??[]).map((id,index)=>({id,key:keyFor(id),label:'컨테이너 '+(index+1)}));
  const offers=new Map();
  // The exact row chosen before approval pins its private inspection data.
  // Another device refreshing the catalog cannot replace it, and serialized
  // rows cannot be used as snapshots or reveal the container's start time.
  let snapshots=new WeakMap();
  let listing,writing=false;
  function authorize(){
    const current=read();
    if(!ids||!current||ids.length!==current.length||ids.some((id,i)=>id!==current[i]))throw unavailable();
  }
  async function cli(args,timeout=10000){
    authorize();
    const env={};
    for(const key of ['SystemRoot','WINDIR','USERPROFILE','LOCALAPPDATA','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
    const {stdout}=await run(wsl,[...prefix,...args],{windowsHide:true,shell:false,encoding:'utf8',
      cwd:process.env.SystemRoot||'C:\\Windows',env,timeout,maxBuffer:64*1024});
    authorize();
    return stdout.trim();
  }
  async function info(){
    const values=JSON.parse(await cli(['info','--format',counts]));
    if(!Array.isArray(values)||values.length!==4||!values.every(n=>Number.isSafeInteger(n)&&n>=0)||
       values[0]!==values[1]+values[2]+values[3])throw unavailable();
    return values;
  }
  async function inspect(id){
    return parseContainer(JSON.parse(await cli(['container','inspect','--format',fields,id])),id);
  }
  async function overview(){
    offers.clear();
    const engine={key:'docker',kind:'docker',label:'Docker 엔진',state:'running',actions:['dockerCheck']};
    try{await info()}catch{authorize();return [{...engine,state:'unavailable'}]}
    const containers=await Promise.all(targets.map(async({id,key,label})=>{
      const row={key,kind:'docker',label,state:'unknown',actions:[]};
      try{
        const item=await inspect(id);
        const choice={...row,state:item.state,actions:[...item.actions]};
        snapshots.set(choice,{key,...item});
        offers.set(key,choice);
        return choice;
      }catch{return row}
    }));
    authorize();
    return [engine,...containers];
  }
  async function list(){
    if(!ids)return [];
    if(writing)throw unavailable();
    return listing??=overview().finally(()=>{listing=null});
  }
  async function perform(key,action,reviewed=offers.get(key)){
    authorize();
    if(key==='docker'&&action==='dockerCheck'){
      try{
        const [all,running,paused,stopped]=await info();
        return 'Docker 엔진 연결을 확인했어요. 전체 '+all+'개 중 실행 중 '+running+'개, 일시 정지 '+paused+'개, 중지 '+stopped+'개예요.';
      }catch{throw unavailable()}
    }
    if(listing)await listing;
    const target=targets.find(t=>t.key===key),offered=snapshots.get(reviewed);
    if(writing||listing||!target||!actions.has(action)||offered?.key!==key||!offered.actions.includes(action))throw unavailable();
    writing=true;
    offers.clear();
    snapshots=new WeakMap();
    let attempted=false;
    try{
      const before=await inspect(target.id);
      if(!before.actions.includes(action)||before.state!==offered.state||before.started!==offered.started)throw unavailable();
      const verb=actions.get(action);
      attempted=true;
      const ack=await cli(['container',verb,...(verb==='start'?[]:['--timeout','10']),target.id],25000);
      if(ack!==target.id)throw uncertain();
      const after=await inspect(target.id);
      if(after.state!==(verb==='stop'?'exited':'running')||verb==='restart'&&after.started===before.started)throw uncertain();
      return target.label+(verb==='stop'?' 중지를 확인했어요.':verb==='restart'?' 재시작을 확인했어요.':' 실행을 확인했어요.');
    }catch{throw attempted?uncertain():unavailable()}
    finally{writing=false}
  }
  return {list,run:perform};
}
