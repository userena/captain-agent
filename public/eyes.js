import {measureView} from './device-senses.js';
const cancelled=()=>new DOMException('카메라 요청을 취소했어요.','AbortError');
const ready=video=>video.readyState>=2&&video.videoWidth>0&&video.videoHeight>0;

function inline(video,stream){
  video.muted=video.defaultMuted=video.autoplay=video.playsInline=true;
  video.setAttribute('playsinline','');
  video.srcObject=stream;
}

// A permission grant can arrive well before the first decoded frame on iPad.
function waitForFrame(video,signal,play=false){
  return new Promise((resolve,reject)=>{
    let playing=!play;
    const events=['loadeddata','canplay','playing','resize'];
    const finish=error=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      for(const name of events)video.removeEventListener(name,check);
      error?reject(error):resolve();
    };
    const abort=()=>finish(cancelled());
    const check=()=>{if(playing&&ready(video))finish()};
    const timer=setTimeout(()=>finish(new Error('카메라 화면을 불러오지 못했어요. 다시 켜 주세요.')),8000);
    signal.addEventListener('abort',abort,{once:true});
    for(const name of events)video.addEventListener(name,check);
    if(play)Promise.resolve().then(()=>video.play()).then(()=>{playing=true;check()},finish);
    else check();
  });
}

// The movement gesture uses adjacent samples. A live scene change must
// persist across two samples relative to the last stable view.
function motionTimer(documentRef,video,track,onMotion,getLive){
  const canvas=documentRef.createElement('canvas');
  canvas.width=24;canvas.height=18;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)return;
  let previous,last=-Infinity;
  return setInterval(()=>{
    if(documentRef.hidden||track.muted||!ready(video)){previous=null;return}
    let pixels;
    try{
      ctx.drawImage(video,0,0,24,18);
      pixels=ctx.getImageData(0,0,24,18).data;
    }catch{return}
    const before=previous;
    previous=pixels;
    getLive()?.compare(pixels);
    if(!before||Date.now()-last<3000)return;
    let changed=0,x=0,y=0;
    for(let i=0;i<pixels.length;i+=4){
      const diff=Math.abs(pixels[i]-before[i])+Math.abs(pixels[i+1]-before[i+1])+Math.abs(pixels[i+2]-before[i+2]);
      if(diff>110){changed++;x+=(i/4)%24;y+=Math.floor(i/96)}
    }
    if(changed>24*18*.2){last=Date.now();onMotion({x:x/changed/23,y:y/changed/17})}
  },360);
}

function encode(canvas){
  for(const quality of [.94,.89,.83,.77]){
    const url=canvas.toDataURL('image/jpeg',quality);
    if(url.startsWith('data:image/jpeg;base64,')&&url.length<=1500000)return url;
  }
  throw new Error('카메라 화면이 너무 커요.');
}

// Store a few seconds of the live stream as small, unencoded canvases.
// Reuse them on iPad and never pass frames to storage or a network callback.
function liveWindow(documentRef,video,track,onSceneChange){
  const controller=new AbortController();
  const frames=[];
  let baseline,shifted=false;
  function clear(){
    for(const frame of frames)frame.canvas.width=frame.canvas.height=0;
    frames.length=0;
    baseline=null;
    shifted=false;
  }
  function compare(pixels){
    if(!baseline){baseline=pixels;return}
    let changed=0;
    for(let i=0;i<pixels.length;i+=4){
      const diff=Math.abs(pixels[i]-baseline[i])+Math.abs(pixels[i+1]-baseline[i+1])+Math.abs(pixels[i+2]-baseline[i+2]);
      if(diff>110)changed++;
    }
    if(changed<=24*18*.15){shifted=false;return}
    if(!shifted){shifted=true;return}
    baseline=pixels;
    shifted=false;
    onSceneChange();
  }
  function size(){
    const scale=Math.min(1,768/Math.max(video.videoWidth,video.videoHeight));
    const width=Math.max(1,Math.round(video.videoWidth*scale));
    const height=Math.max(1,Math.round(video.videoHeight*scale));
    const latest=frames.at(-1);
    // Never mix orientations or draw old content after a suspended timer.
    if(latest&&(latest.canvas.width!==width||latest.canvas.height!==height||Date.now()-latest.at>2000))clear();
    return {width,height};
  }
  function sample(){
    if(documentRef.hidden||track.muted||track.readyState==='ended'||!ready(video)){clear();return}
    const {width,height}=size();
    const canvas=frames.length===4?frames.shift().canvas:documentRef.createElement('canvas');
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height}
    try{
      canvas.getContext('2d').drawImage(video,0,0,width,height);
      frames.push({canvas,at:Date.now()});
    }catch{canvas.width=canvas.height=0;clear()}
  }
  async function capture(){
    await waitForFrame(video,controller.signal);
    if(controller.signal.aborted||documentRef.hidden)throw cancelled();
    if(track.muted||track.readyState==='ended'){
      clear();
      throw new Error('카메라 화면이 멈췄어요. 다시 켜 주세요.');
    }
    const {width,height}=size();
    // A fresh view always comes last. Skip a nearly simultaneous timer
    // sample; pad from the oldest available view when just starting.
    const now=Date.now();
    const views=frames.filter(f=>now-f.at>=450&&now-f.at<4000).slice(-3).map(f=>f.canvas);
    views.push(video);
    while(views.length<4)views.unshift(views[0]);
    const sheet=documentRef.createElement('canvas');
    sheet.width=width*2;sheet.height=height*2;
    try{
      const ctx=sheet.getContext('2d');
      views.forEach((source,i)=>ctx.drawImage(source,(i%2)*width,Math.floor(i/2)*height,width,height));
      return encode(sheet);
    }catch{throw new Error('실시간 화면을 준비하지 못했어요. 다시 시도해 주세요.')}
    finally{sheet.width=sheet.height=0}
  }
  track.addEventListener('mute',clear,{signal:controller.signal});
  sample();
  const timer=setInterval(sample,1000);
  return {capture,compare,dispose(){controller.abort();clearInterval(timer);clear()}};
}

