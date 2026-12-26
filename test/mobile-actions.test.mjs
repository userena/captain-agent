import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarIntent,deviceCalendar} from '../public/calendar-core.js';
import {sightIntent,liveQuestion,createLiveView} from '../public/sight.js';

function browser(){
  const store=new Map();
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
  return body=>deviceCalendar(body,storage);
}
test('an automatic calendar remains local across refresh without sharing with other browsers',()=>{
  const ipad=browser(),phone=browser();
  const {task}=calendarIntent('내일 오후 4시 회의 일정 추가해 줘');
  assert.equal(task.view,'edit');
  const {items:[item]}=ipad({op:'save',date:task.date,time:task.time,title:'회의',remind:10});
  assert.equal(ipad({op:'list'}).items[0].id,item.id);
  assert.match(ipad({op:'ics',id:item.id}).ics,/SUMMARY:회의/);
  assert.deepEqual(phone({op:'list'}).items,[]);
  assert.throws(()=>phone({op:'remove',id:item.id,version:item.version}));
  assert.deepEqual(ipad({op:'remove',id:item.id,version:item.version}).items,[]);
});
test('Korean and English camera actions distinguish controls, scene questions and conversation',()=>{
  for(const [phrase,action] of [
    ['팡팡아, 지금 뭐가 보여?','see'],['What can you see now?','see'],
    ['카메라 열어 줘','open'],['turn on the camera','open'],
    ['후면 카메라로 바꿔 줘','flip'],['switch camera','flip'],
    ['카메라 꺼 줘','off'],['turn off the camera','off'],
    ['카메라로 보지 마',''],['카메라 추천해 줘',''],['What should we eat?','']
  ])assert.equal(sightIntent(phrase),action,phrase);
});
test('a camera shortcut or natural request can start a rear-camera observation in one turn',()=>{
  for(const phrase of [
    '카메라','카 메 라!','팡팡이 카메라','팡팡아, 아이패드 카메라 켜고 봐 줘',
    '아이패드 카메라 켜고 밖에 무슨 물건이 있는지 살펴봐줄래?',
    '팡팡이야, 지금 후면 카메라 켜서 저게 뭔지 한 번 봐 줄 수 있어?',
    '팡팡아카메라켜고이거봐줘','카메라 켜고 이 글씨 좀 읽어 주세요.',
    '아이패드에 있는 카메라로 내 앞에 뭐가 있는지 알려 줘','카메라 열고 앞에 뭐가 있는지 말해 줘',
    '카메라로 뭐가 보이는지 설명해 줘','카메라로 밖에 좀 봐봐','카메라 좀 켜 봐',
    '지금 내 앞에 뭐가 보여?', '카메라 켜서 저 글자 뭐라고 써 있는지 확인해 줄래요?',
    'Camera!', 'PangPang, turn on the iPad camera and tell me what you see.',
    'Could you use the back camera to read this please?'
  ])assert.equal(sightIntent(phrase),'see',phrase);
  for(const phrase of ['카메라 켜기만 해 줘','아이패드 전면 카메라만 켜 줘','미리보기만','실시간 보기 중지'])
    assert.equal(sightIntent(phrase),'preview',phrase);
  assert.equal(sightIntent('뒤 카메라 열어 줄래?'),'open');
  for(const phrase of ['이제 그만 봐','팡팡아 카메라 좀 꺼줘','카메라 끄자','Stop looking'])
    assert.equal(sightIntent(phrase,true),'off',phrase);
  for(const phrase of ['봐 줘','한번 더 봐 줘','이거 뭐야?', '이건 무슨 색이야?', '글씨 읽어 줘','저쪽도 봐 줘','Look again','What is this?']){
    assert.equal(sightIntent(phrase),'',phrase);
    assert.equal(sightIntent(phrase,true),'see',phrase);
  }
});
test('camera mentions, negations and unrelated requests never capture a frame',()=>{
  for(const phrase of [
    '카메라가 뭐야?', '카메라 켜는 방법 알려 줘', '카메라 알아봐 줘','카메라를 사야 할까?',
    '카메라 켜고 싶지 않아','카메라 켜지 마','카메라 켜고 봐 주지 마','카메라로 보지 말고 알려 줘',
    '카메라 꺼진 거 확인해 줘', '카메라 켜고 봐줘라고 말하면 어떻게 돼?', '아이패드 카메라 가격 알아봐 줘',
    '노트북 카메라 켜고 봐 줘','오늘 날씨 좀 봐 줘', '이거 알아봐 줘','PC 화면 좀 봐 줘',
    '보안 카메라 추천해 줘', '카메라 앱 찾아 줘', 'Do not turn on the camera', 'Explain how to use the camera.'
  ])for(const active of [false,true])assert.equal(sightIntent(phrase,active),'',phrase);
});

test('live camera handles ordinary follow-ups and keeps device commands away from the lens',()=>{
  for(const key of ['카메라 켜고 계속 보면서 대화하자','실시간 보기','같이 보면서 얘기하자','Keep watching'])
    assert.equal(sightIntent(key),'live',key);
  for(const key of ['팡팡아, 아까랑 뭐가 달라졌어?', '어느 쪽이 예뻐?', 'What moved?'])assert.ok(liveQuestion(key),key);
  for(const key of ['컴퓨터 유즈로 계산기 열어','메모장 켜 줘','팡팡아 그 파일 열어 줘','닷에게 말해 줘',
    '서버 확인해 줘','카메라 추천해 줘','보지 마','도커 상태','유튜브 틀어 줘','팡팡이','check my PC'])
    assert.equal(liveQuestion(key),false,key);
});

test('live analysis coalesces changes, prioritizes the user and forgets context at stop',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const calls=[],reports=[];
  let available=true;
  const camera={startLive(){this.live=true},stopLive(){this.live=false},captureLive:async()=>'sequence'};
  const view=createLiveView({camera,ready:()=>available,onStatus:value=>reports.push(value),
    analyse(request,signal){const gate=Promise.withResolvers();calls.push({request,signal,...gate});return gate.promise}});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve))};
  view.start();view.changed();view.changed();
  await tick(3200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].request.frame,'sequence');
  assert.match(calls[0].request.text,/2×2/);
  calls[0].resolve('파란 세모');await tick(0);
  await tick(30000);assert.equal(calls.length,1);
  available=false;view.changed();await tick(1000);
  assert.equal(calls.length,1);
  available=true;await tick(1000);
  assert.equal(calls.length,2);
  view.changed();view.changed();await tick(31000);
  assert.equal(calls.length,2);
  const turn=view.foreground('뭐가 달라졌어?');
  assert.ok(calls[1].signal.aborted);
  assert.match(turn.text,/파란 세모/);
  calls[1].resolve('취소된 장면');await tick(0);
  turn.remember('초록 원');
  const next=view.foreground('다음은?');
  assert.match(next.text,/초록 원/);
  assert.doesNotMatch(next.text,/취소된 장면/);
  view.changed();await tick(14000);assert.equal(calls.length,2);
  await tick(1100);assert.equal(calls.length,3);
  view.close();assert.ok(calls[2].signal.aborted);
  calls[2].resolve('오래된 결과');next.remember('뒤늦은 답변');
  await tick(60000);assert.equal(calls.length,3);
  view.start();
  assert.doesNotMatch(view.foreground('새 대화').text,/세모|초록|오래된|뒤늦은/);
  view.close();
  assert.ok(reports.every(value=>!value));
});
