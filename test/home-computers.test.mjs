import test from 'node:test';
import assert from 'node:assert/strict';
import {computerIntent,createComputers} from '../server/home-computers.mjs';

const tls={url:'https://192.168.20.3:4378/',ca:'test-ca'};
function fixture(t,options={}){
  let stored=[],clock=0;
  const setup=()=>createComputers({
    directory:'mock',credentials:()=>tls,now:()=>clock,
    readJSON:()=>structuredClone(stored),writeJSON:(_,value)=>{stored=structuredClone(value)},
    ...options
  });
  const hub=setup();
  t.after(hub.reset);
  async function add(name='거실 맥'){
    const {script}=await hub.manage({op:'add',name});
    const config=JSON.parse(/^const bundledConfig = (.*);$/m.exec(script)[1]);
    const payload={id:config.id,platform:'darwin',actions:['status','lock','xcode']};
    return {...config,key:'home-'+config.id,bearer:'Bearer '+config.secret,
      poll:(overrides={},signal=new AbortController().signal)=>hub.poll({...payload,...overrides},signal)};
  }
  return {hub,setup,add,stored:()=>stored,advance:ms=>{clock+=ms}};
}

test('each computer gets a unique credential in its download only, with a persistent verifier',async t=>{
  const {hub,setup,add,stored}=fixture(t);
  const a=await add(),b=await add('Study PC');
  assert.equal(a.url,tls.url);
  assert.equal(a.ca,tls.ca);
  assert.match(a.id,/^[a-f0-9]{32}$/);
  assert.match(a.secret,/^[a-f0-9]{64}$/);
  assert.notEqual(a.id,b.id);
  assert.notEqual(a.secret,b.secret);
  assert.ok(hub.trusted(a.id,a.bearer));
  assert.ok(setup().trusted(b.id,b.bearer));
  for(const header of [undefined,a.secret,b.bearer,'Bearer bad'])assert.equal(hub.trusted(a.id,header),false);
  assert.equal(hub.trusted(a.key,a.bearer),false);
  const response=await hub.manage({op:'list'});
  assert.deepEqual(response,{computers:hub.list()});
  assert.deepEqual(response.computers[0],{id:a.key,name:'거실 맥',kind:'computer',online:false,platform:'',actions:[]});
  for(const {secret} of [a,b])assert.ok(!JSON.stringify([stored(),response]).includes(secret));
  for(const {hash} of stored())assert.ok(!JSON.stringify(response).includes(hash));
});

test('registration rejects duplicate names, invalid settings, unknown operations and a full registry',async t=>{
  const {add,hub}=fixture(t);
  await add('My Mac');
  for(const name of ['myMAC','PC','내 컴퓨터','거실 등','../a',' bad','x'.repeat(25),'',null])
    await assert.rejects(hub.manage({op:'add',name},['거실등']));
  await assert.rejects(hub.manage({op:'exec',name:'Desk'}));
  assert.equal(hub.list().length,1);
  for(const credentials of [()=>({...tls,url:'http://localhost'}),()=>({...tls,ca:''})])
    await assert.rejects(fixture(t,{credentials}).add(),/HTTPS/);
  assert.throws(()=>fixture(t,{readJSON:()=>[{name:'bad',id:'invalid'}]}),/등록 파일/);
  const full=Array.from({length:12},(_,i)=>({name:'desk'+i,id:String(i).padStart(32,'0'),hash:'a'.repeat(64)}));
  await assert.rejects(fixture(t,{readJSON:()=>full}).add(),/12/);
});

test('voice targets the longest matching name and a single supported Korean or English action',()=>{
  const names=[{name:'거실',id:'one'},{name:'거실 맥',id:'two'},{name:'Study PC',id:'three'}];
  for(const [text,id,action] of [
    ['거실 화면 잠가 줘','one','lock'],['거실 맥에서 엑스코드 열어 주세요.','two','xcode'],
    ['거실 맥 음량을 높여 줘','two','louder'],['거실 연결 확인해 줘','one','status'],
    ['Study PC volume down!','three','quieter'],['study pc OPEN VS CODE','three','vscode'],
    ['Study PC toggle playback','three','playPause'],['Study PC mute','three','mute'],
    ['Study PC open terminal','three','terminal'],['Study PC open browser','three','browser']
  ])assert.deepEqual(computerIntent(text,names),{id,action},text);
  for(const text of ['컴퓨터 목록 보여줘','show computers','맥북 상태','거실 맥 잠그지 마','거실 맥 화면 잠가 줘 그리고 음소거','Study PC open terminal --help','Study PC shutdown'])
    assert.deepEqual(computerIntent(text,names),{panel:'computers'},text);
  assert.equal(computerIntent('오늘 날씨 알려줘',names),undefined);
});

