import assert from 'node:assert/strict';
import test from 'node:test';
import {createCompanion} from '../server/companion.mjs';
import {handler} from '../server/http.mjs';
import {createCompanionPanel} from '../public/companion.js';

const phoneKey='a'.repeat(64),tabletKey='b'.repeat(64);
function setup(){
  let clock=1000000;
  const server=createCompanion({now:()=>clock});
  const join=(name,caller)=>{
    const result=server.request({op:'join',name},caller);
    const call=(op,body={})=>server.request({op,session:result.session,...body},caller);
    return {...result,call,poll:()=>call('poll')};
  };
  const pc=join('PC','owner'),phone=join('모바일',phoneKey),tablet=join('태블릿',tabletKey);
  const send=(fields={})=>pc.call('send',{action:'dashboard',target:phone.id,requestId:'feed1234'.repeat(4),...fields});
  return {server,pc,phone,tablet,send,join,tick:ms=>clock+=ms};
}

test('only authenticated callers can explicitly join and public device IDs are not sessions',()=>{
  const {server,pc,phone,tablet,join}=setup();
  for(const key of [undefined,'','guest','authenticated','a'.repeat(63),'owner ','owner\n',{}]){
    assert.throws(()=>server.request({op:'join',name:'fake'},key));
  }
  assert.throws(()=>server.request({op:'join',name:'a',caller:'owner'},phoneKey));
  assert.throws(()=>join(' \n ',phoneKey));
  assert.throws(()=>join('태블릿',phoneKey));
  assert.equal(server.request({op:'poll',session:phone.session},tabletKey).joined,false);
  assert.equal(server.request({op:'poll',session:phone.id},phoneKey).joined,false);
  const peers=pc.poll().devices;
  assert.deepEqual(peers,[{id:phone.id,name:phone.name},{id:tablet.id,name:tablet.name}]);
  assert.ok(!JSON.stringify(peers).includes(phoneKey));
  assert.deepEqual(server.request({op:'poll'},'owner').devices,[]);
});

test('target-only delivery, stable retries and acknowledgment without exposing the text to peers',()=>{
  const {pc,phone,tablet,send}=setup();
  const result=send({action:'speak',text:'불 꺼 줘'});
  assert.equal(result.receipt.state,'pending');
  const first=phone.poll().command;
  assert.equal(first.id,result.receipt.id);
  assert.equal(first.action,'speak');
  assert.equal(first.text,'불 꺼 줘');
  assert.equal(first.remainingMs,10000);
  assert.equal(phone.poll().command.id,first.id);
  assert.equal(tablet.poll().command,undefined);
  assert.doesNotMatch(JSON.stringify([result,pc.poll(),tablet.poll()]),/불 꺼 줘/);
  assert.throws(()=>send({requestId:'0'.repeat(32)}));
  tablet.call('ack',{id:first.id,ok:true});
  phone.call('ack',{id:'wrong',ok:true});
  assert.equal(pc.poll().receipt.state,'pending');
  phone.call('ack',{id:first.id,ok:true});
  phone.call('ack',{id:first.id,ok:false});
  assert.equal(pc.poll().receipt.state,'received');
  assert.equal(send().receipt.id,first.id);
  assert.equal(phone.poll().command,undefined);
  const next=send({requestId:'b'.repeat(32),action:'chime'});
  phone.call('ack',{id:next.receipt.id,ok:false});
  assert.equal(pc.poll().receipt.state,'failed');
});

test('expired, paused and inactive screens never receive delayed commands',()=>{
  const {pc,phone,send,tick}=setup();
  send();
  tick(10000);
  assert.equal(phone.poll().command,undefined);
  assert.equal(pc.poll().receipt.state,'expired');
  const sent=send({action:'character',requestId:'f'.repeat(32)});
  phone.call('pause');
  phone.call('ack',{id:sent.receipt.id,ok:true});
  assert.equal(pc.poll().devices.some(item=>item.id===phone.id),false);
  assert.equal(pc.poll().receipt.state,'expired');
  assert.equal(phone.poll().command,undefined);
  tick(12001);
  assert.deepEqual(pc.poll().devices,[]);
  assert.throws(()=>send({requestId:'9'.repeat(32)}));
  tick(15*60000);
  assert.equal(phone.poll().joined,false);
});

