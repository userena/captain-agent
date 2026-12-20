const titles={character:'캐릭터 전체 화면',dashboard:'대시보드',chime:'알림음',speak:'짧은 글 읽기'};
const replies={pending:'수신 확인 중…',received:'수신 확인',failed:'받았지만 실행하지 못했어요.',expired:'응답 시간이 지났어요.'};
const suggest=()=>/iPad/.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1?'내 iPad':
  /iPhone/.test(navigator.userAgent)?'내 iPhone':/Android/.test(navigator.userAgent)?'내 Android':'내 PC';
const nonce=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');

export function createCompanionPanel({api,modal,safe,notify,close,svg,getState,showCharacter,showDashboard,speak}){
  let current,pane,timer,audio,generation=0;
  const group=()=>{
    const state=getState();
    if(state?.owner===false&&state.auto===true&&state.paired===false)
      return location.protocol==='https:'?'home':null;
    return state&&!state.guest&&(state.owner===true||state.paired===true||
      (state.owner===false&&!state.auto&&state.paired===undefined))?'personal':null;
  };
  const visible=()=>pane?.isConnected&&pane.closest('dialog')?.open;
  const call=data=>api('companion',data);
  const field=name=>pane.querySelector('[data-'+name+']');

  function stop(leave=true){
    ++generation;
    clearTimeout(timer);
    const session=current?.group===group()?current?.session:null;
    current=null;
    audio?.close().catch(()=>{});
    audio=null;
    if(session&&leave)void call({op:'leave',session}).catch(()=>{});
  }
  function update(){
    if(!visible()||!current)return;
    const {devices,receipt}=current;
    const target=field('target');
    const key=JSON.stringify(devices);
    if(target.dataset.items!==key){
      const previous=target.value;
      target.replaceChildren(new Option(devices.length?'받을 기기 선택':'다른 기기를 기다리고 있어요',''));
      for(const {name,id} of devices)target.add(new Option(name,id));
      if(devices.some(d=>d.id===previous))target.value=previous;
      target.dataset.items=key;
    }
    field('send').disabled=!!current.sending||receipt?.state==='pending'||!target.value||!current.online;
    field('notice').textContent=!current.online?'연결을 다시 확인하고 있어요…':
      receipt?receipt.name+' · '+titles[receipt.action]+' · '+replies[receipt.state]:
      devices.length?'다른 화면 '+devices.length+'개가 참여 중이에요.':'다른 기기에서도 이 메뉴를 열고 참여하세요.';
    field('received').textContent=current.received||'';
    field('received').hidden=!current.received;
  }
  function chime(){
    if(audio?.state!=='running')return false;
    const oscillator=audio.createOscillator(),gain=audio.createGain(),at=audio.currentTime;
    oscillator.frequency.value=740;
    gain.gain.setValueAtTime(0,at);
    gain.gain.linearRampToValueAtTime(0.08,at+0.02);
    gain.gain.linearRampToValueAtTime(0,at+0.4);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(at);
    oscillator.stop(at+0.41);
    return true;
  }
  async function receive(cmd){
    if(cmd.action==='chime')return chime();
    if(cmd.action==='speak')return current?.group==='personal'&&(await speak(cmd.text))!==false;
    if(!['character','dashboard'].includes(cmd.action))return false;
    // Avoid dismissing an unsaved form or interrupting another confirmation.
    if(document.querySelector('dialog[open]')&&!visible())return false;
    if(visible())close();
    if(cmd.action==='character')showCharacter();
    else showDashboard();
    return true;
  }
  async function poll(){
    clearTimeout(timer);
    const tab=current;
    if(!tab||document.hidden||tab.polling)return;
    if(tab.group!==group()){stop(false);if(visible())open();return}
    tab.polling=true;
    try{
      const start=performance.now();
      const next=await call({op:'poll',session:tab.session});
      if(current!==tab||document.hidden)return;
      if(tab.group!==group()){stop(false);if(visible())open();return}
      if(!next.joined){
        stop(false);
        if(visible())open();
        notify(next.reply);
        return;
      }
      tab.online=true;
      tab.devices=next.devices;
      if(!tab.sending)tab.receipt=next.receipt;
      const cmd=next.command;
      if(cmd){
        if(tab.ack?.id!==cmd.id){
          let ok=false;
          if(tab.group===group()&&performance.now()-start<cmd.remainingMs){
            try{ok=await receive(cmd)}catch{/* Device policy or audio unavailable. */}
          }
          if(current!==tab||document.hidden)return;
          tab.ack={id:cmd.id,ok};
          tab.received=cmd.from+' · '+titles[cmd.action]+(ok?' 수신':' 실행 불가');
          if(!visible())notify(tab.received);
        }
        await call({op:'ack',session:tab.session,...tab.ack});
      }
    }catch{tab.online=false}
    finally{
      tab.polling=false;
      if(tab===current){
        update();
        if(!document.hidden)timer=setTimeout(poll,2000);
      }
    }
  }
  document.addEventListener('visibilitychange',()=>{
    if(!current&&!document.hidden&&visible()&&field('form'))return open();
    if(!current)return;
    if(document.hidden){
      if(current.group==='home')return stop();
      clearTimeout(timer);
      void call({op:'pause',session:current.session}).catch(()=>{});
    }else void poll();
  });
  window.addEventListener('pagehide',()=>stop());
  function open(){
    const mode=group(),home=mode==='home';
    if(current&&current.group!==mode)stop(false);
    if(!mode){
      if(visible())close();
      notify('집 Wi-Fi의 HTTPS 주소에서 화면 연결을 열어 주세요.');
      return;
    }
    const tab=current;
    const setup='<form class="stack" data-join><label>이 화면 이름<input required maxlength="24" name="name" value="'+safe(suggest())+'"></label>'+
      (home?'<p>같은 집 Wi-Fi에서 참여한 다른 화면에 이 이름이 표시돼요. 참여자끼리 이 앱의 화면을 전환하거나 알림음을 보낼 수 있어요. 앱을 떠나면 참여가 끝나요.</p>':
        '<p>참여하면 개인 연결 그룹 안에서 화면 전환과 알림음, 글 읽기를 요청할 수 있어요. 같은 기기에서는 마지막으로 참여한 탭만 연결돼요.</p>')+
      '<button class="primary" type="submit">'+svg('Wifi')+'이 화면 참여</button></form>';
    const controls=tab?'<div class="record"><strong>'+safe(tab.name)+' · 참여 중</strong><span role="status" data-notice></span><p data-received hidden></p></div>'+
      '<form class="stack" data-form><label>받을 기기<select data-target required></select></label>'+
      '<label>앱에서 할 일<select data-action>'+Object.entries(titles).filter(([id])=>!home||id!=='speak').map(([id,name])=>'<option value="'+id+'">'+name+'</option>').join('')+'</select></label>'+
      '<label hidden data-text>읽어 줄 글<textarea maxlength="120" rows="3" placeholder="최대 120자"></textarea></label>'+
      '<button data-send type="submit" class="primary" disabled>'+svg('Send')+'동작 보내기</button></form>'+
      '<button class="soft" type="button" data-leave>이 화면 참여 해제</button>':'';
    modal('기기 화면 연결','<div class="stack" id="companionPanel">'+(tab?controls:setup)+
      '<p>Captain Agent가 화면에 보일 때만 동작해요. 10초 안에 받지 못한 요청은 만료돼요. 수신 확인 후에도 기기 설정에 따라 소리가 나지 않을 수 있어요.</p></div>');
    pane=document.querySelector('#companionPanel');
    if(!tab){
      const join=field('join'),submit=join.querySelector('button');
      join.onsubmit=async e=>{
        e.preventDefault();
        if(submit.disabled||mode!==group()||document.hidden||!visible()||!join.isConnected||
          home&&(!e.isTrusted||e.submitter!==submit))return;
        const attempt=++generation;
        submit.disabled=true;
        try{
          try{
            const Audio=window.AudioContext||window.webkitAudioContext;
            if(Audio){audio??=new Audio();void audio.resume().catch(()=>{})}
          }catch{/* Screen controls work independently of audio support. */}
          const result=await call({op:'join',name:join.elements.name.value.trim()});
          if(generation!==attempt||!join.isConnected||!visible()||document.hidden||mode!==group()){
            if(result.session&&mode===group())void call({op:'leave',session:result.session}).catch(()=>{});
            if(generation===attempt)stop(false);
            return;
          }
          current={...result,group:mode,online:true};
          open();
          void poll();
        }catch(err){
          if(generation===attempt){stop(false);if(visible())notify(err.message)}
        }finally{submit.disabled=false}
      };
      return;
    }
    const form=field('form'),action=field('action'),target=field('target'),text=field('text').querySelector('textarea');
    target.onchange=update;
    action.onchange=()=>{
      text.required=action.value==='speak';
      field('text').hidden=!text.required;
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      if(tab!==current||field('send').disabled||mode!==group()||document.hidden)return;
      tab.sending=true;
      update();
      try{
        const result=await call({op:'send',session:tab.session,requestId:nonce(),target:target.value,action:action.value,
          ...(action.value==='speak'?{text:text.value.trim()}:{})});
        if(current!==tab)return;
        if(!result.joined){stop(false);if(visible())open();return}
        tab.receipt=result.receipt;
        tab.devices=result.devices;
        text.value='';
      }catch(err){if(form.isConnected&&visible())notify(err.message)}
      finally{tab.sending=false;update()}
    };
    field('leave').onclick=()=>{stop();open()};
    update();
  }
  return {open,stop};
}
