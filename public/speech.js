import {preferLocalSpeech,refreshSpeech} from './device-senses.js';
import {stripWakeWord} from './wake-word.mjs';

// One utterance edits the draft. Sending always stays with the user.
export function createSpeech({ input, onListening, notify, onHear=()=>{}, language=()=> 'ko-KR', windowRef = window }) {
  let active;

  function fallback(reason = '음성 인식을 사용할 수 없어요.') {
    input.focus();
    notify(reason + ' 키보드의 마이크로 받아쓰기를 해보세요.');
  }

  function finish(mic) {
    if (mic !== active) return false;
    active = null;
    input.removeEventListener('input', cancel);
    onListening(false);
    return true;
  }

  function cancel() {
    const mic = active;
    if (!mic) return;
    finish(mic); // Ignore any late results and abort notifications.
    try { mic.abort(); } catch { /* The browser may already have stopped. */ }
  }

  function toggle() {
    if (active) {
      // A tap on the listening button asks for a final result before stopping.
      try { active.stop(); } catch { cancel(); }
      return;
    }
    const Recognition = windowRef.SpeechRecognition ?? windowRef.webkitSpeechRecognition;
    if (!Recognition || windowRef.isSecureContext === false) return fallback();

    const draft = input.value;
    try {
      const mic = new Recognition();
      mic.lang = language()==='en-US'?'en-US':'ko-KR';
      preferLocalSpeech(mic,Recognition);
      mic.continuous = false;
      mic.interimResults = false;
      mic.onspeechstart=()=>{if(active===mic)onHear()};
      mic.onresult = ({ results }) => {
        if (mic !== active) return;
        const text = Array.from(results)
          .filter(result => result.isFinal)
          .map(result => result[0].transcript.trim()).join(' ').trim();
        if (!text) return;
        finish(mic);
        if (input.value !== draft) return;
        const value = draft + (draft && !/\s$/.test(draft) ? ' ' : '') + text;
        if (input.maxLength >= 0 && value.length > input.maxLength) {
          notify('입력할 수 있는 길이를 넘었어요. 조금 더 짧게 말해 주세요.');
          return;
        }
        input.value = value;
        input.dispatchEvent(new windowRef.Event('input', { bubbles: true }));
      };
      mic.onerror = ({ error }) => {
        if (!finish(mic)) return;
        if(error==='language-not-supported')refreshSpeech(Recognition,mic.lang);
        fallback(error === 'not-allowed' ? '마이크 접근이 허용되지 않았어요.' : undefined);
      };
      mic.onend = () => {
        if (finish(mic)) fallback('목소리를 듣지 못했어요.');
      };
      active = mic;
      input.addEventListener('input', cancel);
      onListening(true);
      mic.start();
    } catch {
      cancel();
      fallback();
    }
  }

  return { toggle, cancel };
}