test('replacement tabs, leave and full reset all revoke the previous session',()=>{
  const {server,pc,phone,tablet,send,join}=setup();
  send();
  const replacement=join('새 탭',phoneKey);
  assert.equal(phone.poll().joined,false);
  assert.notEqual(phone.id,replacement.id);
  assert.equal(replacement.poll().command,undefined);
  assert.equal(pc.poll().receipt.state,'expired');
  replacement.call('leave');
  assert.equal(replacement.poll().joined,false);
  const active=send({target:tablet.id,requestId:'c'.repeat(32)});
  assert.equal(active.receipt.state,'pending');
  pc.call('leave');
  assert.equal(tablet.poll().command,undefined);
  server.reset();
  assert.equal(tablet.poll().joined,false);
});

test('the command vocabulary cannot execute code or address arbitrary devices',()=>{
  const {send,pc,phone}=setup();
  for(const fields of [{target:'outside'},{target:pc.id},{action:'exec'},{action:'openURL'},{action:'shutdown'},
    {action:'speak'},{action:'speak',text:'x'.repeat(121)},{action:'speak',text:'line\nbreak'},
    {text:'unexpected'},{url:'https://example.invalid'},{requestId:'bad'}]){
    assert.throws(()=>send(fields));
  }
  assert.throws(()=>pc.call('shell'));
  assert.equal(phone.poll().command,undefined);
  for(let i=0;i<20;i++){
    const {receipt}=send({requestId:i.toString(16).padStart(32,'0')});
    phone.call('ack',{id:receipt.id,ok:true});
  }
  assert.throws(()=>send(),/잠시/);
});

function homeFixture(){
  const existing=setup();
  const {server}=existing;
  const network={address:'192.168.24.1',netmask:'255.255.255.0'};
  const state={automatic:true,home:true};
  const handle=handler({network,companion:server,automatic:()=>state.automatic,verifyHome:async()=>state.home,
    access:{verify:cookie=>cookie==='private',client:()=>phoneKey}});
  async function post(data,{peer='192.168.24.10',secure=true,cookie}={}){
    const host=network.address+':4378';
    const reply={};
    await handle({method:'POST',url:'/api/companion',socket:{remoteAddress:peer,encrypted:secure,localPort:4378},
      headers:{host,origin:(secure?'https':'http')+'://'+host,'content-type':'application/json','x-captain-agent':'1',cookie},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(data))}},
      {setHeader(){},writeHead(status){reply.status=status},end(raw){reply.body=JSON.parse(raw)}});
    return reply;
  }
  return {...existing,state,post};
}

test('home participation requires explicit join over verified automatic HTTPS and never changes personal membership',async()=>{
  const {state,post,phone,pc,server}=homeFixture();
  const join={op:'join',name:'모바일'};
  for(const caller of ['owner',phoneKey,'guest','guest:host','guest:invalid']){
    assert.throws(()=>server.home(join,caller));
  }
  assert.throws(()=>server.request(join,'guest:192.168.24.10'));
  assert.equal((await post(join,{secure:false})).status,403);
  assert.equal((await post(join,{peer:'192.168.90.1'})).status,403);
  state.automatic=false;
  assert.equal((await post(join)).status,401);
  state.automatic=true;state.home=false;
  assert.equal((await post(join)).status,403);
  state.home=true;
  assert.equal((await post({...join,caller:'owner'})).status,400);
  assert.equal((await post({op:'poll',session:phone.session})).body.joined,false);
  const guest=await post(join);
  assert.equal(guest.status,200);
  assert.deepEqual(guest.body.devices,[]);
  assert.equal((await post({op:'poll',session:guest.body.session},{cookie:'private'})).body.joined,false);
  const personal=(await post({op:'poll',session:phone.session},{cookie:'private'})).body;
  assert.equal(personal.joined,true);
  assert.equal(personal.devices.some(peer=>peer.id===pc.id),true);
  assert.equal(personal.devices.some(peer=>peer.id===guest.body.id),false);
  assert.throws(()=>pc.call('send',{action:'chime',target:guest.body.id,requestId:'a'.repeat(32)}));
  server.resetHome();
  assert.equal((await post({op:'poll',session:guest.body.session})).body.joined,false);
  assert.equal(phone.poll().joined,true);
});

