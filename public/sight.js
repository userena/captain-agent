import {createEyes} from './eyes.js';
import {stripWakeWord} from './wake-word.mjs';

// Only explicit visual requests can cause a frame to leave the device.
export function sightIntent(text){
  const phrase=stripWakeWord(text).toLowerCase().replace(/[.?!~…。，,？！]+$/u,'').trim();
  const k=phrase.replace(/\s+/g,'').replace(/(?:주세요|줘요|줘)$/,'');
  if(/^(?:카메라(?:를)?(?:꺼|끄기|종료|멈춰|닫아)|눈감아)$/.test(k)||/^(?:stop|close|turn off) (?:the )?camera$/.test(phrase))return 'off';
  if(/^(?:(?:전면|후면|앞|뒤)카메라(?:로)?(?:바꿔|전환)|카메라(?:를)?(?:바꿔|전환|돌려))$/.test(k)||/^(?:flip|switch) (?:the )?camera$/.test(phrase))return 'flip';
  if(/^(?:카메라(?:를)?(?:켜|설정|열어|시작|켜기)?|눈떠)$/.test(k)||/^(?:open|start|turn on) (?:the )?camera$/.test(phrase))return 'open';
  const scene=k.replace(/^(?:지금)?(?:(?:카메라|화면)(?:로|에는|에서|에)?|내앞에|앞에|여기|거기)?(?:지금)?/,'');
  if(/^(?:어떤게보여|뭐가?보이니|뭐가?보여(?:요)?|무엇이보여|뭘보고있어|나보여|내가보여|잘보여|이것좀봐|앞을봐|한번봐)$/.test(scene))return 'see';
  if(/^(?:이거|이게|이건|이것은)(?:좀)?(?:뭐야|뭔지알려|무슨색이야|어떤색이야|봐)$/.test(scene))return 'see';
  if(/^(?:보이는(?:것|거|장면)(?:을|를)?설명해|이(?:거|것|글씨|글자)(?:를|을)?읽어)$/.test(scene))return 'see';
  if(/^(?:지금)?카메라(?:로|에|에서)(?!.*(?:하지마|보지마|말고|금지|않아)).{1,180}(?:읽어|보여|보이니|알려|설명해|확인해|봐|찾아|뭐야|어때)$/.test(k))return 'see';
  if(/^(?:what (?:can|do) you see(?: now)?|can you see me|look at this|what (?:is|colou?r is) this|describe (?:the )?(?:camera view|scene|view)|read this(?: text)?)$/.test(phrase))return 'see';
  return '';
}

