import {randomBytes} from 'node:crypto';

const verbs={
  dockerCheck:'엔진 점검',containerStart:'컨테이너 시작',containerStop:'컨테이너 중지',containerRestart:'컨테이너 재시작',
  selfTest:'연결 프로그램 자가 점검',projectTest:'이 컴퓨터에서 지정한 프로젝트 테스트',
  test:'앱 전체 테스트',stage:'전체 검사 후 배포 ZIP 만들기',ciTest:'GitHub 테스트 실행',
  deploy:'운영 배포',reboot:'서버 재부팅',start:'서버 시작',stop:'서버 중지',snapshot:'DB 스냅샷 만들기'
};
const impacts={
  containerStart:'등록된 컨테이너 코드가 실행됩니다.',containerStop:'컨테이너 서비스가 중단됩니다.',containerRestart:'서비스가 일시 중단될 수 있어요.',
  reboot:'서버 연결이 끊길 수 있어요.',stop:'서비스가 중단됩니다. 저장장치 등에는 요금이 발생할 수 있어요.',
  start:'서버 사용료가 발생할 수 있어요.',snapshot:'백업 저장 비용이 발생할 수 있어요.',
  deploy:'운영 서비스가 바뀝니다. 대상 버전과 복구 절차를 확인하세요.',
  ciTest:'GitHub Actions 사용량이 발생할 수 있어요.',projectTest:'해당 컴퓨터 계정의 권한으로 선택한 프로젝트의 npm test를 실행합니다.',
  test:'노트북에서 이 커밋의 테스트 코드를 실행합니다.',stage:'이 커밋의 테스트와 브라우저 검사를 실행하고 ZIP을 생성합니다.'
};
const validRevision=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
const active=j=>j.state==='review'||j.state==='running';
const bad=()=>new Error('운영실에서 대상과 동작을 다시 확인해 주세요.');
const timedOut=()=>new Error('이 기기의 집 Wi-Fi 연결을 확인해 주세요.');
// Coalesce status requests, never write requests. No client can provide a
// command line, AWS identifier, repository URL or workflow file.
export function createOperations({cloud,ci,release,computers,docker={list:async()=>[]},review,now=Date.now}){
  const jobs=[];
  let cached;
  const locked=new Set();
  function history(caller){
    return jobs.filter(x=>x.caller===caller).slice(0,15).map(({caller:_,...job})=>({...job}));
  }
  function machines(){
    return computers.list().map(({id:key,name:label,online,platform,actions})=>({
      key,kind:'computer',label,state:online?'online':'offline',platform,
      actions:online?actions.filter(a=>a==='selfTest'||a==='projectTest'):[]
    }));
  }
  async function app(){
    try{
      const {commit,clean}=await release.inspect();
      if(validRevision(commit))return {key:'app',kind:'app',label:'Captain Agent',commit,state:clean?'clean':'modified',actions:clean?['test','stage']:[]};
    }catch{/* A portable installation has no Git checkout. */}
    return {key:'app',kind:'app',label:'Captain Agent',state:'unavailable',actions:[]};
  }
  async function overview(){
    if(!cached||cached.until<now()){
      const query=Promise.allSettled([cloud.list(),ci.list(),docker.list()]);
      cached={until:now()+45000,query};
    }
    const [[aws,github,engine],local]=await Promise.all([cached.query,app()]);
    return {targets:[...machines(),local,...(aws.value??[]),...(github.value??[]),...(engine.value??[])],
      missing:[...(aws.status==='rejected'?['AWS']:[]),...(github.status==='rejected'?['GitHub']:[]),...(engine.status==='rejected'?['Docker']:[])]};
  }
  function source(key){
    if(typeof key!=='string')throw bad();
    if(key==='app')return 'app';
    if(key==='docker'||/^ct[a-f0-9]{12}$/.test(key))return 'docker';
    if(/^ci\d+$/.test(key))return 'ci';
    if(key==='ec2'||/^db\d+$/.test(key))return 'cloud';
    if(/^home-[a-f0-9]{32}$/.test(key))return key;
    throw bad();
  }
  async function start(data,context){
    const {key,action,commit}=data,{caller,secure,authorized}=context;
    const group=source(key);
    if(secure!==true)throw new Error('노트북 또는 집 Wi-Fi의 HTTPS 주소에서 작업을 실행하세요.');
    if(typeof action!=='string'||!Object.hasOwn(verbs,action)||Object.keys(data).some(k=>!['op','key','action','commit'].includes(k)))throw bad();
    if(!await authorized())throw timedOut();
    if(locked.has(group))throw new Error('같은 대상에서 진행 중인 작업이 있어요.');
    locked.add(group);
    let placed=false;
    try{
      const options=group==='app'?[await app()]:group==='ci'?await ci.list():group==='cloud'?await cloud.list():group==='docker'?await docker.list():machines();
      const choice=options.find(o=>o.key===key);
      if(!choice?.actions.includes(action)||choice.commit!==commit||(['app','ci'].includes(group)&&!validRevision(commit)))throw bad();
      if(!await authorized())throw timedOut();
      const needsReview=!['selfTest','dockerCheck'].includes(action);
      const job={id:randomBytes(16).toString('hex'),key,action,caller,label:choice.label,at:now(),
        state:needsReview?'review':'running',message:needsReview?'노트북에서 이번 작업을 확인해 주세요.':'점검 시작'};
      if(commit)job.commit=commit;
      const progress=message=>{job.message=message};
      if(jobs.length>=60)jobs.splice(jobs.findLastIndex(j=>!active(j)),1);
      jobs.unshift(job);
      const ticket=history(caller)[0];
      const perform=async()=>{
        try{
          const text=[choice.label,verbs[action],commit,impacts[action]].filter(Boolean).join(' · ');
          if(needsReview&&!await review({target:'operation',text,caller})){
            job.state='failed';job.message='승인되지 않아 실행하지 않았어요.';return;
          }
          if(!await authorized()){job.state='failed';job.message='연결이 해제되어 시작하지 않았어요.';return}
          job.state='running';job.message='실행 중 · '+verbs[action];
          if(group==='app'){
            const current=await release.inspect();
            if(!current.clean||current.commit!==commit)throw bad();
          }
          if(!await authorized()){job.state='failed';job.message='연결이 해제되어 시작하지 않았어요.';return}
          const message=group==='app'?await release.run(action,commit,progress):
            group==='ci'?await ci.run(key,action,commit,progress):
            group==='docker'?await docker.run(key,action,choice):
            group==='cloud'?await cloud.run(key,action):await computers.run(key,action);
          if(typeof message!=='string'||!message.trim())throw bad();
          job.message=message;
          job.state='success';
        }catch{
          job.message=job.state==='review'?'작업 확인에 실패해 실행하지 않았어요.':
            '결과를 확인할 수 없어요. 마지막 단계 · '+job.message+' · 재실행 전에 대상 상태를 확인하세요.';
          job.state='failed';
        }finally{job.finished=now();locked.delete(group);cached=undefined}
      };
      placed=true;
      void perform();
      return {job:ticket};
    }finally{if(!placed)locked.delete(group)}
  }
  return async function request(data,context){
    const {caller}=context;
    if(!caller||!await context.authorized())throw timedOut();
    if(data.op==='jobs')return {jobs:history(caller)};
    if(data.op==='status')return {...await overview(),jobs:history(caller),secure:context.secure};
    if(data.op==='start')return start(data,context);
    throw bad();
  };
}
