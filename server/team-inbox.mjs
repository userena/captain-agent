import {randomBytes} from 'node:crypto';

// One box per serving interface. Only callers that passed the same network,
// session, caller and receipt checks can retrieve the result.
export function createTeamInbox(now=Date.now){
  const jobs=new Map();
  function prune(){
    for(const [id,item] of jobs)if(item.until<=now())jobs.delete(id);
  }
  function defer(caller,run,finished,kind){
    prune();
    if(jobs.size>=40)throw Error('결과 보관함이 가득 찼어요. 잠시 후 다시 요청해 주세요.');
    const receipt=randomBytes(16).toString('hex');
    const item={caller,until:now()+(kind==='dev-test'?40*60_000:600000)};
    jobs.set(receipt,item);
    const failure={type:'answer',reply:'팀 검토가 중단됐어요. 노트북에서 연결을 확인해 주세요.'};
    const settle=result=>{
      if(!jobs.has(receipt)||item.until<=now())return;
      if(result?.type==='queued'){
        if(/^[a-f0-9]{32}$/.test(result.receipt)&&result.receipt!==receipt&&!jobs.has(result.receipt)){
          item.child=result.receipt;
          item.finished=finished;
          item.delivered=result.delivered;
          item.until=now()+30*60_000;
          return;
        }
        result=failure;
      }
      const value=typeof result?.reply==='string'&&result.reply.trim()?result:failure;
      if(kind==='dev-test')item.until=now()+600000;
      item.reply=value.reply;
      item.trace=finished?.(value);
    };
    void Promise.resolve().then(run).then(settle,()=>settle(failure));
    return {type:'queued',team:true,receipt,reply:'승인됐어요. 팀 검토를 시작할게요. 결과가 오면 읽어 드릴게요.'};
  }
  async function lookup(id,caller,read){
    prune();
    const item=jobs.get(id);
    if(!item)return read(id);
    if(item.caller!==caller||!item.child||item.reply)return null;
    const text=await read(item.child);
    if(jobs.get(id)!==item||item.until<=now()||item.reply||typeof text!=='string'||!text.trim())return null;
    item.reply=text;
    item.until=now()+600000;
    item.trace=item.finished?.({type:'answer',reply:text});
    item.delivered?.(text);
    delete item.finished;
    delete item.delivered;
    return null;
  }
  async function guestReplies(ids,caller,read){
    const base=await read(ids,caller);
    for(const id of new Set(ids)){
      if(!jobs.get(id)?.child)continue;
      await lookup(id,caller,async child=>(await read([child],caller)).replies[child]);
    }
    return collect(ids,caller,base);
  }
  function collect(ids,caller,{replies}){
    prune();
    const traces={};
    for(const id of ids){
      const item=jobs.get(id);
      if(item?.caller!==caller||!item?.reply)continue;
      replies[id]=item.reply;
      if(item.trace)traces[id]=item.trace;
    }
    return Object.keys(traces).length?{replies,traces}:{replies};
  }
  return {defer,collect,lookup,guestReplies};
}