test('poll offers only platform-supported actions and an offline computer never queues a job',async t=>{
  const {hub,add}=fixture(t),a=await add();
  assert.throws(()=>hub.run(a.key,'lock'),/연결/);
  for(const bad of [{platform:'linux'},{platform:'win32'},{actions:null},{actions:['lock']},
    {actions:Array(11).fill('status')},{actions:['status','__proto__']},{actions:['status','shell']},{actions:['status',{}]}])
    assert.throws(()=>a.poll(bad),/동작 목록/);
  const stop=new AbortController();
  const waiting=a.poll({platform:'win32',actions:['status','lock']},stop.signal);
  assert.deepEqual(hub.list()[0].actions,['status','lock']);
  for(const action of ['xcode','shell','constructor'])assert.throws(()=>hub.run(a.key,action),/동작/);
  stop.abort();
  assert.deepEqual(await waiting,{job:null});
  assert.equal(hub.list()[0].online,false);
});

test('only the exact job and computer can acknowledge execution, with no raw reply passed through',async t=>{
  const {hub,add,advance}=fixture(t),a=await add(),b=await add('Desk');
  const first=a.poll(),task=hub.run(a.key,'xcode');
  const {job}=await first;
  assert.match(job.id,/^[0-9a-f]{32}$/);
  assert.deepEqual(job,{id:job.id,action:'xcode'});
  assert.equal(hub.list()[0].online,true);
  const foreign=b.poll({result:{id:job.id,ok:false}});
  const unrelated=a.poll({result:{id:'wrong',ok:false}});
  assert.throws(()=>hub.run(a.key,'lock'),/작업 중/);
  const next=a.poll({result:{id:job.id,ok:true,reply:'private data'}});
  assert.deepEqual(await unrelated,{job:null});
  assert.equal(await task,'거실 맥 · Xcode 열기 요청을 처리했어요.');
  assert.throws(()=>hub.run(a.key,'status'),/잠시 후/);
  advance(850);
  const status=hub.run(a.key,'status');
  const ack=a.poll({result:{id:(await next).job.id,ok:true}});
  assert.match(await status,/연결되어/);
  hub.reset();
  assert.deepEqual(await Promise.all([ack,foreign]),[{job:null},{job:null}]);
});

test('failed or malformed acknowledgements fail the job without exposing local error text',async t=>{
  const {hub,add,advance}=fixture(t),a=await add();
  let poll=a.poll();
  for(const ok of [false,'true',undefined]){
    const task=assert.rejects(hub.run(a.key,'lock'),e=>/권한/.test(e.message)&&!e.message.includes('private'));
    poll=a.poll({result:{id:(await poll).job.id,ok,reply:'private'}});
    await task;
    advance(1000);
  }
  hub.reset();
  assert.deepEqual(await poll,{job:null});
});

test('revocation cancels both in-flight work and outstanding polls and survives a reload',async t=>{
  const {add,hub,setup}=fixture(t),a=await add();
  const first=a.poll();
  const task=assert.rejects(hub.run(a.key,'lock'),/확인하지 못/);
  assert.equal((await first).job.action,'lock');
  const next=a.poll();
  assert.deepEqual(await hub.manage({op:'remove',id:a.key}),{computers:[]});
  await task;
  assert.deepEqual(await next,{job:null});
  for(const h of [hub,setup()]){
    assert.equal(h.trusted(a.id,a.bearer),false);
    assert.throws(()=>h.run(a.key,'lock'),/연결/);
  }
});

test('poll expiry disconnects the client and a late acknowledgement cannot complete the next job',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {hub,add,advance}=fixture(t,{wait:100,timeout:50}),a=await add();
  const idle=a.poll();
  t.mock.timers.tick(100);
  assert.deepEqual(await idle,{job:null});
  assert.throws(()=>hub.run(a.key,'status'),/연결/);
  const first=a.poll(),task=assert.rejects(hub.run(a.key,'lock'),/늦어/);
  const {job}=await first;
  t.mock.timers.tick(50);
  await task;
  assert.equal(hub.list()[0].online,false);
  advance(1000);
  const second=a.poll(),status=hub.run(a.key,'status');
  const later=(await second).job;
  assert.notEqual(later.id,job.id);
  const stale=a.poll({result:{id:job.id,ok:false}});
  const done=a.poll({result:{id:later.id,ok:true}});
  assert.deepEqual(await stale,{job:null});
  assert.match(await status,/연결되어/);
  hub.reset();
  assert.deepEqual(await done,{job:null});
});
