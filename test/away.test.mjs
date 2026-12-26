import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {createRegistry,localMachine,tailnet} from '../server/away-devices.mjs';
import {createWorkspace} from '../server/away.mjs';

const host='test.example.ts.net';
const login='test@example.invalid';
const phone='100.80.1.1';
function snapshot(){
  const Peer={};
  for(const n of [1,2,3,4]) Peer[n]={ID:'peer'+n,Online:true,UserID:1,TailscaleIPs:['100.80.1.'+n,'fd7a:115c:a1e0::'+n]};
  return {BackendState:'Running',User:{1:{LoginName:login}},Self:{ID:'self',UserID:1,Online:true,DNSName:host+'.'},Peer};
}
const headers={host,origin:'https://'+host,'x-forwarded-host':host,'x-forwarded-for':phone,
  'x-forwarded-proto':'https','tailscale-user-login':login};

test('private identity binds stable peer and owner and rejects missing, shared, offline, untrusted or spoofed peers',()=>{
  for(const edit of [{Online:false},{Expired:true},{UserID:2},{Tags:['not-personal']},{AltSharerUserID:2},{ID:'self'}]){
    const status=snapshot();
    Object.assign(status.Peer[1],edit);
    assert.equal(tailnet(status).identity(phone),null);
  }
  const status=snapshot();
  const net=tailnet(status);
  assert.equal(net.identity(phone),net.identity('fd7a:115c:a1e0::1'));
  assert.notEqual(net.identity(phone),net.identity('100.80.1.2'));
  for(const diff of [{'x-forwarded-for':phone+', 127.0.0.1'},{'tailscale-user-login':'another'},
    {'x-forwarded-host':'wrong'},{'x-forwarded-proto':'http'},{'tailscale-funnel-request':'true'},{host:'wrong'}]) {
    assert.equal(net.authenticate({...headers,...diff}),null);
  }
  assert.throws(()=>tailnet({...status,BackendState:'Stopped'}));
  assert.throws(()=>tailnet({...status,Self:{...status.Self,DNSName:'test.example.invalid'}}));
});

test('five distinct devices, persisted digest only, expiry, throttled single-use challenges, individual revocation',()=>{
  let saved=[],time=0;
  const save=v=>{saved=structuredClone(v);};
  const registry=createRegistry({now:()=>time,save});
  const net=tailnet(snapshot());
  const id=net.identity(phone);
  const pin=registry.issue('phone',id);
  for(let i=0;i<5;i++) assert.equal(registry.pair('incorrect',id),null);
  assert.equal(registry.pair(pin,id),null);
  const timeout=registry.issue('phone',id);
  time+=300000;
  assert.equal(registry.pair(timeout,id),null);
  assert.throws(()=>registry.issue('macbook',localMachine));
  const cookies={};
  const slots=['windows','phone','ipad1','ipad2','macbook'];
  for (const [i,slot] of slots.entries()){
    const peer=i?net.identity('100.80.1.'+i):localMachine;
    const code=registry.issue(slot,peer);
    assert.equal(registry.pair(code,i?localMachine:id),null);
    const cookie=registry.pair(code,peer);
    assert.ok(cookie.includes('HttpOnly; SameSite=Strict'));
    assert.equal(cookie.includes('Secure'),i!==0);
    cookies[slot]=cookie.split(';')[0];
    assert.equal(registry.pair(code,peer),null);
    assert.ok(!JSON.stringify(saved).includes(cookies[slot].split('=')[1]));
    assert.throws(()=>registry.issue(slot,peer));
  }
  const restarted=createRegistry({now:()=>time,save,saved});
  assert.deepEqual(restarted.active(),slots);
  assert.equal(restarted.client(id,cookies.phone),'phone');
  assert.equal(restarted.client(id,cookies.ipad1),null);
  restarted.revoke('phone');
  assert.equal(restarted.client(id,cookies.phone),null);
  assert.equal(restarted.client(localMachine,cookies.windows),'windows');
  time+=30*86400000;
  assert.deepEqual(restarted.active(),[]);
});

