// node tools/ipad-dot-call.mjs — local only, no Dot request, microphone or audio.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {handler} from '../server/http.mjs';

const server=createServer(handler({avatar:async()=>null}));
server.listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const dot='https://chatgpt.com/dots';
const question='팡팡아, 내일 뭐 할까?',reply='산책하고 차 한잔할까요?';
let browser;
async function check(platform,viewport){
  const platformText=platform==='iPad'?'iPad; CPU OS 17_4 like Mac OS X':'Macintosh; Intel Mac OS X 10_15_7';
  const context=await browser.newContext({viewport,isMobile:true,hasTouch:true,locale:'ko-KR',serviceWorkers:'block',
    userAgent:'Mozilla/5.0 ('+platformText+') AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'});
  const errors=[],commands=[];
  await context.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.origin!==origin){errors.push('Unexpected external request');return r.abort()}
    if(url.pathname==='/api/state')return r.fulfill({json:{owner:false,paired:false,auto:true,devices:[],wifi:{},dotUrl:dot}});
    if(url.pathname==='/api/command'){
      commands.push(r.request().postDataJSON().text);
      return r.fulfill({json:{type:'answer',reply}});
    }
    if(url.pathname.startsWith('/api/'))return r.fulfill({json:{replies:{},due:[],reports:[]}});
    return r.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(platform=>{
    Object.defineProperties(navigator,{platform:{value:platform},maxTouchPoints:{value:5}});
    localStorage.setItem('pang.voice','true');
    window.spoken=[];
    window.shortcuts=JSON.parse(sessionStorage.getItem('testShortcuts')||'[]');
    window.addEventListener('click',event=>{
      const a=event.target.closest('a[href^="shortcuts://"]');
      if(a){
        event.preventDefault();
        window.shortcuts.push(a.href);
        sessionStorage.setItem('testShortcuts',JSON.stringify(window.shortcuts));
      }
    });
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}});
    speechSynthesis.getVoices=()=>[{lang:'ko-KR',localService:true,voiceURI:'ko',name:'Test'}];
    speechSynthesis.speak=u=>{window.spoken.push(u.text);u.onend?.()};
    window.SpeechRecognition=class {
      start(){window.testMic=this}
      abort(){this.stopped=true}
      stop(){this.stopped=true}
    };
  },platform);
  const $=selector=>page.locator(selector);
  async function link(host){
    const a=$(host+' a[data-dot-call]');
    await a.waitFor();
    assert.equal(await a.getAttribute('href'),dot);
    assert.match(await a.getAttribute('rel'),/\bnoreferrer\b/);
    return a;
  }
  const close=()=>$('#sheet [data-do=close]').click();
  const listening=()=>page.waitForFunction(()=>window.testMic&&!window.testMic.stopped);
  const stopped=()=>page.waitForFunction(()=>window.testMic?.stopped);
  await page.goto(origin);
  const bar=await link('body.solo #dotCallBar');
  await $('#dotCallSettings').tap();
  await link('#sheet');
  assert.equal(await page.evaluate(()=>!!window.testMic),false);
  assert.match(await $('#sheetBody').innerText(),/Open your dot/);
  assert.match(await $('#sheetBody').innerText(),/Mode → Call/);
  assert.equal(await $('#useCaptainWake').isVisible(),false);
  await $('#copyCallName').tap();
  assert.equal(await page.evaluate(()=>window.copied),'팡팡이 통화');
  await page.evaluate(()=>delete window.copied);
  await $('#testCallShortcut').tap();
  await $('#useCallShortcut').check();
  await close();
  await page.reload();
  const shortcut='shortcuts://run-shortcut?name='+encodeURIComponent('팡팡이 통화');
  await bar.waitFor();
  assert.equal(await bar.getAttribute('href'),shortcut);
  assert.equal(await $('#sheet').isVisible(),false);
  const calls=()=>page.evaluate(()=>window.shortcuts);
  const hear=text=>page.evaluate(t=>{
    const mic=window.testMic;
    const event={results:[Object.assign([{transcript:t}],{isFinal:true})]};
    mic.onresult(event);
    mic.onresult(event);
  },text);
  assert.deepEqual(await calls(),[shortcut]);
  await $('#ipadCommand').tap();await listening();
  await hear('팡팡아');
  await listening();
  assert.deepEqual(await calls(),[shortcut]);
  await $('#ipadCommand').tap();await stopped();
  await page.goto(origin+'/#voices');
  await $('#useCallShortcut').waitFor();
  assert.equal(await $('#useCallShortcut').isChecked(),true);
  assert.equal(await $('#useCaptainWake').isChecked(),false);
  await $('#useCaptainWake').check();
  await close();
  await page.reload();
  await $('#ipadCommand').tap();await listening();
  await hear('팡팡아, 내일 뭐 할까?');
  await listening();
  assert.deepEqual(await calls(),[shortcut]);
  assert.deepEqual(commands,[question]);
  await hear('팡팡아!');
  await stopped();
  assert.equal(await $('#ipadCommand').getAttribute('aria-pressed'),'false');
  await page.getByText(/통화가 열리지 않으면/).waitFor();
  assert.deepEqual(await calls(),[shortcut,shortcut]);
  assert.deepEqual(commands,[question]);
  await $('#dotCallSettings').tap();
  assert.equal(await $('#useCaptainWake').isChecked(),true);
  await $('#useCallShortcut').uncheck();
  assert.equal(await $('#useCaptainWake').isChecked(),false);
  assert.equal(await $('#useCaptainWake').isDisabled(),true);
  await close();
  await link('#dotCallBar');
  const command=$('#ipadCommand');
  await $('#character').tap();await listening();
  assert.equal(await $('#sheet').isVisible(),false);
  await command.tap();await stopped();
  await command.tap();await listening();
  await page.evaluate(text=>window.testMic.onresult({results:[Object.assign([{transcript:text}],{isFinal:true})]}),question);
  await page.waitForFunction(text=>document.querySelector('#answer').textContent===text,reply);
  await listening();
  await page.evaluate(()=>window.addEventListener('click',e=>{
    const a=e.target.closest('a[data-dot-call]');
    if(a){e.preventDefault();window.opened=a.href}
  }));
  await bar.tap();
  await stopped();
  assert.equal(await page.evaluate(()=>window.opened),dot);
  await $('#reveal').click({position:{x:6,y:6}});
  await $('#voice').click();
  await link('#sheet');
  assert.equal(await $('#sheet #koChoice,#sheet #enChoice,#sheet .sampleVoice').count(),0);
  await close();
  await $('#response [data-do=replay]').click();
  await link('#sheet');
  assert.equal(await $('#sheet #callReply').evaluate(e=>e.value??e.textContent),reply);
  assert.equal(await page.evaluate(()=>window.copied),undefined);
  await $('#sheet #copyCallReply').click();
  assert.equal(await page.evaluate(()=>window.copied),reply);
  await close();
  await $('#input').fill('팡팡아 닷 통화해 줘');
  await $('#send').tap();
  await link('#sheet');
  assert.equal(await $('#sheet #callReply').count(),0);
  assert.deepEqual(commands,[question,question]);
  assert.deepEqual(await calls(),[shortcut,shortcut]);
  assert.deepEqual(await page.evaluate(()=>window.spoken),[]);
  assert.deepEqual(errors,[]);
  await context.close();
  console.log(platform+' Dot handoff, wake isolation, local command, replay and zero synthesized utterances passed');
}

try{
  browser=await chromium.launch({channel:process.env.TEST_CHANNEL||'msedge',headless:true});
  await check('iPad',{width:820,height:1180});
  await check('MacIntel',{width:1194,height:834});
}finally{
  await browser?.close();
  server.close();
}
