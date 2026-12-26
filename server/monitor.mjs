import {readAwsTargets,matchesProfile,setupHint,profileHint} from './aws-targets.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createMonitorAWS} from './monitor-aws.mjs';
import {createMonitorSecurity} from './monitor-security.mjs';
import {createMonitorCost} from './monitor-cost.mjs';

const minute=60000;
const iso=ms=>new Date(ms).toISOString();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>a.target===b.target&&a.key===b.key;
const fmt=n=>Number(n.toFixed(2));
export function localSpace(storage,now=Date.now){
  return async()=>{
    const {free}=await storage({op:'status'});
    const at=iso(now()),target='노트북 시스템 드라이브';
    const value=free/1024**2;
    const sample={key:'localFree',label:'사용 가능한 공간',target,value,unit:'MiB',at};
    return {sources:[{name:target,ok:true,detail:'남은 공간 '+fmt(value)+' MiB · 1 GiB 미만이면 경고해요.'}],
      signals:[sample],findings:value>=1024?[]:[{key:'localFree',target,label:'노트북 저장 공간 부족',
        at,level:'critical',detail:'남은 공간이 '+fmt(value)+' MiB예요. 로그 저장이나 테스트가 중단될 수 있어요.'}]};
  };
}
function baseline(point,history){
  const values=history.filter(p=>same(point,p)&&Date.parse(point.at)>Date.parse(p.at)&&
    Date.parse(point.at)-Date.parse(p.at)<=120*minute).map(p=>p.value).sort((a,b)=>a-b);
  const mid=Math.floor(values.length/2);
  return values.length<6?null:values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
}
export function detect(signals,history=[]){
  const findings=[];
  for(const point of signals){
    const {key,label,target,value,unit,at}=point;
    const base=baseline(point,history);
    const requests=signals.find(s=>s.key==='requests'&&s.target===target&&s.at===at)?.value;
    function alert(title,rule,critical=false) {
      findings.push({key,label:title,target,at,level:critical?'critical':'warn',
        detail:label+' '+fmt(value)+' '+unit+' · '+rule,point,...(base!==null&&{baseline:base})});
    }
    if(key==='health'&&value>=1)alert('EC2 상태 검사 실패','5분 구간에 실패가 기록됐어요.',true);
    if(key==='cpu'&&value>=85)alert('CPU 과부하','5분 평균이 85% 이상이에요.',value>=95);
    if(key==='storage'&&value<2)alert('DB 공간 부족','남은 공간이 2 GiB 미만이에요.',value<1);
    if(key==='connections'&&value>=50&&base!==null&&value>=3*Math.max(1,base))
      alert('DB 연결 급증','최근 중앙값 '+fmt(base)+'개의 3배 이상이에요.');
    if(key==='latency'&&value>=3)alert('API 응답 지연','평균 응답이 3초 이상이에요.',value>=10);
    if((key==='errorRate'&&value>=5&&requests>=20)||(key==='errors'&&value>=5))
      alert('서버 오류 증가','5분간 5xx 응답이 늘었어요. 서버와 배포 상태를 확인하세요.',key==='errorRate'?value>=20:value>=30);
    if((key==='clientErrorRate'&&value>=40&&requests>=100)||(key==='clientErrors'&&value>=100))
      alert('거부되거나 잘못된 요청 증가','인증 오류나 잘못된 경로, 자동 요청 여부를 확인하세요.');
    if(key==='requests'||key==='traffic'){
      const min=key==='requests'?1000:256;
      const high=key==='requests'?10000:2048;
      const rapid=base!==null&&value>=5*Math.max(base,1)&&value>=min;
      if(rapid||value>=high)alert('트래픽 급증 · DDoS 여부 확인',
        (rapid?'최근 2시간 중앙값 '+fmt(base)+'의 5배 이상':'5분 기준 '+high+' '+unit+' 이상')+'이에요. 정상 유입과 공격을 구분하려면 원본 로그를 확인하세요.',value>=high);
    }
  }
  return findings;
}