// Listening is armed by a user gesture. Stop recognition before speaking or
// dispatching anything, and ignore late results from an earlier utterance.
export function createConversation({onText,onState,onFallback,onHear=()=>{},onStandby=()=>{},onSession=()=>{},onQuietStop=()=>{},keepListening=()=>false,language=()=> 'ko-KR',windowRef=window}) {
  let listening, enabled=false, timer, quiet=0, standby=false, shortEnds=0, hearingVoice=false;
  function release(mic){
    if(!mic||mic!==listening)return false;
    listening=null;
    onState(false);
    try{mic.abort()}catch{}
    return true;
  }
  function resetWait(){
    clearTimeout(timer);
    quiet=0;
    shortEnds=0;
    if(standby)onStandby(false);
    standby=false;
  }
  function stop(){
    const wasEnabled=enabled;
    enabled=false;
    resetWait();
    release(listening);
    if(wasEnabled)onSession(false);
  }
  function fallback(message){
    stop();
    onFallback(message);
  }
  function resume(delay=380){
    if(!enabled||listening)return;
    clearTimeout(timer);
    timer=setTimeout(listen,delay);
  }
  function silence(since){
    // A browser repeatedly ending immediately is not usable. Avoid an endless restart loop.
    shortEnds=Date.now()-since<400?shortEnds+1:0;
    if(shortEnds>=3)return fallback('마이크가 바로 종료돼요. Safari의 마이크 권한과 음성 인식을 확인해 주세요.');
    if(++quiet>=3&&!standby&&!keepListening()){standby=true;onStandby(true)}
    resume(standby?700:450);
  }
  function listen(){
    if(!enabled||listening)return;
    const Recognition=windowRef.SpeechRecognition??windowRef.webkitSpeechRecognition;
    if(!windowRef.isSecureContext)return fallback('이 주소에서는 마이크를 바로 쓸 수 없어요. 키보드 받아쓰기 또는 PC의 음성 연결 설정을 사용하세요.');
    if(!Recognition)return fallback('이 브라우저는 음성 인식을 지원하지 않아요. 키보드 마이크로 받아쓰세요.');
    try{
      const mic=new Recognition();
      listening=mic;
      const since=Date.now();
      mic.lang=language()==='en-US'?'en-US':'ko-KR';
      preferLocalSpeech(mic,Recognition);
      mic.continuous=false;
      mic.interimResults=true;
      hearingVoice=false;
      const hearing=()=>{
        if(listening!==mic||hearingVoice)return;
        hearingVoice=true;onHear();
      };
      mic.onspeechstart=hearing;
      mic.onresult=e=>{
        if(listening!==mic)return;
        hearing();
        const text=Array.from(e.results).filter(r=>r.isFinal).map(r=>r[0].transcript.trim()).join(' ').trim();
        if(!text||!release(mic))return;
        shortEnds=0;
        const command=stripWakeWord(text);
        if(/^(?:듣기\s*(?:멈춰|종료|그만)|그만\s*들어|대화\s*종료|잘\s*자|stop listening|end conversation|good night)[.!?~ ]*$/i.test(command))return stop();
        if(standby&&command===text){
          // Let the user turn off an active camera without waking the
          // assistant. Never send ambient speech to the command router.
          onQuietStop(text);
          return resume(400);
        }
        if(standby)onStandby(false);
        standby=false;
        quiet=0;
        if(text.length>1400)return fallback('조금 더 짧게 말씀해 주세요.');
        onText(text);
      };
      mic.onerror=e=>{
        if(!release(mic))return;
        if(e.error==='language-not-supported')refreshSpeech(Recognition,mic.lang);
        if(e.error==='no-speech')return silence(since);
        if(e.error==='not-allowed'||e.error==='service-not-allowed')
          return fallback('마이크와 음성 인식 권한을 확인해 주세요. iPhone·iPad에서는 Safari에서 열고 Siri를 켜 주세요.');
        fallback('인식이 중단됐어요. 팡팡이를 다시 누르거나 키보드로 받아쓰세요.');
      };
      mic.onend=()=>{if(release(mic))silence(since)};
      mic.start();
      if(listening===mic)onState(true);
    }catch{fallback('마이크를 시작할 수 없어요. 키보드의 받아쓰기를 이용하세요.')}
  }
  return {
    start(){
      // A touch always requests listening. Keep any partial utterance and
      // leave standby without aborting the browser's existing audio session.
      resetWait();
      if(!enabled){enabled=true;onSession(true)}
      listen();
    },
    pauseForReply(){
      if(!listening||hearingVoice)return false;
      clearTimeout(timer);
      return release(listening);
    },
    stop,resume,get active(){return enabled},get listening(){return !!listening},get standby(){return standby},
  };
}

// The newest-first history doubles as a durable inbox. Do not re-fetch
// completed receipts, revive erased requests, or play across pairing changes.
export function createReplyInbox({entries,save,audience,canPlay,deliver}){
  return {
    receive(pending,replies){
      let changed=false;
      for(const entry of pending){
        const reply=replies?.[entry.receipt];
        if(typeof reply!=='string'||!reply.trim()||!entries().includes(entry))continue;
        delete entry.receipt;
        entry.reply=reply;
        entry.readyFor=audience();
        changed=true;
      }
      if(changed)save();
    },
    playNext(afterSpeech=false){
      const item=entries().findLast(h=>h.readyFor===audience());
      if(!item||!canPlay(afterSpeech))return false;
      deliver(item);
      return true;
    },
  };
}
