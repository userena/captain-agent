import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntime } from '../server/runtime.mjs';
import { youtubeTask } from '../server/youtube.mjs';

const home={name:'Wi-Fi',address:'192.168.9.8',netmask:'255.255.255.0',mac:'02:00:00:00:00:01'};
const tablet='192.168.9.9',phone='192.168.9.10';
const thread='11111111-2222-3333-4444-555555555555';
const dotUrl='https://chatgpt.com/dots/'+thread+'~'+'b'.repeat(32);
const conversation='c'.repeat(32);

// Exercise the real automatic home handler. No sockets, CLI, UI, camera or
// user profile are opened. The two transports share the same server handler.
async function fixture(t,controlStatus){
  const directory=mkdtempSync(join(realpathSync.native(tmpdir()),'captain-home-chat-'));
  writeFileSync(join(directory,'preferences.json'),JSON.stringify({thread,dotUrl}));
  const env={profile:'a'.repeat(64),allowed:false,questions:[],reviews:[],jobs:[],reads:[]};
  let handle;
  const runtime=createRuntime({
    directory,cli:'fixture-cli',current:()=>home,identify:async()=>env.profile,controlStatus,
    voiceProvider:{ready:true,start:async call=>{env.dialed=call;return 'test-call'},status:async()=>({state:'ended',summary:'테스트 업체 답변'})},
    allowCalls:true,
    bind:async options=>{handle=options.handle;return {close(){}}},fetchImpl:assert.fail,
    chat:async (text,options)=>{
      env.questions.push({text,...options});
      return options.frame?'사진 질문에 대한 답변':'바로 대답해요.';
    },
    review:async request=>{env.reviews.push(request);return env.allowed},
    dispatch:async (cli,id,prompt)=>{env.jobs.push({cli,id,prompt});return 'internal metadata'},
    readTaskReply:async id=>{env.reads.push(id);return '노트북에서 확인했어요.'},
  });
  t.after(()=>{
    runtime.close();
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
  });
  await runtime.openWifi({auto:true});
  async function post(path,data,{peer=tablet,secure=true,asHost,origin}={}){
    const localPort=secure?4378:4377,host=asHost??home.address+':'+localPort;
    const req={
      method:'POST',url:'/api/'+path,socket:{localPort,remoteAddress:peer,encrypted:secure},
      headers:{host,origin:origin??(secure?'https://':'http://')+host,'content-type':'application/json','x-captain-agent':'1'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(data))},
    };
    const result={};
    const res=Object.assign(new EventEmitter(),{
      setHeader(name){assert.notEqual(name.toLowerCase(),'set-cookie')},
      writeHead(status){result.status=status},
      end(content){result.body=JSON.parse(content)},
    });
    await handle(req,res);
    return result;
  }
  return {env,post,runtime};
}

test('only the active HTTPS home name and its own origin can use the mobile API',async t=>{
  const {runtime,post}=await fixture(t);
  const asHost='captain-123456789abc.local:4378';
  const read=options=>post('state',{},{asHost,...options});
  assert.equal((await read()).status,403);
  runtime.mobileVoice.authority=()=>asHost;
  const state=await read();
  assert.equal(state.status,200);
  assert.equal(state.body.auto,true);
  assert.equal(state.body.owner,false);
  assert.equal((await read({origin:'https://'+home.address+':4378'})).status,403);
  assert.equal((await read({secure:false})).status,403);
  assert.equal((await read({peer:'192.168.10.9'})).status,403);
  assert.equal((await read({asHost:'captain-ffffffffffff.local:4378'})).status,403);
});

