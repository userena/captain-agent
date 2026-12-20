import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {createOperations} from '../server/operations.mjs';

const commit='ab'.repeat(20),other='cd'.repeat(20),pc='home-'+'1'.repeat(32);
const tablet='guest:192.0.2.10',phone='guest:192.0.2.11';
const reboot={key:'ec2',action:'reboot'};
const deploy={key:'ci0',action:'deploy',commit};
const stage={key:'app',action:'stage',commit};
const secret='private-diagnostic-xyz';

// All targets, reviews, and work are local doubles. Holding a promise lets us
// inspect a job while review or execution is pending without timer races.
function fixture({docker,now}={}){
  const reviews=[],runs=[];
  const state={
    allowed:true,approval:true,result:'요청을 처리했어요.',
    cloud:{key:'ec2',label:'개발',kind:'ec2',state:'running',actions:['reboot','stop']},
    ci:{key:'ci0',label:'검증',kind:'ci',state:'ready',actions:['ciTest','deploy'],commit},
    release:{commit,clean:true},
    computer:{id:pc,name:'서재',platform:'win32',online:true,actions:['selfTest','projectTest','lock']}
  };
  const list=async provider=>{
    if(state.unavailable===provider)throw new Error(secret);
    return [structuredClone(state[provider])];
  };
  const run=async(...args)=>{
    runs.push(args);
    if(state.error)throw state.error;
    return state.result;
  };
  const dispatch=createOperations({
    docker,now,
    cloud:{list:()=>list('cloud'),run},
    ci:{list:()=>list('ci'),run},
    release:{inspect:async()=>({...state.release}),run},
    computers:{list:()=>[structuredClone(state.computer)],run},
    review:async request=>{
      reviews.push(request);
      if(state.approval instanceof Error)throw state.approval;
      return state.approval;
    }
  });
  const request=(data,options)=>dispatch(data,{caller:tablet,secure:true,authorized:async()=>state.allowed,...options});
  const status=options=>request({op:'status'},options);
  const start=(data,options)=>request({op:'start',...data},options);
  const jobs=async options=>(await request({op:'jobs'},options)).jobs;
  async function current(id){
    await turn();
    const row=(await jobs()).find(job=>job.id===id);
    assert.ok(row,'the submitting device can poll its own job');
    return row;
  }
  return {state,reviews,runs,status,start,jobs,current};
}

test('the catalog exposes only available operations and listing never starts work',async()=>{
  const f=fixture();
  const {targets,jobs}=await f.status();
  assert.deepEqual(jobs,[]);
  for(const [key,actions] of [['ec2',['reboot','stop']],['ci0',['ciTest','deploy']],
    ['app',['test','stage']],[pc,['selfTest','projectTest']]]){
    const target=targets.find(row=>row.key===key);
    assert.ok(target,key);
    assert.deepEqual([...target.actions].sort(),[...actions].sort());
    if(key==='ci0'||key==='app')assert.equal(target.commit,commit);
  }
  assert.deepEqual(f.reviews,[]);
  assert.deepEqual(f.runs,[]);
});

test('invalid actions, forged targets, malformed revisions and insecure clients never prompt or execute',async()=>{
  const f=fixture();
  await f.status();
  for(const input of [
    {key:'missing',action:'stop'},{key:'ec2',action:'terminate'},{key:'ec2',action:'start'},
    {key:'ec2',action:['reboot']},{key:pc,action:'reboot'},{key:pc,action:'lock'},{key:'app',action:'deploy',commit},
    {key:'ci0',action:'deploy'},{...deploy,commit:commit.slice(0,12)},{...stage,commit:other},
    {...deploy,commit:other},{...stage,commit:commit+' '},{...reboot,command:'arbitrary'}
  ])await assert.rejects(f.start(input),JSON.stringify(input));
  for(const options of [{secure:false},{caller:''},{authorized:async()=>false}])
    await assert.rejects(f.start(reboot,options));
  assert.deepEqual(f.reviews,[]);
  assert.deepEqual(f.runs,[]);
  assert.deepEqual(await f.jobs(),[]);
});

