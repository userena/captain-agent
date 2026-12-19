import test from 'node:test';
import assert from 'node:assert/strict';
import {assistant, defaults} from '../server/assistant.mjs';
import {calendarIntent} from '../server/calendar.mjs';
import {englishCommand, englishReply} from '../server/english.mjs';
import {parseKorean, stripWakeWord} from '../server/korean.mjs';
import {labIntent} from '../server/lab-intent.mjs';
import {studioIntent} from '../server/studio.mjs';
import {teamIntent} from '../server/team.mjs';
import {parseYoutube} from '../server/youtube.mjs';

const pc={id:'pc',kind:'pc',name:'내 컴퓨터',actions:['status','shutdown','calculator','notepad']};
const devices=[{id:'lamp',kind:'light',name:'거실 조명'},{id:'plug',kind:'switch',name:'Desk plug'}];
const aliases=['팡팡이','팡팡아','팡팡','팡팡이야','팡 팡 이','팡 팡 아','PangPang','PANG PANG',
  'Hey PangPang','캡틴아','캡 틴 아','캡틴','Captain Agent','Hey Captain'];

function local() {
  const calls=[];
  const run=async(id,action)=>{calls.push([id,action]);return action};
  const service=assistant({prefs:defaults,queue:assert.fail,pc:{list:async()=>[pc],run},devices:{catalog:()=>devices,run}});
  return {say:text=>service.submit({text}),calls};
}

test('a wake word alone immediately answers and nods without requesting device status or contacting an agent',async()=>{
  const service=assistant({prefs:defaults,pc:{list:assert.fail},devices:{catalog:assert.fail},queue:assert.fail});
  for(const name of aliases)for(const ending of ['',',','!','？','~','…','。']){
    const text=' '+name+ending+' ';
    const answer=await service.submit({text});
    assert.equal(answer.type,'answer',text);
    assert.equal(answer.motion,'nod',text);
    assert.match(answer.reply,/[가-힣]/.test(name)?/팡팡이/:/PangPang/,text);
    assert.ok(answer.reply.length<40);
    assert.deepEqual(answer,{type:'answer',...parseKorean(text)},text);
  }
});

test('normal conversation and questions about the character work with either name',async()=>{
  const {say,calls}=local();
  for(const text of ['팡팡아, 너 이름이 뭐야?', '네 이름은 뭐야, 팡팡이?', '캡틴아 너 누구야?']){
    assert.match((await say(text)).reply,/팡팡이/,text);
  }
  assert.match(englishReply("Hey PangPang, what's your name?").reply,/PangPang/);
  assert.match((await say('Captain, who are you?')).reply,/PangPang/);
  for(const text of ['안녕, 팡팡아!', '팡팡이야, 뭐해?', 'Hello, PangPang!', 'PangPang, hello!']){
    assert.equal((await say(text)).motion,'wave',text);
  }
  assert.deepEqual(calls,[]);
});

test('whole names lead to Korean or English actions in the same confirmation flow',async()=>{
  const {say,calls}=local();
  for(const name of aliases){
    assert.equal((await say(name+'，PC 상태 알려 줘!')).reply,'status',name);
    assert.equal(englishCommand(name+', please open Notepad.'),'메모장 열어 줘',name);
  }
  assert.deepEqual(calls.splice(0),aliases.map(()=>['pc','status']));
  for(const text of ['팡팡아, 계산기 열어 줘', 'PangPang, please open Notepad.', '팡 팡 이: 거실 불 켜 줘',
    'Hey PangPang, turn off the desk plug'])assert.equal((await say(text)).type,'action',text);
  assert.deepEqual(calls.splice(0),[['pc','calculator'],['pc','notepad'],['lamp','on'],['plug','off']]);
  for(const text of ['팡팡아, 내 컴퓨터 꺼 줘', 'PangPang, shut down my PC', 'PangPang, turn off my computer']){
    const result=await say(text);
    assert.equal(result.type,'confirmShutdown',text);
    assert.equal(result.seconds,15);
  }
  assert.deepEqual(calls,[]);
});

