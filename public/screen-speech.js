const outputRate=16000,seconds=20,quiet=1.05;

// This module runs in the page and in the same-origin AudioWorklet. The
// processor only copies mono input. Its output remains silent.
if(typeof AudioWorkletProcessor!=='undefined'){
  registerProcessor('screen-speech',class extends AudioWorkletProcessor{
    constructor(){
      super();
      this.samples=new Float32Array(1024);
      this.used=0;
    }
    process(inputs){
      const input=inputs[0]?.[0];
      if(input)for(const sample of input){
        this.samples[this.used++]=sample;
        if(this.used===this.samples.length){
          this.port.postMessage(this.samples);
          this.used=0;
        }
      }
      return true;
    }
  });
}

async function encode(samples,rate){
  if(rate!==outputRate){
    const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
    const offline=new Offline(1,Math.floor(samples.length*outputRate/rate),outputRate);
    const source=offline.createBufferSource();
    source.buffer=offline.createBuffer(1,samples.length,rate);
    source.buffer.getChannelData(0).set(samples);
    source.connect(offline.destination);
    source.start();
    samples=(await offline.startRendering()).getChannelData(0);
  }
  const bytes=new Uint8Array(samples.length*2),view=new DataView(bytes.buffer);
  for(let i=0;i<samples.length;i++){
    const sample=Math.max(-1,Math.min(1,samples[i]));
    view.setInt16(i*2,Math.round(sample*(sample<0?32768:32767)),true);
  }
  let binary='';
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}

