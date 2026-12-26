// node tools/ipad-voice-replay.mjs                         Offline fixture
// node tools/ipad-voice-replay.mjs --report saved.json      Saved ipad-team-smoke JSON
// node tools/ipad-voice-replay.mjs --stdin                  Same JSON on stdin
// The real UI runs in a fresh tablet-sized browser. No model call, pairing,
// system microphone or speaker is used. The synthetic receipts are local.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {text} from 'node:stream/consumers';
import {chromium} from 'playwright-core';
import {spokenReply} from '../public/spoken-reply.js';
import {handler} from '../server/http.mjs';

const args=process.argv.slice(2);
let delayed=false,source='fixture',spoken='팡팡아, 셋이 음성 화면을 검토해 줘';
let report='3/3 응답\nGemini · '+('목소리 안내를 시작해요. ').repeat(8)+
  '\nAntigravity · '+('답장이 끊기지 않게 해요. ').repeat(9)+'\nCodex · 결과가 다 나왔어요.';
if(args.length){
  let raw;
  if(args.length===1&&args[0]==='--stdin')raw=await text(process.stdin);
  else if(args.length===2&&args[0]==='--report')raw=await readFile(args[1],'utf8');
  else throw Error('Usage: node tools/ipad-voice-replay.mjs [--report file.json | --stdin]');
  const saved=JSON.parse(raw.replace(/^\uFEFF/,''));
  assert.ok(typeof saved.reply==='string'&&saved.reply.trim()&&saved.reply.length<=4000,'Expected a team reply');
  assert.ok(typeof saved.spoken==='string'&&saved.spoken.trim()&&saved.spoken.length<=1400,'Expected a spoken command');
  report=saved.reply;
  spoken=saved.spoken;
  delayed=saved.mode==='dialog';
  source='saved-report';
}

