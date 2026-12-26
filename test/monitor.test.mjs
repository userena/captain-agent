import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createMonitor,detect,localSpace} from '../server/monitor.mjs';

test('free-space checks are read-only and report a critical warning below 1 GiB',async()=>{
  let free=1024**3;
  const check=localSpace(async input=>{assert.deepEqual(input,{op:'status'});return {free}});
  assert.equal((await check()).findings.length,0);
  free=220*1024**2;
  const {signals,findings}=await check();
  assert.equal(findings[0].level,'critical');
  assert.equal(signals[0].value,220);
});

const minute=60_000;
const epoch=Date.parse('2026-05-20T10:00:00Z');
const iso=ms=>new Date(ms).toISOString();
const point=(key,value,time=epoch,target='서비스 A')=>({key,label:key,value,unit:'count',target,at:iso(time)});
const observation=(...signals)=>({sources:[{name:'가상 지표',ok:true,detail:'확인 완료'}],signals});
const history=(key,value,count=6)=>Array.from({length:count},(_,i)=>point(key,value,epoch-(i+1)*5*minute));
const eventPath=(dir,id)=>join(dir,'evidence',id+'.json');

test('fixed thresholds distinguish warnings and critical events at boundary values',()=>{
  for (const [key,value,level] of [
    ['health',0],['health',1,'critical'],['cpu',84.99],['cpu',85,'warn'],['cpu',95,'critical'],
    ['storage',2],['storage',1,'warn'],['storage',0.99,'critical'],['latency',2.99],['latency',3,'warn'],
    ['latency',10,'critical'],['errors',4],['errors',5,'warn'],['errors',30,'critical'],
    ['clientErrors',99],['clientErrors',100,'warn'],['requests',9999],['requests',10000,'critical'],
    ['traffic',2047],['traffic',2048,'critical'],['unknown',999999],
  ]) {
    const sample=point(key,value);
    const detected=detect([sample]);
    assert.deepEqual(detected.map(d=>d.level),level?[level]:[],key+' '+value);
    if(level)assert.deepEqual(detected[0].point,sample);
  }
});

test('CloudFront error percentages require enough requests for that target and interval',()=>{
  const sample=point('errorRate',20);
  assert.deepEqual(detect([sample,point('requests',50,epoch,'서비스 B'),point('requests',100,epoch-minute)]),[]);
  for(const [key,rate,requests,expected] of [
    ['errorRate',4.9,20],['errorRate',50,19],['errorRate',5,20,'warn'],['errorRate',20,20,'critical'],
    ['clientErrorRate',39.9,100],['clientErrorRate',70,99],['clientErrorRate',40,100,'warn'],
  ]) assert.equal(detect([point('requests',requests),point(key,rate)])[0]?.level,expected);
});

test('spikes use six earlier matching samples within two hours and require minimum traffic',()=>{
  for(const [key,normal,minimum,trigger] of [['requests',220,1000,1100],['traffic',60,256,300],['connections',20,50,60]]) {
    const series=history(key,normal);
    const tooFew=[...series.slice(0,5),
      point(key,normal,epoch),point(key,normal,epoch+minute),point(key,normal,epoch-121*minute),
      point(key,normal,epoch-minute,'서비스 B'),point('other',normal,epoch-minute)];
    assert.deepEqual(detect([point(key,trigger)],tooFew),[]);
    assert.deepEqual(detect([point(key,trigger-1)],series),[]);
    assert.deepEqual(detect([point(key,minimum-1)],history(key,0)),[]);
    const [alert]=detect([point(key,trigger)],series);
    assert.equal(alert.level,'warn');
    assert.equal(alert.baseline,normal);
    assert.equal(alert.key,key);
    if(key!=='connections')assert.match(alert.detail,/정상 유입/);
  }
});

