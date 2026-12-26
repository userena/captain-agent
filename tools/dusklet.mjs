import {createDusklet} from '../server/dusklet-harness.mjs';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

export async function runDusklet(op,flag){
  if(op==='quota'&&flag===undefined){
    const {checkQuota}=await import('../server/dot-pipeline.mjs');
    const q=await checkQuota();
    return {overages:false,remaining5hPercent:Math.floor(100*q.short),remainingWeekPercent:Math.floor(100*q.week),ready:q.ready};
  }
  const reviews=new Map([['run','review'],['run-codex','review-codex'],['run-api','review-api']]);
  if(reviews.has(op)?flag!=='--send':flag!==undefined||!['verify','status','gate','terminal','ubuntu','dockerList','watch'].includes(op))
    throw Error('잘못된 명령');
  const pipeline=createDusklet();
  const onStage=(name,ok)=>console.error(name,ok==='running'?'RUNNING':ok?'OK':'BLOCKED');
  if(op==='watch'){
    const cwd=fileURLToPath(new URL('../../루시드 드림 위치/',import.meta.url));
    let last;
    for(;;){
      const {stdout}=await promisify(execFile)('git',['rev-parse','HEAD'],{cwd,windowsHide:true,timeout:5000});
      if(stdout.trim()!==last){
        const report=await pipeline('verify',{onStage});
        console.log(JSON.stringify(report));
        if(!report.stages.repository) throw Error('잘못된 저장소');
        last=report.head;
      }
      await wait(10000);
    }
  }
  let task='';
  if(reviews.has(op)){
    if(process.stdin.isTTY) console.error('전송할 작업 한 줄을 입력하세요. 민감정보를 제외하세요.');
    const lines=createInterface({input:process.stdin,crlfDelay:Infinity,historySize:0});
    for await(const line of lines){
      task+=(task?'\n':'')+line;
      if(task.length>1200) throw Error();
      if(process.stdin.isTTY) break;
    }
  }
  const result=await pipeline(reviews.get(op)??op,{task,onStage});
  if(result.ok===false) process.exitCode=1;
  return result;
}
