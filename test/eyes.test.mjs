import assert from 'node:assert/strict';
import test from 'node:test';
import {createEyes} from '../public/eyes.js';

function stream(facing='user'){
  const track=Object.assign(new EventTarget(),{
    readyState:'live',getSettings:()=>({facingMode:facing}),
    stop(){this.readyState='ended'},
  });
  return {track,getTracks:()=>[track],getVideoTracks:()=>[track]};
}

function video(){
  return Object.assign(new EventTarget(),{
    readyState:3,videoWidth:1920,videoHeight:1080,srcObject:null,paused:true,
    setAttribute(){},play(){this.paused=false;return Promise.resolve()},pause(){this.paused=true},
  });
}

function setup(t){
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:10000});
  const env={camera:stream(),changes:[],motion:0,scenes:0,frames:[],videos:[],light:0,requests:[],samples:0,canvases:[]};
  const windowRef=Object.assign(new EventTarget(),{
    isSecureContext:true,navigator:{mediaDevices:{
      async getUserMedia(options){env.requests.push(options);return env.camera},
    }},
  });
  const documentRef=Object.assign(new EventTarget(),{
    hidden:false,
    createElement(tag){
      if(tag==='video'){
        const node=video();
        env.videos.push(node);
        return node;
      }
      assert.equal(tag,'canvas');
      const views=[];
      const context={
        drawImage(source,x,y,width,height){
          this.source=source;
          canvas.value=source.videoWidth?env.light:source.value;
          views.push([canvas.value,x,y,width,height]);
        },
        getImageData(x,y,w,h){
          env.samples++;
          const data=new Uint8ClampedArray(w*h*4);
          for(let i=0;i<data.length;i+=4){
            data[i]=data[i+1]=data[i+2]=i<data.length/2?env.light:0;
            data[i+3]=255;
          }
          return {data};
        },
      };
      const canvas={getContext:()=>context,toDataURL(type){
        env.frames.push({type,width:this.width,height:this.height,source:context.source,views});
        return 'data:'+type+';base64,'+(env.oversize?'A'.repeat(1500004):'/9j/2Q==');
      }};
      env.canvases.push(canvas);
      return canvas;
    },
  });
  const eyes=createEyes({windowRef,documentRef,onChange:state=>env.changes.push(state),
    onMotion:()=>env.motion++,onSceneChange:()=>env.scenes++});
  t.after(()=>eyes.stop());
  return Object.assign(env,{eyes,documentRef,windowRef});
}

test('camera opens only on request, with no audio, and the preview shares one stream',async t=>{
  const {eyes,camera,changes,requests}=setup(t);
  const preview=video();
  eyes.attachPreview(preview);
  assert.equal(requests.length,0);
  await assert.rejects(eyes.capture(),/[가-힣]/);
  await eyes.start();
  assert.equal(requests.length,1);
  assert.equal(requests[0].audio,false);
  assert.equal(requests[0].video.facingMode.ideal,'user');
  assert.equal(eyes.active,true);
  assert.equal(eyes.facing,'user');
  assert.equal(changes.at(-1).active,true);
  assert.equal(preview.srcObject,camera);
  assert.ok(preview.playsInline&&preview.muted);
  eyes.attachPreview(null);
  assert.equal(preview.srcObject,null);
  assert.equal(camera.track.readyState,'live');
  eyes.stop();
  assert.equal(eyes.active,false);
  assert.equal(changes.at(-1).active,false);
  assert.equal(camera.track.readyState,'ended');
});

test('permission errors stay readable and insecure origins never open a camera',async t=>{
  const {eyes,windowRef,requests}=setup(t);
  windowRef.isSecureContext=false;
  await assert.rejects(eyes.start(),/HTTPS/);
  assert.equal(requests.length,0);
  windowRef.isSecureContext=true;
  windowRef.navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('private','NotAllowedError')};
  await assert.rejects(eyes.start(),err=>/[가-힣]/.test(err.message)&&!err.message.includes('private'));
  assert.equal(eyes.active,false);
});

test('a delayed permission result cannot replace a more recent camera selection',async t=>{
  const env=setup(t);
  const late=Promise.withResolvers(),front=stream(),rear=stream('environment');
  env.camera=late.promise;
  const first=assert.rejects(env.eyes.start('user'),{name:'AbortError'});
  env.camera=rear;
  await env.eyes.start('environment');
  assert.equal(env.requests.at(-1).video.facingMode.ideal,'environment');
  await first;
  late.resolve(front);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(front.track.readyState,'ended');
  assert.equal(rear.track.readyState,'live');
  assert.equal(env.eyes.active,true);
  assert.equal(env.eyes.facing,'environment');
});

