import {spokenReply} from '../public/spoken-reply.js';
import {chromium} from 'playwright-core';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, realpath, rm, writeFile, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createRuntime} from '../server/runtime.mjs';
import {handler} from '../server/http.mjs';

const directory=await mkdtemp(join(await realpath(tmpdir()),'pang-app-test-'));
const chats=[],screenJobs=[];
const screenThread='11111111-2222-3333-4444-555555555555';
await writeFile(join(directory,'preferences.json'),JSON.stringify({thread:screenThread}));
const env=createRuntime({
  directory,current:()=>null,cli:'fixture-cli',
  controlStatus:async()=>({configured:true,computerUse:'enabled'}),
  readTaskReply:async id=>screenJobs.some(job=>job.prompt.startsWith('[Captain 연결 점검]')&&job.prompt.includes(id+'.txt'))?'초기화 성공':null,
  dispatch:async(cli,thread,prompt)=>{screenJobs.push({cli,thread,prompt})},
  chat:async(text,{conversation,frame})=>{
    chats.push({text,conversation,image:frame?.startsWith('data:image/jpeg;base64,')});
    return frame?'파란색이 보여요.':'저랑 이야기해요.';
  },
});
const server=createServer(handler(env));
let browser;
try {
  if(process.env.CAPTAIN_NO_SCREENSHOTS!=='1')await mkdir('test-results',{recursive:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({channel:process.env.TEST_CHANNEL||'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1194,height:834},isMobile:true,hasTouch:true,locale:'ko-KR'});
  page.setDefaultTimeout(12000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')console.error(m.text())});
  // Isolate the browser tests from the system microphone, speakers and external sites.
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async constraints=>{
      if(constraints.audio!==false)throw new Error('Unexpected audio input');
      (window.cameraStarts??=[]).push(constraints.video.facingMode.ideal);
      if(window.denyCamera)throw new DOMException('blocked','NotAllowedError');
      if(window.holdPermission)await new Promise(resolve=>window.grantCamera=resolve);
      const c=document.createElement('canvas');
      c.width=320;c.height=240;
      const paint=()=>{const ctx=c.getContext('2d');ctx.fillStyle='#1222ff';ctx.fillRect(0,0,320,240)};
      paint();
      const stream=c.captureStream(5);
      window.fakeCamera=stream.getVideoTracks()[0];
      const draw=setInterval(()=>stream.active?paint():clearInterval(draw),125);
      return stream;
    }}});
    window.SpeechRecognition=class Recognition {
      start(){window.mic=this}
      stop(){this.stopped=true} abort(){this.stopped=true}
    };
    window.speechSynthesis.getVoices=()=>[
      {lang:'ko-KR',name:'기본',voiceURI:'ko1',localService:true},
      {lang:'ko-KR',name:'두 번째',voiceURI:'ko2',localService:true},
      {lang:'en-US',name:'Local',voiceURI:'en1',localService:true},
      {lang:'ko-KR',name:'Remote',voiceURI:'ko3',localService:false}
    ];
    window.SpeechSynthesisUtterance=class Utterance{constructor(text){this.text=text}};
    window.speechSynthesis.speak=u=>{
      window.spoken=u.text;window.synthVoice=u.voice?.voiceURI;
      if(window.holdVoice&&u.text.trim())window.heldVoice=u;
      else setTimeout(()=>u.onend?.(),1000);
    };
  });
  await page.goto(origin);
  const $=query=>page.locator(query);
  const click=async name=>page.getByRole('button',{name,exact:true}).click();
  await $('.avatar canvas').waitFor();
  await page.evaluate(()=>document.fonts.ready);
  const sizes=[[1194,834],[1024,768],[820,1180],[768,1024],[390,844],[320,630],[412,915],[393,852],[844,390],[1366,1024]];
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    if(process.env.CAPTAIN_NO_SCREENSHOTS!=='1')await page.screenshot({path:'test-results/hd-solo-'+width+'.png',animations:'disabled'});
    const {menu,avatar,scroll}=await page.evaluate(()=>({
      menu:document.querySelector('header').offsetHeight,
      avatar:document.querySelector('#character').offsetWidth,
      scroll:document.documentElement.scrollHeight-innerHeight
    }));
    assert.equal(menu,0);assert.ok(avatar>=Math.min(width,height)*.93);
    assert.equal(scroll,0);
  }
  const reveal=async()=>{
    await $('#reveal').click({position:{x:6,y:6}});
    await $('header [data-do=settings]').waitFor();
  };
  await page.setViewportSize({width:390,height:844});
  await click('팡팡이와 음성 대화');
  assert.equal(await $('#stage').getAttribute('data-mood'),'listening');
  const speak=async text=>page.evaluate(t=>{const r=[{transcript:t}];r.isFinal=true;window.mic.onresult({results:[r]})},text);
  // Visual context stays out of the ordinary text / Dot conversation.
  await speak('팡팡아, 이번 주말에 뭐 할까?');
  await page.waitForFunction(()=>window.spoken==='저랑 이야기해요.');
  assert.equal(await $('#sheet').isVisible(),false);
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  const listening=()=>page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  await speak('팡팡아, 카메라 켜 줘');
  await $('#eyeStatus video').waitFor();
  assert.match(await $('#eyeStatus').innerText(),/실시간 대화/);
  assert.equal(await $('#sheet').isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>window.cameraStarts),['environment']);
  assert.equal(chats.length,1);
  assert.equal(chats[0].image,undefined);
  await listening();
  await speak('봐 줘');
  await page.waitForFunction(()=>window.spoken==='파란색이 보여요.');
  assert.equal(chats.length,2);
  assert.equal(chats[1].image,true);
  assert.match(chats[0].conversation,/^[a-f0-9]{32}$/);
  assert.equal(chats[1].conversation,undefined);
  assert.match(chats[1].text,/2×2/);
  assert.match(chats[1].text,/봐 줘/);
  assert.ok(await page.evaluate(()=>!JSON.stringify(localStorage).includes('image/jpeg')));
  await listening();
  for(let i=0;i<3;i++){
    await page.waitForTimeout(510);
    await page.evaluate(()=>window.mic.onerror({error:'no-speech'}));
    await listening();
  }
  assert.equal(await $('#stage.wakeOnly').count(),0);
  const seenBefore=chats.length;
  await speak('아까랑 뭐가 달라졌어?');
  await listening();
  assert.equal(chats.length,seenBefore+1);
  assert.equal(chats.at(-1).image,true);
  assert.match(chats.at(-1).text,/아까랑/);
  assert.match(chats.at(-1).text,/파란색이 보여요/);
  assert.deepEqual(await page.evaluate(()=>window.cameraStarts),['environment']);
  await speak('카메라 꺼 줘');
  await $('#eyeStatus').waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.fakeCamera.readyState),'ended');
  // A cold start must both open and describe, without opening the settings
  // sheet or waiting for another tap. Reuse the same stream on follow-up.
  for(const phrase of ['아이패드 카메라 켜고 이거 좀 봐 줄래?', '카메라']){
    await listening();
    await page.evaluate(()=>window.spoken='');
    const before=chats.length;
    await speak(phrase);
    await page.waitForFunction(()=>window.spoken==='파란색이 보여요.');
    assert.equal(chats.length,before+1);
    assert.ok(chats.at(-1).text.includes(phrase)&&chats.at(-1).image);
    assert.equal(await $('#sheet').isVisible(),false);
    assert.equal(await page.evaluate(()=>window.cameraStarts.at(-1)),'environment');
    await listening();
    await speak('그만 봐');
    await $('#eyeStatus').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.fakeCamera.readyState),'ended');
  }
  assert.equal(await page.evaluate(()=>window.cameraStarts.length),3);
  const seen=chats.length;
  await listening();
  await page.evaluate(()=>window.denyCamera=true);
  await speak('카메라');
  await page.waitForFunction(()=>window.spoken?.includes('카메라 권한'));
  await listening();
  await page.evaluate(()=>{window.denyCamera=false;window.holdPermission=true;window.fakeCamera=null});
  await speak('카메라');
  await page.waitForFunction(()=>!!window.grantCamera);
  await $('#eyeStatus').tap();
  await page.evaluate(()=>{window.holdPermission=false;window.grantCamera()});
  await page.waitForFunction(()=>window.fakeCamera?.readyState==='ended');
  await listening();
  assert.equal(chats.length,seen);
  // The camera panel remains available through an explicit settings request.
  await speak('카메라 설정');
  await click('전면 켜기');
  await $('#eyeVideo').waitFor();
  await click('닫기');
  await page.waitForFunction(()=>document.querySelector('#eyeStatus video').srcObject?.active);
  await $('#character').tap();
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  await page.evaluate(()=>window.mic.onspeechstart());
  assert.equal(await $('#stage').getAttribute('data-gesture'),'hear');
  // Tapping mid-utterance must keep the current recognition session alive.
  const rememberMic=()=>page.evaluate(()=>{window.savedMic=window.mic});
  const checkMic=async()=>{
    assert.equal(await $('#stage').getAttribute('data-mood'),'listening');
    assert.ok(await page.evaluate(()=>window.savedMic===window.mic&&!window.mic.stopped));
  };
  await rememberMic();
  await $('#character').tap();
  await checkMic();
  await speak('팡팡이');
  await page.waitForFunction(()=>window.spoken?.includes('팡팡이'));
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.gesture==='nod');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  for(let i=0;i<3;i++){
    await page.waitForTimeout(510);
    await page.evaluate(()=>window.mic.onerror({error:'no-speech'}));
    await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  }
  assert.ok(await $('#stage.wakeOnly').count());
  assert.equal(await $('#eyeStatus').isVisible(),true);
  await speak('그만 봐');
  await $('#eyeStatus').waitFor({state:'hidden'});
  await listening();
  await speak('카메라');
  await listening();
  assert.equal(await $('#eyeStatus').isVisible(),false);
  assert.equal(chats.length,seen);
  await $('#character').tap();
  assert.equal(await $('#stage.wakeOnly').count(),0);
  assert.equal(await $('#stage').getAttribute('data-mood'),'listening');
  await speak('춤춰 줘');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.gesture==='dance');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  await speak('하트 보내 줘');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.gesture==='heart');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  // Manually end the interrupted reply so even late speech callbacks are covered.
  await page.evaluate(()=>{window.holdVoice=true});
  await speak('팡팡이');
  await page.waitForFunction(()=>window.heldVoice&&document.querySelector('#stage').dataset.mood==='speaking');
  await $('#character').tap();
  await rememberMic();
  await page.evaluate(()=>{window.holdVoice=false;window.heldVoice.onend?.()});
  await checkMic();

  // A slow PC reply must neither steal a new mic session nor lose its next command.
  const commands=[],delays=[Promise.withResolvers(),Promise.withResolvers()];
  const delayedReply=async route=>{
    const text=route.request().postDataJSON().text;
    const index=commands.push(text)-1;
    if(delays[index])await delays[index].promise;
    await route.fulfill({json:{type:'answer',reply:text+' 완료'}});
  };
  await page.route('**/api/command',delayedReply);
  for(const [i,text] of ['첫 번째 시험','두 번째 시험'].entries()){
    await Promise.all([page.waitForRequest('**/api/command'),speak(text)]);
    await $('#character').tap();
    await rememberMic();
    await checkMic();
    if(i===1)await speak('이어서 시험');
    delays[i].resolve();
    if(i===0){
      await page.waitForFunction(()=>!document.querySelector('#send').disabled);
      await checkMic();
    }
  }
  await page.waitForFunction(()=>window.spoken==='이어서 시험 완료');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  assert.deepEqual(commands,['첫 번째 시험','두 번째 시험','이어서 시험']);
  // Leaving the conversation must drop any speech still waiting to be sent.
  const held=Promise.withResolvers();
  delays[commands.length]=held;
  await Promise.all([page.waitForRequest('**/api/command'),speak('기다리는 시험')]);
  await $('#character').tap();
  await speak('취소할 시험');
  await $('#character').tap();
  await speak('그만 들어');
  held.resolve();
  await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  assert.equal(await $('#stage').getAttribute('data-mood'),'idle');
  assert.deepEqual(commands,['첫 번째 시험','두 번째 시험','이어서 시험','기다리는 시험']);
  await page.unroute('**/api/command',delayedReply);
  // Speak directly to the character. Use the real command handler, intent
  // parser and desktop relay, with no button or mocked HTTP response.
  const chatCount=chats.length;
  const sayToCharacter=async text=>{
    const [response]=await Promise.all([page.waitForResponse(origin+'/api/command'),speak(text)]);
    assert.equal(response.status(),200);
    const request=response.request().postDataJSON();
    assert.equal(request.text,text);
    assert.equal(request.route,undefined);
    const body=await response.json();
    await page.waitForFunction(reply=>window.spoken===reply,spokenReply(body.reply));
    assert.equal(await $('#answer').textContent(),body.reply);
    await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
    assert.equal(await $('#sheet').isVisible(),false);
    return body;
  };
  await $('#character').tap();
  const availability=await sayToCharacter('팡팡아 너 컴퓨터 유즈 쓸 수 있어?');
  assert.equal(availability.type,'answer');
  assert.match(availability.reply,/컴퓨터 유즈가 켜져 있어요/);
  assert.equal(availability.receipt,undefined);
  assert.equal(screenJobs.length,0);
  for(const [text,expected] of [
    ['팡팡아 테스트 진행 상황 알려줘',/검사|테스트/],
    ['터미널에서 파일 삭제해 줘',/지원|등록|정해진/],
  ]){
    const local=await sayToCharacter(text);
    assert.equal(local.type,'answer');
    assert.match(local.reply,expected);
    assert.equal(chats.length,chatCount);
    assert.equal(screenJobs.length,0);
  }
  const screenCommand='내 노트북에서 계산기 열어서 9 곱하기 6 눌러 줘';
  const queued=await sayToCharacter(screenCommand);
  assert.equal(queued.type,'queued');
  assert.match(queued.receipt,/^[a-f0-9]{32}$/);
  assert.equal(chats.length,chatCount);
  assert.equal(screenJobs.length,1);
  const [screenJob]=screenJobs;
  assert.equal(screenJob.cli,'fixture-cli');
  assert.equal(screenJob.thread,screenThread);
  assert.match(screenJob.prompt,/^\[Computer Use\]/);
  assert.ok(screenJob.prompt.includes(JSON.stringify({message:screenCommand})));
  assert.ok(screenJob.prompt.includes(queued.receipt+'.txt'));
  const inspection='노트북 화면 살펴보고 알아서 해 줘';
  const inspected=await sayToCharacter('팡팡아, '+inspection);
  assert.equal(inspected.type,'queued');
  assert.equal(chats.length,chatCount);
  assert.equal(screenJobs.length,2);
  assert.equal(screenJobs[1].thread,screenThread);
  assert.match(screenJobs[1].prompt,/^\[Computer Use\][\s\S]*읽기 전용/);
  assert.ok(screenJobs[1].prompt.includes(JSON.stringify({message:inspection})));
  assert.ok(screenJobs[1].prompt.includes(inspected.receipt+'.txt'));
  await speak('그만 들어');
  await $('#character').tap();
  await speak('팡팡이, 컴퓨터 상태 알려 줘');
  await page.waitForFunction(()=>window.spoken?.includes('GiB'));
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  await speak('그만 들어');
  assert.equal(await $('#stage').getAttribute('data-mood'),'idle');
  await reveal();
  await click('답변 닫기');
  for (const [width,height] of [[1194,834],[1024,768],[820,1180],[768,1024],[390,844],[320,630],[412,915],[393,852],[844,390],[1366,1024]]){
    await page.setViewportSize({width,height});
    if(process.env.CAPTAIN_NO_SCREENSHOTS!=='1')await page.screenshot({path:'test-results/hd-app-'+width+'.png',fullPage:true,animations:'disabled'});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), 'overflow '+width);
  }
  await page.setViewportSize({width:1024,height:768});
  await $('#speechLanguage').click();
  await click('English voice input');
  assert.equal(await page.evaluate(()=>window.mic.lang),'en-US');
  await page.evaluate(()=>{const result=[{transcript:'Check my computer status'}];result.isFinal=true;window.mic.onresult({results:[result]})});
  assert.equal(await $('#input').inputValue(),'Check my computer status');
  await $('#input').fill('');
  await $('#speechLanguage').click();
  await click('설정');
  await click('팡팡이 목소리');
  assert.equal(await $('#koChoice option').count(),3);
  await $('#koChoice').selectOption('ko2');
  await click('한국어 미리 듣기');
  assert.equal(await page.evaluate(()=>window.synthVoice),'ko2');
  await click('닫기');
  await click('팡팡이와 음성 대화');
  assert.equal(await $('#stage').getAttribute('data-mood'),'listening');
  await speak('팡팡아');
  await page.waitForFunction(()=>window.spoken?.includes('듣고 있어요'));
  assert.equal(await page.evaluate(()=>window.synthVoice),'ko2');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  await speak('팡팡이 그만 들어');
  assert.equal(await $('#stage').getAttribute('data-mood'),'idle');
  await $('#character').tap();
  await rememberMic();
  await $('#character').tap();
  await checkMic();
  await click('음성 대화 종료');
  assert.equal(await $('#stage').getAttribute('data-mood'),'idle');
  assert.equal(await page.evaluate(()=>window.savedMic.stopped),true);
  await click('한국어 음성 입력');
  assert.equal(await $('#stage').getAttribute('data-mood'),'listening');
  await page.evaluate(()=>{const result=[{transcript:'팡팡이, 컴퓨터 상태 알려 줘!'}];result.isFinal=true;window.mic.onresult({results:[result]})});
  assert.match(await $('#input').inputValue(),/컴퓨터 상태/);
  await click('전송');
  await page.getByText(/메모리.*GiB/).waitFor();
  assert.match(await $('#answer').innerText(),/디스크/);
  await click('작업 기록');
  assert.match(await $('#sheetBody').innerText(),/메모리/);
  await click('닫기');
  await $('nav [data-do=delegate]').click();
  await $('#task').fill('한글로 할 일 정리해 줘');
  await $('#controlCheck [data-do=checkControl]').click();
  await page.getByText(/최근 기록 · 초기화 성공/).waitFor();
  assert.equal(screenJobs.filter(job=>job.prompt.startsWith('[Captain 연결 점검]')).length,1);
  assert.doesNotMatch(screenJobs.at(-1).prompt,/한글로 할 일|chatgpt\.com/);
  assert.equal(await $('#task').inputValue(),'한글로 할 일 정리해 줘');
  await click('Dot에 전달할 내용 보기');
  const prompt=await $('#prepared').inputValue();
  assert.match(prompt,/Captain Agent 답장/);
  assert.equal(await $('#sheet a').getAttribute('href'),'https://chatgpt.com/dots');
  // Simulate a reply from the connected PC without sending the draft or using the user's clipboard.
  const id=prompt.match(/([a-f0-9]{32})\.txt/)[1];
  const answerFile=join('.local','replies',id+'.txt');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}}));
  await click('명령 복사');
  await page.getByText(/복사했어요/).waitFor();
  await click('닫기');
  // The current tab polls every four seconds. Close it before the reply
  // arrives so only the reopened app can consume the pending receipt.
  await page.goto('about:blank');
  await writeFile(answerFile,'테스트용 답장이 도착했어요.',{flag:'wx'});
  try{
    await page.goto(origin);
    await page.waitForFunction(()=>window.spoken==='테스트용 답장이 도착했어요.');
    await reveal();
    await page.getByText('테스트용 답장이 도착했어요.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.spoken),'테스트용 답장이 도착했어요.');
  }finally{await unlink(answerFile)}
  await click('대시보드 보기');
  await click('기기 추가');
  await $('#newDevice [name=name]').fill('책상 플러그');
  await $('#newDevice [name=type]').selectOption('shelly');
  await $('#newDevice [name=kind]').selectOption('switch');
  await $('#newDevice [name=ip]').fill('192.168.0.36');
  await click('기기 등록');
  await page.getByText('책상 플러그',{exact:true}).click();
  await click('등록 해제');
  await click('등록 해제');
  await page.getByText('책상 플러그',{exact:true}).waitFor({state:'detached'});
  const geminiNotes=[];
  const reviewPrompt='</textarea><b id="injected">질문</b>';
  await page.route('**/api/gemini-review',r=>{
    const body=r.request().postDataJSON();
    if(body.op==='receive')return r.fulfill({json:geminiNotes.length?{}:{id:'test',round:2,prompt:reviewPrompt}});
    geminiNotes.push(body);
    return r.fulfill({json:{ok:true}});
  });
  await click('설정');
  await click('제미나이 검토');
  await $('#reviewReply').waitFor();
  assert.equal(await $('#reviewReply [name=question]').inputValue(),reviewPrompt);
  assert.equal(await $('#injected').count(),0);
  await $('#reviewReply [name=answer]').fill('검토 필요');
  await click('팡팡이에 답변 제출');
  assert.match(await $('#reviewStatus').innerText(),/240자/);
  assert.equal(geminiNotes.length,0);
  await $('#reviewReply [name=answer]').fill('[보류] 녹음을 확인해 주세요.');
  await click('팡팡이에 답변 제출');
  await $('#reviewReply').waitFor({state:'hidden'});
  assert.deepEqual(geminiNotes,[{op:'submit',id:'test',text:'[보류] 녹음을 확인해 주세요.'}]);
  await click('질문 확인');
  await $('#reviewRequest').waitFor();
  const reviewRequests=[];
  await page.route('**/api/command',r=>{
    reviewRequests.push(r.request().postDataJSON());
    return r.fulfill({json:{type:'answer',reply:'민감정보를 지운 뒤 요청해 주세요.'}});
  },{times:1});
  await $('#reviewRequest [name=topic]').fill('기록에서 가릴 검토자료');
  await click('교차 검증 요청');
  await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('민감정보'));
  assert.equal(reviewRequests.length,1);
  assert.equal(reviewRequests[0].text,'팡팡아, 내 제미나이와 기록에서 가릴 검토자료를 교차 검증해 줘');
  assert.equal(await $('#question').textContent(),'교차 검토 요청');
  assert.ok(await page.evaluate(()=>!JSON.stringify(localStorage).includes('기록에서 가릴 검토자료')));
  await page.unroute('**/api/gemini-review');
  await click('설정');
  await $('#custom').setInputFiles('public/icon.png');
  await $('.avatar img').waitFor();
  await page.reload();
  await $('.avatar img').waitFor();
  await reveal();
  await click('설정');
  await click('기본 동작으로 복원');
  await $('.avatar canvas').waitFor();
  await click('내 기기');
  await $('#sheet .rowlist button').first().click();
  await click('PC 상태 확인');
  await page.getByText(/메모리.*GiB/).waitFor();
  await page.setViewportSize({width:393,height:852});
  await click('홈');
  // Block any actual power call even if a regression breaks the countdown.
  await page.route('**/api/command',r=>{
    const body=r.request().postDataJSON();
    if(body.ticket||body.confirm){errors.push('Unexpected power action');return r.abort()}
    if(body.text.includes('꺼')||body.action==='shutdown')return r.fulfill({json:{type:'confirmShutdown',ticket:'fake',seconds:15}});
    return r.continue();
  });
  await $('#input').fill('컴퓨터 꺼 줘');
  await click('전송');
  await click('15초 후 종료');
  await click('종료 취소');
  await page.getByText('종료를 취소했어요.').waitFor();
  await page.route('**/api/organize',r=>r.fulfill({json:{items:[{name:'<사진> 1.jpg',folder:'캡틴 정리/사진'}],token:'demo',canUndo:true,reply:'위치 확인'}}));
  await page.route('**/api/work',r=>r.fulfill({json:{github:'테스트',profile:'test',profiles:['test'],aws:'연결됨',repo:'테스트 폴더',branch:'main',remote:'example/repo',files:[{name:'hello.js',status:'추가'}],canCommit:true,canPush:true,token:'demo',ahead:1}}));
  await page.route('**/api/storage',r=>r.fulfill({json:{reply:'정리 가능',auto:false,free:2**30,total:2**35,low:true,count:1,bytes:300,token:'demo'}}));
  await click('바탕화면 정리');
  await page.getByText('<사진> 1.jpg').waitFor();
  await click('닫기');
  await click('저장 공간');
  await click('1 KiB 정리 검토');
  await click('닫기');
  await click('GitHub');
  await $('input[type=checkbox]').check();
  await $('[name=message]').fill('첫 작업');
  await click('선택한 파일 검토');
  await $('#commit').waitFor();
  await click('닫기');
  await click('AWS');await $('#workSettings').waitFor();await click('닫기');
  await click('설정');
  await $('#portraitSlot').selectOption('listening');
  await $('#custom').setInputFiles('public/icon.png');
  await $('.avatar img').waitFor();
  await $('.avatar canvas').waitFor();
  await click('배경색');
  await click('단색');
  await click('자정');
  await click('저장');
  assert.equal(await page.evaluate(()=>document.body.dataset.bgMode),'solid');
  await click('설정');
  await click('배경 그라데이션');
  await click('그라데이션');
  await click('별밤');
  await click('저장');
  assert.match(await page.evaluate(()=>localStorage.getItem('pang.background')),/7163ce/);
  await click('유튜브');
  await $('#mediaRequest input').fill('별이 빛나는 밤');
  await page.route('**/api/command',r=>{
    const data=r.request().postDataJSON();
    if(data.route==='youtube'){
      assert.equal(data.action,'watch');
      return r.fulfill({json:{type:'queued',reply:'시험용 대기열'}});
    }
    return r.fallback();
  });
  await click('재생 요청');
  await $('#answer').getByText('시험용 대기열').waitFor();
  await page.route('**/api/state',async r=>{
    const resp=await r.fetch();
    return r.fulfill({json:{...await resp.json(),codex:true}});
  });
  await page.route('**/api/agents',r=>r.fulfill({json:{live:true,items:[{id:'test',name:'개발',status:'active',canStop:true,turnId:'fake'}],reply:'작업 확인'}}));
  await page.reload();
  await $('.avatar canvas').waitFor();
  await reveal();
  await click('에이전트');
  await click('개발에게 지시');
  await $('#assign textarea').fill('작업을 점검해 줘');
  await click('전달 전 확인');
  await $('#teamConfirm').waitFor();
  await click('돌아가기');
  await click('개발 작업 중단');
  await $('#teamConfirm').waitFor();
  await click('닫기');
  await click('설정');
  await click('기존 Dot 원본으로 바꾸기');
  await page.waitForFunction(()=>localStorage.getItem('pang.classic')==='true');
  await click('설정');
  await click('고화질 캐릭터로 바꾸기');
  await page.waitForFunction(()=>localStorage.getItem('pang.classic')==='false');
  await click('팡팡이만 전체 화면');
  await click('팡팡이와 음성 대화');
  await $('.avatar img').waitFor();
  await speak('컴퓨터 꺼 줘');
  await click('취소');
  await $('.avatar canvas').waitFor();
  await page.goto(origin+'/#voice');
  await $('#prepareMobile').waitFor();
  await click('닫기');
  await page.goto(origin+'/#voices');
  await $('#koChoice').waitFor();
  assert.equal(await $('#koChoice').inputValue(),'ko2');
  await click('닫기');
  // An automatic home tablet needs no device code for the calendar, computer
  // panel, or booking review. No call or real command may leave this fixture.
  await page.route('**/api/state',r=>r.fulfill({json:{owner:false,paired:false,auto:true,devices:[
    {kind:'pc',id:'pc',name:'PC',online:true,actions:['status']},
    {kind:'computer',id:'home-demo',platform:'darwin',name:'맥북',online:true,actions:['status','xcode']},
  ]}}));
  const messages=[];
  await page.route('**/api/command',r=>{messages.push(r.request().postDataJSON());return r.fulfill({json:{type:'queued',reply:'화면 요청을 확인했어요.'}})});
  await page.route('**/api/calls',r=>{
    const body=r.request().postDataJSON();
    if(body.op==='status')return r.fulfill({json:{secure:true,ready:true}});
    if(body.op==='result')return r.fulfill({json:{state:'ended',reply:'테스트 통화 요약이에요.'}});
    messages.push(body);
    return r.fulfill({json:{state:'calling',id:'c'.repeat(32),reply:'테스트 요청만 저장했어요.'}});
  });
  await page.reload();
  await $('.avatar canvas').waitFor();
  await page.goto(origin+'/#computers');
  await click('맥북 · 연결됨');
  await page.getByText('Xcode 열기',{exact:true}).waitFor();
  await click('닫기');
  const starts=[];
  const version='f'.repeat(40);
  await page.route('**/api/operations',r=>{
    const body=r.request().postDataJSON();
    const job={id:'j',key:'app',label:'현재 버전',action:'stage',at:Date.now(),state:'review',message:'승인 대기'};
    if(body.op==='start'){starts.push(body);return r.fulfill({json:{job}})}
    return r.fulfill({json:{jobs:starts.length?[{...job,state:'success',message:'ZIP 확인 완료'}]:[],targets:[
      {key:'home-demo',label:'맥북',kind:'computer',state:'online',actions:['selfTest']},
      {key:'app',kind:'app',label:'현재 버전',state:'clean',commit:version,actions:['test','stage']},
      {key:'ec2',kind:'ec2',label:'테스트 서버',state:'running',actions:['reboot','stop']},
      {key:'db0',kind:'db',label:'테스트 DB',state:'available',actions:['snapshot']},
      {key:'ci0',kind:'ci',label:'웹',commit:version,state:'success',actions:['deploy']}
    ]}});
  });
  await page.goto(origin+'/#ops');
  await $('#opsAgain').waitFor();
  await click('컴퓨터 유즈 · Docker와 Mac');
  assert.equal(await $('#screenHost').inputValue(),'docker');
  await $('#screenHost').selectOption('mac');
  assert.equal(await $('#viaDot').isChecked(),false);
  await $('#viaDot').check();
  await $('#screenJob').selectOption('3');
  await $('#screenProject').fill('demo');
  await click('작업 요청');
  await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('화면 요청을 확인했어요.'));
  assert.equal(messages.length,1);
  const dispatch=messages.pop();
  assert.equal(dispatch.route,'handoff');
  assert.equal(dispatch.target,'dispatch');
  assert.match(dispatch.text,/컴퓨터 유즈.*Mac.*demo.*서버 상태/);
  await page.goto(origin+'/#ops');
  await $('#opsAgain').waitFor();
  for(const [width,height] of [[820,1180],[1194,834],[320,630],[390,844]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>{const s=document.querySelector('#sheet');return s.scrollWidth<=s.clientWidth+1}));
  }
  for(const text of ['재부팅','스냅샷 백업','운영 배포']){
    await click(text);await click('돌아가기');
  }
  assert.deepEqual(starts,[]);
  await click('검사 후 ZIP 만들기');
  await click('실행 요청');
  await page.getByText(/ZIP 확인 완료/).waitFor();
  assert.deepEqual(starts,[{op:'start',key:'app',action:'stage',commit:version}]);
  await click('닫기');
  await page.goto(origin+'/#call');
  await $('#venueName').fill('테스트 식당 본점');
  await $('#callNumber').fill('02-2345-6789');
  await $('#callPurpose').selectOption('hours');
  await $('#bookingReview').click();
  await $('#delegateCall').waitFor();
  assert.equal(messages.length,0);
  assert.equal(await $('a[href^="tel:"]').count(),0);
  await $('#confirmBusiness').check();
  await $('#delegateCall').click();
  await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('테스트 요청만'));
  assert.equal(messages.length,1);
  assert.equal(messages[0].op,'start');
  assert.equal(messages[0].call.purpose,'hours');
  await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('테스트 통화 요약'));
  await page.goto(origin+'/#calendar');
  await page.getByText('이 브라우저에만 저장',{exact:false}).waitFor();
  await click('닫기');
  assert.equal(await $('#pair, #pairForm, [autocomplete="one-time-code"]').count(),0);
  await page.route('**/api/control-status',r=>r.fulfill({json:{configured:true,computerUse:'enabled'}}));
  if(await $('#reveal').isVisible())await reveal();
  await $('nav [data-do=delegate]').click();
  await page.getByText(/Codex 대화 설정됨/).waitFor();
  assert.equal(await $('#passToDot').isChecked(),false);
  assert.equal(await $('#useComputer').isChecked(),true);
  await click('음성으로 화면 작업 요청');
  await speak('취소');
  assert.equal(messages.length,1);
  await reveal();
  await $('nav [data-do=delegate]').click();
  await click('음성으로 화면 작업 요청');
  await speak('팡팡아, 계산기 열어 줘');
  await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('화면 요청을 확인했어요.'));
  assert.equal(messages.length,2);
  assert.deepEqual(messages.pop(),{route:'handoff',target:'computer',text:'계산기 열어 줘'});
  await page.goto(origin+'/#pair');
  await page.waitForFunction(()=>location.hash===''&&!document.querySelector('dialog[open]'));
  await page.goto(origin+'/#agents');
  await $('#task').waitFor();
  await click('닫기');
  await page.goto(origin+'/#routines');
  await $('#task').waitFor();
  assert.match(await $('#task').inputValue(),/반복 작업/);
  await click('닫기');
  await page.goto(origin+'/#lab');
  await $('#opsAgain').waitFor();
  await click('닫기');
  // A cold start and a lost session during a command both recover by reading
  // state only. Neither a device credential nor a replay is allowed.
  let attempts=0,pairRequests=0;
  await page.route('**/api/pair',r=>{pairRequests++;return r.abort()});
  const disconnected=r=>r.fulfill({status:401,json:{error:'연결이 해제됐어요.'}});
  await page.route('**/api/state',r=>++attempts===1?disconnected(r):r.fallback());
  await page.reload();
  await $('#offline').waitFor();
  assert.match(await $('#offline-note').textContent(),/자동 연결/);
  await $('#offline').waitFor({state:'hidden'});
  assert.ok(attempts>=2);
  await reveal();
  let sent=0;
  await page.route('**/api/command',r=>{sent++;return disconnected(r)});
  await $('#input').fill('지피티야, 안녕');
  await click('전송');
  await $('#offline').waitFor();
  await $('#offline').waitFor({state:'hidden'});
  assert.equal(sent,1);
  assert.equal(pairRequests,0);
  assert.equal(await $('#connection span').textContent(),'PC 연결됨');
  assert.equal(await $('#pair, #pairForm, [autocomplete="one-time-code"]').count(),0);

  // A page restored from the mobile back/forward cache can lose the first
  // fetch and receive several foreground events in the same turn.
  const wake=()=>page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const prior=attempts;
  await page.route('**/api/state',r=>r.abort('connectionreset'),{times:1});
  await wake();
  await $('#connection.off').waitFor({state:'attached'});
  assert.equal(await $('#offline').isVisible(),false);
  await $('#connection.off').waitFor({state:'detached'});
  assert.equal(attempts,prior+1);

  // Losing a command response leaves its execution uncertain. Probe state,
  // never replay the command and never blame a refused action on Wi-Fi.
  async function submitTest(){
    await $('#input').fill('계산기 열어 줘');
    await click('전송');
  }
  await page.route('**/api/command',r=>{sent++;return r.abort('connectionreset')},{times:1});
  const recovered=page.waitForResponse('**/api/state');
  await submitTest();
  await recovered;
  assert.match(await $('#answer').textContent(),/실행 여부/);
  assert.equal(sent,2);
  await page.route('**/api/command',r=>{sent++;return r.fulfill({status:403,json:{error:'이 작업은 허용되지 않아요.'}})},{times:1});
  await submitTest();
  await page.waitForFunction(()=>document.querySelector('#answer').textContent==='이 작업은 허용되지 않아요.');
  assert.equal(await $('#offline').isVisible(),false);

  // A delayed response must not disconnect a newer, successful session.
  let release;
  const waiting=new Promise(resolve=>{release=resolve});
  await page.route('**/api/command',async r=>{sent++;await waiting;return disconnected(r)},{times:1});
  const started=page.waitForRequest('**/api/command');
  await submitTest();
  await started;
  await page.route('**/api/state',r=>r.fulfill({json:{owner:false,paired:false,auto:true,devices:[]}}),{times:1});
  await wake();
  await page.waitForFunction(()=>document.querySelector('#count').textContent==='0');
  release();
  await page.waitForFunction(()=>!document.querySelector('#send').disabled);
  assert.equal(await $('#offline').isVisible(),false);
  assert.equal(sent,4);
  assert.equal(pairRequests,0);
  assert.deepEqual(errors,[]);
  console.log('10 viewports, active sprite, storage, Korean speech doubles, Windows status, history, Dot draft, configuration and removal passed.');
}finally{
  await browser?.close();
  server.close();env.close();
  await rm(directory,{recursive:true,force:true});
}

await import('../tools/ipad-dot-call.mjs');
