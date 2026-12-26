import {computerPanel} from './computers.js';
import {openGeminiReview} from './gemini-review.js';
import {createOperationsPanel} from './operations.js';
import {createConcierge} from './concierge.js';
import {deviceCalendar,calendarIntent} from './calendar-core.js';
import {createVoiceControls,installDotCalls,usesDotCalls,dotCallIntent} from './voice-controls.js';
import {spokenReply} from './spoken-reply.js';
import {deviceIntent,probeLocalSpeech,reading} from './device-senses.js';
import {createSight,sightIntent,liveQuestion} from './sight.js';
import {stripWakeWord,wakeAnswer} from './wake-word.mjs';
import {createRoutinesPanel} from './routines.js';
import {createCalendarPanel} from './calendar.js';
import {createCompanionPanel} from './companion.js';
import {createBackground} from './background.js';
import {createTeam} from './team.js';
import {createStudioPanel} from './studio.js';
import {createAlerts} from './monitor.js';
import {createActions} from './actions.js';
import icons from './icons.js';
import {createSpeech,createConversation,createReplyInbox} from './speech.js';
import {createScreenRecorder} from './screen-speech.js';
import {createAvatar} from './avatar.js';

const $ = selector=>document.querySelector(selector);
const safe = text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const svg = key=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[key].map(([tag,attrs])=>`<${tag} ${Object.entries(attrs).map(([a,b])=>a+'="'+safe(b)+'"').join(' ')}/>`).join('')}</svg>`;
document.querySelectorAll('[data-icon]').forEach(el=>el.outerHTML=svg(el.dataset.icon));

const sheet=$('#sheet'), offline=$('#offline'), input=$('#input');
const moodLabels={idle:'명령 대기 중',listening:'듣고 있어요',thinking:'생각 중이에요',speaking:'말하는 중이에요',happy:'좋아요!',error:'확인해 주세요'};
const reactions={happy:'♥',thinking:'…',listening:'♪',speaking:'♫',error:'?'};
const pcActions={
  notepad:['메모장','StickyNote','lemon'],calculator:['계산기','Calculator','violet'],
  explorer:['파일 탐색기','FolderOpen','blue'],quieter:['볼륨 줄이기','Volume1','mint'],
  louder:['볼륨 키우기','Volume2',''],mute:['음소거 전환','VolumeX','peach'],
  shutdown:['컴퓨터 끄기','Power','peach'],lock:['화면 잠금','LockKeyhole','violet'],status:['PC 상태 확인','Monitor',''],
};
const titles={pc:'Windows PC',light:'스마트 조명',switch:'스마트 플러그'};
const glyph=(name,theme='')=>`<span class="glyph ${theme}">${svg(name)}</span>`;
const button=(act,label,icon='',cls='')=>`<button type="button" data-do="${act}" class="${cls}">${icon?svg(icon):''}${safe(label)}</button>`;
const row=(act,label,icon)=>button(act,label,icon,'soft');
const close=()=>sheet.close();
const field=(name,label,value='',attrs='')=>`<label>${label}<input name="${name}" value="${safe(value)}" ${attrs}></label>`;
const pref=(key,fallback)=>{try{return JSON.parse(localStorage.getItem('pang.'+key))??fallback}catch{return fallback}};
const save=(key,value)=>{try{localStorage.setItem('pang.'+key,JSON.stringify(value))}catch{}};
const dotCalls=usesDotCalls(navigator);
const characterLabel=dotCalls?'팡팡이에게 작업 지시':'팡팡이와 음성 대화';
let state, busy=false, voice=!dotCalls&&pref('voice',true), history=pref('history',[]), timer, avatarLoaded=false;
function notify(text) {
  if(sheet.open){$('#sheetError').textContent=text;$('#sheetError').hidden=false;return;}
  clearTimeout(timer);
  $('#toast').textContent=text;
  $('#toast').hidden=false;
  timer=setTimeout(()=>$('#toast').hidden=true,4800);
}
const avatar=createAvatar({
  mount:$('.avatar'),stage:$('#stage'),notify,deviceSpeech:!dotCalls,voiceChoice:lang=>pref('voice.'+lang,''),voiceRate:()=>pref('voice.rate',0.96),
  onMood(mood){$('#mood span').textContent=moodLabels[mood];$('#reaction').textContent=reactions[mood]||'';},
});
let locale=pref('recognition','ko-KR')==='en-US'?'en-US':'ko-KR';
function languageUI(){
  void probeLocalSpeech(window,locale);
  const en=locale==='en-US', btn=$('#speechLanguage');
  btn.textContent=en?'EN':'한국어';
  btn.lang=input.lang=locale;
  btn.title=en?'Switch to Korean':'영어로 전환';
  btn.setAttribute('aria-label',en?'English speech recognition, switch to Korean':'음성 인식 언어 한국어, 영어로 전환');
  $('#mic').setAttribute('aria-label',en?'English voice input':'한국어 음성 입력');
  input.placeholder=en?'Say or type a command':'말하거나 한글로 입력해 주세요';
}
function changeLanguage(next, resume=false){
  speech.cancel();talk.stop();avatar.stop();locale=next;
  save('recognition',locale);languageUI();
  (solo()?caption:notify)(next==='en-US'?'English voice input':'한국어 음성 입력');
  if(resume)talk.start();
}
languageUI();
const speech=createSpeech({input,notify,language:()=>locale,onHear:()=>avatar.react('hear'),onListening(on){
  $('#mic').classList.toggle('listening',on);
  $('#mic').setAttribute('aria-label',locale==='en-US'?(on?'Stop listening':'English voice input'):(on?'듣기 마치기':'한국어 음성 입력'));
  avatar.set(on?'listening':'idle');
}});
const solo=()=>document.body.classList.contains('solo');
let overlayTimer;
function caption(text){
  clearTimeout(overlayTimer);
  const hint=$('#voiceReply');
  hint.hidden=!text;
  hint.textContent=text;
  overlayTimer=setTimeout(()=>hint.hidden=true,Math.min(20000,4000+text.length*90));
}
// New touches take priority over late replies. Already recognized commands
// still run in order, with pending ones discarded on any end of the session.
let voiceTurn=0,screenOnce=false,screenTimeout;
const waitingForPC=[];
const talk=createConversation({
  language:()=>locale,
  keepListening:()=>sight.live,
  onHear:()=>avatar.react('hear'),
  onStandby(on){$('#stage').classList.toggle('wakeOnly',on)},
  onQuietStop(text){
    if(sight.active&&sightIntent(text,true)==='off'){sight.stop();notify('카메라를 껐어요.')}
  },
  onSession(active){
    if(!active){sight.cancelStart();voiceTurn++;waitingForPC.length=0;screenOnce=false;clearTimeout(screenTimeout)}
    if(dotCalls){
      const command=$('#ipadCommand');
      command.setAttribute('aria-pressed',active);
      command.querySelector('span').textContent=active?'듣기 종료':'작업 지시';
      $('#character').setAttribute('aria-label',active?'작업 지시 다시 듣기':characterLabel);
    }
    const mic=$('#mic'),en=locale==='en-US';
    mic.innerHTML=svg(active?'MicOff':'Mic');
    mic.classList.toggle('listening',active);
    mic.setAttribute('aria-label',active?(en?'End voice conversation':'음성 대화 종료'):(en?'English voice input':'한국어 음성 입력'));
  },
  onText(text){
    const command=stripWakeWord(text);
    if(dotCalls&&!screenOnce&&!busy&&solo()&&voiceControls.callOnWake(text))return;
    if(dotCalls&&(dotCallIntent(command)||dotCallIntent(text)))return voiceControls.picker();
    if(screenOnce){
      talk.stop();
      if(!command||/^(?:취소|아니|그만|멈춰|stop|cancel|never mind)[.!? ]*$/i.test(command))return caption('화면 요청을 취소했어요.');
      return submit({route:'handoff',target:'computer',text:command},false,voiceTurn);
    }
    const tone=/^(?:말투를?\s*)?(?:좀\s*|조금\s*)?(?:더\s*)?(친구처럼|친근하게|편하게|반말로|존댓말로|존대말로|원래대로|원래 말투로)\s*(?:말해|얘기해|바꿔|해)\s*(?:줘|주세요)?[.!? ]*$/.exec(command);
    if(tone){
      const value=tone[1].startsWith('존')?'polite':tone[1].startsWith('원')?'auto':'friend';
      save('voice.tone',value);
      return respond(text,value==='friend'?'응, 이제 편하게 얘기하자.':value==='polite'?'좋아요. 이제 존댓말로 얘기할게요.':'원래 말투로 돌아왔어요.',{transient:true});
    }
    if(localAction(text)||cameraAction(text))return;
    if(!command){
      const {reply,motion}=wakeAnswer(text);
      return respond(text,reply,{motion});
    }
    const phrase=command.replace(/[.!? ]+$/,'');
    if(/^(?:팡팡아\s*)?(?:말(?:을|투|하는 속도)?\s*)?(?:좀\s*|조금\s*)?(?:천천히|느리게|빠르게|빨리|보통 속도로|원래 속도로)\s*(?:말해|얘기해|해)\s*(?:줘|주세요)?$/.test(phrase)){
      if(dotCalls)return voiceControls.picker();
      const speed=/천천히|느리게/.test(phrase) ? .84 : /빠르게|빨리/.test(phrase) ? 1.08 : .96;
      save('voice.rate',speed);
      return respond(text,speed<.9?'좋아요. 천천히 말할게요.':speed>1?'조금 더 빠르게 얘기할게요.':'이제 원래 속도로 말할게요.',{transient:true});
    }
    if(/^(?:목소리|음성)(?:\s*(?:설정|변경|바꿔|바꾸기)(?:\s*줘)?)$|^(?:change voice|voice settings)$/i.test(phrase))return voiceControls.picker();
    if(/^(?:(?:팡팡이만|캐릭터)\s*)?전체\s*화면(?:으로)?(?:\s*(?:해|바꿔)(?:\s*줘)?)?$|^full ?screen$/i.test(phrase)){
      if(!solo())focusCaptain();
      return talk.start();
    }
    if(/^(?:영어로(?:\s*(?:바꿔|전환|변경|해)(?:\s*줘)?)?|switch to english)$/i.test(phrase))return changeLanguage('en-US',true);
    if(/^(?:(?:한국어|한글)로(?:\s*(?:바꿔|전환|변경|해)(?:\s*줘)?)?|switch to korean|korean please)$/i.test(phrase))return changeLanguage('ko-KR',true);
    if(/^(?:open |show )?(menu|dashboard|settings|background)$/i.test(phrase)){
      reveal();
      if(/settings$/i.test(phrase))settings();
      if(/background$/i.test(phrase))background();
      return;
    }
    if(/^배경(?:화면|색)?\s*(?:바꾸기|바꿔|변경|변경해|고르기|설정)(?:\s*줘)?[.!?]*$/.test(phrase)){
      background();return;
    }
    if(/^(?:메뉴|설정|대시보드)(?:\s*(?:보여|열어)\s*줘)?[.!?]*$/.test(phrase)){
      reveal();
      if(phrase.startsWith('설정'))settings();
      return;
    }
    if(sight.live&&deviceIntent(text)!=='command'&&liveQuestion(text))return visualTurn(text,false,'live');
    if(busy){
      waitingForPC.push({text,turn:voiceTurn});
      avatar.set('thinking');
      return;
    }
    submit({text},false,voiceTurn);
  },
  onState(on){
    $('#character').setAttribute('aria-pressed',on);
    if(on)avatar.set('listening');
    else if($('#stage').dataset.mood==='listening')avatar.set('idle');
  },
  onFallback(message){
    if(!window.isSecureContext)return voiceControls.setup();
    reveal();input.focus();notify(message)
  }
});
function reveal(){
  talk.stop();avatar.stop();caption('');
  document.body.classList.remove('solo');
  $('#character').setAttribute('aria-label',characterLabel);
  document.querySelector('meta[name=theme-color]').content='#fff1f8';
  window.scrollTo(0,0);
}
function focusCaptain(){
  talk.stop();speech.cancel();avatar.stop();caption('');
  if(sheet.open)close();
  document.body.classList.add('solo');
  $('#character').setAttribute('aria-label',characterLabel);
  document.querySelector('meta[name=theme-color]').content='#ffcee6';
  window.scrollTo(0,0);
}
function voiceButton(){
  if(dotCalls){
    $('#character').setAttribute('aria-label',characterLabel);
    $('#voice').removeAttribute('aria-pressed');
    $('#voice').innerHTML=svg('AudioLines');
    $('#voice').setAttribute('aria-label',$('#voice').title='팡팡이와 닷 통화');
    return;
  }
  $('#voice').innerHTML=svg(voice?'Volume2':'VolumeX');
  $('#voice').setAttribute('aria-pressed',voice);
  $('#voice').title=voice?'음성 응답 끄기':'음성 응답 켜기';
}
voiceButton();
function modal(title,html) {
  talk.stop();
  speech.cancel();
  $('#sheetError').hidden=true;
  $('#sheetTitle').textContent=title;
  $('#sheetBody').innerHTML=`<div class="stack">${html}</div>`;
  if(!sheet.open) sheet.showModal();
  sheet.scrollTop=0;
}
const voiceControls=createVoiceControls({api,modal,safe,notify,button,avatar,pref,save,state:()=>state,dotCalls});
if(dotCalls)installDotCalls({svg,pref,release(){
  suspend();recorder.stop();sight.stop();
}});
const recorder=createScreenRecorder({api,modal,notify,button,safe,close,onText(text){
  const command=stripWakeWord(text);
  if(!command||/^(?:취소|아니|그만|멈춰|stop|cancel|never mind)[.!? ]*$/i.test(command))return notify('화면 요청을 취소했어요.');
  return submit({route:'handoff',target:'computer',text:command});
}});
const sight=createSight({modal,button,notify,avatar,setup:()=>voiceControls.setup(),
  stopReading:()=>avatar.stop(),ask:text=>submit({text},false,undefined,true),
  listen:()=>{
    focusCaptain();startCommand();
    if(talk.active)cameraAction('실시간 보기');
  },
  ready:()=>!busy&&!offline.open&&!!state,
  analyse:async(data,signal)=>(await api('vision',data,signal)).reply,
  observe(){
    if(busy||offline.open||document.hidden||$('#stage').dataset.mood==='speaking'||
      (talk.active?!talk.pauseForReply():$('#mic').classList.contains('listening')))return false;
    void submit({text:'지금 카메라에 보이는 장면을 짧게 한 문장으로 설명해 줘.'},false,voiceTurn,true);
    return true;
  }});
function visualTurn(text,typed,mode){
  if(busy){
    if(!typed&&talk.active&&sight.live)waitingForPC.push({text,turn:voiceTurn,visual:'live'});
    else{notify('앞선 요청을 마친 뒤 다시 물어봐 주세요.');talk.resume()}
    return;
  }
  void submit({text},typed,typed?undefined:voiceTurn,mode);
}
function cameraAction(text,typed=false){
  const local=deviceIntent(text);
  if(local==='command')return false;
  if(local==='view-team'){
    if(!sight.active||sight.deviceOnly){
      respond(text,sight.deviceOnly?'기기 안에서만 보고 있어요. 팀에 보여주려면 카메라를 껐다가 다시 켜 주세요.':'먼저 카메라를 켜고 다시 부탁해 주세요.');
      return true;
    }
    if(busy){notify('앞선 요청을 마친 뒤 다시 말씀해 주세요.');talk.resume();return true}
    void submit({text},typed,typed?undefined:voiceTurn,'team');
    return true;
  }
  if(local){
    if(typed)draft('');
    const turn=voiceTurn;
    const say=reply=>{if(turn===voiceTurn&&!document.hidden)respond(text,reply,{transient:true})};
    if(local==='preview'){
      sight.devicePreview().then(()=>say('기기 안에서만 볼게요. 화면 중앙 색이나 밝기를 물어보세요.'),
        err=>{if(err.name!=='AbortError')say(err.message)});
    }else if(local==='clock')say(new Date().toLocaleTimeString('ko-KR',{hour:'numeric',minute:'2-digit'})+'예요.');
    else try{say(reading(sight.measure()))}catch(error){say(error.message)}
    return true;
  }
  const intent=sightIntent(text,sight.active);
  if(sight.deviceOnly&&intent&&intent!=='off'){respond(text,'기기 안에서만 보고 있어요. 색이나 밝기를 물어보거나 “카메라 꺼”라고 말해 주세요.',{transient:true});return true}
  if(!intent){
    if(!typed||!sight.live||!liveQuestion(text))return false;
    visualTurn(text,true,'live');return true;
  }
  if(intent==='see'&&window.isSecureContext){
    visualTurn(text,typed,'camera');
  }else{
    if(typed)draft('');
    sight.control(intent,text).catch(error=>{
      if(error.name!=='AbortError')notify(error.message);
    }).finally(()=>{
      if(!sheet.open&&!document.hidden)talk.resume();
    });
  }
  return true;
}
// Only the state read may be retried. Never replay a command or a recording.
let reconnectTimer, retryDelay=1000, stateCheck;
function scheduleRead(delay){
  if(document.hidden||reconnectTimer)return;
  reconnectTimer=setTimeout(()=>{
    reconnectTimer=undefined;
    if(!document.hidden)refresh(true);
  },delay);
}
function cancelRead(){
  stateCheck?.controller.abort();
  stateCheck=undefined;
}
function connectionLost(error){
  const local=location.hostname==='127.0.0.1';
  $('#offline-note').textContent=error.status===401?'노트북 연결이 만료됐거나 자동 연결이 꺼졌어요. 노트북의 집 Wi-Fi 자동 연결 설정을 확인하세요.':
    error.status===403?'노트북이 현재 연결을 허용하지 않았어요. '+error.message:
    error.status===429?'요청이 많아 잠시 후에 다시 연결할게요.':error.message;
  $('#offline-help').textContent=local?'이 PC에서 Captain Agent가 실행 중인지 확인하세요.':
    '노트북이 켜져 있는지 확인하세요. 주소가 바뀌었다면 노트북의 설정 → 폰 · iPad 마이크에서 새 음성 주소를 여세요.';
  if(!offline.open){
    cancelRead();
    sight.stop();companion.stop(false);clearCalendarAlert();
    talk.stop();speech.cancel();avatar.stop();
    waitingForPC.length=0;
    if(sheet.open)close();
    $('#sheetBody').replaceChildren();
    state=undefined;
    offline.showModal();
  }
  scheduleRead(error.status===429?30000:retryDelay);
  retryDelay=Math.min(30000,retryDelay*2);
}
offline.addEventListener('cancel',e=>e.preventDefault());
$('#reconnect').onclick=()=>refresh();
async function api(endpoint,data={},signal) {
  if(endpoint==='calendar'&&state?.paired===false)return deviceCalendar(data);
  const session=state, payload=JSON.stringify(data);
  const abort=new AbortController();
  const cancel=()=>abort.abort();
  if(signal?.aborted)cancel();
  else signal?.addEventListener('abort',cancel,{once:true});
  const timeout=setTimeout(()=>abort.abort(),['command','vision','screen-speech','calls','operations','routines','work','storage','organize','agents','dev','database','apple'].includes(endpoint)?(endpoint==='command'||endpoint==='vision'?360000:98000):24000);
  try{
    const res=await fetch('/api/'+endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Captain-Agent':'1'},body:payload,signal:abort.signal});
    if(!res.ok){
      const body=await res.json().catch(()=>null);
      const error=Object.assign(new Error(body?.error||'노트북이 요청을 처리하지 못했어요. HTTP '+res.status),{status:res.status});
      // A late 401 from before a successful refresh must not close the new session.
      if(res.status===401&&endpoint!=='state'&&session===state&&!signal?.aborted)connectionLost(error);
      throw error;
    }
    const body=await res.json();
    if(endpoint==='state'&&!Array.isArray(body?.devices))throw new SyntaxError();
    return body;
  } catch(e){
    if(signal?.aborted)throw new DOMException('요청을 취소했어요.','AbortError');
    if(e.name==='AbortError'||e instanceof TypeError||e instanceof SyntaxError){
      // Background probes also run after render. Never let one start a refresh loop.
      if(session===state&&(endpoint==='command'||endpoint==='vision'||endpoint==='screen-speech'&&data.op==='transcribe'))scheduleRead(500);
      const problem=e.name==='AbortError'?'노트북 응답이 늦어지고 있어요.':
        e instanceof SyntaxError?'노트북 응답을 읽지 못했어요.':'노트북의 응답을 받지 못했어요.';
      const action=endpoint==='command'?' 실행 여부를 알 수 없어요. 다시 보내기 전에 노트북을 확인하세요.':
        endpoint==='screen-speech'?' 음성 명령은 전송하지 않았어요.':'';
      throw Object.assign(new Error(problem+action),{transport:true});
    }
    throw e;
  } finally {clearTimeout(timeout);signal?.removeEventListener('abort',cancel)}
}
function render(){
  $('#connection span').textContent=state.owner?(state.wifi.url?'집 Wi-Fi':'기기 연결'):'PC 연결됨';
  $('#connection').classList.remove('off');
  if(state.paired===false)actions.showLow(null);
  else api('storage',{op:'status'}).then(s=>{if(state&&state.paired!==false)actions.showLow(s)}).catch(()=>{});
  const pc=state.devices.find(d=>d.kind==='pc');
  $('#actions').innerHTML=Object.entries(pcActions).filter(([action])=>pc?.actions.includes(action)).slice(0,6)
    .map(([action,[label,icon,theme]])=>`<button class="shortcut" data-do="pc:${action}">${glyph(icon,theme)}${label}</button>`).join('');
  const cards=state.devices.map((item,index)=>({...item,index}));
  for(const kind of ['light','switch'])if(!cards.some(item=>item.kind===kind))cards.push({kind});
  $('#count').textContent=state.devices.length;
  $('#deviceList').innerHTML=cards.map(item=>{
    const {id,kind,name,online,on,brightness,index}=item;
    const status=!id?'연결하기':!online?'연결 끊김':['pc','computer'].includes(kind)?'연결됨':on?('켜짐'+(brightness?' · '+brightness+'%':'')):'꺼짐';
    const icon=kind==='computer'?glyph('Laptop','violet'):kind==='pc'?glyph('Monitor'):kind==='light'?glyph('Lightbulb','lemon'):glyph('Plug','violet');
    return `<button data-do="${id?'device:'+index:'add:'+kind}" class="device">${icon}<div><strong>${safe(name||titles[kind])}</strong><small class="${online?'live':''}">${status}</small></div>${svg(id?'ChevronRight':'Plus')}</button>`;
  }).join('');
}
function refresh(quiet=false) {
  if(quiet&&stateCheck)return stateCheck.promise;
  cancelRead();
  clearTimeout(reconnectTimer);
  reconnectTimer=undefined;
  const check=stateCheck={controller:new AbortController()};
  check.promise=readState(quiet,check.controller.signal).finally(()=>{if(check===stateCheck)stateCheck=undefined});
  return check.promise;
}
async function readState(quiet,signal) {
  try {
    const fresh=await api('state',{},signal);
    if(signal.aborted)return;
    if(fresh.paired!==state?.paired)clearCalendarAlert();
    if(fresh.paired===false){
      if(state&&state.paired!==false){
        companion.stop(false);
        if(sheet.open)close();
        $('#sheetBody').replaceChildren();
      }
    }
    state=fresh;
    const recovering=offline.open;
    retryDelay=1000;
    if(recovering)offline.close();
    if(!avatarLoaded)void checkCalendar();
    render();
    if(recovering){checkReplies();alerts.load();openShortcut()}
    if(!avatarLoaded){
      avatarLoaded=true;
      avatar.load(pref('classic',false)?'/api/avatar-classic':'/api/avatar').catch(()=>{avatarLoaded=false;reveal();notify('설정에서 Dot 이미지를 선택해 주세요.')});
    }
    return true;
  }catch(e){
    if(signal.aborted)return;
    $('#connection span').textContent='다시 연결';
    $('#connection').classList.add('off');
    // A suspended mobile tab can lose just the first request on wake.
    if(state&&e.transport&&retryDelay===1000){scheduleRead(retryDelay);retryDelay*=2}
    else if(!state||e.transport||e.status===401||e.status===403)connectionLost(e);
    else if(!quiet&&!offline.open)notify(e.message);
  }
}
function log(text,reply,receipt,development){
  const entry={text,reply,at:Date.now(),receipt,...(development===true&&receipt?{development:true}:{})};
  history=[entry,...history.filter(x=>!receipt||x.receipt!==receipt)].slice(0,40);
  save('history',history);
}
function audioReceipt(id,audio){
  if(id)void api('voice-check',{id,audio}).catch(()=>{});
}
function respond(text,reply,{error=false,receipt,development,read=true,motion,voiceCheck,transient=false}={}){
  $('#question').textContent=text;
  $('#answer').textContent=reply;
  $('#response').hidden=false;
  if(!transient)log(text,reply,receipt,development);
  avatar.set(error?'error':'happy');
  if(motion)avatar.react(motion);
  if(voice&&read){
    const line=spokenReply(reply);
    if(solo())caption(line);
    avatar.speak(line,ok=>{
      audioReceipt(voiceCheck,ok?'ended':'failed');
      if(!ok&&solo())caption(reply);
      if(ok&&inbox.playNext(true))return;
      if(!sheet.open&&!document.hidden&&!offline.open)talk.resume();
    });
  }else{audioReceipt(voiceCheck,'muted');if(solo())caption(reply);talk.resume()}
}
function draft(value){speech.cancel();input.value=value;input.dispatchEvent(new Event('input'))}
input.addEventListener('input',()=>{input.style.height='24px';input.style.height=Math.min(input.scrollHeight,96)+'px'});
input.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();$('#command').requestSubmit()}
});
$('#command').onsubmit=e=>{
  e.preventDefault();
  const text=input.value.trim();
  if(!text){input.focus();return}
  if(dotCalls&&(dotCallIntent(text)||dotCallIntent(stripWakeWord(text)))){
    draft('');
    return voiceControls.picker();
  }
  if(localAction(text)){draft('');return}
  if(!cameraAction(text,true))submit({text},true);
};
let conversation;
async function submit(request,clear=false,spokenTurn,visual=false){
  if(busy)return;
  const title=!request.route&&/교차\s*(?:검증|검토)/.test(request.text)?'교차 검토 요청':request.text;
  recorder.stop();
  if(spokenTurn===undefined&&talk.active)talk.stop();
  const turn=spokenTurn??voiceTurn;
  const interrupted=()=>turn!==voiceTurn||document.hidden;
  if(!interrupted()){speech.cancel();avatar.stop();avatar.set('thinking')}
  if(sheet.open)close();
  busy=true;$('#send').disabled=true;
  try{
    const payload=request.route?request:{...request,teamInbox:true,conversation:conversation??=receipt(),
      ...(!visual&&spokenTurn!==undefined?{voiceDot:true,tone:pref('voice.tone','auto')}:{})};
    let result;
    if(visual==='team'){
      const {image,signal}=await sight.frame();
      if(interrupted())return;
      result=await api('vision',{...payload,frame:image,reviewView:true},signal);
      if(signal.aborted)throw new DOMException('카메라를 껐어요.','AbortError');
    }else if(visual){
      if(visual==='camera'){
        const start=sight.live||/카메라|camera/i.test(request.text);
        await sight.prepare(request.text);
        if(interrupted())return;
        if(start&&!/한\s*(?:장|번)만|just once/i.test(request.text))sight.startLive();
      }
      if(visual==='live'&&!sight.live)throw new DOMException('실시간 대화를 종료했어요.','AbortError');
      const {image,signal,scene}=await sight.frame(visual===true?undefined:request.text);
      if(interrupted())return;
      const hint=/[가-힣]/.test(request.text)?
        '사진에서 질문에 답해 줘. 구체적인 질문이 없으면 눈앞의 물건과 주변을 짧게 설명해 줘.':
        'Answer from this photo. If there is no specific question, briefly describe the objects and surroundings.';
      const text=(request.text+'\n'+hint).slice(0,1400);
      result=await api('vision',scene?{text:scene.text,frame:image}:{...payload,text,frame:image},signal);
      if(signal.aborted)throw new DOMException('카메라를 껐어요.','AbortError');
      if(!interrupted())scene?.remember(result.reply);
    }else result=await api('command',payload);
    if(interrupted()){
      if(clear&&input.value.trim()===request.text)draft('');
      // Never open a confirmation or speak over the new utterance.
      const reply=result.reply||'추가 확인이 필요한 요청이에요. 진행하려면 다시 말씀해 주세요.';
      audioReceipt(result.voiceCheck,'interrupted');
      log(title,reply,result.receipt,result.development);
      if(!result.reply&&!document.hidden)(solo()?caption:notify)(reply);
      if(result.type==='action')refresh(true);
      return;
    }
    if(result.type==='confirmShutdown'||result.type==='panel'){
      avatar.set('idle');
      if(clear)draft('');
      if(voice&&solo())avatar.speak(result.type==='confirmShutdown'?'종료 전에 저장하지 않은 작업이 있는지 확인해 주세요.':'확인하고 보여 드릴게요.');
      return result.type==='confirmShutdown'?actions.shutdown(result.ticket,result.seconds):await actions[result.panel](result.task);
    }
    if(result.type==='delegate'){
      avatar.set('idle');
      if(result.target==='choice')return respond(title,'노트북에서 대화 연결을 확인해 주세요.',{error:true});
      delegate(result.text,result.target);
    } else {
      if(clear&&input.value.trim()===request.text)draft('');
      respond(title,result.reply,{receipt:result.receipt,development:result.development,motion:result.motion,voiceCheck:result.voiceCheck});
      if(result.type==='action')refresh(true);
    }
  }catch(e){
    if(visual&&e.name==='AbortError'){
      if(!interrupted()){avatar.stop();talk.resume()}
    }else if(interrupted())log(title,e.message);
    else respond(title,e.message,{error:true});
  }finally{
    busy=false;$('#send').disabled=false;
    if(!talk.active||document.hidden||offline.open||sheet.open)waitingForPC.length=0;
    const next=waitingForPC.shift();
    if(next)void submit({text:next.text},false,next.turn,next.visual);
  }
}
const control=(id,action,text,value)=>submit({route:'device',id,action,text,value});
function pcCommand(key,extra){return submit({route:'device',id:'pc',action:key,text:pcActions[key][0],...extra})}
const actions=createActions({submit,getState:()=>state,api,modal,close,notify,respond,safe,button,row,svg,field,refresh,showPair:()=>wifiDetails(),pcCommand});
const background=createBackground({modal,close,notify,svg});
let hold,held=false;
const edge=$('#reveal');
edge.addEventListener('pointerdown',()=>{
  held=false;
  hold=setTimeout(()=>{
    if(!solo()||!state||sheet.open||offline.open)return;
    held=true;avatar.stop();background();
  },620);
});
for(const name of ['pointerup','pointercancel','pointerleave'])edge.addEventListener(name,()=>clearTimeout(hold));
edge.addEventListener('contextmenu',e=>e.preventDefault());
actions.team=createTeam({modal,close,notify,safe,svg,api,respond,getState:()=>state,pair:()=>wifiDetails()});
Object.assign(actions,createStudioPanel({getState:()=>state,api,modal,close,notify,respond,safe,svg,button,row,field,pref,save,
  pair:()=>wifiDetails(),canReport:()=>!talk.active&&!busy&&!offline.open&&!sheet.open}));
const alerts=createAlerts({api,getState:()=>state,modal,notify,respond,pair:()=>wifiDetails(),safe,svg,row,button,save,pref,
  canSpeak:()=>!busy&&!talk.active&&!sheet.open&&!offline.open});
actions.monitor=alerts.monitor;
const panelContext={api,modal,safe,notify,close,button,svg,getState:()=>state};
const companion=createCompanionPanel({...panelContext,showCharacter:focusCaptain,
  showDashboard:()=>{reveal();view(false)},speak:text=>avatar.speak(text)});
const agenda=createCalendarPanel(panelContext);
actions.calendar=agenda;
const computers=computerPanel({modal,safe,button,api,getState:()=>state,refresh,notify,submit});
actions.computers=computers.list;
actions.operations=createOperationsPanel({modal,api,safe,svg,button,notify,getState:()=>state,showDevice,
  report(title,message){
    if(!busy&&!sheet.open&&!talk.active&&!offline.open&&!$('#mic').classList.contains('listening'))respond(title,message);
    else{log(title,message);if(!sheet.open&&!offline.open)(solo()?caption:notify)('운영실에 새 작업 결과가 있어요.')}
  }
});
const concierge=createConcierge({modal,safe,notify,submit,api,respond,close,onCall,calendar:task=>actions.calendar(task)});
let lastCall=pref('currentCall',null),checkingCall=false;
function onCall({id}){
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))return;
  lastCall={id,until:Date.now()+10*60000};
  save('currentCall',lastCall);
}
async function checkCall(){
  if(!lastCall||checkingCall||!state||offline.open||document.hidden)return;
  const current=lastCall;
  checkingCall=true;
  try{
    let message='통화 결과가 확인되지 않았어요. 재발신하기 전에 통화 서비스의 내역을 확인해 주세요.';
    if(Date.now()<current.until){
      const result=await api('calls',{op:'result',id:current.id});
      if(result.state==='calling')return;
      message=result.reply;
    }
    if(current!==lastCall||offline.open||document.hidden)return;
    lastCall=null;save('currentCall',null);
    if(busy||sheet.open||(talk.active?!talk.pauseForReply():$('#mic').classList.contains('listening'))){
      log('대리 전화 결과',message);
      (solo()?caption:notify)('전화 결과가 도착했어요. 작업 기록에서 확인하세요.');
    }else respond('대리 전화 결과',message);
  }catch{/* A failed status request must never cause another call. */}
  finally{checkingCall=false}
}
setInterval(checkCall,8000);
function localAction(text){
  if(concierge(text))return true;
  if(state?.paired===false){
    const task=calendarIntent(text);
    if(task){agenda(task.task).catch(e=>notify(e.message));return true}
  }
  return false;
}
// Use the existing mobile listener for HTTPS-only screens. Only navigate
// to this laptop's fixed companion port, never to a URL supplied by a task.
function mobileScreen(hash,open){
  return (...args)=>{
    const secure='https://'+location.hostname+':4378/';
    if(location.protocol==='http:'&&state?.paired===false&&state.voiceUrl===secure){
      location.assign(secure+hash);
      return;
    }
    return open(...args);
  };
}
actions.operations=mobileScreen('#ops',actions.operations);
actions.companion=mobileScreen('#devices',()=>companion.open());
actions.routines=createRoutinesPanel(panelContext);

// Guest shortcuts share the same reviewed paths as voice commands. No private
// file lists, credentials or other clients' conversations travel to the tablet.
const homeTasks={
  team:'',organize:'바탕화면 정리 계획을 세워 줘. 파일은 아직 옮기거나 삭제하지 마.',
  storage:'저장 공간을 점검하고 정리 가능한 용량을 알려 줘. 삭제는 하지 마.',
  routines:'노트북의 반복 작업 실행 상태를 확인해 줘.',
  apple:'Apple 개발자 서비스와 TestFlight 상태를 확인해 줘.',
  models:'노트북에 연결된 AI의 사용 가능 여부만 확인해 줘.',
  wake:'노트북의 Wake-on-LAN 지원 여부와 설정 상태를 확인해 줘.',
};
for(const key of [...Object.keys(homeTasks),'lab','dev','remote','database','reports','aws','work']){
  const original=actions[key];
  actions[key]=(...args)=>{
    if(state?.paired!==false)return original(...args);
    if(Object.hasOwn(homeTasks,key))return delegate(homeTasks[key],'codex');
    return actions.operations();
  };
}
let dueRequest=false,calendarEpoch=0;
const dueButton=$('#calendarAlert');
function clearCalendarAlert(){
  calendarEpoch++;
  dueButton.hidden=true;
  dueButton.textContent='';
  dueButton.onclick=null;
}
async function checkCalendar(){
  if(dueRequest||!state||offline.open||document.hidden)return;
  const epoch=calendarEpoch;
  dueRequest=true;
  try{
    const {due}=await api('calendar',{op:'due'});
    if(epoch!==calendarEpoch||!state||offline.open||document.hidden)return;
    const next=due?.[0];
    dueButton.hidden=!next;
    if(!next)return clearCalendarAlert();
    dueButton.textContent='일정 · '+new Date(next.at).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})+'  '+next.title;
    dueButton.onclick=async()=>{
      dueButton.hidden=true;
      try{await api('calendar',{op:'dismiss',id:next.id});await actions.calendar({id:next.id})}
      catch(e){notify(e.message)}
    };
  }catch{clearCalendarAlert()}
  finally{dueRequest=false}
}
setInterval(checkCalendar,30000);
function view(studio){
  document.body.classList.toggle('studio',studio);
  $('#view').innerHTML=svg(studio?'MonitorSmartphone':'Sparkles');
  $('#view').setAttribute('aria-label',studio?'대시보드 보기':'비서 화면 보기');
  $('#view').title=$('#view').getAttribute('aria-label');
  save('studio',studio);
  window.scrollTo(0,0);
}
view(pref('studio',true));
function clock(){
  const now=new Date();
  $('#now').textContent=now.toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'short'})+'  ·  '+now.toLocaleTimeString('ko-KR',{hour:'numeric',minute:'2-digit'});
}
clock();setInterval(clock,10000);
let inFull=false;
function fullChanged(){
  const showing=!!(document.fullscreenElement||document.webkitFullscreenElement);
  if(inFull&&!showing)reveal();
  inFull=showing;
}
document.addEventListener('fullscreenchange',fullChanged);
document.addEventListener('webkitfullscreenchange',fullChanged);
async function fullscreen(){
  focusCaptain();
  if(document.fullscreenElement||navigator.standalone||matchMedia('(display-mode: standalone)').matches)return;
  const root=document.documentElement;
  const request=root.requestFullscreen||root.webkitRequestFullscreen;
  try{await request?.call(root)}catch{/* The character-only layout remains available. */}
}
document.addEventListener('keydown',e=>{
  if(sheet.open||offline.open||!solo())return;
  if(e.key==='Escape'){reveal();return;}
  if(e.key===' '&&(e.target===document.body||e.target===$('#character'))){e.preventDefault();$('#character').click()}
  else if(!e.metaKey&&!e.ctrlKey&&!e.altKey&&(e.key.length===1||e.key==='Process')){reveal();input.focus()}
});
let startY;
document.addEventListener('touchstart',e=>{startY=e.touches[0]?.clientY},{passive:true});
document.addEventListener('touchend',e=>{
  if(!sheet.open&&!offline.open&&solo()&&startY-e.changedTouches[0]?.clientY>65)reveal();
},{passive:true});

function showDevice(item) {
  const {id,kind,name,online,on,brightness,canDim,actions}=item;
  if(kind==='computer')return computers.show(item);
  if(kind==='pc'){
    modal(name,`<p>Windows PC · ${online?'연결됨':'오프라인'}</p><div class="rowlist">${actions.map(key=>button('pc:'+key,pcActions[key][0],pcActions[key][1])).join('')}</div>`);
    return;
  }
  modal(name,`<p>${safe(titles[kind])} · ${online?(on?'켜짐':'꺼짐'):'오프라인'}</p>
    ${online?'<button id="power" class="primary">'+svg('Power')+(on?'끄기':'켜기')+'</button>':
      '<p>전원과 IP 주소, PC의 집 Wi-Fi 연결을 확인해 주세요.</p>'+row('retry','연결 상태 확인','RefreshCw')}
    ${canDim&&online?`<label>밝기 <output>${brightness??50}%</output><input type="range" min="1" max="100" value="${brightness??50}"></label><button id="dim" class="soft">밝기 적용</button>`:''}
    ${state.owner?'<hr>'+button('remove','등록 해제','Trash2','soft'):''}`);
  if(online)$('#power').onclick=()=>control(id,on?'off':'on',name+(on?' 끄기':' 켜기'));
  if($('#dim')){
    const slider=$('input[type=range]');
    slider.oninput=()=>$('output').textContent=slider.value+'%';
    $('#dim').onclick=()=>control(id,'brightness',name+' 밝기 '+slider.value+'%',+slider.value);
  }
  const remove=$('[data-do=remove]');
  if(remove)remove.onclick=()=>{modal('등록을 해제할까요?',`<p>팡팡이의 기기 목록에서 ${safe(name)}을 삭제합니다. 기기의 전원 상태는 유지됩니다.</p><button id="forget" class="primary">등록 해제</button>`);
    $('#forget').onclick=()=>configure({type:'remove',id});};
}
async function configure(data){
  try{await api('config',data);close();await refresh();notify('저장했어요.')}catch(e){notify(e.message)}
}
function addDevice(kind='light'){
  if(!state.owner)return modal('기기 추가','<p>기기 등록은 PC에서만 할 수 있어요. PC의 팡팡이에서 ‘기기 추가’를 누르세요.</p>');
  const ha=state.admin.haUrl;
  modal('기기 추가',`${state.wifi.url?'':'<p>기기를 제어하려면 먼저 현재 Wi-Fi를 집으로 연결해 주세요.</p>'+row('connect','집 Wi-Fi 연결','Wifi')}
    <form id="newDevice" class="stack">
      ${field('name','기기 이름','',`required maxlength="30" placeholder="${kind==='light'?'거실 조명':'책상 플러그'}"`)}
      <label>연결 방식<select name="type"><option value="ha">Home Assistant</option><option value="shelly">Shelly Gen2+ · 직접 연결</option></select></label>
      <div class="stack" id="ha">
        ${field('url','Home Assistant 주소',ha,'required placeholder="http://192.168.1.10:8123" '+(ha?'readonly':''))}
        ${field('token','장기 액세스 토큰','',`type="password" autocomplete="off" ${ha?'placeholder="저장된 토큰 사용"':'required'}`)}
        ${field('entity','엔티티 ID','','required pattern="(light|switch)\\.[a-z0-9_]+" placeholder="'+(kind==='light'?'light.living_room':'switch.desk')+'"')}
        <p>토큰은 PC의 로컬 설정 파일에 저장하며 연결한 기기로 보내지 않아요.</p>
      </div>
      <div class="stack" id="shelly" hidden>
        ${field('ip','기기 IP 주소','','required placeholder="192.168.1.20"')}
        <label>기기 종류<select name="kind"><option value="light">조명</option><option value="switch">플러그</option></select></label>
        ${field('channel','채널 번호','0','type="number" required min="0" max="255"')}
        <p>인증이 필요한 Shelly 기기는 Home Assistant에서 연결해 주세요.</p>
      </div><button class="primary">기기 등록</button>
    </form>`);
  const form=$('#newDevice');
  form.elements.kind.value=kind;
  function change(){
    for(const id of ['ha','shelly']){
      const area=$('#'+id);
      area.hidden=id!==form.elements.type.value;
      area.querySelectorAll('input,select').forEach(el=>el.disabled=area.hidden);
    }
  }
  form.elements.type.onchange=change;change();
  form.onsubmit=e=>{e.preventDefault();const data=Object.fromEntries(new FormData(form));if(data.type==='shelly')data.channel=+data.channel;configure(data)};
}
function previewPose(mood){
  if(mood==='idle')return;
  avatar.set(mood);
  setTimeout(()=>{if($('#stage').dataset.mood===mood&&!talk.active&&!busy)avatar.set('idle')},1400);
}
function settings(){
  const owner=state.admin;
  modal('설정',`
    <p>“팡팡아, 노트북 화면 좀 살펴봐 줘”라고 하면 Codex가 직접 확인해요. Dot에 말을 전하려면 “닷에게”로 시작하세요.</p>
    ${row('operations','운영실 · 서버와 배포','Network')}
    ${row('computers','내 컴퓨터 · Mac과 Windows','Laptop')}${row('concierge','대리 전화 · 예약','MessageCircle')}
    ${row('calendar','일정 관리','CalendarDays')}${row('routines','반복 작업','RefreshCw')}${row('companion','폰 · iPad 화면 연결','MonitorSmartphone')}
    ${row('connect',state.owner?'휴대폰 · iPad 연결':'PC 연결 정보','Wifi')}
    ${row('studio','개발실','SquareTerminal')}${row('debate','AI 토론방','MessageCircle')}
    ${state.owner?row('geminiReview','제미나이 검토','MessageCircle'):''}
    ${row('full','전체 화면','Maximize')}${row('power','컴퓨터 전원','Power')}${dotCalls?'':row('toggleVoice',voice?'음성 응답 끄기':'음성 응답 켜기',voice?'Volume2':'VolumeX')}
    ${row('voiceChoice',dotCalls?'팡팡이와 닷 통화':'팡팡이 목소리','AudioLines')}${row('mobileVoice','폰 · iPad 마이크','Mic')}
    ${row('eyes','팡팡이의 눈 · 카메라','Camera')}
    ${row('language',locale==='ko-KR'?'음성 인식 · 한국어 → English':'Voice input · English → 한국어','Mic')}
    <p>일반 질문은 노트북에 로그인한 Codex가 답해요. 이 화면의 최근 세 차례 대화는 노트북 메모리에 최대 10분 동안 유지해요. 음성 인식 과정에서 브라우저 제조사가 음성을 처리할 수 있어요. ${dotCalls?'닷 통화는 ChatGPT 앱에서 열려요. 여기서는 답변을 글로 보여 드려요.':'응답은 기기에 설치된 목소리로 읽어요.'} 이 브라우저에 기록을 40개까지 저장해요.</p>
    ${row('background','배경 그라데이션','WandSparkles')}
    <strong>내 캐릭터</strong>
    ${row('portraitVersion',pref('classic',false)?'고화질 캐릭터로 바꾸기':'기존 Dot 원본으로 바꾸기','Sparkles')}
    <p>기본 이미지를 고르거나 상황별로 등록해 두면 팡팡이가 알아서 바꿔요. 이 브라우저에만 저장해요.</p>
    <label>바꿀 모습<select id="portraitSlot">${Object.entries({idle:'기본 모습',listening:'듣는 중',thinking:'생각 중',speaking:'말하는 중',happy:'일을 마쳤을 때',error:'확인이 필요할 때'}).map(([value,label])=>'<option value="'+value+'">'+label+(avatar.status().includes(value)?' · 등록됨':'')+'</option>').join('')}</select></label>
    <label>이 기기의 Dot 이미지<input type="file" id="custom" accept="image/png,image/gif,image/jpeg,image/webp"></label>
    ${row('resetAvatar','기본 동작으로 복원','RefreshCw')}
    ${owner?`<hr><form class="stack" id="preferences">
      ${field('pcName','PC 이름',owner.pcName,'required maxlength="30"')}
      ${field('dot','내 Dot 이메일',state.dot,'type="email" placeholder="이름@dotmail.com"')}
      <p>Dot 프로필에서 설정한 주소를 입력하면 전용 메일 초안을 열 수 있어요.</p>
      ${field('thread','Codex 대화 ID',owner.thread,'placeholder="기존 대화의 UUID" autocomplete="off"')}
      ${field('dotUrl','내 Dot 대화 주소',state.dotUrl==='https://chatgpt.com/dots'?'':state.dotUrl,'type="url" placeholder="https://chatgpt.com/dots/…" autocomplete="off"')}
      <p>자동 전달에는 한 대화의 전체 주소가 필요해요. 목록 주소는 사용할 수 없어요.</p>
      <p>${owner.cli?'Codex 명령 도구를 찾았어요. ID를 비우면 전달이 꺼져요.':'PC에서 Codex 명령 도구를 찾지 못했어요. 데스크톱 앱을 설치하고 다시 실행해 주세요.'}</p>
      <button class="primary">설정 저장</button>
    </form>`:'<p>Dot 이메일과 Codex 대화는 PC에서 설정할 수 있어요.</p>'}
    ${button('help','한국어 명령어 보기','CircleHelp')}`);
  $('#custom').onchange=async e=>{
    const file=e.target.files[0];if(!file)return;
    try{const mood=$('#portraitSlot').value;await avatar.custom(file,mood);close();previewPose(mood);notify('이 기기의 이미지를 바꿨어요.')}catch(err){notify(err.message)}
  };
  if(owner)$('#preferences').onsubmit=e=>{e.preventDefault();configure({type:'assistant',...Object.fromEntries(new FormData(e.target))})};
}
function wifiDetails(link) {
  if(!state.owner){
    if(state.paired!==false)return modal('PC 연결 정보','<p>집 Wi-Fi에서 노트북과 연결했어요. 개인 작업도 사용할 수 있어요.</p>');
    return modal('집 Wi-Fi에 연결됨',`
      <p>지금 바로 대화하거나 컴퓨터를 제어할 수 있어요. 이 기기에서 만든 일정은 이 브라우저에 저장돼요.</p>
      ${row('computers','내 컴퓨터','Laptop')}${row('concierge','대리 전화 · 예약','MessageCircle')}
      ${row('calendar','이 기기의 일정','CalendarDays')}${row('monitor','서버 감시 · 알림','Bell')}
      ${row('checkServer','서버 점검','Cloud')}${row('checkDb','데이터베이스 상태','ListChecks')}
      ${row('checkApp','앱 테스트','CheckCheck')}${row('delegate','노트북에 작업 맡기기','SquareTerminal')}
      <p>계정과 원본 파일은 노트북에서 관리해요. 외부 발신과 자유 형식 작업은 노트북에 해당 요청만 표시해 승인받아요.</p>`);
  }
  const info=state.wifi;
  modal('휴대폰 · iPad 연결',`
     ${info.auto&&link?.qr?`<img class="qr" alt="이 앱 주소" src="${link.qr}"><p>집 Wi-Fi에서 이 주소를 열면 바로 연결돼요. Safari 공유 메뉴에서 홈 화면에 추가할 수 있어요.</p>`:''}
     ${info.url&&info.auto?`<strong>${safe(info.url)}</strong>`:''}
     <p>자동 연결을 켜면 집 Wi-Fi에 접속한 방문객도 대화, 유튜브, PC 전원과 조명 제어를 사용할 수 있어요. Dot 전송이나 자유 형식 작업은 노트북에서 한 건씩 확인합니다.</p>
     ${info.url?.startsWith('https:')?'':'<p>기본 HTTP 연결은 암호화되지 않아요. 신뢰하는 집 Wi-Fi에서만 사용하세요.</p>'}
     ${info.trusted&&!info.url?.startsWith('https:')?row('mobileVoice','폰 · iPad 마이크','Mic'):''}
     ${row('auto',info.auto?'자동 연결 끄기':'집 Wi-Fi 자동 연결 켜기','Wifi')}
     ${info.trusted?row('revoke','모든 연결 해제 및 Wi-Fi 지우기','LogOut'):''}`);
}
async function issue(el,options={}){
  el.disabled=true;
  try{const link=await api('wifi',{...options,code:false});await refresh();wifiDetails(link)}
  catch(e){wifiDetails();notify(e.message)}
  finally{el.disabled=false}
}
function receipt(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
}
const dotsUrl=()=>state.dotUrl || 'https://chatgpt.com/dots';
async function copyText(area){
  area.focus();area.select();
  try{await navigator.clipboard.writeText(area.value);return true}
  catch {try{return document.execCommand('copy')}catch{return false}}
}
function screenWork(){
  const jobs=[
    '프로젝트 테스트를 실행하고 실패한 항목과 근거를 정리해 줘',
    '스테이징 배포 대상과 현재 버전을 확인하고 승인 후 배포와 상태 검사를 진행해 줘',
    '최근 정상 버전과 영향을 검토하고 승인 후 롤백하고 확인해 줘',
    '서버 상태와 최근 오류를 읽기 전용으로 점검해 줘',
    'DB 상태와 백업 대상을 확인하고 승인 후 스냅샷을 만들고 완료 여부를 확인해 줘',
  ];
  modal('컴퓨터 유즈',`
    <label>작업 환경<select id="screenHost"><option value="docker">Docker</option><option value="mac">Mac · Xcode</option></select></label>
    <label>작업<select id="screenJob">${['프로젝트 테스트','스테이징 배포','이전 버전 복원','서버 점검','DB 백업'].map((title,i)=>'<option value="'+i+'">'+title+'</option>').join('')}</select></label>
    <label>프로젝트 이름 (선택)<input id="screenProject" maxlength="48" autocomplete="off" placeholder="현재 프로젝트"></label>
    <label><input id="viaDot" type="checkbox"> 내 Dot에도 먼저 접수 요청</label>
    <p>선택하면 프로젝트 이름과 작업 요청을 내 Dot에 보냅니다. 해제하면 Codex에 바로 요청해요. Mac은 노트북에서 접근 가능한 연결이 필요해요.</p>
    ${button('sendScreen','작업 요청','SquareTerminal','primary')}${button('operations','돌아가기','','soft')}`);
  $('#sheetBody [data-do="sendScreen"]').onclick=e=>{
    e.stopPropagation();
    const project=$('#screenProject').value.trim();
    if(project&&!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u.test(project))return notify('프로젝트 이름만 입력해 주세요. 경로나 주소는 사용할 수 없어요.');
    const job=jobs[$('#screenJob').selectedIndex];
    const host=$('#screenHost').value==='mac'?'이미 연결된 Mac':'등록한 Docker 환경';
    const text='컴퓨터 유즈로 '+host+'에서 '+(project?'“'+project+'”':'현재 프로젝트')+'의 '+job+'. 대상이 불명확하거나 화면 접근이 없으면 멈춰 줘. 배포·복원·백업 전에는 별도 승인을 받고 검증 결과를 알려 줘.';
    return submit({text,route:'handoff',target:$('#viaDot').checked?'dispatch':'computer'},true);
  };
}

async function controlStatus(){
  const mark=$('#controlStatus');
  if(!mark)return;
  const local=$('#localSpeech');
  if(local&&window.isSecureContext&&navigator.mediaDevices?.getUserMedia){
    api('screen-speech',{op:'status'}).then(({ready})=>{
      if(local.isConnected&&ready)local.hidden=false;
    }).catch(()=>{});
  }
  try{
    const status=await api('control-status');
    if(!mark.isConnected)return;
    mark.textContent=!status.configured?'노트북에서 Codex 작업 대화를 설정해 주세요.':
      status.computerUse==='enabled'?'Codex 대화 설정됨 · 컴퓨터 유즈 켜짐 · 설정만 확인했어요.':
      status.computerUse==='disabled'?'노트북의 Codex에서 컴퓨터 유즈를 켜 주세요.':'컴퓨터 유즈 설정을 확인하지 못했어요.';
  }catch{if(mark.isConnected)mark.textContent='노트북 연결 상태를 확인하지 못했어요.'}
}

const incidentLabels=new Map([
  ['init',['초기화 실패','Codex에서 새 작업 대화를 연결한 뒤 연결 점검을 실행하세요.']],
  ['queue',['대기열 등록 미확인','다시 요청하기 전에 노트북의 Codex 대기열을 확인하세요.']],
  ['target',['Dot 대상 미확인','설정의 내 Dot 대화 주소와 로그인된 브라우저 탭을 확인하세요.']],
  ['timeout',['응답 시간 초과','전송 여부를 확인할 수 없어요. 다시 보내기 전에 기존 대화를 확인하세요.']],
  ['uncertain',['결과 미확인','원래 대화에서 전송 여부를 먼저 확인하세요.']],
  ['ready',['초기화 성공','Dot 로그인과 실제 전송 여부는 별도로 확인해야 해요.']]
]);
async function showControlCheck(op='status'){
  const panel=$('#controlCheck');
  if(!state?.owner||!panel||!sheet.open)return;
  const trigger=panel.querySelector('button'),mark=panel.querySelector('[role=status]');
  trigger.disabled=true;
  if(op==='start')mark.textContent='컴퓨터 유즈를 점검하고 있어요. Dot에 메시지를 보내지 않아요.';
  try{
    const {events,blocked,checking,persisted}=await api('control-check',{op});
    if(!panel.isConnected||!sheet.open)return;
    const latest=events[0],info=incidentLabels.get(latest?.code);
    mark.textContent=(checking?'초기화 점검 중입니다. Dot에는 메시지를 보내지 않아요.':
      (blocked?'반복 실패로 화면 작업과 Dot 전달을 중지했어요. 연결 점검에 성공하면 해제돼요. ':'')+
      (info?'최근 기록 · '+info[0]+' ('+new Date(latest.at).toLocaleString('ko-KR')+'). '+info[1]:'Codex에 초기화 점검만 요청해요. 입력한 내용은 보내지 않아요.'))+
      (persisted?'':' 기록 파일을 확인할 수 없어 이번 실행 중에만 기록해요.');
    const log=panel.querySelector('details');
    log.hidden=!events.length;
    log.querySelector('summary').textContent='최근 기록 '+events.length+'건 · 초기화 실패 '+events.filter(e=>e.code==='init').length+'건';
    const repeats=[];
    for(const [code,[label,tip]] of incidentLabels){
      if(code==='ready')continue;
      const count=events.filter(e=>e.code===code).length;
      if(count>=2)repeats.push(label+' '+count+'회 · '+tip);
    }
    log.querySelector('p').textContent=repeats.join(' ');
    log.querySelector('ol').replaceChildren(...events.map(({code,at})=>{
      const item=document.createElement('li');
      item.textContent=new Date(at).toLocaleString('ko-KR')+' · '+(incidentLabels.get(code)?.[0]||'확인 필요');
      return item;
    }));
    if(checking){
      setTimeout(()=>{if(panel.isConnected)void showControlCheck()},3000);
      return;
    }
  }catch(error){
    mark.textContent=error.status===403||error.status===404?'연결 점검을 사용하려면 노트북의 Captain을 다시 시작하세요.':error.message;
  }
  trigger.disabled=false;
}
function delegate(text='',target='choice'){
  const computer=target==='computer'||target==='choice';
  const codex=target==='codex';
  modal(codex?'Codex에게 부탁하기':target==='dot'?'내 Dot에게 부탁하기':'컴퓨터 유즈',
    `${computer?`<p id="controlStatus" role="status">Codex 연결을 확인하고 있어요…</p>
    ${button('controlVoice','음성으로 화면 작업 요청','Mic','primary')}
    <p>“계산기 열어 줘”처럼 한 가지 작업을 말하세요. “노트북 화면 좀 살펴봐 줘”라고 하면 화면을 바꾸지 않고 확인해요. 전송 전에는 “취소”라고 말하세요. 답장이 늦으면 노트북에서 승인 요청을 확인하세요.</p>
    <div id="localSpeech" hidden>
      ${button('localVoice','노트북에서 음성 인식','AudioLines','soft')}
      <p>기본 인식이 어려울 때 사용하세요. 최대 20초의 음성을 노트북에서 글로 바꾸고, 내용을 확인한 뒤 Codex에 요청합니다.</p>
    </div>
    <label><input type="checkbox" id="useComputer" checked> 입력한 작업에 컴퓨터 유즈 사용</label>
    <label><input id="passToDot" type="checkbox"> 입력한 요청을 먼저 내 Dot에도 전송</label>`:'<p>요청할 내용을 입력해 주세요.</p>'}
    ${!codex&&state.owner?`<div id="controlCheck" class="stack">
      <p role="status">최근 연결 기록을 확인하고 있어요.</p>
      ${button('checkControl','연결 점검','RefreshCw','soft')}
      <details hidden><summary>최근 기록</summary><p></p><ol></ol></details>
    </div>`:''}
    <textarea id="task" maxlength="1400" aria-label="작업 내용" placeholder="예시) 내 PC에서 이번 주에 수정한 문서 목록을 정리해 줘">${safe(text)}</textarea>
    ${target!=='dot'?button('queue','노트북에 작업 요청','SquareTerminal','primary'):''}
    ${!codex?button('sendDot','내 Dot에 보내기','MessageCircle',target==='dot'?'primary':'soft')+button('draftDot','Dot에 전달할 내용 보기','Copy','soft'):''}
    ${state.paired===false?'<p>Dot 전송이나 자유 형식 작업을 요청하면 노트북에 실행할 내용이 표시돼요.</p>':''}
    <details><summary>ChatGPT Dot에서 말하려면</summary><p>데스크톱 ChatGPT의 Dot에서 이 컴퓨터를 연결한 뒤, Dot 음성 통화에서 “팡팡아, 이 노트북의 Codex에 컴퓨터 유즈로 계산기를 열어 달라고 해 줘”라고 말해 보세요. 여기서 시작한 음성 요청은 Codex로 바로 갑니다.</p></details>
    <a href="https://help.openai.com/en/articles/20001530-getting-started-with-your-dot" target="_blank" rel="noreferrer">Dot 연결 방법 보기 ↗</a>`);
  if(computer)void controlStatus();
  else if(!text)$('#task').focus();
  if(!codex&&state.owner)void showControlCheck();
}
async function makeDraft(text){
  if(!text)return notify('전달할 내용을 입력해 주세요.');
  const id=state.paired===false?undefined:receipt();
  const draft=id?await api('draft',{text,receipt:id}):{text};
  const mailto=state.dot&&('mailto:'+state.dot+'?subject='+encodeURIComponent('Captain Agent 작업 요청')+'&body='+encodeURIComponent(draft.text));
  modal('내 Dot에 전달하기',`<p>아래 내용을 복사해 ChatGPT 앱의 Dot 탭에 붙여넣고 보내세요. PC에서는 웹에서도 열 수 있어요.</p>
    <textarea id="prepared" rows="7" readonly aria-label="전달할 명령과 답장 경로">${safe(draft.text)}</textarea>
    ${button('copyDot','명령 복사','Copy','primary')}
    <a href="${safe(dotsUrl())}" target="_blank" rel="noreferrer" class="btn soft">${svg('ExternalLink')}Dot 열기</a>
    ${mailto?`<a id="emailDraft" href="${safe(mailto)}" class="btn soft">${svg('Mail')}Dot 메일 초안 열기</a>`:state.owner?row('settings','Dot 이메일 설정','Mail'):''}
    <p id="handoffStatus">아직 전송되지 않았어요. ${id?'답장 요청에는 이 프로젝트의 PC 폴더 경로가 들어갑니다.':'요청한 기기로만 답장을 받아요.'}</p>`);
  $('[data-do=copyDot]').onclick=async()=>{
    if(!await copyText($('#prepared')))return notify('선택된 내용을 길게 눌러 복사해 주세요.');
    $('#handoffStatus').textContent='복사했어요. Dot에 붙여넣고 전송하세요.';
    log(text,'Dot 전달용 명령을 복사했어요. 전송은 ChatGPT에서 완료하세요.',id);
  };
  if(mailto)$('#emailDraft').onclick=()=>{
    $('#handoffStatus').textContent='ChatGPT 가입 주소로 메일을 보내야 Dot에 전달돼요.';
    log(text,'Dot 메일 초안을 요청했어요. 메일 앱에서 전송을 확인하세요.',id);
  };
}
// Persist completed replies before trying to read them. A poll can finish
// during a command, speech playback, a microphone restart or an open dialog.
const inbox=createReplyInbox({
  entries:()=>history,
  save:()=>save('history',history),
  audience:()=>state?.paired===false?'guest':'paired',
  canPlay(afterSpeech){
    if(!state||busy||sheet.open||offline.open||document.hidden||avatar.speaking)return false;
    if(!talk.active)return !$('#mic').classList.contains('listening');
    return afterSpeech&&!talk.listening||talk.pauseForReply();
  },
  deliver(item){
    history=history.filter(h=>h!==item);
    respond(item.text,item.reply,{voiceCheck:item.voiceCheck});
  }
});
let polling=false;
async function checkReplies(){
  if(!state||offline.open||document.hidden||polling)return;
  inbox.playNext();
  const guest=state.paired===false;
  const pending=history.filter(h=>h.receipt&&(!guest||Date.now()-h.at<(h.development?40*60_000:600000)));
  if(!pending.length)return;
  polling=true;
  try{
    const {replies,traces}=await api(guest?'task-replies':'replies',{ids:pending.map(h=>h.receipt)});
    if(!state||offline.open||guest!==(state.paired===false))return;
    for(const item of pending)if(traces?.[item.receipt])item.voiceCheck=traces[item.receipt];
    inbox.receive(pending,replies);
    inbox.playNext();
  }catch{/* Resume on the next foreground poll. */}finally{polling=false}
}
function historyPage(){
  modal('작업 기록',history.length?
    history.map((h,i)=>`<div class="record"><time>${new Date(h.at).toLocaleString('ko-KR')}</time><strong>${safe(h.text)}</strong><p>${safe(h.reply)}</p>${button('hear:'+i,dotCalls?'닷 통화에 가져가기':'답변 듣기',dotCalls?'ArrowUpRight':'Volume2','text')}</div>`).join('')+
    button('clear','이 기기의 기록 지우기','Trash2','soft'):
    '<p>아직 기록이 없어요. 홈에서 “PC 상태 알려 줘”라고 해 보세요.</p>');
}
function help(){
  modal('이렇게 말해 보세요',`<p>마이크를 눌러 한국어로 말하고, 전송 전에 내용을 확인해 주세요. 앱 마이크가 지원되지 않으면 키보드의 받아쓰기를 사용하세요.</p>
    <div class="rowlist">${['팡팡아, 내 컴퓨터 상태 알려 줘','내 컴퓨터 목록','맥북 소리 줄여 줘','전화로 예약해 줘','앱 테스트 돌려 줘','서버 상태 알려 줘','디비 상태 확인해 줘','바탕화면 사진 정리해 줘','컴 용량 관리해 줘','깃허브 변경 사항 보여 줘','AWS 연결 확인해 줘','컴퓨터 꺼 줘','유튜브에서 재즈 검색해 줘','유튜브 일시정지','유튜브 10초 앞으로','메모장 열어 줘','소리 좀 줄여 줘','거실 불 켜 줘','거실 조명 밝기 오십 퍼센트로 해 줘','책상 플러그 꺼 줘','닷에게 이번 주 일정 정리해 줘'].map(t=>button('example',t,'MessageCircle')).join('')}</div>
    <p>조명과 플러그는 등록된 이름으로 불러 주세요. 여러 기기가 있으면 방 이름까지 말해 주세요.</p>`);
}
function startCommand(){
  if(sheet.open||offline.open||document.hidden)return;
  sight.cancelStart();
  voiceTurn++;
  caption('');
  if(!talk.listening){
    speech.cancel();avatar.stop();
    if(voice&&window.isSecureContext)avatar.prepareVoice(locale);
  }
  avatar.react('wave');
  talk.start();
}
async function act(el){
  const [action,arg]=el.dataset.do.split(':');
  if(action==='close')return close();
  if(action==='eyes')return sight.open();
  if(action==='computers')return computers.list();
  if(action==='operations')return actions.operations();
  if(action==='screenWork')return screenWork();
  if(action==='checkControl')return showControlCheck('start');
  if(action==='geminiReview'&&state?.owner)return openGeminiReview({...panelContext,submit,isBusy:()=>busy});
  if(action==='localVoice'){
    if(busy)return notify('앞선 요청을 기다리고 있어요.');
    if(!window.isSecureContext)return voiceControls.setup();
    return recorder.open(locale);
  }
  if(action==='controlVoice'){
    if(busy)return notify('먼저 보낸 요청을 기다리고 있어요.');
    if(!window.isSecureContext)return voiceControls.setup();
    focusCaptain();
    screenOnce=true;
    screenTimeout=setTimeout(()=>{
      if(screenOnce){talk.stop();caption('시간이 지나 화면 요청을 취소했어요.')}
    },25000);
    caption('Codex · 화면 작업 한 가지를 말씀해 주세요.');
    return talk.start();
  }
  if(action==='concierge')return concierge('전화 및 예약');
  const checks={checkServer:'서버 상태 알려 줘',checkDb:'디비 상태 확인해 줘',checkApp:'앱 테스트 돌려 줘'};
  if(Object.hasOwn(checks,action))return submit({text:checks[action]});
  if(action==='stopEyes'){sight.stop();notify('카메라를 껐어요.');return}
  if(action==='reveal'){if(held){held=false;return}return reveal()}
  if(action==='ipadCommand'&&dotCalls){
    if(talk.active){talk.stop();avatar.stop();return}
    if(!solo()||sheet.open)focusCaptain();
    return startCommand();
  }
  if(action==='hello'){
    return startCommand();
  }
  if(action==='mic'&&talk.active){talk.stop();avatar.stop();return}
  if(!state)return refresh();
  if(['power','wake','storage','work','aws','organize','youtube','studio','lab','dev','remote','apple','database','reports','debate','models','join','monitor','routines','calendar','companion'].includes(action))return actions[action]();
  switch(action){
    case 'full':if(sheet.open)close();return fullscreen();
    case 'view':return view(!document.body.classList.contains('studio'));
    case 'pcMenu':return showDevice(state.devices.find(d=>d.kind==='pc'));
    case 'auto':return issue(el,{auto:!state.wifi.auto});
    case 'background':return background();
    case 'team':return actions.team();
    case 'home':return view(true);
    case 'mic':
      if(!window.isSecureContext)return voiceControls.setup();
      talk.stop();avatar.stop();return speech.toggle();
    case 'voiceChoice':return voiceControls.picker();
    case 'mobileVoice':return voiceControls.setup();
    case 'language':if(sheet.open)close();return changeLanguage(locale==='ko-KR'?'en-US':'ko-KR');
    case 'voice': case 'toggleVoice':
      if(dotCalls)return voiceControls.picker();
      talk.stop();voice=!voice;save('voice',voice);voiceButton();
      if(voice)avatar.speak('이제 한국어로 답할게요.');else avatar.stop();
      if(action==='toggleVoice')settings();return;
    case 'status':return pcCommand('status');
    case 'pc':return pcCommand(arg);
    case 'devices':return modal('내 기기',`<div class="rowlist">${state.devices.map((d,i)=>button('device:'+i,d.name+' · '+(d.online?'연결됨':'오프라인'),d.kind==='computer'?'Laptop':d.kind==='pc'?'Monitor':d.kind==='light'?'Lightbulb':'Plug')).join('')}</div>${button('add','기기 추가','Plus','primary')}`);
    case 'device':return showDevice(state.devices[+arg]);
    case 'help':return help();
    case 'example':close();draft(el.textContent);input.focus();return;
    case 'history':return historyPage();
    case 'clear':return modal('기록을 지울까요?',`<p>이 브라우저에 저장된 명령과 답변이 지워져요. 새 답장 확인도 중단됩니다. PC에 저장된 파일은 유지됩니다.</p>${button('erase','기록 지우기','Trash2','primary')}`);
    case 'erase':history=[];save('history',[]);$('#response').hidden=true;return close();
    case 'replay':return dotCalls?voiceControls.picker($('#answer').textContent):avatar.speak($('#answer').textContent);
    case 'hear':if(dotCalls)return voiceControls.picker(history[+arg].reply);
      close();return avatar.speak(history[+arg].reply);
    case 'dismiss':avatar.stop();$('#response').hidden=true;return;
    case 'retry':close();return refresh();
    case 'refresh':el.disabled=true;await refresh();el.disabled=false;return;
    case 'add':return addDevice(arg);
    case 'settings':return settings();
    case 'portraitVersion':{
      const next=!pref('classic',false);
      await avatar.load(next?'/api/avatar-classic':'/api/avatar');
      save('classic',next);close();
      notify(avatar.status().includes('idle')?'선택한 사진을 초기화하면 적용돼요.':next?'Dot 원본으로 바꿨어요.':'고화질 캐릭터로 바꿨어요.');return;
    }
    case 'resetAvatar':await avatar.reset($('#portraitSlot').value);close();return;
    case 'dot':return delegate(input.value.trim(),'dot');
    case 'delegate':return delegate(input.value.trim());
    case 'draftDot':return makeDraft($('#task').value.trim());
    case 'sendDot':case 'queue':{
      const text=$('#task').value.trim();
      if(!text)return notify('전달할 내용을 입력해 주세요.');
      const useScreen=$('#useComputer')?.checked;
      const target=action==='sendDot'?'dot':$('#passToDot')?.checked?'dispatch':useScreen?'computer':'codex';
      if(target==='dispatch'&&useScreen)return submit({text:'컴퓨터 유즈로 '+text,route:'handoff',target},true);
      return submit({text,route:'handoff',target},true);
    }
    case 'connect':if($('#connection').classList.contains('off'))return refresh();return state.owner&&state.wifi.auto?issue(el,{}):wifiDetails();
    case 'revoke':return modal('집 Wi-Fi 연결을 해제할까요?',`<p>연결한 모든 기기에서 PC 제어가 중지돼요. 집 Wi-Fi 자동 연결을 켜면 다시 사용할 수 있어요.</p>${button('stopWifi','연결 해제','LogOut','primary')}`);
    case 'stopWifi':await api('revoke');close();return refresh();
  }
}
document.addEventListener('click',e=>{
  const button=e.target.closest('button[data-do]');
  if(button)act(button).catch(err=>notify(err.message));
});
function suspend(){
  cancelRead();
  clearCalendarAlert();
  talk.stop();speech.cancel();avatar.stop();
}
async function resume(){
  if(document.hidden||!await refresh(true)||document.hidden)return;
  checkReplies();checkCall();checkCalendar();
}
document.addEventListener('visibilitychange',()=>document.hidden?suspend():resume());
window.addEventListener('pagehide',suspend);
window.addEventListener('pageshow',event=>{if(event.persisted)resume()});
window.addEventListener('online',resume);
function openShortcut(){
  if(location.hash==='#pair'){window.history.replaceState(null,'',location.pathname+location.search);return}
  if(!state)return;
  if(location.hash==='#ops'){window.history.replaceState(null,'',location.pathname);return actions.operations()}
  if(location.hash==='#call'){window.history.replaceState(null,'',location.pathname);return concierge('전화 및 예약')}
  const shortcuts={'#computers':'computers','#calendar':'calendar','#routines':'routines','#devices':'companion','#agents':'team','#studio':'studio','#debate':'debate','#lab':'lab','#install':'install','#voice':'mobileVoice','#voices':'voiceChoice','#eyes':'eyes'};
  const name=shortcuts[location.hash];
  if(!name)return;
  window.history.replaceState(null,'',location.pathname);
  if(name==='mobileVoice')return voiceControls.setup();
  if(name==='eyes')return sight.open();
  if(name==='voiceChoice')return voiceControls.picker();
  if(name==='install')return state.owner&&state.wifi?.auto?issue($('#connection'),{}):wifiDetails();
  return Promise.resolve(actions[name]()).catch(e=>notify(e.message));
}
window.addEventListener('hashchange',openShortcut);
refresh().then(()=>{checkReplies();alerts.load();openShortcut()});
setInterval(()=>{if(!document.hidden&&state&&!offline.open&&!sheet.open&&!busy)refresh(true)},45000);
setInterval(checkReplies,4000);
