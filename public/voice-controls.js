export const usesDotCalls=({userAgent='',platform='',maxTouchPoints=0})=>
  /iPad/i.test(userAgent)||platform==='MacIntel'&&maxTouchPoints>1;

export const dotCallIntent=text=>/^(?:(?:닷|도트|팡팡이)(?:이?랑|하고|으로)?\s*(?:전화|통화)(?:\s*(?:연결|시작|걸어|해)(?:\s*줘)?)?|call (?:dot|pangpang))[.!? ]*$/i.test(text);

// The iOS universal link opens the Dot entry. Calling requires the user's
// phone-button tap in ChatGPT. No transcript or account URL goes in the link.
const dotLink='<a class="btn primary" data-dot-call href="https://chatgpt.com/dots" target="_blank" rel="noopener noreferrer">팡팡이와 통화 <span aria-hidden="true">↗</span></a>';
const dotHint='ChatGPT에서 팡팡이의 전화 버튼을 눌러 주세요.';

const shortcutName='팡팡이 통화';
const callShortcut='shortcuts://run-shortcut?name='+encodeURIComponent(shortcutName);
const dotEntry='https://chatgpt.com/dots';
function syncCallLinks(pref){
  const direct=pref('dot.shortcut',false)===true;
  for(const a of document.querySelectorAll('a[data-dot-call]')){
    a.href=direct?callShortcut:dotEntry;
    a.target=direct?'_self':'_blank';
  }
  for(const hint of document.querySelectorAll('[data-dot-hint]'))hint.hidden=direct;
}

export function installDotCalls({release,svg,pref}){
  const bar=document.createElement('div');
  bar.id='dotCallBar';
  bar.innerHTML=`${dotLink}<button id="ipadCommand" data-do="ipadCommand">${svg('Mic')}<span>작업 지시</span></button><button id="dotCallSettings" data-do="voiceChoice" aria-label="닷 통화 설정">${svg('Settings')}</button>`;
  document.getElementById('stage').append(bar);
  document.getElementById('offline').querySelector('.stack').insertAdjacentHTML('beforeend',dotLink+'<small data-dot-hint>'+dotHint+'</small>');
  syncCallLinks(pref);
  const replay=document.querySelector('[data-do="replay"]');
  replay.setAttribute('aria-label','닷 통화에 답변 가져가기');
  replay.innerHTML=svg('ArrowUpRight');
  document.addEventListener('click',event=>{
    if(event.target.closest('a[data-dot-call],a[href="shortcuts://create-shortcut"]'))release();
  },true);
}

