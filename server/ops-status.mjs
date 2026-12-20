import {stripWakeWord} from './wake-word.mjs';

const minute=60000;
const stale=(last,now)=>!Number.isFinite(last)||last<=0||last>now||now-last>=5*minute;
const dbId=id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(id);
const dbError='데이터베이스를 조회하지 못했어요. 노트북에서 연결 상태를 확인해 주세요.';

// Match a complete spoken request. Only the configured alias resolver can
// supply an instance ID; neither the text nor model replies are commands.
function intent(text,studio){
  if(typeof text!=='string'||text.length>180||/[\r\n]/.test(text))return null;
  const words=stripWakeWord(text.normalize('NFKC')).toLowerCase().replace(/[.!?~…。]+$/u,'').trim();
  if(!/^[\p{L}\p{N} ._·()\-]+$/u.test(words)||/\b(?:not|never|if|without|except)\b|하지\s*마|말고|한다면|하면/.test(words))return null;
  const compact=words.replace(/ /g,'');
  if(/^(?:앱(?:자체)?테스트|(?:앱)?자가점검)(?:를|을)?(?:좀)?(?:해|돌려|실행해|시작해)(?:줘요?|주세요|줄래요?)?$/.test(compact)||
    /^(?:please )?run (?:the )?(?:app tests?|self[ -]?check)(?: please)?$/.test(words))return {op:'test'};
  const target=words.replace(/^(?:please )?(?:check|show(?: me)?|report|get) (?:the )?/,'')
    .replace(/ please$/,'').replace(/ /g,'').replace(/^(?:지금|현재)/,'')
    .replace(/(?:을|를)?(?:좀)?(?:확인해|알려|보여|보고해|말해|조회해|어때요?|해)(?:줘요?|주세요|줄래요?)?$/,'');
  const explicit=/^(?:please )?check |(?:확인해|조회해|어때)/.test(words);
  if(/^(?:서버|servers?)(?:의)?(?:상태|점검|현황|확인|경보|알림|상태확인|상태점검|status|health|alerts?|check)$/.test(target)||
    (explicit&&/^(?:서버|servers?)$/.test(target)))return {op:'monitor'};
  const db=/^(.*?)(?:의)?(?:데이터베이스|디비|db|rds|databases?)(?:의)?(상태|점검|지표|연결상태|사용량|현황|확인|상태확인|상태점검|status|health|metrics|check)?$/.exec(target);
  if(!db||(!db[2]&&!explicit))return null;
  let id;
  if(db[1]){
    const selected=studio.intent(db[1]+' DB 상태');
    if(selected?.panel!=='database'||!dbId(selected.task?.id))return null;
    id=selected.task.id;
  }
  return {op:/^(?:지표|사용량|metrics)$/.test(db[2])?'metrics':'status',id};
}

function monitorReply(data,now){
  if(data.enabled===false)return '노트북에서 서버 감시가 꺼져 있어요.';
  if(data.enabled!==true)return '서버 감시 설정을 확인하지 못했어요.';
  const sources=Array.isArray(data.sources)?data.sources:[];
  const ok=sources.filter(s=>s?.ok===true).length;
  const missing=data.partial||data.awsSetup||!sources.length||ok<sources.length||
    sources.some(s=>s?.detail?.includes?.('미관측'));
  const parts=[];
  if(data.checking)parts.push('서버 점검 중이에요.');
  if(stale(data.last,now))parts.push('최신 서버 상태를 확인하지 못했어요.');
  else if(sources.length)parts.push('서버 감시 항목 '+sources.length+'개 중 '+ok+'개를 확인했어요.');
  if(missing)parts.push('일부 자료가 부족해요.');
  if(data.storageIssue)parts.push('점검 기록을 저장하지 못했어요.');
  if(Array.isArray(data.events)){
    const unread=data.events.filter(e=>e&&!e.ack);
    const critical=unread.filter(e=>e.level==='critical').length;
    parts.push('최근 미확인 알림은 '+unread.length+'건'+(critical?'이고 그중 긴급 '+critical+'건이에요.':'이에요.'));
  }else parts.push('알림 내역은 확인하지 못했어요.');
  return parts.join(' ');
}