test('an even baseline averages both middle samples and an odd baseline uses its middle sample',()=>{
  const samples=[20,10,10,20,10,20].map((n,i)=>point('connections',n,epoch-(i+1)*5*minute));
  const [even]=detect([point('connections',50)],samples);
  assert.equal(even.baseline,15);
  samples.push(point('connections',70,epoch-120*minute));
  assert.deepEqual(detect([point('connections',50)],samples),[]);
  assert.equal(detect([point('connections',60)],samples)[0].baseline,20);
});

// Keep snapshots in an isolated in-memory store. Only evidence files touch a unique
// temporary directory. All collectors and all notification methods are test doubles.
async function fixture(t,{enabled=true,collectors={},profile='demo'}={}) {
  const dataDir=await mkdtemp(join(tmpdir(),'captain-agent-monitor-mock-'));
  t.after(async()=>{
    const dir=join(dataDir,'evidence');
    if((await readdir(dataDir)).includes('evidence')){
      for(const name of await readdir(dir))await unlink(join(dir,name));
      await rmdir(dir);
    }
    await rmdir(dataDir);
  });
  const configFile=join(dataDir,'monitor-targets.json');
  const stateFile=join(dataDir,'monitor-state.json');
  const store=new Map([[join(dataDir,'aws-targets.json'),{profile:'demo'}],[configFile,{enabled,distribution:'fixture'}]]);
  let clock=epoch;
  const push={publicKey:'mock-public-key',notify:t.mock.fn(),subscribe:t.mock.fn(),unsubscribe:t.mock.fn()};
  const readJSON=(path,fallback)=>structuredClone(store.get(path)??fallback);
  const writeJSON=t.mock.fn((path,value)=>store.set(path,structuredClone(value)));
  const restart=()=>createMonitor({dataDir,collectors,getProfile:()=>profile,push,readJSON,writeJSON,now:()=>clock});
  return {monitor:restart(),restart,dataDir,push,writeJSON,read:()=>readJSON(stateFile,{}),
    config:()=>readJSON(configFile,{}),advance:ms=>{clock+=ms;}};
}

test('disabled monitoring is inert, enable starts once, overlapping checks coalesce and manual refresh waits a minute',async t=>{
  const pending=Promise.withResolvers();
  const performance=t.mock.fn(()=>pending.promise);
  const {monitor:m,config,advance,push}=await fixture(t,{enabled:false,collectors:{performance}});
  await m.check();
  await assert.rejects(m.request({op:'check'}),/먼저/);
  for(let i=0;i<6;i++)m.failedPairing();
  assert.equal((await m.request()).events.length,0);
  assert.equal(performance.mock.callCount(),0);
  assert.equal((await m.request({op:'settings',enable:true})).checking,true);
  assert.deepEqual(config(),{enabled:true,distribution:'fixture'});
  const first=m.check(), second=m.check();
  await m.request({op:'check'});
  assert.equal(performance.mock.callCount(),1);
  pending.resolve(observation(point('cpu',20)));
  await Promise.all([first,second]);
  assert.equal((await m.request()).last,epoch);
  advance(minute-1);
  await assert.rejects(m.request({op:'check'}),/1분/);
  await m.request({op:'settings',enable:false});
  await m.request({op:'settings',enable:true});
  assert.equal(performance.mock.callCount(),1);
  advance(1);
  await m.request({op:'settings',enable:true});
  assert.equal(performance.mock.callCount(),1);
  await m.request({op:'check'});
  await tick();
  assert.equal(performance.mock.callCount(),2);
  await m.request({op:'settings',enable:false});
  advance(minute);
  await m.request({op:'settings',enable:true});
  await tick();
  assert.equal(performance.mock.callCount(),3);
  assert.equal(push.notify.mock.callCount(),0);
});

test('switching off during a check discards late data and prevents subsequent collection and delivery',async t=>{
  const pending=Promise.withResolvers();
  const security=t.mock.fn(()=>pending.promise),performance=t.mock.fn();
  const {monitor:m,config,restart,push}=await fixture(t,{collectors:{security,performance}});
  const wait=m.check();
  await m.request({op:'settings',enable:false});
  pending.resolve(observation(point('health',1)));
  await wait;
  await m.check();
  assert.equal(security.mock.callCount(),1);
  assert.equal(performance.mock.callCount(),0);
  assert.equal(config().enabled,false);
  assert.equal((await restart().request()).enabled,false);
  assert.deepEqual((await m.request()).events,[]);
  assert.equal(push.notify.mock.callCount(),0);
});