export function createVoiceControls({api,modal,safe,notify,button,avatar,pref,save,state,dotCalls=false}){
  const sheet=document.querySelector('#sheet');
  const ids={'ko-KR':'koChoice','en-US':'enChoice'};
  const providers=['ko-KR','en-US'];
  function dotCall(reply){
    modal('팡팡이와 통화',`
      <p>닷에 설정한 목소리로 대화해요. <span data-dot-hint>${dotHint}</span></p>
      ${reply?`<section class="voiceCard">
        <label>가져갈 답변<textarea id="callReply" rows="4" readonly>${safe(reply)}</textarea></label>
        <button id="copyCallReply" class="soft">답변 복사</button>
        <small id="callCopyStatus" role="status">이 답변을 들으려면 복사해서 팡팡이 대화에 붙여넣고 통화에서 읽어 달라고 해 주세요.</small>
      </section>`:''}
      ${dotLink}
      <section class="voiceCard">
        <strong>한 번 눌러 통화하기</strong>
        <p>아이패드 단축어 앱에서 ChatGPT의 ‘Call Dot’ 동작을 선택하고 ‘실행 시 열기’를 켜 두세요. 이름을 ‘${shortcutName}’로 저장한 뒤 아래에서 켜 주세요.</p>
        <a class="btn soft" href="shortcuts://create-shortcut" rel="noreferrer">단축어 만들기 ↗</a>
        <label class="callToggle"><input type="checkbox" id="useCallShortcut" ${pref('dot.shortcut',false)===true?'checked':''}>‘${shortcutName}’ 단축어 사용</label>
        <small>이 아이패드에 선택을 기억해요. 동작이 보이지 않거나 통화가 안 되면 이 설정을 꺼 주세요.</small>
      </section>
      <small>통화 중에는 팡팡이에게 이어서 말하세요. 캡틴의 작업 결과는 화면에 표시돼요.</small>
      ${button('ipadCommand','캡틴에 작업 지시','Mic','soft')}`);
    syncCallLinks(pref);
    const direct=sheet.querySelector('#useCallShortcut');
    direct.onchange=()=>{
      save('dot.shortcut',direct.checked);
      syncCallLinks(pref);
      if(pref('dot.shortcut',false)!==direct.checked){
        direct.checked=!direct.checked;
        notify('설정을 저장하지 못했어요. 이 브라우저의 저장 공간을 확인해 주세요.');
      }
    };
    const copy=sheet.querySelector('#copyCallReply');
    if(copy)copy.onclick=async()=>{
      const status=sheet.querySelector('#callCopyStatus');
      try{
        await navigator.clipboard.writeText(reply);
        status.textContent='복사했어요. 팡팡이 대화에 붙여넣어 주세요.';
      }catch{
        if(!copy.isConnected||!sheet.open)return;
        const box=sheet.querySelector('#callReply');
        box.focus();box.select();
        status.textContent='선택한 답변을 길게 눌러 복사해 주세요.';
      }
    };
  }
  function picker(reply=''){
    if(dotCalls)return dotCall(reply);
    modal('팡팡이 목소리',`
      <p>한국어와 영어를 따로 고를 수 있어요. 각 기기에 설치된 목소리만 사용하고 이 브라우저에 선택을 저장해요.</p>
      ${providers.map(locale=>`<section class="voiceCard">
        <label>${locale==='ko-KR'?'한국어':'English'}<select id="${ids[locale]}"></select></label>
        <small id="${ids[locale]}Info" aria-live="polite"></small>
        <button class="soft sampleVoice" data-sample="${locale}">${locale==='ko-KR'?'한국어 미리 듣기':'Preview English'}</button>
        </section>`).join('')}
      <section class="voiceCard">
        <label>닷의 한국어 말투<select id="pangTone"><option value="auto">평소 말투</option><option value="friend">친구처럼</option><option value="polite">다정한 존댓말</option></select></label>
        <label>한국어 말 빠르기<select id="pangSpeed"><option value="0.84">천천히</option><option value="0.96">보통</option><option value="1.08">빠르게</option></select></label>
      </section>
      <p>다른 목소리를 추가하려면 기기의 음성 설정에서 내려받은 뒤 이 화면을 다시 여세요. 브라우저에 따라 일부 음성만 표시될 수 있어요.</p>
      ${button('settings','설정으로 돌아가기','ChevronLeft','soft')}`);
    const tone=document.getElementById('pangTone');
    tone.value=pref('voice.tone','auto');
    tone.onchange=()=>{save('voice.tone',tone.value);avatar.stop()};
    const speed=document.getElementById('pangSpeed');
    speed.value=String(pref('voice.rate',.96));
    speed.onchange=()=>{save('voice.rate',Number(speed.value));avatar.stop()};
    const elements=providers.map(locale=>document.getElementById(ids[locale]));
    const populate=()=>{
      if(!sheet.open||!elements[0].isConnected)return;
      for(const [i,node] of elements.entries()){
        const lang=providers[i],options=avatar.voices(lang);
        const chosen=pref('voice.'+lang,'');
        node.replaceChildren(new Option(lang==='ko-KR'?'자동 선택 · 고품질 우선':'기기 기본 음성',''));
        for(const opt of options)node.add(new Option(opt.name+' · '+opt.lang,opt.id));
        node.value=options.some(opt=>opt.id===chosen)?chosen:'';
        node.disabled=!options.length;
        document.getElementById(node.id+'Info').textContent=options.length?
          (chosen&&!node.value?'이전 목소리가 없어 기본 음성을 사용해요.':'설치된 목소리 '+options.length+'개'):
          '목소리를 불러올 수 없어요. 기기에서 해당 언어의 음성을 확인하세요.';
        node.onchange=()=>{save('voice.'+lang,node.value);avatar.stop();populate()};
      }
    };
    const synth=window.speechSynthesis;
    synth?.addEventListener?.('voiceschanged',populate);
    const retry=setTimeout(populate,1600);
    sheet.addEventListener('close',()=>{
      clearTimeout(retry);
      synth?.removeEventListener?.('voiceschanged',populate);
      if(elements[0].isConnected)avatar.stop();
    },{once:true});
    populate();
    for(const sample of sheet.querySelectorAll('[data-sample]')){
      sample.onclick=()=>avatar.speak(sample.dataset.sample==='ko-KR'?
        (tone.value==='friend'?'응, 듣고 있어. 지금 이 목소리는 어때?':'네, 듣고 있어요. 지금 이 목소리는 어때요?'):'Hello, I’m PangPang. How can I help you today?');
    }
  }
  function setup(){
    const local=state()?.owner;
    const link=state()?.voiceUrl;
    const valid=link&&new URL(link).protocol==='https:'&&(new URL(link).hostname===location.hostname||
      /^https:\/\/captain-[a-f0-9]{12}\.local:4378\/$/.test(link));
    modal('폰 · iPad 마이크',local?`
      <p>기존 Wi-Fi 연결을 유지하면서 모바일 음성용 HTTPS 주소를 열어요. 이 PC에 연결한 집 Wi-Fi에서만 사용할 수 있어요.</p>
      <p>첫 연결이나 이전 IP 주소의 인증서를 교체할 때는 휴대폰에서 인증서 이름과 지문을 확인한 뒤 직접 신뢰해 주세요. 신뢰 설정은 해당 기기 전체에 적용돼요.</p>
      <button class="primary" id="prepareMobile">음성 연결 QR 표시</button>`:`
      <p>${window.isSecureContext?'기기의 마이크와 음성 인식 권한을 확인하세요. iPhone·iPad에서는 Safari에서 열고 Siri를 켜 주세요.':'일반 HTTP 주소에서는 마이크를 시작할 수 없어요. 노트북에서 설정 → 폰 · iPad 마이크를 여세요.'}</p>
      ${window.isSecureContext?'':'<p>처음 연결할 때만 노트북의 인증서 QR과 지문을 확인해 주세요. 음성용 주소를 Safari에서 열고 홈 화면에 추가하세요.</p>'}
      ${valid?`<a class="btn primary" href="${safe(link)}">신뢰 설정 후 음성 화면 열기</a>`:''}
      <button class="soft" id="voiceKeyboard">키보드 받아쓰기 사용</button>`);
    const keyboard=document.getElementById('voiceKeyboard');
    if(keyboard)keyboard.onclick=()=>{sheet.close();document.body.classList.remove('solo');document.getElementById('input').focus()};
    const go=document.getElementById('prepareMobile');
    if(!go)return;
    go.onclick=async()=>{
      go.disabled=true;
      go.textContent='등록한 집 Wi-Fi를 확인하고 있어요…';
      try{
        const result=await api('mobile-voice',{op:'setup'});
        if(!go.isConnected||!sheet.open)return;
        const until=new Date(result.expires).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
        modal('모바일 음성 연결',`
          <section class="voiceCard"><strong>1. 인증서 받기 · ${safe(until)}까지</strong>
            <img class="qr" src="${safe(result.certificateQr)}" alt="인증서 다운로드 QR">
            <p>iPhone·iPad 카메라로 스캔한 뒤 Safari에서 여세요. 다운로드한 프로파일의 이름과 SHA-256 지문이 아래와 모두 일치할 때만 설치하세요.</p>
            <b>${safe(result.name)}</b><code class="fingerprint">${safe(result.fingerprint)}</code>
          </section>
          <section class="voiceCard"><strong>2. 이 인증서만 신뢰하기</strong>
            <p>설정 → 프로파일이 다운로드됨 → 설치 후 설정 → 일반 → 정보 → 인증서 신뢰 설정에서 위 이름 하나만 켜세요. 기기 전체에 적용됩니다. 지문이 다르거나 확인할 수 없으면 진행하지 마세요.</p>
          </section>
          <section class="voiceCard"><strong>3. 팡팡이 열기</strong>
            <img class="qr" src="${safe(result.qr)}" alt="팡팡이 HTTPS 주소 QR">
            <code class="fingerprint">${safe(result.url)}</code>
            ${result.url.includes('.local:')?'<p>이 이름으로 홈 화면에 추가하세요. 노트북의 IP 주소가 바뀌어도 같은 집 Wi-Fi에서 사용할 수 있어요.</p>':''}
            ${result.direct?`<p>공유기에서 이름을 찾지 못하면 이번 연결에 한해 아래 주소를 사용하세요.</p><code class="fingerprint">${safe(result.direct)}</code>`:''}
            <p>두 번째 QR로 열고 인증서 경고가 없는지 확인하세요. 홈 화면에 추가한 뒤 아이패드에서는 작업 지시를, 다른 기기에서는 팡팡이를 누르고 마이크와 음성 인식을 허용하세요.</p>
          </section>
          <p>이미 설치했다면 3번부터 시작하세요. 만료된 다운로드 QR은 새로 발급할 수 있어요.</p>
          ${button('mobileVoice','연결 안내로 돌아가기','ChevronLeft','soft')}`);
      }catch(error){if(go.isConnected){go.disabled=false;go.textContent='다시 시도';notify(error.message)}}
    };
  }
  return {picker,setup};
}
