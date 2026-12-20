import {pathToFileURL} from 'node:url';

const origin='http://127.0.0.1:4377';
const receipt=/^[0-9a-f]{32}$/;
async function local(endpoint,body){
  const res=await fetch(origin+'/api/'+endpoint,{method:'POST',redirect:'error',credentials:'omit',
    headers:{Origin:origin,'Content-Type':'application/json','X-Captain-Agent':'1'},
    signal:AbortSignal.timeout(20000),body:JSON.stringify(body)});
  if(!res.ok)throw new Error('unavailable');
  return res.json();
}

export async function runRelay({mode,id,input,post=local,thread=process.env.CODEX_THREAD_ID}){
  if(!['status','send','result'].includes(mode)|| (mode==='result'?!receipt.test(id??''):id!==undefined))
    throw new Error('invalid operation');
  const state=await post('state',{});
  if(state?.owner!==true)throw new Error('local only');
  if(mode==='result'){
    const result=await post('replies',{ids:[id]});
    const reply=result?.replies?.[id];
    return typeof reply==='string'&&reply.trim()?{state:'answered',reply}:{state:'pending'};
  }
  const probe=await post('control-status',{});
  const status={configured:probe?.configured===true&&state.codex===true,
    computerUse:['enabled','disabled'].includes(probe?.computerUse)?probe.computerUse:'unknown',
    sourceKnown:!!thread&&!!state.admin?.thread,currentThread:!!thread&&thread===state.admin?.thread};
  if(mode==='status')return status;
  if(!status.sourceKnown||status.currentThread||!status.configured||status.computerUse!=='enabled')
    return {state:'not_sent',...status};
  let task='';
  for await(const part of input){
    task+=part;
    if(task.length>1402)throw new Error('too long');
  }
  const text=task.trim();
  if(!text||text.length>1400||/[\p{C}\p{Zl}\p{Zp}]|\[Captain Agent 답장\]/iu.test(text))
    throw new Error('invalid task');
  // A lost response can still mean the queue accepted the task. Never retry.
  const job=await post('command',{route:'handoff',target:'computer',text});
  if(job?.type!=='queued'||!receipt.test(job.receipt??''))throw new Error('uncertain');
  return {state:'queued',receipt:job.receipt,...(job.resumeUnconfirmed===true&&{resumeUnconfirmed:true})};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const [mode,id,...rest]=process.argv.slice(2);
    if(rest.length)throw new Error('unexpected args');
    process.stdin.setEncoding('utf8');
    console.log(JSON.stringify(await runRelay({mode,id,input:process.stdin})));
  }catch{
    console.error('Captain Agent could not confirm the request. Do not resend it. Check the local Codex conversation.');
    process.exitCode=1;
  }
}