test('a missing provider is reported without leaking its raw error or hiding other targets',async()=>{
  const f=fixture();
  f.state.unavailable='cloud';
  const response=await f.status();
  assert.deepEqual(response.missing,['AWS']);
  assert.ok(response.targets.some(row=>row.key==='ci0'));
  assert.ok(!response.targets.some(row=>row.key==='ec2'));
  assert.ok(!JSON.stringify(response).includes(secret));
  assert.deepEqual(f.runs,[]);
});

test('a cached status never authorizes a stale action, revision or offline computer',async()=>{
  for(const [input,change] of [
    [reboot,s=>s.cloud.actions=[]],[deploy,s=>s.ci.commit=other],
    [stage,s=>s.release.clean=false],[{key:pc,action:'selfTest'},s=>s.computer.online=false]
  ]){
    const f=fixture();
    await f.status();
    change(f.state);
    await assert.rejects(f.start(input));
    assert.deepEqual(f.reviews,[]);
    assert.deepEqual(f.runs,[]);
    assert.deepEqual(await f.jobs(),[]);
  }
});

test('a pending approval blocks duplicate starts and only the requester sees the job',async()=>{
  const f=fixture(),approval=Promise.withResolvers(),execution=Promise.withResolvers();
  f.state.approval=approval.promise;
  f.state.result=execution.promise;
  await f.status();
  const {job}=await f.start(reboot);
  assert.equal(job.state,'review');
  assert.equal((await f.current(job.id)).state,'review');
  assert.equal(f.reviews.length,1);
  assert.equal(f.reviews[0].target,'operation');
  assert.equal(f.reviews[0].caller,tablet);
  assert.match(f.reviews[0].text,/개발/);
  assert.deepEqual(f.runs,[]);
  await assert.rejects(f.start(reboot));
  await assert.rejects(f.start(reboot,{caller:phone}));
  assert.deepEqual(await f.jobs({caller:phone}),[]);
  assert.deepEqual((await f.status({caller:phone})).jobs,[]);
  approval.resolve(true);
  assert.equal((await f.current(job.id)).state,'running');
  await assert.rejects(f.start(reboot));
  execution.resolve('재시작을 요청했어요.');
  const done=await f.current(job.id);
  assert.equal(done.state,'success');
  assert.match(done.message,/요청/);
  assert.equal(done.key,'ec2');
  assert.equal(done.action,'reboot');
  assert.equal(done.label,'개발');
  assert.ok(!Object.hasOwn(done,'caller'));
  assert.ok(done.at);
  assert.equal(f.reviews.length,1);
  assert.deepEqual(f.runs,[['ec2','reboot']]);
  assert.deepEqual(await f.jobs({caller:phone}),[]);
});

test('a denied review or lost authorization while waiting never reaches the runner',async()=>{
  for(const approved of [false,true]){
    const f=fixture(),gate=Promise.withResolvers();
    f.state.approval=gate.promise;
    await f.status();
    const {job}=await f.start(reboot);
    await turn();
    assert.equal(f.reviews.length,1);
    if(approved)f.state.allowed=false;
    gate.resolve(approved);
    await turn();
    f.state.allowed=true;
    assert.equal((await f.current(job.id)).state,'failed');
    assert.deepEqual(f.runs,[]);
  }
});

test('an exception during approval is a private failure and does not leave a lock',async()=>{
  const f=fixture();
  f.state.approval=new Error(secret);
  const {job}=await f.start(reboot);
  const failed=await f.current(job.id);
  assert.equal(failed.state,'failed');
  assert.ok(!failed.message.includes(secret));
  assert.deepEqual(f.runs,[]);
  f.state.approval=true;
  const retry=await f.start(reboot);
  assert.notEqual(retry.job.id,job.id);
  assert.equal((await f.current(retry.job.id)).state,'success');
  assert.deepEqual(f.runs,[['ec2','reboot']]);
});