test('a guest can ask the character about real capability without opening a review or granting any work',async t=>{
  let status={configured:true,computerUse:'enabled'};
  const {post,env}=await fixture(t,async()=>status);
  for(const [text,pattern] of [
    ['팡팡아 너 컴퓨터 유즈 쓸 수 있어?',/컴퓨터 유즈가 켜져/],
    ['컴퓨터 유즈 할 수 있어?',/컴퓨터 유즈가 켜져/],
    ['내 컴퓨터 제어 가능해?',/컴퓨터 유즈가 켜져/],
    ['내 노트북 화면 보여?',/지금 화면을 보고 있지는/],
    ['컴퓨터유즈 사용해줘',/말씀해/],
    ['왜 컴퓨터 유즈 못 쓴다고 하는 거야?',/컴퓨터 유즈가 켜져/],
    ['Can you use Computer Use?',/Computer Use is enabled/],
    ['Can you control my laptop?',/Computer Use is enabled/],
  ]){
    const {body}=await post('command',{conversation,text});
    assert.equal(body.type,'answer',text);
    assert.match(body.reply,pattern,text);
    assert.equal(body.receipt,undefined);
  }
  for(const [newStatus,expected] of [
    [{configured:false,computerUse:'unknown'},/연결해/],
    [{configured:true,computerUse:'disabled'},/꺼져/],
    [{configured:true,computerUse:'unknown'},/확인하지 못했/],
  ]){
    status=newStatus;
    const {body}=await post('command',{route:'handoff',target:'computer',text:'컴퓨터 유즈 지금 돼?'});
    assert.match(body.reply,expected);
  }
  assert.deepEqual([env.questions,env.reviews,env.jobs],[[],[],[]]);
});

test('implicit UI actions from the character keep exact text and the same guest review boundary',async t=>{
  const {post,env}=await fixture(t,async()=>({configured:true,computerUse:'enabled'}));
  const tasks=[
    '내 노트북에서 계산기 열어서 9 곱하기 6 눌러 줘',
    '내 PC에서 계산기 열어서 7 더하기 8 해줘',
    '내 컴퓨터 화면 좀 봐줘',
    '내 노트북에서 컴퓨터 유즈로 계산기 열어 줘',
    '크롬 열고 구글에서 날씨 검색해 줘',
    '컴퓨터에서 메모장을 열고 안녕하세요라고 입력해줘',
    'Open a new Windows Calculator. Press 9 times 6 then equals. Tell me the result.',
  ];
  for(const text of tasks){
    const before=env.jobs.length;
    env.allowed=false;
    assert.equal((await post('command',{text,conversation})).status,400,text);
    assert.equal(env.jobs.length,before);
    env.allowed=true;
    const result=await post('command',{text,conversation});
    assert.equal(result.body.type,'queued',text);
    assert.equal(env.jobs.length,before+1);
    assert.equal(env.reviews.at(-1).target,'computer');
    assert.equal(env.reviews.at(-1).text,text);
    assert.ok(env.jobs.at(-1).prompt.includes(JSON.stringify({message:text})));
  }
  assert.equal(env.questions.length,0);
  const joined=await post('command',{text:'팡팡아 컴퓨터유즈로계산기열어줘',conversation});
  assert.equal(joined.body.type,'queued');
  assert.equal(env.reviews.at(-1).text,'계산기열어줘');
});

test('plain speech sends a single inspection to the laptop without starting a Dot conversation',async t=>{
  const {post,env}=await fixture(t);
  const voice=text=>post('command',{conversation,text:'팡팡아, '+text,voiceDot:true,teamInbox:true});
  const tasks=[
    '지금 화면 좀 살펴봐 줘', '노트북 화면 살펴보고 알아서 해 줘',
    '화면 보고 뭐가 문제인지 판단해 줘', '코덱스가 직접 화면 보고 알아서 해 줘',
    '지금 크롬 화면에 뭐가 떠 있어?', '내 컴퓨터 화면 점검해 줘',
    '현재 창 보고 어디가 잘못됐는지 알려 줘',
  ];
  assert.equal((await voice(tasks[1])).status,400);
  assert.equal(env.jobs.length,0);
  env.allowed=true;
  for(const text of tasks){
    const n=env.jobs.length;
    const result=await voice(text);
    assert.equal(result.body.type,'queued',text);
    assert.equal(env.jobs.length,n+1);
    assert.equal(env.reviews.at(-1).target,'computer',text);
    assert.equal(env.reviews.at(-1).text,text);
    const {prompt}=env.jobs.at(-1);
    assert.match(prompt,/^\[Computer Use\]/);
    assert.match(prompt,/읽기 전용/);
    assert.ok(prompt.includes(JSON.stringify({message:text})));
    assert.ok(!prompt.includes(dotUrl));
  }
  assert.deepEqual(env.questions,[]);
});

