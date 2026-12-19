import {join} from 'node:path';

const labels={monitor:'서비스 감시',storage:'저장 공간 관리',agents:'에이전트 확인',test:'앱 단위 테스트'};
const periods=[15,30,60,180,360,720,1440];
const limit=3;
const kindOK=kind=>typeof kind==='string' && Object.hasOwn(labels,kind);
const timeOK=value=>Number.isSafeInteger(value) && value>=0 && value<=8640000000000000;
const saveError='반복 작업을 저장하지 못했어요. PC 저장 공간과 설정 폴더를 확인해 주세요.';
const interval=minutes=>minutes*60000;

// Handlers return a short summary, never a command, transcript or error object.
function summary(text){
  if(typeof text!=='string' || !text.trim() || text.length>300 ||
    /[\x00-\x1f\x7f]|https?:\/\/|[a-z]:[\\/]|\\\\|-----BEGIN|(?:bearer|token|password|secret|api[_-]?key)\b/i.test(text)){
    return '작업을 마쳤어요.';
  }
  return text.trim();
}

function restore(data){
  if(!Array.isArray(data?.items) || data.items.length>Object.keys(labels).length)throw new Error();
  const seen=new Set();
  return data.items.map(row=>{
    const {id,kind,minutes,enabled,nextAt,lastAt,lastResult,failures,running}=row;
    if(!kindOK(kind) || id!==kind || seen.has(kind) || !periods.includes(minutes) ||
      typeof enabled!=='boolean' || typeof running!=='boolean' || typeof lastResult!=='string' ||
      !timeOK(nextAt) || !timeOK(lastAt) || (enabled && !nextAt) ||
      !Number.isInteger(failures) || failures<0 || failures>limit || (enabled && failures>=limit))throw new Error();
    seen.add(kind);
    // The previous process recorded the next slot before starting. Do not replay that slot on restart.
    return {id,kind,minutes,enabled,running:false,nextAt:enabled?nextAt:0,lastAt,failures,
      lastResult:running?'이전 실행의 완료 여부를 확인하지 못했어요.':lastResult?summary(lastResult):''};
  });
}

export function createRoutines({dataDir,readJSON,writeJSON,handlers,now=Date.now}){
  const file=join(dataDir,'routines.json');
  let items=[],active=null,warning='';
  try{items=restore(readJSON(file,{items:[]}))}
  catch{warning='저장된 반복 작업을 확인할 수 없어 실행하지 않아요. PC에서 다시 등록해 주세요.'}

  const snapshot=(reply='')=>({items:items.map(item=>({...item})),reply:warning||reply});
  const find=id=>items.find(item=>item.id===id);
  const available=kind=>kindOK(kind) && Object.hasOwn(handlers,kind) && typeof handlers[kind]==='function';
  function persist(next){
    try{writeJSON(file,{items:next})}
    catch{throw new Error(saveError)}
    items=next;
    warning='';
  }
  function update(item){
    persist(find(item.id)?items.map(row=>row.id===item.id?item:row):[...items,item]);
  }

  async function execute(item){
    if(active)throw new Error('다른 반복 작업이 실행 중이에요. 잠시 뒤 다시 시도해 주세요.');
    const {kind,minutes}=item;
    const started=now();
    // Commit the reservation before calling any handler, even after many missed intervals.
    update({...item,running:true,lastAt:started,nextAt:item.enabled?started+interval(minutes):0});
    active=kind;
    try{
      let lastResult,failures=0;
      try{
        if(!available(kind))throw new Error();
        lastResult=summary(await handlers[kind]());
      }catch{
        failures=Math.min(limit,item.failures+1);
        lastResult=failures>=limit?'3회 연속 실패해 자동으로 멈췄어요. PC에서 확인해 주세요.':
          labels[kind]+' 작업에 실패했어요. PC에서 연결과 설정을 확인해 주세요.';
      }
      const current=find(kind);
      if(!current)return '삭제한 작업의 실행이 끝났어요.';
      const enabled=current.enabled && failures<limit;
      const finish=now();
      const nextAt=enabled?(current.nextAt>finish?current.nextAt:finish+interval(minutes)):0;
      const completed={...current,running:false,enabled,nextAt,lastResult,failures};
      try{update(completed)}
      catch{
        // Do not keep a phantom running job or relaunch it on the next tick after a disk error.
        items=items.map(row=>row.id===kind?{...completed,enabled:false,nextAt:0}:row);
        warning=saveError;
      }
      return lastResult;
    }finally{active=null}
  }

  async function tick(){
    if(active)return;
    const due=items.filter(item=>item.enabled && item.nextAt<=now());
    for(const item of due){
      // A user can pause, replace or delete another item while a handler awaits its result.
      if(active || find(item.id)!==item)continue;
      try{await execute(item)}
      catch{warning=saveError;break}
    }
  }

  async function request(body,owner){
    const {op,id,kind,minutes}=body??{};
    if(!['status','save','run','pause','resume','remove'].includes(op) ||
      Object.keys(body).some(key=>!['op','id','kind','minutes'].includes(key))){
      throw new Error('지원하는 반복 작업을 선택해 주세요.');
    }
    if(op==='status')return snapshot();
    if(owner!==true && ['save','run','resume'].includes(op))throw new Error('작업 등록과 실행은 PC에서만 할 수 있어요.');
    if(op==='save'){
      if(!available(kind) || (id!==undefined && id!==kind) || !periods.includes(minutes)){
        throw new Error('작업 종류와 실행 간격을 확인해 주세요.');
      }
      if(active===kind)throw new Error('실행이 끝난 후 간격을 바꿔 주세요.');
      const old=find(kind);
      update({id:kind,kind,minutes,enabled:true,running:false,nextAt:now()+interval(minutes),
        lastAt:old?.lastAt??0,lastResult:old?.lastResult??'',failures:0});
      return snapshot(labels[kind]+' 반복 일정을 저장했어요.');
    }
    const item=find(id);
    if(!item)throw new Error('등록한 반복 작업을 다시 선택해 주세요.');
    if(op==='run')return snapshot(await execute(item));
    if(op==='resume'){
      if(item.running || !available(item.kind))throw new Error('PC에서 작업 상태를 확인해 주세요.');
      if(!item.enabled)update({...item,enabled:true,nextAt:now()+interval(item.minutes),failures:0});
      return snapshot('반복 작업을 재개했어요.');
    }
    if(op==='remove')persist(items.filter(row=>row.id!==id));
    else update({...item,enabled:false,nextAt:0});
    return snapshot((op==='remove'?'반복 일정을 삭제했어요.':'반복 작업을 일시정지했어요.')+
      (item.running?' 이미 시작한 작업은 끝까지 진행돼요.':''));
  }
  return {tick,request};
}
