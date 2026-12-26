import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRelayHealth} from '../server/relay-health.mjs';
import {createDesktopRelay} from '../server/desktop-relay.mjs';
import {handler} from '../server/http.mjs';
import {defaults,updatePreferences} from '../server/assistant.mjs';

const url='https://chatgpt.com/dots/11111111-2222-3333-4444-555555555555~'+'b'.repeat(32);
const failure='미전송. 컴퓨터 유즈 초기화 오류로 지정한 Dot 화면을 확인하지 못했습니다.';
const request={caller:'owner',target:'dot',text:'private utterance',dotUrl:url};
function setup(t){
  const directory=mkdtempSync(join(realpathSync.native(tmpdir()),'captain-relay-'));
  let time=0;
  const jobs=[],answers=new Map();
  const queue=async prompt=>{jobs.push({id:prompt.match(/([a-f0-9]{32})\.txt/)[1],prompt})};
  function start(){
    const health=createRelayHealth({directory,queue,thread:()=>'connected',now:()=>time,read:id=>answers.get(id)});
    const relay=createDesktopRelay({queue,health,now:()=>time});
    t.after(health.reset);
    return {health,send:relay.send};
  }
  t.after(()=>rmSync(directory,{recursive:true}));
  return {jobs,answers,start,advance:ms=>{time+=ms},disk:()=>readFileSync(join(directory,'agent-incidents.json'),'utf8'),...start()};
}

test('two independent failures stop both Dot routes until a separate successful probe, even after restart',async t=>{
  const f=setup(t);
  for(let i=1;i<=2;i++){
    const {receipt}=await f.send(request);
    assert.ok(f.jobs.at(-1).prompt.includes(failure));
    f.answers.set(receipt,failure);
    const polls=await Promise.all(Array.from({length:5},()=>f.health.check('status')));
    assert.ok(polls.every(s=>s.streak===i));
  }
  const {send,health}=f.start();
  for(const target of ['dot','dispatch'])await assert.rejects(send({...request,target}),/연결 점검/);
  assert.equal(f.jobs.length,2);
  await Promise.all([health.check('start'),health.check('start')]);
  assert.equal(f.jobs.length,3);
  const probe=f.jobs.at(-1);
  assert.match(probe.prompt,/getState\(\{emit:false\}\)/);
  assert.doesNotMatch(probe.prompt,/private utterance|https:|"message"/);
  f.answers.set(probe.id,'초기화 성공');
  const recovered=await health.check('status');
  assert.equal(recovered.blocked,false);
  assert.deepEqual(recovered.events.map(e=>e.code),['ready','init','init']);
  assert.doesNotMatch(f.disk(),/private|https:|[a-f0-9]{32}|Dot/);
  assert.equal(f.jobs.length,3);
  await send({...request,text:'new request'});
  assert.equal(f.jobs.length,4);
  assert.doesNotMatch(f.jobs.at(-1).prompt,/private utterance/);
});

test('ordinary answers, unrelated text, stale checks and timeouts cannot unlock a failed session',async t=>{
  const f=setup(t);
  const {receipt}=await f.send(request);
  f.health.record('init');
  f.health.record('init');
  f.answers.set(receipt,'초기화 성공');
  assert.equal((await f.health.check('status')).blocked,true);
  await f.health.check('start');
  f.answers.set(f.jobs.at(-1).id,'초기화 성공 / private');
  assert.equal((await f.health.check('status')).events[0].code,'uncertain');
  await assert.rejects(f.health.check('start'),/30초/);
  f.advance(30000);
  await f.health.check('start');
  f.advance(120000);
  f.answers.set(f.jobs.at(-1).id,'초기화 성공');
  assert.equal((await f.health.check('status')).events[0].code,'timeout');
  await f.health.check('start');
  f.health.reset();
  f.answers.set(f.jobs.at(-1).id,'초기화 성공');
  assert.equal((await f.health.check('status')).blocked,true);
  assert.equal(f.jobs.length,4);
});