test('specific desktop actions stay direct, and opting out never sends the speech elsewhere',async t=>{
  const {post,env}=await fixture(t);
  env.allowed=true;
  const voice=text=>post('command',{text:'팡팡아 '+text,conversation,voiceDot:true});
  for(const text of ['현재 창 닫아 줘','화면 맨 아래로 스크롤 내려줘','내 컴퓨터에서 돋보기를 켜줘','메모장 열어서 테스트라고 적어 줘']){
    assert.equal((await voice(text)).body.type,'queued',text);
    assert.equal(env.reviews.at(-1).target,'computer',text);
    assert.equal(env.reviews.at(-1).text,text);
    assert.doesNotMatch(env.jobs.at(-1).prompt,/읽기 전용/);
  }
  for(const text of ['컴퓨터 유즈 대신 그냥 얘기하자','컴퓨터 유즈 말고 그냥 대화하자','화면 살펴보지 마','현재 창 닫지 마']){
    assert.equal((await voice(text)).body.type,'answer',text);
  }
  assert.equal(env.jobs.length,4);
  assert.equal(env.reviews.length,4);
  assert.equal(env.questions.length,0);
  await voice('닷에게 지금 화면 점검해 줘');
  assert.equal(env.reviews.at(-1).target,'dot');
});

test('negative commands, usage questions and quoted examples never control the screen',async t=>{
  const {post,env}=await fixture(t);
  env.allowed=true;
  for(const text of ['컴퓨터 유즈로 계산기 열지 마','컴퓨터 유즈 쓰지 마','컴퓨터 유즈 사용법 알려줘',
    '“컴퓨터 유즈로 계산기 열어 줘”라고 말하면 뭐가 돼?', '계산기 역사 알려줘',
    'Do not open Chrome','How do I use Computer Use?']){
    assert.equal((await post('command',{text,conversation})).body.type,'answer',text);
  }
  assert.deepEqual([env.jobs,env.reviews],[[],[]]);
});

test('home speech needs HTTPS and never submits a Computer Use task on its own',async t=>{
  const {env,post}=await fixture(t);
  const status={op:'status'};
  const audio={op:'transcribe',lang:'ko-KR',audio:Buffer.alloc(640000).toString('base64')};
  for(const payload of [status,audio]){
    assert.equal((await post('screen-speech',payload,{secure:false})).status,403);
    assert.equal((await post('screen-speech',payload,{peer:'192.168.10.9'})).status,403);
  }
  assert.deepEqual(await post('screen-speech',status),{status:200,body:{ready:false}});
  assert.deepEqual(await post('screen-speech',audio),{status:200,body:{text:''}});
  assert.deepEqual([env.reviews,env.jobs,env.questions],[[],[],[]]);
});

test('automatic home HTTP and HTTPS conversations answer without a code or assistant picker',async t=>{
  const {env,post,runtime}=await fixture(t);
  for(const secure of [false,true]){
    const {status,body}=await post('state',{},{secure});
    assert.equal(status,200);
    assert.equal(body.auto,true);
    assert.equal(body.paired,false);
    assert.equal(body.owner,false);
    assert.ok(!JSON.stringify(body).includes(thread));
    const text=secure?'팡팡아, 가을 산책에 어떤 옷이 좋을까?':'What makes a rainbow colorful?';
    const answer=await post('command',{text,caller:'owner',conversation,guest:false},{secure});
    assert.equal(answer.status,200);
    assert.equal(answer.body.type,'answer');
    assert.equal(answer.body.reply,'바로 대답해요.');
    const question=env.questions.at(-1);
    assert.equal(question.caller,'guest:'+tablet);
    assert.equal(question.conversation,conversation);
    assert.equal(question.text,secure?'가을 산책에 어떤 옷이 좋을까?':text);
    assert.equal(await question.authorized(),true);
    assert.equal(question.frame,undefined);
  }
  assert.equal(env.questions.length,2);
  assert.equal(runtime.access.count(),0);
  assert.deepEqual(env.reviews,[]);
  assert.deepEqual(env.jobs,[]);
  await runtime.openWifi({auto:false});
  assert.equal(await env.questions[0].authorized(),false);
  assert.equal((await post('command',{text:'계속해 줘'})).status,401);
  assert.equal(env.questions.length,2);
});

