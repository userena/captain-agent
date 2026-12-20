import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const labels={status:'상태 확인',lock:'화면 잠금',louder:'음량 높이기',quieter:'음량 줄이기',mute:'음소거 전환',
  selfTest:'연결 프로그램 점검',projectTest:'프로젝트 테스트',
  playPause:'재생 · 일시 정지',browser:'브라우저 열기',vscode:'VS Code 열기',terminal:'터미널 열기',xcode:'Xcode 열기'};
const actions=[
  ['selfTest',/^(?:자가점검|점검|진단|테스트|selftest|diagnostics)$/],
  ['status',/^(?:상태(?:확인|알려|어때|보여)?|연결확인|status|checkstatus)$/],
  ['lock',/^(?:화면)?(?:잠금|잠가|잠궈|잠그기|lock|lockscreen)$/],
  ['louder',/^(?:(?:볼륨|음량|소리)(?:을|를)?(?:올려|높여|키워)|volumeup|louder)$/],
  ['quieter',/^(?:(?:볼륨|음량|소리)(?:을|를)?(?:내려|낮춰|줄여)|volumedown|quieter)$/],
  ['mute',/^(?:음소거(?:전환)?|mute|togglemute)$/],
  ['playPause',/^(?:재생전환|재생일시정지|재생토글|재생멈춤전환|playpause|toggleplayback)$/],
  ...[['browser','브라우저|browser'],['terminal','터미널|terminal'],['vscode','vscode|브이에스코드'],['xcode','엑스코드|xcode']]
    .map(([key,name])=>[key,new RegExp('^(?:(?:'+name+')(?:을|를)?(?:열어|실행|켜)|open(?:'+name+'))$')])
];
const normalized=s=>s.toLowerCase().replace(/ /g,'');
const tokens=n=>randomBytes(n).toString('hex');
const digest=s=>createHash('sha256').update(s).digest();
const validName=name=>typeof name==='string'&&/^[가-힣a-zA-Z0-9][가-힣a-zA-Z0-9 _-]{0,23}$/.test(name);
const off='컴퓨터가 연결되지 않았어요. 해당 컴퓨터에서 연결 프로그램을 실행해 주세요.';
export function computerIntent(text,computers){
  const phrase=normalized(text.trim().replace(/[.!。]+$/,''));
  if(/^(?:내)?(?:컴퓨터목록|컴퓨터관리|맥북연결|컴퓨터연결|computers|showcomputers)(?:보여줘)?$/.test(phrase))
    return {panel:'computers'};
  const list=computers.map(c=>({name:normalized(c.name),id:c.id})).sort((a,b)=>b.name.length-a.name.length);
  if(!list.some(x=>x.name==='맥북')&&/^(맥북|맥에서|macbook)/.test(phrase))list.push({name:phrase.startsWith('맥북')?'맥북':phrase.startsWith('맥')?'맥':'macbook'});
  const target=list.find(c=>phrase.startsWith(c.name));
  if(!target)return;
  const rest=phrase.slice(target.name.length).replace(/^(?:에서|한테|으로|의|에|을|를|좀)/,'').replace(/(?:해)?(?:줘요?|주세요|해)$/,'');
  const action=actions.find(([,re])=>re.test(rest))?.[0];
  if(!target.id||!action)return {panel:'computers'};
  return {id:target.id,action};
}