async function fixture(t,{local=false,ask,missing}={}){
  const status=snapshot();
  const registry=createRegistry();
  const calls=[];
  const available={codex:true,gemini:true,claude:true};
  if(missing) available[missing]=false;
  const workspace=createWorkspace({registry,space:async()=>2**30,discover:async()=>({available,
    ask:async (provider,text)=>{calls.push(provider);return ask?ask(provider,text,registry):'시험 결과';}})});
  const server=createServer(workspace(local?{}:{network:async()=>tailnet(status),authority:host}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const port=server.address().port;
  const base=local?{origin:'http://127.0.0.1:'+port}:headers;
  async function send(path,data={},extra={},method='POST'){
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method,agent:false,headers:{
        'content-type':'application/json','x-captain-agent':'1',...base,...extra}},res=>{
        let body='';
        res.setEncoding('utf8');
        res.on('data',str=>{body+=str;});
        res.on('end',()=>resolve({status:res.statusCode,body,headers:res.headers}));
      });
      req.on('error',reject);
      req.end(method==='POST'?JSON.stringify(data):undefined);
    });
  }
  const code=registry.issue(local?'windows':'phone',local?localMachine:tailnet(status).identity(phone));
  async function pair(){
    const paired=await send('/api/pair',{code});
    assert.equal(paired.status,200);
    return {cookie:paired.headers['set-cookie'][0].split(';')[0]};
  }
  return {status,send,calls,pair};
}
const run={project:'dusklet',task:'색상 제안',confirm:true};

test('real loopback requests require both a valid network device and matching cookie, never expose owner API',async t=>{
  const {status,send,pair,calls}=await fixture(t);
  for (const page of ['/','/away.css','/away.js']) {
    const response=await send(page,{}, {},'GET');
    assert.equal(response.status,200);
    assert.ok(response.body.length>100);
    assert.equal(response.headers['cache-control'],'no-store');
  }
  assert.equal((await send('/api/state')).status,401);
  const auth=await pair();
  assert.equal((await send('/api/state',{},auth)).status,200);
  for(const path of ['/api/command','/api/storage','/api/operations','/api/agents','/api/revoke','/api/issue'])
    assert.equal((await send(path,{},auth)).status,404);
  assert.equal((await send('/api/run',run,{...auth,origin:'https://example.invalid'})).status,403);
  assert.equal((await send('/api/run',run,{...auth,'x-forwarded-for':'100.80.1.2'})).status,401);
  assert.equal((await send('/api/run',{...run,confirm:false},auth)).status,400);
  assert.equal((await send('/api/run',{...run,cli:'other'},auth)).status,400);
  assert.equal((await send('/api/run',{...run,task:'password=test'},auth)).status,400);
  assert.deepEqual(calls,[]);
  const done=await send('/api/run',run,auth);
  assert.equal(done.status,200);
  assert.deepEqual(JSON.parse(done.body),{state:'completed',final:'시험 결과'});
  assert.deepEqual(calls,['gemini','codex']);
  assert.equal((await send('/api/run',{...run,project:'dusklet-codex'},auth)).status,200);
  assert.deepEqual(calls,['gemini','codex','codex']);
  status.Peer[1].Online=false;
  assert.equal((await send('/api/state',{},auth)).status,403);
  status.Peer[1].Online=true;
  status.Peer[1].ID='different-device';
  assert.equal((await send('/api/state',{},auth)).status,401);
  status.Peer[1].ID='peer1';
  assert.equal((await send('/api/logout',{},auth)).status,200);
  assert.equal((await send('/api/state',{},auth)).status,401);
});

test('registration revoked in flight stops subsequent providers and withholds the reply',async t=>{
  const {send,pair,calls}=await fixture(t,{ask:(_p,_t,registry)=>{registry.revoke('phone');return 'first';}});
  const response=await send('/api/run',run,await pair());
  assert.equal(response.status,401);
  assert.ok(!response.body.includes('first'));
  assert.deepEqual(calls,['gemini']);
});

test('Windows local listener rejects proxy headers, missing CLI stops before any external call',async t=>{
  const {send,pair,calls}=await fixture(t,{local:true,missing:'gemini'});
  const auth=await pair();
  assert.equal((await send('/api/state',{},auth)).status,200);
  assert.equal((await send('/api/state',{},{...auth,'x-forwarded-for':phone})).status,403);
  assert.equal((await send('/api/run',run,auth)).status,409);
  assert.deepEqual(calls,[]);
});