test('a timed out Dot delivery records once, never replays, and does not imply an initialization error',async t=>{
  const f=setup(t);
  await f.send(request);
  f.advance(600000);
  await f.health.check('status');
  const state=await f.health.check('status');
  assert.deepEqual(state.events,[{code:'timeout',at:600000}]);
  assert.equal(state.streak,0);
  assert.equal(f.jobs.length,1);
});

test('another failure during authorization closes the gate before queue reservation',async t=>{
  const f=setup(t);
  const {receipt}=await f.send({...request,target:'computer'});
  f.answers.set(receipt,'미실행. 컴퓨터 유즈 초기화 오류로 작업을 시작하지 못했습니다.');
  let calls=0;
  await assert.rejects(f.send({...request,authorized:async()=>{
    if(++calls===2)f.health.record('init');
    return true;
  }}),/연결 점검/);
  assert.equal(f.jobs.length,1);
  await assert.rejects(f.send({...request,target:'computer'}),/연결 점검/);
  assert.equal((await f.send({...request,target:'codex'})).type,'queued');
  assert.equal(f.jobs.length,2);
});

test('a rejected diagnostic and an uncertain queue result are never resent',async t=>{
  for(const timeout of [false,true]){
    const f=setup(t);
    let count=0;
    const health=createRelayHealth({thread:()=>'connected',incidents:{record:f.health.record,snapshot:()=>({})},
      read:async()=>null,queue:async()=>{
        count++;
        throw Object.assign(Error('private'),{code:timeout?'CAPTAIN_QUEUE_TIMEOUT':'unavailable'});
      }});
    t.after(health.reset);
    await health.check('start');
    assert.equal((await health.check('status')).checking,timeout);
    assert.equal((await f.health.check('status')).events[0].code,'queue');
    assert.equal(count,1);
  }
});

test('only the laptop may request a fixed check, with no caller prompt, receipt or target overrides',async t=>{
  const f=setup(t);
  const run=async(local,op)=>{
    const network=local?undefined:{address:'192.168.10.2',netmask:'255.255.255.0'};
    const host=(network?.address||'127.0.0.1')+':4377';
    const handle=handler({network,access:{verify:()=>true,client:()=>'tablet'},verifyHome:async()=>true,
      controlCheck:f.health.check});
    const result={};
    await handle({url:'/api/control-check',method:'POST',socket:{remoteAddress:local?'127.0.0.1':'192.168.10.3',localPort:4377},
      headers:{host,origin:'http://'+host,'content-type':'application/json','x-captain-agent':'1'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({op,owner:true,text:'private',url}))}
    },{setHeader(){},writeHead(status){result.status=status},end(bytes){result.body=JSON.parse(bytes)}});
    return result;
  };
  for(const op of ['status','start'])assert.equal((await run(false,op)).status,403);
  assert.equal((await run(true,'ready')).status,400);
  assert.equal((await run(true,'status')).body.checking,false);
  assert.equal(f.jobs.length,0);
  const result=await run(true,'start');
  assert.equal(result.body.checking,true);
  assert.equal(f.jobs.length,1);
  assert.doesNotMatch(f.jobs[0].prompt,/private|https:/);
  assert.ok(!JSON.stringify(result).includes(f.jobs[0].id));
});

test('owner settings preserve existing addresses unless explicitly changed and only accept a single Dot',()=>{
  const data={type:'assistant',pcName:'PC',dot:'',thread:''};
  const prefs=updatePreferences(defaults,{...data,dotUrl:url});
  assert.equal(updatePreferences(prefs,data).dotUrl,url);
  for(const dotUrl of [url+'?extra=1','https://chatgpt.com/dots',{},url.replace('11111111','--------')])
    assert.throws(()=>updatePreferences(prefs,{...data,dotUrl}),/Dot/);
  assert.equal(updatePreferences(prefs,{...data,dotUrl:''}).dotUrl,'');
});
