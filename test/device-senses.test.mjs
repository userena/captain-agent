import test from 'node:test';
import assert from 'node:assert/strict';
import {probeLocalSpeech,preferLocalSpeech,refreshSpeech,measureView,deviceIntent,reading,sceneBrief} from '../public/device-senses.js';
import {assistant} from '../server/assistant.mjs';
import {createDotPipeline} from '../server/dot-pipeline.mjs';

test('speech uses an installed language on the device without delaying touch or installing a pack',async()=>{
  let n=0;
  class Driver{
    static async available(opts){n++;assert.deepEqual(opts,{langs:['ko-KR'],processLocally:true});return 'available'}
    static install(){assert.fail()}
  }
  const host={isSecureContext:true,webkitSpeechRecognition:Driver};
  const mic={lang:'ko-KR',processLocally:false};
  const probe=probeLocalSpeech(host,mic.lang);
  preferLocalSpeech(mic,Driver);
  assert.equal(mic.processLocally,false);
  await probe;
  await probeLocalSpeech(host,mic.lang);
  assert.equal(n,1);
  preferLocalSpeech(mic,Driver);
  assert.ok(mic.processLocally);
  refreshSpeech(Driver,mic.lang);
  mic.processLocally=false;
  preferLocalSpeech(mic,Driver);
  assert.ok(!mic.processLocally);
  Driver.available=async()=>{throw Error('disabled')};
  await probeLocalSpeech(host,mic.lang);
  preferLocalSpeech(mic,Driver);
  assert.equal(mic.processLocally,false);
});

test('local light and centre colour use tiny samples, never encode, and release pixels',()=>{
  for(const [rgb,name,light] of [[[0,0,0],'검은색',0],[[255,255,255],'흰색',100],[[255,0,0],'빨간색',21],[[0,0,255],'파란색',7]]){
    const video={readyState:2,videoWidth:1280,videoHeight:720};
    const canvas={toDataURL:assert.fail,getContext(){return {
      drawImage(...args){assert.deepEqual(args,[video,0,0,32,24])},
      getImageData(){return {data:Array(32*24).fill([...rgb,255]).flat()}}
    }}};
    const doc={createElement(){return canvas}};
    const sample=measureView(video,doc);
    assert.deepEqual(sample,{brightness:light,centre:name});
    assert.match(reading(sample),new RegExp(name));
    assert.equal(canvas.width+canvas.height,0);
    assert.throws(()=>measureView(video,{hidden:true,createElement:assert.fail}),/카메라/);
  }
});
test('camera modes do not turn ordinary team requests or negatives into image sharing',()=>{
  for(const [s,expected] of [
    ['팡팡아, 아이패드에서만 봐','preview'],['지금 화면 밝기 어때?','measure'],['가운데 무슨 색이야?','measure'],
    ['팡팡아, 셋이 음성 인식을 검토해 줘','command'],['아까 결과 다시 말해줘','command'],
    ['셋이 카메라 화면을 검토해 줘','view-team'],['셋이 지금 보이는 거 분석하지 마',''],['사진 보내지 마','']
  ])assert.equal(deviceIntent(s),expected,s);
});
test('spoken laptop checks avoid both the camera and the voice chat fallback',async()=>{
  const calls=[];
  const api=assistant({prefs:{},pc:{},devices:{},converse:assert.fail,voiceDot:assert.fail,
    relay:async(target,text)=>calls.push({target,text})});
  for(const command of ['지금 화면 점검해 줘','노트북 화면 살펴보고 알아서 해 줘','지금 창 보고 문제를 찾아 줘']){
    const text='팡팡아, '+command;
    assert.equal(deviceIntent(text),'command',command);
    await api.submit({text,voiceDot:true});
    assert.deepEqual(calls.pop(),{target:'computer',text:command});
  }
  for(const text of ['카메라 화면 살펴봐 줘','아이패드 화면 살펴봐 줘','“화면 점검해 줘”라고 말하면 돼?']){
    assert.notEqual(deviceIntent(text),'command',text);
  }
});
test('only explicit review includes a short, screened, separately approved observation',async()=>{
  const topic='팡팡아, 셋이 카메라 화면을 검토해 줘';
  const responses=[],frame='private-pixels';
  const service=createDotPipeline({pipeline:assert.fail,single:assert.fail,finish:assert.fail});
  const api=assistant({prefs:{},pc:{},devices:{},converse:async(question,id,image)=>{
    assert.equal(image,frame);return '책상에 검은색 컵이 보여요.';
  },orchestrate:(text,id,view)=>service.command(text,{secure:true,caller:'test',view,
    allowed:async()=>true,review:async r=>{responses.push(r.text);return false}})});
  assert.match((await api.see({text:topic,frame})).reply,/검은색/);
  await assert.rejects(api.see({text:'읽어줘',frame,reviewView:true}),/검토/);
  assert.equal(responses.length,0);
  assert.match((await api.see({text:topic,frame,reviewView:true})).reply,/승인되지/);
  assert.equal(responses.length,1);
  assert.match(responses[0],/검은색 컵/);
  assert.ok(!responses[0].includes(frame));
  assert.equal(await service.command('더스크렛 테스트',{view:'셋이 검토'}),undefined);
  for(const v of [null,'a@b.net','개인정보','비밀번호 1234','문장\n별도 명령','a'.repeat(151)])assert.equal(sceneBrief(v),'');
});
