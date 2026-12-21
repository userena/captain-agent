import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {createScreenRecorder} from '../public/screen-speech.js';

// The recorder references browser globals directly. Restore original descriptors,
// including Node's navigator getter, even when an assertion fails.
function install(t,globals,cleanup=()=>{}){
  const original=Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  t.after(()=>{
    try{cleanup()}finally{
      for(const [key,descriptor] of original){
        if(descriptor)Object.defineProperty(globalThis,key,descriptor);
        else delete globalThis[key];
      }
    }
  });
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value});
}

function fixture(t,{worklet=true}={}){
  const sheet=new EventTarget(),document=new EventTarget(),window=new EventTarget(),command=new EventTarget();
  const track=new EventTarget(),controls={},requests=[],sent=[],constraints=[],notices=[];
  const stream={getTracks:()=>[track],getAudioTracks:()=>[track]};
  const state={grant:stream,reply:{text:'<i>계산기</i>'},stops:0};
  let panel,processor,changed,recorder;
  document.querySelector=id=>({'#sheet':sheet,'#command':command})[id];
  sheet.querySelector=id=>id==='#screenRecorder'?panel:null;
  track.stop=()=>{state.stops++};
  const navigator={mediaDevices:{async getUserMedia(options){constraints.push(options);return state.grant}}};
  class Observer{
    constructor(callback){changed=callback}
    observe(){}
    disconnect(){changed=null}
  }
  class AudioNode{connect(){}disconnect(){}}
  class WorkletNode extends AudioNode{
    constructor(ctx,name,options){
      super();
      state.worklet={name,options};
      this.port={};
      processor=this;
    }
  }
  window.isSecureContext=true;
  window.AudioWorkletNode=WorkletNode;
  window.AudioContext=class{
    sampleRate=16000;
    audioWorklet=worklet?{async addModule(url){state.module=url}}:null;
    async resume(){}
    async close(){state.closed=true}
    createMediaStreamSource(){return new AudioNode()}
    createScriptProcessor(){return processor=new AudioNode()}
  };
  install(t,{document,window,navigator,MutationObserver:Observer,AudioWorkletNode:WorkletNode},()=>recorder?.stop());
  function modal(title,html){
    sheet.open=true;
    for(const [,id] of html.matchAll(/id="(\w+)"/g))controls['#'+id]={};
    for(const [,action] of html.matchAll(/data-do="(\w+)"/g))controls['[data-do="'+action+'"]']={};
    panel={isConnected:true,dataset:{},querySelector:key=>controls[key]};
  }
  recorder=createScreenRecorder({
    modal,button:(id,label)=>'<button data-do="'+id+'">'+label+'</button>',safe:String,
    close:()=>{sheet.open=false},notify:text=>notices.push(text),onText:text=>sent.push(text),
    async api(endpoint,data,signal){requests.push({endpoint,data,signal});return state.reply}
  });
  function click(action,isTrusted=true){
    controls['[data-do="screenSpeech'+action+'"]'].onclick({isTrusted,stopPropagation(){}});
  }
  // Alternating samples exercise both signed PCM endpoints without a device.
  function blocks(count,volume=0.5){
    const data=Float32Array.from({length:1024},(_,i)=>i%2?-volume:volume);
    for(let i=0;i<count;i++){
      if(worklet)processor.port.onmessage?.({data});
      else processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>data}});
    }
  }
  return {recorder,state,constraints,requests,sent,notices,click,blocks,document,window,sheet,command,
    replace(){panel.isConnected=false;changed?.()},
    get phase(){return panel.dataset.state},get text(){return controls['#screenSpeechText']}};
}

test('the worklet forwards complete mono blocks without playing input audio',async t=>{
  const messages=[];
  let Processor;
  class AudioWorkletProcessor{port={postMessage:data=>messages.push(data.slice())}}
  install(t,{AudioWorkletProcessor,registerProcessor(name,implementation){
    assert.equal(name,'screen-speech');
    Processor=implementation;
  }});
  await import('../public/screen-speech.js?worklet');
  const processor=new Processor(),output=new Float32Array(128);
  for(let n=1;n<=8;n++){
    const input=new Float32Array(128).fill(n/8);
    assert.equal(processor.process([[input]],[[output]]),true);
    assert.equal(messages.length,n===8?1:0);
  }
  assert.equal(messages[0].length,1024);
  assert.equal(messages[0][0],0.125);
  assert.equal(messages[0][1023],1);
  assert.ok(output.every(value=>value===0));
});