test('embedded syllables, similar words, negations, trailing vocatives and quotes do not trigger shutdown or device control',async()=>{
  const {say,calls}=local();
  for(const text of ['팡팡이름','팡팡아님', '팡팡이한테', '팡팡컴퓨터 종료','팡팡이컴퓨터 꺼 줘','PangPangPlus',
    'PangPangshut down my PC','Captainship','캡틴아닌 계산기','“팡팡아, 컴퓨터 종료”']){
    assert.equal(stripWakeWord(text),text);
    assert.ok(!['action','confirmShutdown'].includes((await say(text)).type),text);
  }
  for(const text of ['팡팡아, 컴퓨터 끄지 마', '팡팡아, 꺼 줘', 'PangPang, do not turn off my computer',
    'PangPang, shut down my PC?', '팡팡이 PC 종료?', '팡팡이한테 컴퓨터 종료', '팡팡이, PC 꺼줘라고 써 줘',
    '컴퓨터 종료, 팡팡아', '팡팡아, 거실 불 끄고 컴퓨터 꺼 줘', '팡팡이, “컴퓨터 종료”', '팡팡아, 거실 불 켜지 마']){
    assert.ok(!['action','confirmShutdown'].includes((await say(text)).type),text);
  }
  assert.deepEqual(calls,[]);
});

test('routing retains the payload and keeps explicit handoffs ahead of local tools',async()=>{
  const {say,calls}=local();
  for(const [text,target,body] of [
    ['팡팡아, 닷에게 오늘 일정 알려 줘','dot','오늘 일정 알려 줘'],
    ['팡 팡 이, Codex: 팡팡아, 컴퓨터 종료','codex','팡팡아, 컴퓨터 종료'],
    ['PangPang, computer use Show my Calendar!','computer','Show my Calendar!'],
    ['팡팡이야, 컴퓨터 유즈로 유튜브 열어 줘','computer','유튜브 열어 줘']
  ])assert.deepEqual(await say(text),{type:'delegate',target,text:body},text);
  assert.equal((await say('팡팡아, 유튜브')).panel,'youtube');
  assert.equal((await say('PangPang, pause YouTube')).target,'codex');
  assert.equal((await say('팡팡아, 에이전트들에게 오늘 일정 확인')).panel,'team');
  assert.equal((await say('팡팡이, 내일 오후 세 시 회의 일정 추가해줘')).task.title,'회의');
  assert.equal((await say('Hey PangPang, show my calendar')).panel,'calendar');
  assert.equal((await say('팡팡아, 서버 상태 알려줘')).panel,'monitor');
  assert.deepEqual(calls,[]);
});

test('direct media, team, calendar and studio parsers support the same aliases',()=>{
  for(const name of aliases){
    assert.equal(parseYoutube(name+', 유튜브 켜 줘').action,'home',name);
    assert.equal(teamIntent(name+', 에이전트한테 파일 확인').task,'파일 확인',name);
    assert.equal(calendarIntent(name+', 내일 오후 세 시 회의 일정 추가해줘').task.title,'회의',name);
    assert.equal(studioIntent(name+', 서버 상태 알려 줘').panel,'monitor',name);
    assert.deepEqual(labIntent(name+', 우분투에서 테스트 돌려 줘'),{op:'start',provider:'pang',distro:'Ubuntu'},name);
  }
  assert.deepEqual(labIntent('팡팡이로 리눅스 테스트 결과 알려 줘'),{op:'status',provider:'pang'});
  assert.deepEqual(labIntent('Ask PangPang to run npm tests on Ubuntu.'),{op:'start',provider:'pang',distro:'Ubuntu',suite:'npm'});
  assert.deepEqual(studioIntent('팡팡이랑 제미나이랑 클로드랑 여행에 대해 토론하자'),{panel:'debate',task:{topic:'여행'}});
});