function dbReply(data,metrics,now){
  const rows=data.instances;
  if(!Array.isArray(rows)||!rows.length)return dbError;
  const available=rows.filter(row=>row?.state==='available').length;
  const parts=['조회한 DB '+rows.length+'개 중 '+available+'개가 사용 가능해요.'];
  if(data.incomplete||rows.some(row=>!row?.state||row.state==='unknown'))parts.push('일부 상태는 확인하지 못했어요.');
  if(metrics){
    const m=data.metrics;
    const age=now-Date.parse(m?.at);
    if(!Number.isFinite(age)||age<0||age>16*minute)return parts.join(' ')+' 최근 지표는 확인하지 못했어요.';
    const values=[];
    if(Number.isFinite(m.cpu)&&m.cpu>=0&&m.cpu<=100)values.push('CPU '+m.cpu+'%');
    if(Number.isSafeInteger(m.connections)&&m.connections>=0)values.push('연결 '+m.connections+'개');
    if(Number.isFinite(m.freeGiB)&&m.freeGiB>=0)values.push((rows[0].engine==='aurora-postgresql'?'로컬 임시 ':'')+'여유 공간 '+m.freeGiB+' GiB');
    if(values.length)parts.push('약 '+Math.max(1,Math.round(age/minute))+'분 전의 1분 평균은 '+values.join(', ')+'예요.');
    if(values.length<3)parts.push('일부 지표는 확인하지 못했어요.');
  }
  return parts.join(' ');
}

export function createOpsStatus({studio,monitor,selfCheck,now=Date.now}){
  let lastCheck=-Infinity;
  const cache=new Map();
  // Share in-flight calls and throttle failed reads as well as successful ones.
  function cached(key,ttl,read){
    const hit=cache.get(key);
    if(hit&&now()<hit.until)return hit.result;
    const entry={until:Infinity};
    entry.result=Promise.resolve().then(read).finally(()=>{entry.until=now()+ttl});
    cache.set(key,entry);
    return entry.result;
  }
  async function server(){
    let data=await monitor.request({op:'status'});
    const at=now();
    if(data.enabled===true&&!data.checking&&stale(data.last,at)&&at-lastCheck>=5*minute){
      lastCheck=at;
      try{await monitor.check();data=await monitor.request({op:'status'})}
      catch{data={...data,partial:true}}
    }
    return monitorReply(data,now());
  }
  const database=(op,id)=>cached(op+'/'+(id||''),minute,()=>studio.database(id?{op,id}:{op}));
  return async function status(text){
    let query;
    try{query=intent(text,studio)}catch{return null}
    if(!query)return null;
    const {op,id}=query;
    try{
      if(op==='monitor')return await cached('monitor',5000,server);
      if(op==='test'){
        const result=await cached('self',minute,()=>selfCheck());
        if(result===false)throw new Error();
        return '앱의 한국어와 영어 명령, 음성 인식과 반복 작업 단위 테스트를 통과했어요.';
      }
      if(op==='metrics'&&!id){
        const summary=await database('status');
        if(summary.incomplete||summary.instances.length!==1||!dbId(summary.instances[0]?.id))
          return dbReply(summary,false,now())+' 지표는 등록한 DB 이름과 함께 요청해 주세요.';
        return dbReply(await database('metrics',summary.instances[0].id),true,now());
      }
      return dbReply(await database(op,id),op==='metrics',now());
    }catch{
      return op==='monitor'?'서버 감시 결과를 가져오지 못했어요.':op==='test'?'앱 테스트를 완료하지 못했어요. 노트북에서 결과를 확인해 주세요.':dbError;
    }
  };
}