test('pagehide cancels a pending camera request even when permission arrives later',async t=>{
  const env=setup(t),pending=Promise.withResolvers(),front=stream();
  env.camera=pending.promise;
  const result=assert.rejects(env.eyes.start(),{name:'AbortError'});
  env.windowRef.dispatchEvent(new Event('pagehide'));
  await result;
  pending.resolve(front);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(front.track.readyState,'ended');
  assert.equal(env.eyes.active,false);
});

test('a camera that fails to start playback closes the stream, even after the first frame',async t=>{
  const env=setup(t);
  const blocked=video();
  blocked.play=async function(){
    this.dispatchEvent(new Event('loadeddata'));
    throw new DOMException('private','NotAllowedError');
  };
  env.documentRef.createElement=()=>blocked;
  await assert.rejects(env.eyes.start(),/권한/);
  assert.equal(env.camera.track.readyState,'ended');
  assert.equal(env.eyes.active,false);
  assert.equal(blocked.srcObject,null);
});

test('hidden pages and ended tracks release previews, stop sampling and never auto-restart',async t=>{
  const {eyes,camera,windowRef,documentRef,requests}=setup(t);
  const preview=video();
  await eyes.start();
  eyes.attachPreview(preview);
  documentRef.hidden=true;
  documentRef.dispatchEvent(new Event('visibilitychange'));
  assert.equal(eyes.active,false);
  assert.equal(preview.srcObject,null);
  assert.equal(camera.track.readyState,'ended');
  documentRef.hidden=false;
  documentRef.dispatchEvent(new Event('visibilitychange'));
  assert.equal(requests.length,1);
  const rear=stream('environment');
  windowRef.navigator.mediaDevices.getUserMedia=async()=>rear;
  await eyes.start('environment');
  rear.track.stop();
  rear.track.dispatchEvent(new Event('ended'));
  assert.equal(eyes.active,false);
  assert.equal(preview.srcObject,null);
});

test('movement stays local, rate-limited and does not encode a photo',async t=>{
  const env=setup(t);
  await env.eyes.start();
  const tick=()=>t.mock.timers.tick(360);
  tick();
  env.light=250;
  tick();
  assert.equal(env.motion,1);
  env.light=0;
  tick();
  assert.equal(env.motion,1);
  t.mock.timers.tick(3000);
  env.light=250;
  tick();
  assert.equal(env.motion,2);
  assert.ok(env.samples<=13);
  assert.deepEqual(env.frames,[]);
  env.eyes.stop();
  const before=env.samples;
  t.mock.timers.tick(4000);
  assert.equal(env.samples,before);
});

test('a muted camera cannot leak a stale frame and small brightness changes stay quiet',async t=>{
  const env=setup(t);
  await env.eyes.start();
  t.mock.timers.tick(360);
  env.light=8;
  t.mock.timers.tick(360);
  assert.equal(env.motion,0);
  env.camera.track.muted=true;
  env.light=240;
  const before=env.samples;
  t.mock.timers.tick(3600);
  assert.equal(env.samples,before);
  await assert.rejects(env.eyes.capture(),/[가-힣]/);
  assert.equal(env.frames.length,0);
  assert.equal(env.motion,0);
});

test('only requested JPEGs are encoded, with bounded dimensions in both orientations',async t=>{
  const env=setup(t);
  await env.eyes.start();
  const cameraVideo=env.videos.find(node=>node.srcObject===env.camera);
  assert.ok(cameraVideo.playsInline&&cameraVideo.muted);
  assert.equal(env.frames.length,0);
  for(const [w,h] of [[1920,1080],[1080,1920],[640,480]]){
    cameraVideo.videoWidth=w;
    cameraVideo.videoHeight=h;
    const data=await env.eyes.capture();
    assert.match(data,/^data:image\/jpeg;base64,/);
    assert.ok(data.length<=1500000);
    const frame=env.frames.at(-1);
    assert.equal(frame.source,cameraVideo);
    assert.equal(frame.width/frame.height,w/h);
    assert.equal(Math.max(frame.width,frame.height),Math.min(1280,Math.max(w,h)));
  }
  env.oversize=true;
  await assert.rejects(env.eyes.capture(),/[가-힣]/);
});