test('home callers review one exact business call, deployment or DB request without acquiring private access',async t=>{
  const {env,post}=await fixture(t);
  const request={route:'handoff',target:'call',text:'업체 테스트 지점 · 목적 영업시간 문의'};
  assert.equal((await post('command',request)).status,400);
  assert.equal(env.jobs.length,0);
  env.allowed=true;
  for(const text of ['','업체 요청\n추가 지시','임의 번호','업체 '+ '1'.repeat(281)]){
    assert.equal((await post('command',{...request,text})).status,400);
  }
  assert.equal(env.jobs.length,0);
  const dial={op:'start',call:{place:'테스트 업체',number:'0223456789',purpose:'hours'}};
  assert.equal((await post('calls',dial,{secure:false})).status,403);
  assert.equal((await post('command',request)).status,400);
  env.allowed=false;
  assert.equal((await post('calls',dial)).status,400);
  assert.equal(env.dialed,undefined);
  env.allowed=true;
  const {id}= (await post('calls',dial)).body;
  assert.ok(id);
  assert.equal(env.dialed.number,'+82223456789');
  assert.equal((await post('calls',{op:'result',id},{peer:phone})).status,400);
  assert.equal((await post('calls',{op:'result',id})).body.state,'ended');
  for(const [body,expected] of [[{text:'프로젝트 테스트하고 배포해 줘'},/배포/],[{text:'DB 백업해 줘'},/스냅샷/]]){
    const result=await post('command',body);
    assert.equal(result.body.type,'queued',JSON.stringify(result.body));
    assert.match(env.jobs.at(-1).prompt,expected);
    assert.ok(env.reviews.at(-1).text.length<=320);
  }
  assert.equal(env.jobs.length,2);
  assert.equal((await post('computers',{op:'add',name:'테스트 PC'})).status,403);
  assert.equal((await post('home-poll',{id:'unregistered'})).status,403);
});

test('questions explicitly for GPT never become device or agent commands',async t=>{
  const {env,post}=await fixture(t);
  for(const text of ['팡팡아, 지피티에게 컴퓨터 종료','GPT, computer use open the browser']){
    const {body}=await post('command',{text,conversation});
    assert.equal(body.type,'answer');
  }
  assert.deepEqual(env.questions.map(q=>q.text),['컴퓨터 종료','computer use open the browser']);
  assert.deepEqual(env.reviews,[]);
  assert.deepEqual(env.jobs,[]);
});