export function createScreenRecorder({api,modal,notify,button,safe,close,onText}){
  const sheet=document.querySelector('#sheet');
  let active;
  function release(job){
    clearTimeout(job.timer);
    if(job.processor?.port)job.processor.port.onmessage=null;
    else if(job.processor)job.processor.onaudioprocess=null;
    job.processor?.disconnect();
    job.source?.disconnect();
    job.stream?.getTracks().forEach(track=>track.stop());
    job.context?.close().catch(()=>{});
    job.stream=job.source=job.processor=job.context=job.samples=null;
  }
  function stop(){
    const job=active;
    if(!job)return;
    active=null;
    job.observer.disconnect();
    job.controller.abort();
    release(job);
    if(job.panel.isConnected&&sheet.open)close();
  }
  async function open(lang='ko-KR'){
    stop();
    if(document.hidden)return;
    const Audio=window.AudioContext||window.webkitAudioContext;
    if(!Audio||!navigator.mediaDevices?.getUserMedia||!window.isSecureContext)
      return notify('노트북 또는 집 Wi-Fi의 HTTPS 주소에서 마이크를 사용할 수 있어요.');
    lang=lang==='en-US'?'en-US':'ko-KR';
    modal('컴퓨터 유즈 · 음성 요청',`
      <div id="screenRecorder" class="voiceCard" data-state="starting">
        <small>${lang==='en-US'?'English':'한국어'} · 최대 20초</small>
        <strong id="screenSpeechStatus" role="status">마이크를 준비하고 있어요.</strong>
        <textarea id="screenSpeechText" aria-label="인식한 요청 수정" rows="4" maxlength="500" autocomplete="off" spellcheck="false" hidden></textarea>
        <small>음성을 노트북에서 문자로 바꿔요. 아래에서 요청을 확인한 뒤 Codex에 보낼 수 있어요.</small>
        ${button('screenSpeechFinish','듣기 마치기','','primary')}
        ${button('screenSpeechSend','Codex에 요청','','primary')}
        ${button('screenSpeechRetry','다시 말하기','','soft')}
        ${button('screenSpeechCancel','취소','','soft')}
      </div>`);
    const panel=sheet.querySelector('#screenRecorder');
    const status=panel.querySelector('#screenSpeechStatus');
    const result=panel.querySelector('#screenSpeechText');
    const job=active={panel,controller:new AbortController()};
    const {signal}=job.controller;
    const current=()=>active===job&&sheet.open&&panel.isConnected&&!document.hidden;
    const recording=()=>['listening','speech'].includes(panel.dataset.state);
    function bind(name,action){
      const node=panel.querySelector('[data-do="screenSpeech'+name+'"]');
      node.onclick=event=>{
        event.stopPropagation();
        if(event.isTrusted&&current()&&!node.hidden&&!node.disabled)action();
      };
      return node;
    }
    const finishButton=bind('Finish',finish);
    const send=bind('Send',()=>{
      if(panel.dataset.state!=='review')return;
      const text=result.value.trim();
      if(!text||text.length>500)return notify('요청할 내용을 500자 이내로 입력해 주세요.');
      stop();
      Promise.resolve().then(()=>onText(text)).catch(()=>notify('Codex에 요청을 전달하지 못했어요.'));
    });
    result.oninput=()=>{send.disabled=!result.value.trim()};
    const retry=bind('Retry',()=>open(lang));
    bind('Cancel',stop);
    function state(name,message){
      panel.dataset.state=name;
      status.textContent=message;
      finishButton.hidden=!recording();
      send.hidden=result.hidden=name!=='review';
      retry.hidden=!['review','error'].includes(name);
    }
    function fail(message){
      if(!current())return;
      state('error',message);
      release(job);
    }
    state('starting','마이크를 준비하고 있어요.');
    job.observer=new MutationObserver(()=>{if(active===job&&!current())stop()});
    job.observer.observe(sheet,{childList:true,subtree:true,attributes:true,attributeFilter:['open']});
    sheet.addEventListener('close',()=>{if(!sheet.open)stop()},{signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()},{signal});
    window.addEventListener('pagehide',stop,{signal});
    document.querySelector('#command')?.addEventListener('submit',stop,{capture:true,signal});

    let count=0,lastVoice=0,voiced=0,rate;
    async function finish(){
      if(!current()||!recording())return;
      if(!lastVoice||voiced<rate*0.1)return fail('목소리가 잘 들리지 않았어요. 마이크 가까이에서 다시 말해 주세요.');
      state('transcribing','노트북에서 말을 글로 옮기고 있어요.');
      const samples=job.samples.subarray(0,count);
      release(job);
      try{
        const audio=await encode(samples,rate);
        if(!current())return;
        const reply=await api('screen-speech',{op:'transcribe',lang,audio},signal);
        if(!current())return;
        const text=typeof reply?.text==='string'?reply.text.trim():'';
        if(!text)return fail('인식한 문장이 없어요. 다시 말해 주세요.');
        // Keep the original as inert text. Only the reviewed, edited value
        // is read when the user explicitly presses the send button.
        result.textContent=text;
        result.value=text;
        state('review','잘못 들은 부분을 고친 뒤 요청해 주세요.');
      }catch(error){
        if(current())fail(error.message||'노트북에서 음성을 인식하지 못했어요.');
      }
    }
    function capture(chunk){
      if(!current()||!recording())return;
      const n=Math.min(chunk.length,job.samples.length-count);
      job.samples.set(chunk.subarray(0,n),count);
      count+=n;
      let energy=0;
      for(let i=0;i<n;i++)energy+=chunk[i]*chunk[i];
      if(energy>n*0.008**2){
        voiced+=n;
        lastVoice=count;
        if(panel.dataset.state!=='speech'&&voiced>=rate*0.1)state('speech','듣고 있어요. 잠시 멈추면 마칠게요.');
      }
      if(count>=job.samples.length||voiced>=rate*0.1&&count-lastVoice>=rate*quiet)void finish();
    }

    try{
      const ctx=job.context=new Audio();
      // Resume in the user's tap. A permission prompt may resolve after
      // cancellation, in which case its newly granted tracks must stop too.
      const pending=navigator.mediaDevices.getUserMedia({audio:true,video:false}).then(stream=>{
        if(!current()||panel.dataset.state!=='starting'){
          stream.getTracks().forEach(track=>track.stop());
          return;
        }
        job.stream=stream;
        job.timer=setTimeout(()=>{
          if(recording())void finish();
          else fail('마이크를 시작할 수 없어요. 다시 시도해 주세요.');
        },seconds*1000);
        stream.getAudioTracks()[0]?.addEventListener('ended',()=>{
          if(job.stream===stream)fail('마이크 연결이 끊겼어요.');
        },{once:true,signal});
      });
      await Promise.all([pending,ctx.resume()]);
      if(!current()||!job.stream)return;
      rate=ctx.sampleRate;
      job.samples=new Float32Array(seconds*rate);
      job.source=ctx.createMediaStreamSource(job.stream);
      if(ctx.audioWorklet&&window.AudioWorkletNode){
        await ctx.audioWorklet.addModule(import.meta.url);
        if(!current()||!job.stream)return;
        job.processor=new AudioWorkletNode(ctx,'screen-speech',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]});
        job.processor.port.onmessage=event=>capture(event.data);
      }else{
        job.processor=ctx.createScriptProcessor(1024,1,1);
        job.processor.onaudioprocess=event=>capture(event.inputBuffer.getChannelData(0));
      }
      job.source.connect(job.processor);
      job.processor.connect(ctx.destination);
      state('listening','지금 말씀하세요.');
    }catch(error){
      fail(error.name==='NotAllowedError'?'마이크 사용을 허용한 뒤 다시 시도해 주세요.':'마이크를 시작하지 못했어요. 연결과 권한을 확인해 주세요.');
    }
  }
  return {open,stop};
}