const server=createServer(handler({avatar:async()=>null}));
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
  browser=await chromium.launch({channel:process.env.TEST_CHANNEL||'msedge',headless:true});
  const page=await browser.newPage({
    viewport:{width:1194,height:834},isMobile:true,hasTouch:true,locale:'ko-KR',serviceWorkers:'block'
  });
  page.setDefaultTimeout(15000);
  const errors=[],commands=[],polls=[],frames=[];
  const id='c'.repeat(32);
  const ack='노트북에 Dot 전달을 요청했어요. 전송 결과를 기다릴게요.';
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
    const url=r.request().url();
    if(!url.startsWith(origin+'/'))return r.abort();
    const path=new URL(url).pathname;
    if(path==='/api/state')return r.fulfill({json:{owner:false,paired:true,devices:[],wifi:{}}});
    if(path==='/api/replies'){
      const ids=r.request().postDataJSON().ids;
      polls.push(ids);
      if(delayed&&ids.includes(id))return r.fulfill({json:{replies:{[id]:report}}});
      return r.fulfill({json:{replies:{['a'.repeat(32)]:'첫 번째 닷 답장',['b'.repeat(32)]:'두 번째 닷 답장'}}});
    }
    if(path==='/api/command'){
      commands.push(r.request().postDataJSON());
      return r.fulfill({json:delayed?{type:'queued',receipt:id,reply:ack}:{type:'answer',reply:report}});
    }
    if(path==='/api/vision')frames.push(path);
    if(path.startsWith('/api/')&&!path.startsWith('/api/avatar'))return r.fulfill({json:{due:[],reports:[]}});
    return r.continue();
  });
  await page.addInitScript(()=>{
    localStorage.setItem('pang.history',JSON.stringify([
      {text:'둘째',receipt:'b'.repeat(32),at:Date.now()},
      {text:'첫째',receipt:'a'.repeat(32),at:Date.now()}
    ]));
    window.pendingSpeech=[];window.played=[];
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
      const c=document.createElement('canvas');c.width=320;c.height=240;
      const ctx=c.getContext('2d'),stream=c.captureStream(6);
      const paint=setInterval(()=>{
        if(!stream.active){clearInterval(paint);return}
        ctx.fillStyle='red';ctx.fillRect(0,0,320,240);
      },100);
      window.camera=stream;
      return stream;
    }}});
    window.SpeechRecognition=class {static available(){return Promise.resolve('available')}processLocally=false;start(){window.mic=this} abort(){this.stopped=true}};
    window.speechSynthesis.getVoices=()=>[{lang:'ko-KR',localService:true,name:'test',voiceURI:'ko1'}];
    window.SpeechSynthesisUtterance=class {constructor(text){this.text=text}};
    window.speechSynthesis.speak=u=>{
      if(!u.text.trim()){u.onend?.();return}
      window.played.push(u.text);window.pendingSpeech.push(u);u.onstart?.();
    };
    window.addEventListener('DOMContentLoaded',()=>document.querySelector('#sheet').showModal(),{once:true});
  });
  await page.goto(origin);
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('pang.history')).every(e=>e.readyFor==='paired'));
  assert.equal(await page.evaluate(()=>window.played.length),0);
  await page.evaluate(transcript=>{
    document.querySelector('#sheet').close();
    document.querySelector('#character').click();
    const item=Object.assign([{transcript}],{isFinal:true});
    window.mic.onresult({results:[item]});
  },spoken);
  await page.waitForFunction(()=>window.played.length===1);
  const delivered=await page.evaluate(()=>{
    let count=0;
    while(window.pendingSpeech.length){
      if(window.pendingSpeech.length!==1||++count>100)throw Error('Speech was interrupted or repeated');
      window.pendingSpeech.shift().onend();
    }
    return window.played;
  });
  assert.deepEqual(delivered.slice(-2),['첫 번째 닷 답장','두 번째 닷 답장']);
  assert.ok(delivered.slice(0,-2).join('').replace(/\s/g,'')===spokenReply(delayed?ack:report).replace(/\s/g,''),'Incomplete spoken summary');
  await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  assert.equal(await page.evaluate(()=>window.mic.processLocally),true);
  assert.equal(commands.length,1);
  assert.ok(commands[0].text===spoken&&commands[0].voiceDot===true,'Voice command was not routed');
  assert.deepEqual(polls[0],['b'.repeat(32),'a'.repeat(32)]);
  async function finishLine(expected){
    await page.waitForFunction(()=>window.pendingSpeech.length===1);
    const {spoken,display}=await page.evaluate(()=>{
      const speech=window.pendingSpeech.shift();
      const display=document.querySelector('#voiceReply').textContent;
      speech.onend();
      return {spoken:speech.text,display};
    });
    assert.match(spoken,expected);assert.equal(display,spoken);
    await page.waitForFunction(()=>document.querySelector('#stage').dataset.mood==='listening');
  }
  if(delayed){
    await finishLine(/차|찻잔|티백/);
    assert.equal(await page.locator('#answer').textContent(),report);
    assert.equal(await page.evaluate(()=>window.played.at(-1)),spokenReply(report));
  }
  const say=transcript=>page.evaluate(transcript=>{
    window.mic.onresult({results:[Object.assign([{transcript}],{isFinal:true})]});
  },transcript);
  await say('팡팡아, 좀 더 편하게 말해 줘');
  await finishLine(/편하게 얘기하자/);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('pang.voice.tone'))),'friend');
  await say('팡팡아, 조금 천천히 말해 줘');
  await finishLine(/천천히/);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('pang.voice.rate'))),.84);
  await say('팡팡아, 아이패드에서만 봐');
  await finishLine(/기기 안/);
  await say('가운데 무슨 색이야?');
  await finishLine(/빨간색/);
  await say('셋이 카메라 화면을 검토해 줘');
  await finishLine(/기기 안/);
  await say('카메라 꺼');
  await page.waitForFunction(()=>window.camera&&!window.camera.active);
  assert.equal(commands.length,1);
  assert.deepEqual(frames,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({source,status:'passed',simulatedAudio:true,reportParts:delivered.length-2,
    queuedReplies:2+Number(delayed),polls:polls.length,mic:'resumed',deviceColour:'red',framesSent:frames.length}));
}finally{
  await browser?.close();
  server.close();
}