test('unpaired Dot and computer use require approval for the precise text before dispatch',async t=>{
  const {env,post}=await fixture(t);
  for(const [target,prefix,text] of [
    ['dot','팡팡아, 닷에게 ','오늘 일정을 정리해 줘'],
    ['dispatch','팡팡아, 닷아, 코덱스에게 ','테스트를 맡겨 줘'],
    ['dispatch','Dot, ask Codex to ','check the tests'],
    ['computer','컴퓨터 유즈로 ','현재 탭의 제목을 알려 줘'],
  ]){
    const request={text:prefix+text,caller:'owner',guest:false,authorized:true,dotUrl:'https://example.invalid'};
    const before=env.jobs.length;
    env.allowed=false;
    const denied=await post('command',request);
    assert.equal(denied.status,400);
    assert.match(denied.body.error,/승인/);
    assert.equal(env.jobs.length,before);
    env.allowed=true;
    const {body,status}=await post('command',request);
    assert.equal(status,200);
    assert.equal(body.type,'queued');
    assert.match(body.receipt,/^[a-f0-9]{32}$/);
    assert.ok(!JSON.stringify(body).includes(thread));
    assert.equal(env.jobs.length,before+1);
    for(const check of env.reviews.slice(-2)){
      assert.equal(check.target,target);
      assert.equal(check.text,text);
      assert.equal(check.caller,'guest:'+tablet);
      assert.ok(check.signal instanceof AbortSignal);
    }
    const {cli,id,prompt}=env.jobs.at(-1);
    assert.equal(cli,'fixture-cli');
    assert.equal(id,thread);
    assert.ok(prompt.includes(text)&&prompt.includes(body.receipt+'.txt'));
    assert.ok(target==='dot'?prompt.includes(dotUrl):prompt.includes('Computer Use'));
    if(target==='dispatch'){
      assert.ok(prompt.includes(dotUrl)&&prompt.includes('접수 답변'));
      assert.match(body.reply,/기다리고/);
    }
    assert.ok(!prompt.includes('example.invalid'));
  }
  assert.equal(env.reviews.length,8);
  assert.deepEqual(env.questions,[]);
});

test('Korean and English spoken screen requests go once to Computer Use after exact review, with no Dot echo',async t=>{
  const {env,post}=await fixture(t);
  for(const [text,task] of [
    ['팡팡아 컴퓨터 유즈로 메모장 열어 줘','메모장 열어 줘'],
    ['닷아, 컴퓨터 유즈로 화면 확인해 줘','화면 확인해 줘'],
    ['닷아, 코덱스로 컴퓨터 유즈 써서 계산기 열어 줘','계산기 열어 줘'],
    ['팡팡아, 코덱스 시켜서 메모장 열어 줘','메모장 열어 줘'],
    ['Dot, use computer use to open Notepad','open Notepad'],
    ['Codex, use computer use to open Notepad','open Notepad'],
    ['코덱스야 컴퓨터 유즈로 현재 탭 제목을 알려 줘','현재 탭 제목을 알려 줘'],
    ['팡팡이, 도트야 커덱스에게 컴퓨터유즈를 사용해서 “Dot” 창을 확인해 줘','“Dot” 창을 확인해 줘'],
  ]){
    const before=env.jobs.length,reviews=env.reviews.length;
    env.allowed=false;
    const rejected=await post('command',{text});
    assert.equal(rejected.status,400,text);
    assert.equal(env.jobs.length,before);
    env.allowed=true;
    const result=await post('command',{text});
    assert.equal(result.body.type,'queued',text);
    assert.equal(env.jobs.length,before+1);
    assert.deepEqual(env.reviews.slice(reviews).map(({target,text})=>[target,text]),
      [['computer',task],['computer',task]]);
    const {prompt}=env.jobs.at(-1);
    assert.match(prompt,/^\[Computer Use\]/);
    assert.ok(prompt.includes(JSON.stringify({message:task})));
    assert.ok(!prompt.includes(dotUrl));
  }
  assert.deepEqual(env.questions,[]);
});

test('mentions, quoted examples and explicit recipients do not become spoken Computer Use instructions',async t=>{
  const {env,post}=await fixture(t);
  env.allowed=true;
  for(const [text,target] of [
    ['닷에게 컴퓨터 유즈가 뭐야?','dot'],
    ['닷에게 “컴퓨터 유즈로 메모장 열어 줘”라고 적어 줘','dot'],
    ['닷아 코덱스에게 테스트를 맡겨 줘','dispatch'],
    ['Dot, ask Codex to explain how to use computer use','dispatch'],
    ['코덱스에게 현재 변경 내역 알려 줘','codex']
  ]){
    assert.equal((await post('command',{text})).body.type,'queued');
    assert.equal(env.reviews.at(-1).target,target,text);
  }
  const explicit=await post('command',{text:'컴퓨터 유즈로 메모장 열어 줘',route:'handoff',target:'dot'});
  assert.equal(explicit.body.type,'queued');
  assert.equal(env.reviews.at(-1).target,'dot');
  for(const text of ['지피티야 닷아 컴퓨터 유즈로 화면을 확인해 줘','오늘은 컴퓨터 유즈에 대해 얘기해 보자']){
    assert.equal((await post('command',{text})).body.type,'answer');
  }
  assert.equal(env.questions.length,2);
  assert.equal(env.jobs.length,6);
  assert.equal(env.reviews.length,6);
});