test('a changed local commit or dirty checkout invalidates a pending approval',async()=>{
  for(const update of [{clean:false},{commit:other}]){
    const f=fixture(),gate=Promise.withResolvers();
    f.state.approval=gate.promise;
    await f.status();
    const {job}=await f.start(stage);
    await turn();
    assert.equal(f.reviews.length,1);
    Object.assign(f.state.release,update);
    gate.resolve(true);
    assert.equal((await f.current(job.id)).state,'failed');
    assert.deepEqual(f.runs,[]);
  }
});

test('a second device refreshing status cannot substitute the Docker target under review',async()=>{
  let clock=1000;
  const records=[],runs=[];
  const key='ct'+'e'.repeat(12),action='containerRestart';
  const f=fixture({now:()=>clock,docker:{
    async list(){
      const row={kind:'docker',key,state:'running',label:'컨테이너 1',actions:[action]};
      records.push(row);
      return [row];
    },
    async run(id,verb,reviewed){runs.push({id,verb,reviewed});return '재시작을 확인했어요.'}
  }});
  const gate=Promise.withResolvers();
  f.state.approval=gate.promise;
  await f.status();
  await assert.rejects(f.start({key,action,reviewed:records[0]}));
  const {job}=await f.start({key,action});
  assert.equal(job.state,'review');
  assert.equal(f.reviews.length,1);
  assert.equal(records.length,2);
  clock+=46000;
  await f.status({caller:phone});
  assert.equal(records.length,3);
  assert.deepEqual(runs,[]);
  gate.resolve(true);
  const done=await f.current(job.id);
  assert.equal(done.state,'success');
  assert.equal(runs.length,1);
  assert.equal(runs[0].id,key);
  assert.equal(runs[0].verb,action);
  assert.equal(runs[0].reviewed,records[1]);
  assert.ok(!Object.hasOwn(done,'reviewed'));
});

test('CI and release actions pass the exact reviewed commit and report progress before completion',async()=>{
  for(const input of [deploy,{...deploy,action:'ciTest'},stage,{...stage,action:'test'}]){
    const f=fixture(),gate=Promise.withResolvers();
    f.state.result=gate.promise;
    await f.status();
    const {job}=await f.start(input);
    assert.equal((await f.current(job.id)).state,'running');
    assert.equal(f.reviews.length,1);
    assert.match(f.reviews[0].text,new RegExp(commit.slice(0,7)));
    const [args]=f.runs;
    assert.deepEqual(args.slice(0,-1),input.key==='ci0'?['ci0',input.action,commit]:[input.action,commit]);
    await args.at(-1)('테스트 실행 중');
    assert.match((await f.current(job.id)).message,/테스트/);
    gate.resolve('테스트를 통과했어요.');
    assert.equal((await f.current(job.id)).state,'success');
    assert.equal(f.runs.length,1);
  }
});

test('only the fixed self-test skips review on an online computer',async()=>{
  for(const action of ['selfTest','projectTest']){
    const f=fixture();
    await f.status();
    const {job}=await f.start({key:pc,action});
    assert.equal((await f.current(job.id)).state,'success');
    assert.equal(f.reviews.length,action==='selfTest'?0:1);
    assert.deepEqual(f.runs,[[pc,action]]);
  }
});

test('provider failures and missing acknowledgements never become successful jobs or reveal raw diagnostics',async()=>{
  for(const result of [new Error('C:\\Users\\'+secret+'\\config'),false,undefined,'']){
    const f=fixture();
    if(result instanceof Error)f.state.error=result;
    else f.state.result=result;
    await f.status();
    const {job}=await f.start(reboot);
    const done=await f.current(job.id);
    assert.equal(done.state,'failed');
    assert.ok(done.message);
    assert.ok(!JSON.stringify(await f.status()).includes(secret));
    assert.equal(f.runs.length,1);
  }
});
