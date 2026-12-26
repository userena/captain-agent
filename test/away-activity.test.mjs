import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRegistry,localMachine,tailnet} from '../server/away-devices.mjs';
import {createWorkspace} from '../server/away.mjs';

function setup({ask,phoneReview}={}){
  let time=0;
  const now=()=>time;
  const slots=['windows','phone','macbook','ipad1','ipad2'];
  const address=i=>'100.85.0.'+i;
  const authority='test.private.ts.net',login='example@test.invalid';
  const net=tailnet({Self:{ID:'self',Online:true,UserID:1,DNSName:authority},BackendState:'Running',
    User:{1:{LoginName:login}},Peer:slots.slice(1).map((name,i)=>({ID:'device-'+name,UserID:1,Online:true,TailscaleIPs:[address(i+1)]}))});
  const registry=createRegistry({now});
  const workspace=createWorkspace({registry,now,phoneReview,space:async()=>2**30,
    discover:async()=>({available:{gemini:true,claude:true,codex:true},ask})});
  const local=workspace(),remote=workspace({network:async()=>net,authority});
  const cookies=slots.map((slot,i)=>{
    const id=i?net.identity(address(i)):localMachine;
    return registry.pair(registry.issue(slot,id),id).split(';')[0];
  });
  async function post(i,path='activity',data={},cookie=cookies[i]){
    const host=i?authority:'127.0.0.1:4381';
    const headers={host,cookie,origin:(i?'https://':'http://')+host,'content-type':'application/json','x-captain-agent':'1',
      ...(i?{'x-forwarded-host':host,'x-forwarded-proto':'https','tailscale-user-login':login,'x-forwarded-for':address(i)}:{})};
    const result={};
    const req={headers,method:'POST',url:'/api/'+path,socket:{remoteAddress:'127.0.0.1',localPort:4381},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(data))}};
    const res=Object.assign(new EventEmitter(),{setHeader(){},writeHead(status){result.status=status},end(body){result.body=JSON.parse(body)}});
    await (i?remote:local)(req,res);
    return result;
  }
  return {cookies,registry,post,advance:ms=>time+=ms};
}

test('all five authenticated screens share recent activity and review stage, never contents or credentials',async()=>{
  const gates=[0,1,2].map(()=>({started:Promise.withResolvers(),next:Promise.withResolvers()}));
  let calls=0;
  const {post,cookies,advance,registry}=setup({ask:async()=>{
    const gate=gates[calls++];gate.started.resolve();await gate.next.promise;return 'private answer';
  }});
  for(let i=0;i<5;i++){
    const {body,status}=await post(i,'state');
    assert.equal(status,200);
    assert.equal(body.phoneReview,i===1);
    assert.equal(body.activity.devices.filter(d=>d.registered).length,5);
  }
  assert.equal((await post(3,'activity',{},cookies[4])).status,401);
  const work=post(2,'run',{project:'agent',task:'private instructions',confirm:true});
  for(let n=0;n<3;n++){
    await gates[n].started.promise;
    for(let i=0;i<5;i++){
      const {body}=await post(i);
      assert.deepEqual(body.review,{phase:'running',stage:n+1,total:3});
      assert.equal(body.devices.filter(d=>d.recent).length,5);
      assert.doesNotMatch(JSON.stringify(body),/private|device-|@|100\.85|[a-f0-9]{32}/);
    }
    gates[n].next.resolve();
  }
  assert.equal((await work).body.final,'private answer');
  assert.equal((await post(0)).body.review.phase,'completed');
  advance(45000);
  assert.equal((await post(3)).body.devices.filter(d=>d.recent).length,1);
  registry.revoke('ipad1');
  assert.equal((await post(3)).status,401);
  advance(600000);
  const {body}=await post(1);
  assert.equal(body.review.phase,'idle');
  assert.equal(body.devices.filter(d=>d.registered).length,4);
});

test('only the registered phone can fetch or submit one-line Claude feedback',async()=>{
  const calls=[],id='b'.repeat(32);
  const {post,cookies,registry}=setup({phoneReview:{
    receive:async()=>{calls.push('read');return {id,round:1,prompt:'private task',secret:'ignored'}},
    submit:async(id,text)=>{calls.push([id,text]);return {ok:true,secret:'ignored'}}
  }});
  const fetch=i=>post(i,'phone-review',{op:'receive'});
  const submit={op:'submit',id,text:'검토 의견'};
  for(const i of [0,2,3,4]){
    assert.equal((await fetch(i)).status,403);
    assert.equal((await post(i,'phone-review',submit)).status,403);
  }
  assert.equal((await post(1,'phone-review',submit,cookies[2])).status,401);
  for(const text of ['','a\nb','a'.repeat(241)])
    assert.equal((await post(1,'phone-review',{...submit,text})).status,400);
  assert.deepEqual(calls,[]);
  assert.deepEqual((await fetch(1)).body,{id,round:1,prompt:'private task'});
  assert.deepEqual((await post(1,'phone-review',submit)).body,{ok:true});
  registry.revoke('phone');
  assert.equal((await fetch(1)).status,401);
  assert.deepEqual(calls,['read',[id,'검토 의견']]);
});

test('revocation during delivery withholds the pending phone prompt and cancels the next review stage',async()=>{
  const {post,registry}=setup({phoneReview:{
    receive:async()=>{registry.revoke('phone');return {id:'c'.repeat(32),round:2,prompt:'private task'}}
  },ask:async()=>{registry.revoke('macbook');return 'private note'}});
  const reply=await post(1,'phone-review',{op:'receive'});
  assert.equal(reply.status,401);
  assert.doesNotMatch(JSON.stringify(reply.body),/private task/);
  const result=await post(2,'run',{project:'agent',task:'private request',confirm:true});
  assert.equal(result.status,401);
  assert.deepEqual((await post(3)).body.review,{phase:'stopped'});
});