test('wrong profile prevents requests and cost checks run at most once an hour across restarts',async t=>{
  const cost=t.mock.fn(async()=>observation()), security=t.mock.fn(async()=>observation());
  const collectors={security,cost};
  const other=await fixture(t,{profile:'default',collectors});
  await other.monitor.check();
  assert.match((await other.monitor.request()).sources[0].detail,/프로필/);
  assert.equal(security.mock.callCount()+cost.mock.callCount(),0);
  const {monitor,restart,advance}=await fixture(t,{collectors});
  await monitor.check();
  advance(60*minute-1);
  const m=restart();
  await m.check();
  assert.equal(cost.mock.callCount(),1);
  advance(1);
  await m.check();
  assert.equal(cost.mock.callCount(),2);
  assert.equal(security.mock.callCount(),3);
});

test('five pairing failures inside ten minutes warn once, expire, and can alert again after cooldown',async t=>{
  const {monitor:m,push,advance}=await fixture(t);
  for(let i=0;i<4;i++)m.failedPairing();
  advance(10*minute+1);
  for(let i=0;i<4;i++)m.failedPairing();
  assert.equal((await m.request()).events.length,0);
  m.failedPairing();
  m.failedPairing();
  await tick();
  const {events}=await m.request();
  assert.equal(events.length,1);
  assert.equal(events[0].key,'pair-failures');
  assert.equal(push.notify.mock.callCount(),1);
  const evidence=await m.request({op:'download',id:events[0].id});
  assert.deepEqual(JSON.parse(evidence.content).observations,[{attempts:5}]);
  advance(31*minute);
  for(let i=0;i<5;i++)m.failedPairing();
  await tick();
  assert.equal((await m.request()).events.length,2);
  assert.equal(push.notify.mock.callCount(),2);
});

test('history survives restart, same intervals count once and the spike preserves verifiable evidence',async t=>{
  let sample=point('requests',200);
  const performance=async()=>observation(sample,point('cpu',50,Date.parse(sample.at),'서비스 B'));
  const {monitor,restart,dataDir,read,advance,push}=await fixture(t,{collectors:{performance}});
  for(let i=0;i<6;i++){
    sample=point('requests',200,epoch+i*5*minute);
    await monitor.check();
    await monitor.check();
    advance(5*minute);
  }
  assert.equal(read().history.filter(x=>x.key==='requests').length,6);
  assert.equal(push.notify.mock.callCount(),0);
  sample=point('requests',1000,epoch+30*minute);
  const m=restart();
  await m.check();
  const {events,signals}=await m.request();
  assert.equal(events.length,1);
  assert.equal(signals.length,2);
  const [{id,sha256}]=events;
  assert.deepEqual(await m.request({op:'summary'}),{latest:id,unread:1});
  const bytes=await readFile(eventPath(dataDir,id));
  assert.equal(sha256,createHash('sha256').update(bytes).digest('hex'));
  const file=await m.request({op:'download',id});
  assert.deepEqual(file,{content:bytes.toString(),sha256});
  const report=JSON.parse(file.content);
  assert.equal(report.event.id,id);
  assert.deepEqual(report.observations,[sample]);
  assert.equal(report.baseline,200);
  assert.match(report.note,/별도 확인/);
  await m.request({op:'ack',id});
  const later=restart();
  assert.deepEqual(await later.request({op:'summary'}),{latest:id,unread:0});
  assert.deepEqual(await later.request({op:'download',id}),file);
  for(const op of ['ack','download'])await assert.rejects(later.request({op,id:'../monitor-targets'}));
  await writeFile(eventPath(dataDir,id),file.content+'changed');
  await assert.rejects(later.request({op:'download',id}),/달라/);
  await unlink(eventPath(dataDir,id));
  await assert.rejects(later.request({op:'download',id}),/찾지/);
});