test('voice followed by one second of silence yields PCM16LE and an editable draft, never an automatic command',async t=>{
  const f=fixture(t);
  assert.deepEqual(f.constraints,[]);
  await f.recorder.open('ko-KR');
  assert.deepEqual(f.constraints,[{audio:true,video:false}]);
  assert.equal(f.phase,'listening');
  assert.equal(f.state.worklet.options.channelCount,1);
  f.blocks(4);
  f.blocks(16,0); // 1.024 seconds, below the 1.05-second cutoff.
  assert.equal(f.phase,'speech');
  assert.equal(f.requests.length,0);
  f.blocks(1,0);
  await turn();
  assert.equal(f.state.stops,1);
  assert.equal(f.state.closed,true);
  assert.equal(f.requests.length,1);
  const [{endpoint,data}]=f.requests;
  assert.equal(endpoint,'screen-speech');
  assert.equal(data.op,'transcribe');
  assert.equal(data.lang,'ko-KR');
  const pcm=Buffer.from(data.audio,'base64');
  assert.equal(pcm.byteLength,21*1024*2);
  assert.equal(pcm.readInt16LE(0),16384);
  assert.equal(pcm.readInt16LE(2),-16384);
  assert.equal(f.phase,'review');
  assert.equal(f.text.textContent,'<i>계산기</i>');
  assert.equal(f.text.value,f.text.textContent);
  f.text.value='  ';f.text.oninput();f.click('Send');
  f.text.value='  계산기 열어 줘  ';f.text.oninput();f.click('Send',false);
  await turn();
  assert.deepEqual(f.sent,[]);
  f.click('Send');f.click('Send');
  await turn();
  assert.deepEqual(f.sent,['계산기 열어 줘']);
  assert.equal(f.sheet.open,false);
});

test('manual finish on the fallback audio path preserves English and cancel discards the draft',async t=>{
  const f=fixture(t,{worklet:false});
  await f.recorder.open('en-US');
  f.blocks(4,1.2);
  f.click('Finish');
  await turn();
  assert.equal(f.requests[0].data.lang,'en-US');
  const pcm=Buffer.from(f.requests[0].data.audio,'base64');
  assert.equal(pcm.readInt16LE(0),32767);
  assert.equal(pcm.readInt16LE(2),-32768);
  assert.equal(f.phase,'review');
  f.click('Cancel');f.click('Send');
  await turn();
  assert.deepEqual(f.sent,[]);
  assert.equal(f.sheet.open,false);
});

test('twenty seconds of silence stop locally while continuous speech is capped at exactly twenty seconds',async t=>{
  const f=fixture(t);
  await f.recorder.open();
  f.blocks(314,0);
  await turn();
  assert.equal(f.phase,'error');
  assert.equal(f.state.stops,1);
  assert.deepEqual(f.requests,[]);
  f.state.reply={text:''};
  f.click('Retry');
  await turn();
  f.blocks(314);
  await turn();
  assert.equal(f.state.stops,2);
  assert.equal(f.requests.length,1);
  assert.equal(Buffer.from(f.requests[0].data.audio,'base64').length,20*16000*2);
  assert.equal(f.phase,'error');
  f.click('Send');
  await turn();
  assert.deepEqual(f.sent,[]);
});

test('a microphone permission grant that arrives after cancellation releases the stream immediately',async t=>{
  const f=fixture(t),gate=Promise.withResolvers(),stream=f.state.grant;
  f.state.grant=gate.promise;
  const opening=f.recorder.open();
  f.click('Cancel');
  gate.resolve(stream);
  await opening;
  assert.equal(f.state.stops,1);
  assert.equal(f.state.closed,true);
  assert.deepEqual(f.requests,[]);
  assert.deepEqual(f.sent,[]);
});

for(const [reason,cancel] of [
  ['cancel button',f=>f.click('Cancel')],
  ['sheet replacement',f=>f.replace()],
  ['sheet close',f=>{f.sheet.open=false;f.sheet.dispatchEvent(new Event('close'))}],
  ['hidden page',f=>{f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'))}],
  ['page exit',f=>f.window.dispatchEvent(new Event('pagehide'))],
  ['another command',f=>f.command.dispatchEvent(new Event('submit'))]
]){
  test(reason+' aborts transcription and ignores late replies',async t=>{
    const f=fixture(t),gate=Promise.withResolvers();
    f.state.reply=gate.promise;
    await f.recorder.open();
    f.blocks(6);
    f.click('Finish');
    await turn();
    assert.equal(f.phase,'transcribing');
    assert.equal(f.requests[0].signal.aborted,false);
    cancel(f);
    assert.equal(f.requests[0].signal.aborted,true);
    if(reason==='sheet replacement')assert.equal(f.sheet.open,true);
    gate.resolve({text:'늦은 응답'});
    await turn();
    assert.notEqual(f.phase,'review');
    assert.deepEqual(f.sent,[]);
    assert.deepEqual(f.notices,[]);
  });
}
