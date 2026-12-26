import {randomBytes} from 'node:crypto';

// Opt-in commissioning check. Never retain speech, answers or device metadata
// in the operator view. No network requester can enable or read it.
export function createVoiceCheck(now=Date.now){
  const until=now()+20*60_000;
  const checks=new Map();
  function prune(){
    for(const [key,item] of checks)if(now()>=until||item.at+600_000<=now())checks.delete(key);
  }
  function start(caller,secure){
    prune();
    if(!secure||now()>=until)return;
    if(checks.size>=16)checks.delete(checks.keys().next().value);
    const id=randomBytes(16).toString('hex');
    checks.set(id,{caller,at:now(),stage:'received'});
    return id;
  }
  function finish(id,result){
    prune();
    const item=checks.get(id);
    if(!item)return;
    const count=/^([0-4])\/([34]) 응답/.exec(result?.reply);
    item.stage=count?'team':result?.type==='queued'?'queued':result?.type==='answer'?'answer':'other';
    if(count)item.responses=Number(count[1]);
    if(!result?.reply)return;
    item.audio='pending';
    return id;
  }
  function ack(caller,id,audio){
    prune();
    const item=checks.get(id);
    if(item?.caller!==caller||item?.audio!=='pending'||!['ended','failed','muted','interrupted'].includes(audio))return false;
    item.audio=audio;
    return true;
  }
  function snapshot(){
    prune();
    return {enabled:now()<until,checks:[...checks.values()].map(({at,stage,responses,audio})=>({at,stage,responses,audio}))};
  }
  return {start,finish,ack,snapshot};
}