// No unattended queue. An action can be handed only to a waiting, authenticated
// HTTPS client. Disconnection, timeout or revocation never replay a request.
export function createComputers({directory,readJSON,writeJSON,credentials,now=Date.now,wait=21000,timeout=15000}){
  const file=join(directory,'home-computers.json');
  let records=readJSON(file,[]);
  if(!Array.isArray(records)||records.length>12||records.some(c=>!c||!validName(c.name)||!/^[a-f0-9]{32}$/.test(c.id)||!/^[a-f0-9]{64}$/.test(c.hash)))
    throw new Error('컴퓨터 등록 파일을 확인해 주세요.');
  const waiting=new Map(),pending=new Map(),recent=new Map();
  const list=()=>records.map(({id,name})=>{
    const client=waiting.get(id)??pending.get(id);
    return {id:'home-'+id,kind:'computer',name,online:!!client,platform:client?.platform??'',actions:client?.actions??[]};
  });
  function close(id){
    waiting.get(id)?.finish(null);
    pending.get(id)?.finish(false);
    recent.delete(id);
  }
  async function manage({op,id,name}={},reserved=[]){
    if(op==='list')return {computers:list()};
    if(op==='remove'&&records.some(c=>'home-'+c.id===id)){
      const next=records.filter(c=>'home-'+c.id!==id);
      writeJSON(file,next); records=next;close(id.slice(5));return {computers:list()};
    }
    if(op!=='add'||!validName(name)||name!==name.trim()||records.length>=12||
      [...reserved,...records.map(c=>c.name),'컴퓨터','PC','윈도우','노트북','내 컴퓨터','Windows PC'].some(n=>normalized(name)===normalized(n)))
      throw new Error('구분할 수 있는 이름을 입력해 주세요. 컴퓨터는 최대 12대예요.');
    const {url,ca}=credentials();
    if(!url?.startsWith('https://')||!ca)throw new Error('집 Wi-Fi에서 모바일 음성용 HTTPS 연결을 먼저 켜 주세요.');
    const config={url,ca,id:tokens(16),secret:tokens(32)};
    const source=readFileSync(new URL('../tools/home-computer.mjs',import.meta.url),'utf8');
    const mark='const bundledConfig = null;';
    if(!source.includes(mark))throw new Error('연결 프로그램 파일을 확인해 주세요.');
    const script=source.replace(mark,()=> 'const bundledConfig = '+JSON.stringify(config)+';');
    const next=records.concat({id:config.id,name,hash:digest(config.secret).toString('hex')});
    writeJSON(file,next);records=next;
    return {script,computers:list()};
  }
  function trusted(id,header){
    const record=records.find(c=>c.id===id);
    return !!record&&/^Bearer [a-f0-9]{64}$/.test(header??'')&&timingSafeEqual(digest(header.slice(7)),Buffer.from(record.hash,'hex'));
  }
  function poll({id,platform,actions:available,result},signal){
    if(!records.some(c=>c.id===id)||!['win32','darwin'].includes(platform)||!Array.isArray(available)||available.length>12||new Set(available).size!==available.length||
      !available.includes('status')||available.some(k=>typeof k!=='string'||!Object.hasOwn(labels,k)||k==='xcode'&&platform!=='darwin'))
      throw new Error('컴퓨터 동작 목록을 확인해 주세요.');
    const job=pending.get(id);
    if(job&&result?.id===job.id)job.finish(result.ok===true);
    waiting.get(id)?.finish(null);
    if(signal.aborted)return {job:null};
    return new Promise(resolve=>{
      const abort=()=>finish(null);
      const timer=setTimeout(abort,wait);
      function finish(job){
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        waiting.delete(id);resolve({job});
      }
      signal.addEventListener('abort',abort,{once:true});
      waiting.set(id,{platform,actions:available,finish});
    });
  }
  function run(key,action){
    const id=key?.slice(5),client=waiting.get(id);
    if(!client||!records.some(c=>'home-'+c.id===key))throw new Error(off);
    if(!client.actions.includes(action)||pending.has(id))throw new Error('사용할 수 없는 동작이거나 작업 중이에요.');
    if(now()-(recent.get(id)??-Infinity)<850)throw new Error('잠시 후 다시 시도해 주세요.');
    recent.set(id,now());
    const job={id:tokens(16),action};
    const name=records.find(c=>c.id===id).name;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(null),action==='projectTest'?135000:timeout);
      function finish(ok){
        clearTimeout(timer);pending.delete(id);
        if(!ok)return reject(new Error(ok===null?'응답이 늦어지고 있어요. 다시 시도하기 전에 컴퓨터를 확인해 주세요.':'동작을 확인하지 못했어요. 컴퓨터의 앱과 권한을 확인해 주세요.'));
        resolve(name+' · '+(action==='status'?'연결되어 있어요.':labels[action]+(['selfTest','projectTest'].includes(action)?' 통과':' 요청을 처리했어요.')));
      }
      pending.set(id,{...client,id:job.id,finish});
      client.finish(job);
    });
  }
  function reset(){records.forEach(c=>close(c.id))}
  function revokeAll(){if(records.length){writeJSON(file,[]);reset();records=[]}}
  return {manage,list,run,trusted,poll,reset,revokeAll};
}
