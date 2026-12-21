import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {createScreenSpeech} from '../server/screen-speech.mjs';

const directory=resolve('fixture');
const python=resolve('fixture','python.exe');
const pcm=Buffer.alloc(32000);
for(let i=0;i<pcm.length;i+=4)pcm.writeInt16LE(-1200,i);
const request={op:'transcribe',lang:'ko-KR',audio:pcm.toString('base64')};
const status={op:'status'};
const response={text:' 계산기를 열어 주세요 ',confidence:0.73};

function fixture({result=response,hold=false,...overrides}={}){
  const calls=[];
  const speech=createScreenSpeech({directory,read:async()=>JSON.stringify({python}),
    inspect:async()=>({isFile:()=>true,size:190085487}),
    run(file,args,options,callback){
      const stdin=new PassThrough();
      const call={file,args,options,finish:()=>callback(null,JSON.stringify(result))};
      calls.push(call);
      stdin.on('data',data=>{call.input=data});
      if(hold)options.signal?.addEventListener('abort',()=>callback(new Error('private')));
      else queueMicrotask(call.finish);
      return {stdin};
    },...overrides});
  return {speech,calls};
}

test('status checks the local installation without running a worker or exposing paths',async()=>{
  const {speech,calls}=fixture();
  assert.deepEqual(await speech(status),{ready:true});
  assert.equal(calls.length,0);
  for(const overrides of [
    {read:async()=>JSON.stringify({python:'python'})},
    {read:async()=>JSON.stringify({python:resolve('other.exe')})},
    {read:async()=>'{invalid'},
    {inspect:async()=>({isFile:()=>true,size:34})},
    {inspect:async path=>({isFile:()=>!path.includes('1.5.1.dist-info'),size:190085487})}
  ]){
    const bad=fixture(overrides);
    assert.deepEqual(await bad.speech(status),{ready:false});
    await assert.rejects(bad.speech(request),/설정/);
    assert.equal(bad.calls.length,0);
  }
});

test('only binary PCM reaches stdin and the isolated worker receives fixed language arguments',async()=>{
  const {speech,calls}=fixture();
  for(const lang of ['ko-KR','en-US']){
    assert.deepEqual(await speech({...request,lang,python:'other.exe',args:['private']}),{text:response.text.trim()});
    const {file,args,options,input}=calls.at(-1);
    assert.equal(file,python);
    assert.deepEqual(args,['-I','-B','-X','utf8',resolve('server/screen-transcribe.py'),lang.slice(0,2)]);
    assert.equal(options.cwd,join(directory,'screen-speech'));
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.equal(options.timeout,45000);
    assert.equal(options.maxBuffer,65536);
    assert.deepEqual(input,pcm);
  }
});

test('rejects malformed input and short-circuits silence, constant bias and clicks',async()=>{
  const {speech,calls}=fixture();
  for(const audio of [null,1,'','A!AA','AB==','AAA=\n','AAAA',Buffer.alloc(640002).toString('base64')]){
    await assert.rejects(speech({...request,audio}),/PCM16/);
  }
  await assert.rejects(speech({...request,lang:'en-US -c'}),/지원/);
  await assert.rejects(speech({...request,op:'command'}),/지원/);
  for(const raw of [Buffer.alloc(640000),Buffer.alloc(32000,10),Buffer.concat([pcm.subarray(0,320),Buffer.alloc(12000)])]){
    assert.deepEqual(await speech({...request,audio:raw.toString('base64')}),{text:''});
  }
  assert.equal(calls.length,0);
});

test('ambiguous, oversized and control-bearing results are dropped without returning diagnostics',async()=>{
  for(const result of [{confidence:0.4},{confidence:null},{confidence:2},{text:'x'.repeat(501)},{text:'a\nb'}]){
    const {speech}=fixture({result:{...response,...result}});
    assert.deepEqual(await speech(request),{text:''});
  }
  const {speech}=fixture({run(){throw new Error('private path')}});
  await assert.rejects(speech(request),error=>!error.message.includes('private'));
});

test('a single in-flight transcription can be cancelled and its slot reused',async()=>{
  const {speech,calls}=fixture({hold:true});
  const controller=new AbortController();
  const pending=speech(request,{signal:controller.signal});
  await assert.rejects(speech(request),/이전/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls[0].options.signal,controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(speech(request,{signal:controller.signal}),{name:'AbortError'});
  const next=speech(request);
  await new Promise(resolve=>setImmediate(resolve));
  calls[1].finish();
  assert.deepEqual(await next,{text:response.text.trim()});
});

test('worker starts are bounded over a rolling minute',async()=>{
  let time=0;
  const {speech,calls}=fixture({now:()=>time});
  for(let i=0;i<10;i++)await speech(request);
  time=59999;
  await assert.rejects(speech(request),/많아요/);
  time++;
  await speech(request);
  assert.equal(calls.length,11);
});
