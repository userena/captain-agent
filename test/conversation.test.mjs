import test from 'node:test';
import assert from 'node:assert/strict';
import {createConversation} from '../public/speech.js';
import {assistant,defaults} from '../server/assistant.mjs';
import {powerGuard,wakeInfo} from '../server/power.mjs';

function conversation(overrides={}){
  const received=[],states=[],failed=[],mics=[];
  class Recognition {
    start(){mics.push(this)}
    abort(){this.onend?.()}
    speak(text,final=true){this.onresult({results:[{0:{transcript:text},isFinal:final}]})}
  }
  const talk=createConversation({onState:s=>states.push(s),onText:t=>received.push(t),onFallback:t=>failed.push(t),
    windowRef:{SpeechRecognition:Recognition,isSecureContext:true,...overrides}});
  return {talk,received,states,failed,mics};
}

test('solo voice executes once per final utterance and listens again only after resume',async()=>{
  const {talk,received,states,mics}=conversation();
  talk.start();
  const mic=mics[0];
  assert.equal(mic.lang,'ko-KR');
  mic.speak('메모장',false);
  assert.deepEqual(received,[]);
  mic.speak('메모장 열어줘');
  mic.speak('컴퓨터 꺼줘');
  assert.equal(mics.length,1);
  assert.deepEqual(received,['메모장 열어줘']);
  talk.resume(0);
  await new Promise(r=>setTimeout(r,25));
  mics[1].speak('캡틴아 그만 들어');
  assert.deepEqual(states,[true,false,true,false]);
  assert.equal(talk.active,false);
  assert.deepEqual(received,['메모장 열어줘']);
});

test('voice permission error or insecure HTTP stops the mic and offers a fallback',()=>{
  const a=conversation({isSecureContext:false});
  a.talk.start();
  assert.equal(a.mics.length,0);assert.ok(a.failed.length);
  const b=conversation();
  b.talk.start();
  b.mics[0].onerror({error:'not-allowed'});
  b.mics[0].speak('메모장 열어줘');
  assert.equal(b.talk.active,false);
  assert.deepEqual(b.received,[]);
  assert.equal(b.failed.length,1);
});

test('repeated touches preserve a partial utterance and cancel delayed retries',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const {talk,mics,received,states}=conversation();
  talk.start();
  mics[0].speak('팡팡',false);
  talk.start();talk.start();
  assert.equal(mics.length,1);
  assert.deepEqual(states,[true]);
  mics[0].speak('팡팡아 안녕');
  assert.deepEqual(received,['팡팡아 안녕']);
  talk.resume();
  talk.start();
  assert.equal(mics.length,2);
  mics[1].speak('오늘 날씨');
  t.mock.timers.tick(4000);
  assert.equal(mics.length,2);
  assert.deepEqual(received,['팡팡아 안녕','오늘 날씨']);
  talk.stop();
});

test('a tap in standby takes the next command directly on the open microphone',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const {talk,mics,received}=conversation();
  talk.start();
  for(let i=0;i<3;i++){
    t.mock.timers.tick(900);
    mics[i].onend();
    t.mock.timers.tick(800);
  }
  assert.ok(talk.standby);
  talk.start();
  assert.ok(talk.listening&&!talk.standby);
  assert.equal(mics.length,4);
  mics[3].speak('내 일정 알려 줘');
  assert.deepEqual(received,['내 일정 알려 줘']);
  talk.stop();
});

test('shutdown is never immediate and tickets expire, cannot be replayed or used early',async()=>{
  let now=0;
  const calls=[];
  const guard=powerGuard(()=>now);
  const mock=()=>assistant({prefs:defaults,guard,pc:{
    list:async()=>[{id:'pc',kind:'pc',name:'내 컴퓨터',actions:['shutdown']}],
    run:(id,action)=>calls.push([id,action]),
  }});
  const send=req=>mock().submit({text:'캡틴아 컴퓨터 꺼줘',...req});
  const act={route:'device',id:'pc',action:'shutdown',confirm:true};
  const first=await send();
  assert.equal(first.type,'confirmShutdown');
  assert.equal((await send(act)).type,'confirmShutdown');
  await assert.rejects(send({...act,ticket:first.ticket}));
  const stale=await send();
  now+=92000;
  await assert.rejects(send({...act,ticket:stale.ticket}));
  const {ticket}=await send();
  now+=15000;
  assert.equal(calls.length,0);
  await send({...act,ticket});
  await assert.rejects(send({...act,ticket}));
  assert.deepEqual(calls,[['pc','shutdown']]);
});

test('spoken requests open reviews and never run file / git operations',async()=>{
  const svc=assistant({prefs:defaults});
  for(const [text,panel] of [
    ['캡틴아 바탕화면 사진 정리해 줘','organize'],['컴 용량 관리해 줘','storage'],
    ['GitHub에 푸쉬해줘','work'],['커밋해 줘','work'],['AWS 연결 확인해 줘','aws'],
  ])assert.deepEqual(await svc.submit({text}),{type:'panel',panel});
});

test('wake instructions use the bound private subnet even for non-/24 networks',()=>{
  const n={mac:'02:00:00:01:02:03',address:'172.23.15.2',netmask:'255.255.254.0'};
  assert.equal(wakeInfo(n).broadcast,'172.23.15.255');
  assert.equal(wakeInfo({...n,address:'8.8.8.8'}),null);
  assert.equal(wakeInfo(null),null);
});

test('after silence, wait for the name instead of executing ambient speech or disarming the mic',t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1});
  const {talk,received,mics}=conversation();
  talk.start();
  for(let i=0;i<3;i++){
    t.mock.timers.tick(1500);
    mics[i].onerror({error:'no-speech'});
    t.mock.timers.tick(800);
  }
  assert.ok(talk.active&&talk.standby);
  mics[3].speak('불 꺼 줘');
  assert.deepEqual(received,[]);
  t.mock.timers.tick(500);
  mics[4].speak('팡 팡 이!');
  assert.deepEqual(received,['팡 팡 이!']);
  assert.equal(talk.standby,false);
  talk.resume(200);t.mock.timers.tick(200);
  mics[5].speak('팡팡아, 그만 들어');
  assert.equal(talk.active,false);
  t.mock.timers.tick(60000);
  assert.equal(mics.length,6);
});

test('unusable speech engine stops retrying after repeated immediate disconnects',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const {talk,mics,failed}=conversation();
  talk.start();
  for(let i=0;i<3;i++){mics[i].onend();t.mock.timers.tick(450)}
  assert.equal(talk.active,false);
  assert.equal(failed.length,1);
});