test('one push per scan, cooldown survives restart, severity escalation alerts immediately and stale data stays quiet',async t=>{
  let cpu=85,at=epoch;
  const security=async()=>({sources:[{name:'CloudTrail',ok:true}],findings:[
    {key:'trail:test',target:'IAM',level:'warn',label:'설정 변경',detail:'확인이 필요해요.',at:iso(epoch)}]});
  const performance=async()=>observation(point('cpu',cpu,at));
  const {monitor,restart,advance,push}=await fixture(t,{collectors:{security,performance}});
  await monitor.check();
  assert.equal((await monitor.request()).events.length,2);
  assert.equal(push.notify.mock.callCount(),1);
  const m=restart();
  advance(5*minute);at+=5*minute;
  await m.check();
  assert.equal(push.notify.mock.callCount(),1);
  cpu=95;
  advance(5*minute);at+=5*minute;
  await m.check();
  assert.equal(push.notify.mock.callCount(),2);
  advance(31*minute);
  await m.check();
  assert.equal(push.notify.mock.callCount(),2);
  at+=31*minute;
  await m.check();
  assert.equal(push.notify.mock.callCount(),3);
  assert.equal((await m.request()).events.length,4);
});

test('a collection outage keeps one silent evidence record until recovery resets the streak',async t=>{
  let fail=true;
  const security=async()=>{if(fail)throw new Error('private token');return observation();};
  const {monitor:m,read,push,advance}=await fixture(t,{collectors:{security}});
  await m.check();
  assert.equal((await m.request()).events.length,0);
  advance(5*minute);
  await m.check();
  const state=await m.request();
  assert.equal(state.events.length,1);
  assert.equal(state.events[0].key,'unavailable');
  assert.doesNotMatch(JSON.stringify(state),/private token/);
  const {id}=state.events[0];
  const evidence=await m.request({op:'download',id});
  assert.equal(JSON.parse(evidence.content).event.key,'unavailable');
  assert.doesNotMatch(evidence.content,/private token/);
  assert.deepEqual(await m.request({op:'summary'}),{latest:null,unread:0});
  assert.deepEqual(await m.home({op:'summary'}),{
    enabled:true,covered:false,unread:0,server:false,database:false,critical:false,latest:null,
  });
  assert.equal(push.notify.mock.callCount(),0);
  advance(31*minute);
  await m.check();
  assert.deepEqual((await m.request()).events,state.events);
  fail=false;
  await m.check();
  assert.equal(read().snapshots.security.misses,0);
  fail=true;
  advance(31*minute);
  await m.check();
  assert.equal((await m.request()).events.length,1);
  advance(5*minute);
  await m.check();
  assert.deepEqual((await m.request()).events.map(e=>e.key),['unavailable','unavailable']);
  assert.deepEqual(await m.request({op:'download',id}),evidence);
  assert.equal(push.notify.mock.callCount(),0);
});

test('a coverage gap never re-announces a real incident or hides later alerts',async t=>{
  const security=async()=>{throw new Error('collector offline')};
  let sample=point('health',1);
  const performance=async()=>observation(sample);
  const {monitor:m,advance,restart,push}=await fixture(t,{collectors:{security,performance}});
  await m.check();
  const [{id}]=(await m.request()).events;
  const home=await m.home({op:'summary'});
  assert.equal(home.unread,1);
  assert.ok(home.critical&&home.server&&home.latest);
  assert.equal(push.notify.mock.callCount(),1);
  advance(5*minute);
  await m.check();
  assert.deepEqual((await m.request()).events.map(e=>e.key),['unavailable','health']);
  assert.deepEqual(await m.request({op:'summary'}),{latest:id,unread:1});
  assert.deepEqual(await m.home({op:'summary'}),home);
  assert.equal(push.notify.mock.callCount(),1);
  advance(25*minute);
  assert.deepEqual(await m.home({op:'summary'}),home);
  advance(1);
  const later=restart();
  assert.deepEqual(await later.home({op:'summary'}),{...home,latest:null});
  assert.deepEqual(await later.request({op:'summary'}),{latest:null,unread:1});
  sample=point('cpu',90,epoch+30*minute+1);
  await later.check();
  const [fresh]=(await later.request()).events;
  assert.equal(fresh.key,'cpu');
  assert.deepEqual(await later.request({op:'summary'}),{latest:fresh.id,unread:2});
  const next=await later.home({op:'summary'});
  assert.equal(next.unread,2);
  assert.ok(next.latest&&next.latest!==home.latest);
  assert.equal(push.notify.mock.callCount(),2);
});