test('guest identity is fixed and approval does not grant unrestricted queue or reply access',async t=>{
  const {env,post}=await fixture(t);
  env.allowed=true;
  const text='검토 중인 변경점을 요약해 줘';
  const {body}=await post('command',{text,route:'handoff',target:'codex'});
  assert.equal(body.type,'queued');
  assert.equal(env.reviews.length,1);
  assert.equal(env.reviews[0].target,'codex');
  assert.equal((await post('command',{text,route:'codex',caller:'owner',paired:true,guest:false})).status,403);
  assert.equal(env.jobs.length,1);
  const ids=[body.receipt,'0'.repeat(32)];
  assert.equal((await post('replies',{ids})).status,403);
  const other=await post('task-replies',{ids,caller:'guest:'+tablet},{peer:phone});
  assert.deepEqual(other,{status:200,body:{replies:{}}});
  assert.deepEqual(env.reads,[]);
  const mine=await post('task-replies',{ids});
  assert.deepEqual(mine,{status:200,body:{replies:{[body.receipt]:'노트북에서 확인했어요.'}}});
  assert.deepEqual(env.reads,[body.receipt]);
});

test('guest YouTube calls use only a canonical bounded media task without a review prompt',async t=>{
  const {env,post}=await fixture(t);
  for(const request of [
    {text:'유튜브 일시정지'},
    {text:'컴퓨터 유즈로 유튜브 일시정지'},
    {text:'닷아, 코덱스에게 컴퓨터 유즈로 유튜브 일시정지'},
    {route:'youtube',action:'pause',text:'무시할 추가 문장'},
  ]){
    const result=await post('command',request);
    assert.equal(result.status,200);
    assert.equal(result.body.type,'queued');
    assert.ok(env.jobs.at(-1).prompt.startsWith(youtubeTask({action:'pause'})+'\n\n[Captain Agent 답장]'));
    assert.ok(!env.jobs.at(-1).prompt.includes('무시할 추가 문장'));
  }
  assert.equal((await post('command',{route:'handoff',target:'youtube',text:'일반 작업'})).status,400);
  assert.equal((await post('command',{route:'youtube',action:'unknown',text:'일반 작업'})).status,400);
  assert.equal(env.jobs.length,4);
  assert.deepEqual(env.reviews,[]);
  assert.deepEqual(env.questions,[]);
});

test('vision requires HTTPS and sends a single frame to chat without parsing it as a task',async t=>{
  const {post,env}=await fixture(t);
  // Frame validation belongs to the chat implementation, stubbed here. This
  // request exceeds the 16 KiB limit for ordinary text commands.
  const frame='data:image/jpeg;base64,'+'A'.repeat(18000);
  const input={text:'닷에게 화면 설명해 줘',conversation,frame};
  assert.equal((await post('vision',input,{secure:false})).status,403);
  assert.equal((await post('vision',{...input,route:'handoff',target:'dot'})).status,400);
  assert.equal((await post('vision',{...input,frame:'file:///local'})).status,400);
  assert.equal((await post('command',input)).status,400);
  assert.equal(env.questions.length,0);
  const {body,status}=await post('vision',input);
  assert.equal(status,200);
  assert.equal(body.type,'answer');
  assert.equal(body.reply,'사진 질문에 대한 답변');
  assert.ok(!JSON.stringify(body).includes(frame));
  assert.equal(env.questions.length,1);
  const [question]=env.questions;
  assert.equal(question.caller,'guest:'+tablet);
  assert.equal(question.conversation,conversation);
  assert.equal(question.frame,frame);
  assert.equal(question.text,input.text);
  assert.deepEqual(env.reviews,[]);
  assert.deepEqual(env.jobs,[]);
});