export function createSight({modal,button,notify,avatar,ask,setup,stopReading,listen,observe}){
  const sheet=document.querySelector('#sheet');
  const status=document.querySelector('#eyeStatus');
  let deviceOnly=false;
  let generation=0,request,starting=false;
  let watching=false,settle,nextAt=0;
  function indicate(){
    status.hidden=!camera.active;
    status.querySelector('span').textContent=(camera.facing==='user'?'전면':'후면')+(watching?' · 자동 보기':' 카메라 켜짐');
  }
  function describeChange(){
    if(deviceOnly||!watching||!camera.active||sheet.open||document.hidden||Date.now()<nextAt)return;
    if(observe())nextAt=Date.now()+60000;
  }
  const camera=createEyes({
    onMotion({x}){
      if(sheet.open)return;
      const side=camera.facing==='user'?1-x:x;
      if(['idle','listening'].includes(document.querySelector('#stage').dataset.mood))
        avatar.react(side<.4?'left':side>.6?'right':'nod');
      if(watching&&Date.now()>=nextAt){clearTimeout(settle);settle=setTimeout(describeChange,1100)}
    },
    onChange({active}){
      if(!active){deviceOnly=false;watching=false;clearTimeout(settle);request?.abort();request=null}
      indicate();
    }
  });
  function stop(){
    generation++;starting=false;camera.stop();
    if(sheet.open&&document.querySelector('#cameraSetup'))sheet.close();
  }
  async function frame(){
    request?.abort();
    if(deviceOnly)throw Error('기기 안에서만 보는 중이에요. 사진을 보내려면 카메라를 껐다가 다시 켜 주세요.');
    const job=request=new AbortController();
    const image=await camera.capture();
    if(job.signal.aborted||!camera.active)throw new DOMException('카메라를 껐어요.','AbortError');
    return {image,signal:job.signal};
  }
  async function devicePreview(){
    stop();
    const id=generation;
    await camera.start('environment');
    if(id!==generation||document.hidden||!camera.active)throw new DOMException('카메라 요청 취소','AbortError');
    deviceOnly=true;
    indicate();
  }
  function open(question='지금 뭐가 보여?'){
    if(deviceOnly)return notify('기기에서 색과 밝기를 살피고 있어요. 전환하려면 카메라를 꺼 주세요.');
    if(!window.isSecureContext)return setup();
    stopReading();
    const id=++generation;
    const active=camera.active;
    modal('팡팡이의 눈',`
      <section id="cameraSetup" class="eyePanel">
        ${active?'<video id="eyeVideo" muted playsinline autoplay aria-label="현재 카메라 미리보기"></video>':'<div class="eyeLens" aria-hidden="true"><i></i></div>'}
        <strong>${active?(camera.facing==='user'?'전면':'후면')+' 카메라로 보고 있어요':'움직이면 팡팡이가 고개를 끄덕여요'}</strong>
        <p>움직임은 이 기기에서 감지해요. ‘한 번 보기’를 누르거나 “지금 뭐가 보여?”라고 물으면 사진 한 장을 노트북과 Codex에 보내 설명해요. 연속 영상은 보내지 않아요.</p>
        ${active?button('inspect','한 번 보기','Eye','primary'):
          button('inspect','카메라 켜고 한 번 보기','Eye','primary')}
        <div class="eyeActions">
          ${active?button('flip','카메라 전환','SwitchCamera','soft')+button('off','카메라 끄기','CameraOff','soft'):
            button('front','전면 켜기','Camera','soft')+button('back','후면 켜기','SwitchCamera','soft')}
        </div>
        ${active?button('listenWithCamera','팡팡이와 음성 대화 시작','Mic','soft')+
          '<p>자동 보기를 켜면 즉시 한 장, 이후 큰 움직임을 감지하면 분당 최대 한 장을 노트북과 Codex에 보내 설명해요. 카메라를 끄면 자동 보기도 끝나요.</p>'+
          button('observe',watching?'자동 보기 중지':'자동 보기 켜기','Eye','soft'):''}
        <small id="eyeHint" role="status">창을 닫아도 카메라는 유지돼요. 앱을 떠나면 자동으로 꺼져요.</small>
      </section>`);
    const panel=document.querySelector('#cameraSetup');
    if(active){
      const video=document.querySelector('#eyeVideo');
      if(camera.facing==='user')video.style.transform='scaleX(-1)';
      camera.attachPreview(video);
    }
    sheet.addEventListener('close',()=>{
      camera.attachPreview(null);
      if(id===generation&&starting)stop();
    },{once:true});
    panel.onclick=async event=>{
      const action=event.target.closest('button')?.dataset.do;
      if(!action||starting)return;
      event.stopPropagation();
      if(action==='off'){stop();return}
      if(action==='listenWithCamera'){sheet.close();listen();return}
      if(action==='observe'){
        watching=!watching;
        clearTimeout(settle);
        indicate();
        if(watching){sheet.close();nextAt=0;describeChange()}
        else {request?.abort();open(question)}
        return;
      }
      if(action==='inspect'&&camera.active){
        sheet.close();
        return ask(question);
      }
      starting=true;
      const side=action==='back'||(action==='flip'&&camera.facing==='user')?'environment':'user';
      const hint=panel.querySelector('#eyeHint');
      hint.textContent='카메라를 준비하고 있어요…';
      for(const el of panel.querySelectorAll('button'))el.disabled=true;
      try{
        await camera.start(side);
        if(generation!==id||!panel.isConnected||!sheet.open){if(generation===id)stop();return}
        starting=false;
        if(action==='inspect'){sheet.close();return ask(question)}
        open(question);
      }catch(error){
        if(id!==generation)return;
        starting=false;
        if(error.name==='AbortError')stop();
        else {open(question);notify(error.message)}
      }
    };
  }
  async function control(intent,text){
    if(deviceOnly&&intent!=='off')throw Error('기기 안에서만 보는 중이에요. 모드를 바꾸려면 카메라를 먼저 꺼 주세요.');
    if(intent==='off'){stop();notify('카메라를 껐어요.');return}
    if(intent==='flip'&&camera.active){
      const which=/후면|뒤\s*카메라/.test(text)?'environment':/전면|앞\s*카메라/.test(text)?'user':camera.facing==='user'?'environment':'user';
      if(camera.facing!==which)await camera.start(which);
      notify(camera.facing==='user'?'전면 카메라예요.':'후면 카메라예요.');
      return;
    }
    open(intent==='see'?text:undefined);
  }
  return {open,stop,devicePreview,measure:camera.measure,get deviceOnly(){return deviceOnly},frame,control,get active(){return camera.active},get watching(){return watching}};
}