export function createMonitor({dataDir,getProfile,readJSON,writeJSON,push,storage,now=Date.now,collectors}) {
  const configFile=join(dataDir,'monitor-targets.json');
  const cacheFile=join(dataDir,'monitor-state.json');
  const evidence=join(dataDir,'evidence');
  const read=path=>{try{return readJSON(path,{})||{}}catch{return {}}};
  const config=read(configFile);
  const aws=readAwsTargets(dataDir,readJSON);
  const awsReady=()=>!!aws && matchesProfile(getProfile(),aws.profile);
  const awsHint=aws?profileHint:setupHint;
  const state={history:[],events:[],snapshots:{},last:0,...read(cacheFile)};
  const jobs=collectors??{
    ...(storage&&{local:localSpace(storage,now)}),
    security:createMonitorSecurity({getProfile,profile:aws?.profile}),
    performance:createMonitorAWS({getProfile,aws,targets:config}),
    cost:createMonitorCost({getProfile,profile:aws?.profile}),
  };
  let current,partial=false,storageIssue=false;
  const recentFailures=[];
  const enabled=()=>config.enabled===true;
  // Missing telemetry is a coverage gap, not evidence of a service incident.
  // Keep every existing record, but never let a gap re-announce old findings.
  function announcements(){
    const events=state.events.filter(e=>e.key!=='unavailable');
    const latest=events[0];
    return {pending:events.filter(e=>!e.ack),
      latest:latest&&now()-latest.detected<=30*minute?latest.id:null};
  }
  function persist(){
    try{writeJSON(cacheFile,state);storageIssue=false}catch{storageIssue=true}
  }
  function snapshot(){
    const values=Object.values(state.snapshots);
    return {enabled:enabled(),awsSetup:awsReady()?'':awsHint,checking:!!current,last:state.last,
      sources:values.flatMap(x=>x.sources),signals:values.flatMap(x=>x.signals||[]),events:state.events.slice(0,60),
      storageIssue,partial,publicKey:push?.publicKey};
  }
  function record(finding,observations){
    const seen=state.events.find(x=>same(x,finding)&&x.level===finding.level);
    const cooldown=(finding.key==='localFree'?720:30)*minute;
    if(seen&&finding.key!=='unavailable'&&(seen.at===finding.at||now()-seen.detected<cooldown))return false;
    const {key,label,target,level,at,detail}=finding;
    const id=randomUUID();
    const event={id,key,label,target,level,at,detected:now(),detail};
    const bytes=Buffer.from(JSON.stringify({version:1,event,observations,baseline:finding.baseline??null,
      note:'자동 감지한 징후입니다. 실제 원인과 침입 여부는 별도 확인이 필요합니다.'},null,2)+'\n');
    try{
      mkdirSync(evidence,{recursive:true,mode:0o700});
      writeFileSync(join(evidence,id+'.json'),bytes,{flag:'wx',mode:0o600,flush:true});
      event.sha256=digest(bytes);
    }catch{event.failed=true}
    state.events=[event,...state.events].slice(0,200);
    persist();
    return true;
  }
  const send=()=>Promise.resolve().then(()=>push?.notify()).then(report=>{if(report?.failed)partial=true}).catch(()=>{partial=true});
  function failedPairing(){
    if(!enabled())return;
    recentFailures.push(now());
    while(recentFailures[0]<now()-10*minute)recentFailures.shift();
    if(recentFailures.length>=5 && record({key:'pair-failures',target:'노트북 · 집 Wi-Fi',label:'개인 코드 인증 실패 반복',
      level:'warn',at:iso(now()),detail:'10분간 코드 인증이 5회 이상 실패했어요. 직접 입력했는지 확인하세요.'},[{attempts:recentFailures.length}]))void send();
  }
  async function run(){
    partial=false;
    // Local disk and pairing checks stay available without an AWS connection.
    const cloud=awsReady();
    if(!cloud)state.snapshots={configuration:{sources:[{name:'AWS',ok:false,detail:awsHint}]}};
    else delete state.snapshots.configuration;
    let notified=false;
    for(const [name,collect] of Object.entries(jobs)){
      if(!enabled())return;
      if(name!=='local' && !cloud)continue;
      if(name==='cost'&&state.snapshots.cost&&now()-state.snapshots.cost.checked<60*minute)continue;
      let result;
      try{result=await collect()}
      catch{result={sources:[{name,ok:false,detail:'수집에 실패했어요. 노트북의 네트워크와 AWS 로그인을 확인하세요.'}]}}
      if(!enabled())return;
      const {signals=[],sources=[],findings=[]}=result;
      const last=state.snapshots[name];
      const failed=sources.length>0&&sources.every(s=>!s.ok)&&!signals.length;
      const misses=failed?(last?.misses||0)+1:0;
      state.snapshots[name]={signals,sources,checked:now(),misses};
      const alerts=[...findings,...detect(signals,state.history)];
      if(name!=='cost'&&misses===2)alerts.push({key:'unavailable',label:'감시 자료 수집 실패',target:name==='security'?'AWS 보안':'서버 성능',
        at:iso(now()),level:'warn',detail:'연속 두 차례 이상 확인하지 못했어요. 기간 중 이상 여부를 알 수 없어요.'});
      const fresh=signals.filter(p=>!state.history.some(old=>same(old,p)&&old.at===p.at));
      state.history=[...fresh,...state.history].filter(p=>now()-Date.parse(p.at)<=130*minute).slice(0,600);
      let added=false;
      for(const item of alerts.reverse()){
        const samples=signals.filter(s=>s.target===item.target);
        const recorded=record(item,samples.length?samples:sources.map(({name,ok})=>({name,ok})));
        if(recorded&&item.key!=='unavailable')added=true;
      }
      persist();
      if(added&&!notified){notified=true;void send()}
    }
    state.last=now();
    persist();
  }
  function check(){
    if(!enabled())return Promise.resolve();
    return current??=run().catch(()=>{partial=true}).finally(()=>{current=undefined});
  }
  // Separate from request(): even subscription responses for automatic
  // clients must never include the private snapshot or evidence identifiers.
  async function home({op,subscription}={}, {secure=false}={}){
    if(op==='summary'){
      const {pending,latest}=enabled()?announcements():{pending:[],latest:null};
      const database=event=>['storage','connections'].includes(event.key) ||
        (event.key==='cpu' && aws?.databases.some(db=>db.id===event.target));
      const serverKeys=['health','cpu','latency','errorRate','errors','clientErrorRate','clientErrors','requests','traffic'];
      const performance=state.snapshots.performance;
      return {
        enabled:enabled(),
        covered:!!(enabled() && awsReady() && performance?.signals?.length && performance.sources?.every(s=>s.ok)),
        unread:pending.length,
        latest:pending.length&&latest?digest('home-alert:'+latest):null,
        database:pending.some(database),
        server:pending.some(event=>serverKeys.includes(event.key)&&!database(event)),
        critical:pending.some(event=>event.level==='critical'),
        ...(secure===true && push && {publicKey:push.publicKey}),
      };
    }
    if(!push || secure!==true)throw new Error('집 Wi-Fi의 HTTPS 주소에서 알림을 설정해 주세요.');
    if(op==='subscribe')await push.subscribeHome(subscription);
    else if(op==='unsubscribe')await push.unsubscribeHome(subscription);
    else throw new Error('알림 요청을 확인해 주세요.');
    return {ok:true};
  }
  async function request({op='status',id,enable,subscription,endpoint}={},client){
    if(op==='status')return snapshot();
    if(op==='summary'){
      const {latest,pending}=announcements();
      return {latest,unread:pending.length};
    }
    if(op==='settings'&&typeof enable==='boolean'){
      if(enable===enabled())return snapshot();
      writeJSON(configFile,{...config,enabled:enable});config.enabled=enable;
      if(enable&&(!state.last||now()-state.last>=60000))void check();
    }else if(op==='check'){
      if(!enabled())throw new Error('노트북에서 감시를 먼저 켜 주세요.');
      if(!current&&state.last&&now()-state.last<60000)throw new Error('마지막 점검에서 1분이 지난 후 다시 확인해 주세요.');
      void check();
    }else if(op==='subscribe'||op==='unsubscribe'){
      if(!client||!push)throw new Error('암호화된 연결에서만 알림을 설정할 수 있어요.');
      if(op==='subscribe')await push.subscribe(subscription,client);
      else await push.unsubscribe(endpoint,client);
    }else if(['ack','download'].includes(op)){
      const entry=state.events.find(e=>e.id===id);
      if(!entry||!/^[0-9a-f-]{36}$/.test(id))throw new Error('알림을 다시 선택해 주세요.');
      if(op==='download'){
        const file=join(evidence,id+'.json');
        if(!entry.sha256||!existsSync(file))throw new Error('기록 파일을 찾지 못했어요.');
        const bytes=readFileSync(file);
        if(entry.sha256!==digest(bytes))throw new Error('기록 파일이 처음 저장한 내용과 달라요.');
        return {content:bytes.toString(),sha256:entry.sha256};
      }
      entry.ack=now();persist();
    }else throw new Error('감시 요청을 확인해 주세요.');
    return snapshot();
  }
  return {request,home,check,failedPairing};
}