test('a capture waiting on video readiness cannot outlive stop',async t=>{
  const {eyes,videos,camera,frames}=setup(t);
  await eyes.start();
  const node=videos.find(v=>v.srcObject===camera);
  node.readyState=1;
  const outcome=assert.rejects(eyes.capture(),/[가-힣]/);
  eyes.stop();
  node.readyState=3;
  node.dispatchEvent(new Event('loadeddata'));
  t.mock.timers.tick(6000);
  await outcome;
  assert.equal(frames.length,0);
});

test('live view samples locally, reuses four buffers and orders recent video before the latest view',async t=>{
  const env=setup(t),{eyes,frames,canvases}=env;
  assert.throws(()=>eyes.startLive(),/카메라/);
  await eyes.start('environment');
  await assert.rejects(eyes.captureLive(),/실시간/);
  env.light=1;
  eyes.startLive();
  eyes.startLive();
  assert.equal(eyes.live,true);
  assert.equal(env.requests.length,1);
  assert.equal(env.requests[0].audio,false);
  const values=()=>frames.at(-1).views.map(view=>view[0]);
  env.light=2;
  assert.match(await eyes.captureLive(),/^data:image\/jpeg;base64,/);
  assert.deepEqual(values(),[2,2,2,2]);
  for(let i=3;i<=12;i++){
    env.light=i;
    t.mock.timers.tick(1000);
  }
  assert.equal(canvases.filter(c=>c.width>24).length,4);
  assert.equal(frames.length,1);
  env.light=13;
  await eyes.captureLive();
  assert.deepEqual(values(),[9,10,11,13]);
  assert.deepEqual(frames.at(-1).views.map(v=>v.slice(1,3)),[[0,0],[768,0],[0,432],[768,432]]);
  assert.equal(frames.at(-1).width,1536);
  assert.equal(frames.at(-1).height,864);
  t.mock.timers.tick(500);
  await eyes.captureLive();
  assert.deepEqual(values(),[10,11,12,13]);
  Object.assign(env.videos[0],{videoWidth:1080,videoHeight:1920});
  env.light=14;
  await eyes.captureLive();
  assert.deepEqual(values(),[14,14,14,14]);
  assert.equal(frames.at(-1).width,864);
  assert.equal(frames.at(-1).height,1536);
  env.oversize=true;
  await assert.rejects(eyes.captureLive(),/실시간/);
  eyes.stopLive();
  assert.ok(eyes.active&&!eyes.live);
  t.mock.timers.tick(5000);
  assert.equal(canvases.filter(c=>c.width>24).length,0);
});

test('a scene must persist for two motion samples to notify and no image is encoded',async t=>{
  const env=setup(t);
  await env.eyes.start();
  env.eyes.startLive();
  const tick=light=>{env.light=light;t.mock.timers.tick(360)};
  tick(0);tick(220);tick(0);
  assert.equal(env.scenes,0);
  tick(200);tick(210);tick(204);tick(198);
  assert.equal(env.scenes,1);
  tick(15);tick(10);
  assert.equal(env.scenes,2);
  env.eyes.stopLive();
  tick(230);tick(230);
  assert.equal(env.scenes,2);
  assert.equal(env.frames.length,0);
});

test('mute, stop, lens switch and hiding discard prior live samples and abort pending captures',async t=>{
  const env=setup(t),{eyes,camera,documentRef,frames}=env;
  const buffers=()=>env.canvases.filter(c=>c.width>24);
  await eyes.start();
  eyes.startLive();
  t.mock.timers.tick(2000);
  camera.track.muted=true;
  camera.track.dispatchEvent(new Event('mute'));
  assert.equal(buffers().length,0);
  await assert.rejects(eyes.captureLive(),/멈췄어요/);
  assert.equal(frames.length,0);
  env.light=180;
  camera.track.muted=false;
  await eyes.captureLive();
  assert.deepEqual(frames.at(-1).views.map(v=>v[0]),[180,180,180,180]);
  env.videos[0].readyState=1;
  const pending=assert.rejects(eyes.captureLive(),{name:'AbortError'});
  eyes.stopLive();
  await pending;
  env.videos[0].readyState=3;
  eyes.startLive();
  env.camera=stream('environment');
  await eyes.start('environment');
  assert.ok(eyes.active&&!eyes.live);
  assert.equal(buffers().length,0);
  eyes.startLive();
  documentRef.hidden=true;
  documentRef.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(4000);
  assert.ok(!eyes.active&&!eyes.live);
  assert.equal(buffers().length,0);
  assert.equal(frames.length,1);
});