export function createEyes({onChange=()=>{},onMotion=()=>{},onSceneChange=()=>{},windowRef=window,documentRef=document}={}){
  let session,preview,facing='user';
  function attachPreview(node){
    if(preview)preview.srcObject=null;
    preview=node;
    if(!node||!session?.active)return;
    inline(node,session.stream);
    node.play()?.catch(()=>{});
  }
  function stop(){
    const old=session;
    if(!old)return;
    stopLive();
    session=null;
    old.controller.abort();
    clearInterval(old.timer);
    for(const track of old.stream?.getTracks()??[])track.stop();
    if(old.video)old.video.srcObject=null;
    if(preview)preview.srcObject=null;
    if(old.active)onChange({active:false,facing});
  }
  documentRef.addEventListener('visibilitychange',()=>{if(documentRef.hidden)stop()});
  windowRef.addEventListener('pagehide',stop);

  async function start(side='user'){
    if(!windowRef.isSecureContext)throw new Error('카메라는 노트북에서 설정한 HTTPS 주소로 열어 주세요.');
    const media=windowRef.navigator?.mediaDevices;
    if(!media?.getUserMedia)throw new Error('이 브라우저에서 카메라를 사용할 수 없어요. Safari나 Chrome에서 열어 주세요.');
    if(!['user','environment'].includes(side))throw new Error('전면 또는 후면 카메라를 선택해 주세요.');
    if(documentRef.hidden)throw new Error('화면을 연 뒤 카메라를 켜 주세요.');
    stop();
    const job=session={controller:new AbortController()};
    const {signal}=job.controller;
    try{
      const pending=media.getUserMedia({audio:false,video:{
        facingMode:{ideal:side},width:{ideal:1280},height:{ideal:720}
      }});
      // The browser's permission prompt has no cancellation API. Release
      // this caller immediately and still clean up any late permission grant.
      const stopped=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(cancelled()),{once:true}));
      await Promise.race([pending.then(stream=>{
        if(signal.aborted){for(const track of stream.getTracks())track.stop()}
        else job.stream=stream;
      }),stopped]);
      if(signal.aborted||documentRef.hidden)throw cancelled();
      const stream=job.stream;
      const [track]=stream.getVideoTracks();
      if(!track||track.readyState==='ended')throw new Error();
      track.addEventListener('ended',()=>{if(session===job)stop()},{once:true,signal});
      job.track=track;
      const video=job.video=documentRef.createElement('video');
      inline(video,stream);
      await waitForFrame(video,signal,true);
      if(signal.aborted||documentRef.hidden||track.readyState==='ended')throw cancelled();
      const actual=track.getSettings?.().facingMode;
      facing=['user','environment'].includes(actual)?actual:side;
      job.active=true;
      job.timer=motionTimer(documentRef,video,track,onMotion,()=>job.live);
      attachPreview(preview);
      onChange({active:true,facing});
    }catch(error){
      if(signal.aborted)throw cancelled();
      stop();
      if(error?.name==='NotAllowedError'||error?.name==='SecurityError')
        throw new Error('카메라 권한을 허용한 뒤 다시 켜 주세요. Safari에서는 웹사이트 설정에서 확인할 수 있어요.');
      throw new Error('카메라를 켜지 못했어요. 다른 앱에서 사용 중인지 확인하고 다시 시도해 주세요.');
    }
  }

  function startLive(){
    if(!session?.active||documentRef.hidden)throw new Error('먼저 카메라를 켜 주세요.');
    session.live??=liveWindow(documentRef,session.video,session.track,onSceneChange);
  }
  function stopLive(){
    if(!session?.live)return;
    session.live.dispose();
    session.live=null;
  }
  async function captureLive(){
    if(!session?.live)throw new Error('먼저 실시간 보기를 켜 주세요.');
    return session.live.capture();
  }
  function measure(){
    if(!session?.active||session.track.muted||session.track.readyState==='ended')throw Error('먼저 “아이패드에서만 봐”라고 말해 주세요.');
    return measureView(session.video,documentRef);
  }

  async function capture(){
    const job=session;
    if(!job?.active)throw new Error('먼저 카메라를 켜 주세요.');
    const {video,track,controller}=job;
    await waitForFrame(video,controller.signal);
    if(session!==job||documentRef.hidden)throw cancelled();
    if(track.muted||track.readyState==='ended')throw new Error('카메라 화면이 멈췄어요. 다시 켜 주세요.');
    const scale=Math.min(1,1280/Math.max(video.videoWidth,video.videoHeight));
    const canvas=documentRef.createElement('canvas');
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
    canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    try{
      // Always encode the same source frame, independent of preview mirroring.
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
      return encode(canvas);
    }catch{/* Report a single recoverable camera error below. */}
    finally{canvas.width=canvas.height=0}
    throw new Error('화면 한 장을 준비하지 못했어요. 다시 시도해 주세요.');
  }
  return {start,stop,measure,capture,startLive,stopLive,captureLive,attachPreview,
    get live(){return !!session?.live},get active(){return !!session?.active},get facing(){return facing}};
}
