import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { createDesktopReview } from '../server/desktop-review.mjs';

const task={target:'dot',text:'안녕하세요',caller:'guest:192.168.1.3'};
function fixture(callback=()=>({stdout:'6'})){
  let time=0;
  const calls=[];
  function run(file,args,options){
    const stdin=new PassThrough();
    calls.push({file,args,options,stdin});
    return Object.assign(Promise.resolve().then(callback),{child:{stdin}});
  }
  return {calls,advance:ms=>{time+=ms},review:createDesktopReview({run,now:()=>time})};
}

test('only fixed PowerShell is executable and the request is literal UTF-8 data',async()=>{
  const {review,calls}=fixture();
  const text='서울 여행 자료 "초안" $(Get-Date) && %HOME%';
  const signal=new AbortController().signal;
  assert.equal(await review({...task,text,signal}),true);
  const [{file,args,options,stdin}]=calls;
  assert.match(file,/\\System32\\WindowsPowerShell\\v1\.0\\powershell.exe$/i);
  assert.deepEqual(args.slice(0,-1),['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command']);
  assert.match(args.at(-1),/Popup\(\$message,55,.*4\+32\+256\+4096/);
  assert.match(args.at(-1),/OpenStandardInput/);
  assert.doesNotMatch(args.join(' '),/Get-Date|HOME|192\.168\.1\.3|Invoke-Expression/i);
  assert.equal(options.shell,false);
  assert.equal(options.windowsHide,true);
  assert.equal(options.signal,signal);
  assert.equal(options.timeout,60_000);
  const shown=stdin.read().toString('utf8');
  assert.match(shown,/ChatGPT Dot/);
  assert.match(shown,/192\.168\.1\.3/);
  assert.match(shown,/결과를 요청한 기기로/);
  assert.ok(shown.replaceAll('\r\n    │ ','').includes(text));
  for(const target of ['computer','codex']){
    assert.equal(await review({...task,target,text:'한'.repeat(320)}),true);
    const call=calls.at(-1);
    assert.deepEqual(call.args,args);
    const prompt=call.stdin.read().toString('utf8');
    assert.match(prompt,target==='computer'?/컴퓨터 유즈/:/Codex/);
    assert.ok(prompt.replaceAll('\r\n    │ ','').includes('한'.repeat(320)));
  }
});

test('only explicit Yes grants one task, cancellation and failures deny',async()=>{
  for(const stdout of ['7','-1','',undefined,'true','6\n7','OK']){
    const {review}=fixture(()=>({stdout}));
    assert.equal(await review(task),false);
  }
  const broken=fixture(()=>{throw new Error('private')});
  assert.equal(await broken.review(task),false);
  const expired=fixture(()=>{expired.advance(60_000);return {stdout:'6'}});
  assert.equal(await expired.review(task),false);
  const abort=new AbortController();
  const stopped=fixture(()=>{abort.abort();return {stdout:'6'}});
  assert.equal(await stopped.review({...task,signal:abort.signal}),false);
  assert.equal(await stopped.review({...task,signal:abort.signal}),false);
  assert.equal(stopped.calls.length,1);
});

test('invalid, invisible, multiline, oversized or unsupported requests never launch a process',async()=>{
  const {review,calls}=fixture();
  for(const text of [null,'',' ','\0','A'.repeat(321),'첫줄\n두 번째','A\u202eB','A\u200bB','A\u00adB',
    'A\u2028B','a\ufeffb','a\u034fb','a\u0300\u0301\u0302b','앞     뒤','a\ud800b']){
    assert.equal(await review({...task,text}),false);
  }
  for(const target of ['youtube','constructor',undefined])assert.equal(await review({...task,target}),false);
  assert.equal(await review({...task,caller:''}),false);
  assert.equal(calls.length,0);
});

test('a single dialog is allowed at a time and per-device and global limits apply',async()=>{
  const {review,calls,advance}=fixture();
  const first=review(task);
  assert.equal(await review({...task,caller:'different'}),false);
  assert.equal(await first,true);
  assert.equal(await review(task),true);
  assert.equal(await review(task),true);
  assert.equal(await review(task),false);
  for(const caller of ['A','B','C'])assert.equal(await review({...task,caller}),true);
  assert.equal(await review({...task,caller:'D'}),false);
  assert.equal(calls.length,6);
  advance(60_000);
  assert.equal(await review(task),true);
});
