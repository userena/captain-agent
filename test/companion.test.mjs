import assert from 'node:assert/strict';
import test from 'node:test';
import {createCompanion} from '../server/companion.mjs';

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