test('subscription routes require a secure client and delivery or persistence errors are reported',async t=>{
  const security=async()=>observation(point('cpu',98));
  const {monitor:m,push,writeJSON}=await fixture(t,{collectors:{security}});
  const subscription={endpoint:'https://example.invalid/mock'};
  const client='fake-client';
  for(const op of ['subscribe','unsubscribe'])await assert.rejects(m.request({op}),/암호화/);
  await m.request({op:'subscribe',subscription},client);
  await m.request({op:'unsubscribe',endpoint:subscription.endpoint},client);
  assert.deepEqual(push.subscribe.mock.calls[0].arguments,[subscription,client]);
  assert.deepEqual(push.unsubscribe.mock.calls[0].arguments,[subscription.endpoint,client]);
  writeJSON.mock.mockImplementation(()=>{throw new Error('private path');});
  push.notify.mock.mockImplementation(async()=>{throw new Error('private endpoint');});
  await m.check();
  await tick();
  const status=await m.request();
  assert.ok(status.storageIssue && status.partial);
  assert.doesNotMatch(JSON.stringify(status),/private path|private endpoint/);
});

test('automatic Wi-Fi sees only a stable plain summary, never private targets, evidence or settings',async t=>{
  const performance=async()=>observation(point('storage',0.2,epoch,'private-database'),point('health',1,epoch,'private-server'));
  const {monitor,push,restart}=await fixture(t,{collectors:{performance}});
  await monitor.check();
  const {events}=await monitor.request();
  const summary=await monitor.home({op:'summary'});
  assert.deepEqual(summary,{enabled:true,covered:true,unread:2,server:true,database:true,critical:true,latest:summary.latest});
  assert.match(summary.latest,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(summary),/private|target|sources|sha256|publicKey/);
  for(const event of events)assert.ok(!JSON.stringify(summary).includes(event.id));
  assert.deepEqual(await restart().home({op:'summary'},{secure:true}),{...summary,publicKey:push.publicKey});
  assert.equal(push.notify.mock.callCount(),1);
  for(const op of ['status','check','ack','download','settings',undefined])
    await assert.rejects(monitor.home({op,id:events[0].id,enable:false},{secure:true}));
  assert.deepEqual(await monitor.home({op:'summary'}),summary);
  await monitor.request({op:'ack',id:events[0].id});
  assert.equal((await monitor.home({op:'summary'})).unread,1);
  await monitor.request({op:'ack',id:events[1].id});
  assert.deepEqual(await monitor.home({op:'summary'}),{enabled:true,covered:true,unread:0,server:false,database:false,critical:false,latest:null});
});

test('automatic subscriptions require a trusted transport and discard any private response',async t=>{
  const {monitor,push}=await fixture(t);
  const subscription={endpoint:'private'};
  for(const op of ['subscribe','unsubscribe']){
    const fn=push[op+'Home']=t.mock.fn(()=>({private:'detail'}));
    for(const secure of [false,undefined,'true'])
      await assert.rejects(monitor.home({op,subscription,secure:true},{secure}),/HTTPS/);
    assert.equal(fn.mock.callCount(),0);
    assert.deepEqual(await monitor.home({op,subscription,client:'forged'},{secure:true}),{ok:true});
    assert.deepEqual(fn.mock.calls[0].arguments,[subscription]);
    assert.equal(push[op].mock.callCount(),0);
  }
  assert.equal((await monitor.home({op:'summary'})).covered,false);
});