test('home peers exchange foreground controls only, without disclosing sessions, addresses or raw text',async()=>{
  const {post,pc,tick,server}=homeFixture();
  const other={peer:'192.168.24.11'};
  const a=(await post({op:'join',name:'phone'})).body;
  const b=(await post({op:'join',name:'tablet'},other)).body;
  assert.deepEqual(b.devices,[{id:a.id,name:a.name}]);
  const poll=async()=>(await post({op:'poll',session:b.session},other)).body;
  assert.equal((await post({op:'poll',session:a.session},other)).body.joined,false);
  let counter=0;
  const send=(action,fields={})=>post({op:'send',session:a.session,target:b.id,action,
    requestId:(++counter).toString(16).padStart(32,'0'),...fields});
  for(const action of ['speak','camera','microphone','openURL','exec','shutdown']){
    assert.equal((await send(action,action==='speak'?{text:'open settings'}:{})).status,400);
  }
  assert.equal((await send('chime',{text:'unexpected'})).status,400);
  assert.equal((await send('dashboard',{target:pc.id})).status,400);
  for(const action of ['dashboard','character','chime']){
    const sent=await send(action);
    assert.equal(sent.status,200);
    const received=await poll();
    assert.equal(received.command.action,action);
    assert.equal(received.command.id,sent.body.receipt.id);
    for(const secret of [a.session,b.session,other.peer,'guest:',phoneKey])assert.ok(!JSON.stringify([sent,received]).includes(secret));
    await post({op:'ack',session:b.session,id:received.command.id,ok:true},other);
  }
  await send('character');
  tick(10000);
  assert.equal((await poll()).command,undefined);
  await post({op:'pause',session:b.session},other);
  assert.equal((await poll()).joined,false);
  tick(2001);
  assert.equal((await post({op:'poll',session:a.session})).body.joined,false);
  const again=(await post({op:'join',name:'phone'})).body;
  server.reset();
  assert.equal((await post({op:'poll',session:again.session})).body.joined,false);
});

test('opening the home screen panel does not join it, request media, or act on a synthetic form submission',async t=>{
  const submit={disabled:false};
  const form={isConnected:true,querySelector:()=>submit,elements:{name:{value:'test'}}};
  const pane={isConnected:true,closest:()=>({open:true}),querySelector:()=>form};
  const fake={document:{addEventListener(){},hidden:false,querySelector:()=>pane},
    window:{addEventListener(){}},location:{protocol:'https:'}};
  for(const [key,value] of Object.entries(fake)){
    const prior=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key]});
  }
  const api=t.mock.fn(async()=>{throw new Error('mock')});
  const modal=t.mock.fn();
  const panel=createCompanionPanel({getState:()=>({auto:true,paired:false,owner:false}),api,modal,
    notify(){},svg:()=>'',safe:s=>s,close(){}});
  panel.open();
  assert.equal(api.mock.callCount(),0);
  assert.match(modal.mock.calls[0].arguments[1],/이 화면 참여/);
  assert.doesNotMatch(modal.mock.calls[0].arguments[1],/인증|연결 코드/);
  await form.onsubmit({preventDefault(){},isTrusted:false,submitter:submit});
  assert.equal(api.mock.callCount(),0);
  await form.onsubmit({preventDefault(){},isTrusted:true,submitter:submit});
  assert.deepEqual(api.mock.calls[0].arguments,['companion',{op:'join',name:'test'}]);
});
