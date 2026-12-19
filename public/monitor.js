const $=sel=>document.querySelector(sel);
const shown=el=>el?.isConnected&&$('#sheet').open;
const date=when=>new Date(when).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const label={count:'건',seconds:'초',USD:'달러'};
function pushKey(value){
  return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=')),s=>s.charCodeAt(0));
}
export function createAlerts({api,getState,modal,notify,respond,pair,safe,svg,row,button,save,pref,canSpeak}){
  const locked=()=>!getState()||getState().paired===false;
  const pushSupport=isSecureContext&&'serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window;
  const watch=$('#alertShortcut');
  let polling=false;
  function badge(count){
    watch.dataset.count=count?'new':'';
    watch.innerHTML=svg('Bell')+(count?'알림 '+count:'감시');
  }
  async function check(){
    if(locked()){badge(0);return}
    if(document.hidden||polling)return;
    polling=true;
    try{
      const {latest,unread}=await api('monitor',{op:'summary'});
      if(locked())return;
      badge(unread);
      if(!unread||!latest||latest===pref('alertSeen','')||!canSpeak()||document.hidden)return;
      save('alertSeen',latest);
      respond('서비스 감시','새로 확인할 이상 징후가 '+unread+'건 있어요. 감시 화면에서 확인해 주세요.',{read:true});
    }catch{/* The next foreground check will retry. */}finally{polling=false}
  }
  setInterval(check,15000);
  document.addEventListener('visibilitychange',check);
  function load(){
    if(location.hash==='#alerts'){
      history.replaceState(null,'',location.pathname);
      return monitor().catch(e=>notify(e.message));
    }
    return check();
  }
  window.addEventListener('hashchange',()=>{if(location.hash==='#alerts')load()});
  async function togglePush(data,el){
    if(!pushSupport)return;
    const enabled=el.dataset.on!=='yes';
    if(enabled&&Notification.permission!=='granted'&&await Notification.requestPermission()!=='granted')
      throw new Error('기기에서 알림을 허용해야 해요.');
    await navigator.serviceWorker.register('/push-sw.js');
    const reg=await navigator.serviceWorker.ready;
    let sub=await reg.pushManager.getSubscription();
    if(enabled){
      sub??=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushKey(data.publicKey)});
      await api('monitor',{op:'subscribe',subscription:sub.toJSON()});
    }else if(sub){
      await api('monitor',{op:'unsubscribe',endpoint:sub.endpoint});
      await sub.unsubscribe();
    }
    save('monitorPush',enabled?Date.now():0);
    if(shown(el))await monitor();
  }
  async function monitor(){
    if(locked())return pair();
    modal('서비스 감시','<p id="watchLoad">노트북에서 최근 점검 결과를 읽고 있어요…</p>');
    const node=$('#watchLoad');
    const data=await api('monitor',{op:'status'});
    if(shown(node))render(data);
  }
  function render(data){
    const {sources,signals,events}=data;
    const failed=sources.filter(s=>!s.ok).length;
    const unread=events.filter(e=>!e.ack).length;
    const subscribed=pushSupport&&Notification.permission==='granted'&&Date.now()-pref('monitorPush',0)<30*86400000;
    badge(unread);
    const latest=events[0]?.id;
    if(latest)save('alertSeen',latest);
    const controls=`<div class="turnLinks"><button class="soft" id="runCheck" ${!data.enabled||data.checking?'disabled':''}>${svg('RefreshCw')}지금 점검</button>
      ${getState().owner?`<button class="soft" id="toggleChecks">감시 ${data.enabled?'끄기':'켜기'}</button>`:''}</div>`;
    const eventRows=events.map((event,i)=>`<article class="studioCard warning" data-importance="${event.level==='critical'?'critical':'warn'}">
      <small>${event.ack?'확인함':event.level==='critical'?'우선 확인':'주의'} · ${date(event.detected)}</small>
      <strong>${safe(event.label)}</strong><p>${safe(event.target)} · ${date(event.at)} 관측</p>
      <p>${safe(event.detail)}</p>
      ${event.sha256?`<details><summary>증거 파일 · SHA-256</summary><code>${safe(event.sha256)}</code><button class="soft" data-download="${i}">${svg('Download')}JSON 저장</button></details>`:'<b>증거 파일 저장 실패</b>'}
      ${!event.ack?`<button class="soft" data-ack="${i}">${svg('Check')}확인했어요</button>`:''}
    </article>`).join('');
    modal('서비스 감시',`<section id="monitorPanel" class="stack">
      <div class="studioDevice">${svg('Bell')}<div><strong>${!data.enabled?'감시 꺼짐':data.checking?'점검 중':unread?unread+'건 확인 필요':data.last?'확인할 새 경보 없음':'첫 점검 대기 중'}</strong>
        <small>${data.last?'마지막 점검 '+date(data.last):'노트북에서 실행'} · ${failed?'미확인 '+failed+'개':'수집처 '+sources.length+'개'}</small></div></div>
      ${data.storageIssue||data.partial?'<strong>일부 기록 저장 또는 알림 전송을 완료하지 못했어요.</strong>':''}
      ${controls}
      <p>노트북에서 Captain Agent가 실행되는 동안 5분마다 저장 공간을 확인해요. AWS를 연결하면 5분마다 서버와 보안을, 1시간마다 비용을 확인해요. 비용 이상 탐지는 최대 24시간 늦을 수 있어요.</p>
      ${data.awsSetup?'<p>'+safe(data.awsSetup)+'</p>':''}
      ${events.length?`<h3>이상 징후</h3><p>승인한 변경이나 정상 방문도 원인일 수 있어요. 공격 여부는 원본 로그에서 확인하세요.</p><div class="alertLog">${eventRows}</div>`:''}
      <details ${failed?'open':''}><summary>수집 범위와 제한 · ${sources.length}개</summary>
        ${sources.map(s=>`<div class="record"><strong>${safe(s.name)} · ${s.ok?'조회됨':'확인 필요'}</strong><p>${safe(s.detail)}</p></div>`).join('')||'<p>수집 결과가 아직 없어요.</p>'}</details>
      <details><summary>관측한 지표 · ${signals.length}개</summary>
        ${signals.map(s=>`<div class="record"><strong>${safe(s.target)} · ${safe(s.label)}</strong>${Number(s.value.toFixed(2)).toLocaleString('ko-KR')} ${safe(label[s.unit]||s.unit)} · ${date(s.at)}</div>`).join('')}</details>
      <details><summary>경보 기준과 증거 보관</summary><p>CPU 85% 이상, 공간 2 GiB 미만, 서버 오류·지연, 15분 동안 AWS 로그인 실패 3회 이상과 보안 설정 변경을 확인해요. 5분간 요청 1만 건 또는 2 GiB 이상, 평소의 5배가 넘는 대량 유입도 경보 대상이에요. 데이터가 없는 구간은 판정하지 않아요.</p>
        <p>노트북의 .local/evidence에 발생 시각과 관측값을 기록해요. 같은 종류와 심각도의 경보는 30분에 한 번, 노트북 1 GiB 미만 경고는 12시간에 한 번만 알려요. 최근 60건까지 이 화면에서 확인할 수 있어요.</p></details>
      <strong>이 기기의 알림</strong>
      <p>앱을 열어 두면 15초마다 새 경보를 확인해요. ${pushSupport?'푸시를 켜면 잠금 화면에도 요약을 보내요. 등록 기간은 최대 30일이에요.':'iPad 푸시는 HTTPS로 접속해 홈 화면에 추가한 웹 앱에서 켜 주세요.'}</p>
      ${pushSupport?`<button class="soft" data-on="${subscribed?'yes':'no'}" id="pushSwitch">${svg('Bell')}푸시 알림 ${subscribed?'끄기':'켜기'}</button>`:''}
      ${row('studio','개발실로','ChevronLeft')}</section>`);
    const parent=$('#monitorPanel');
    function bind(selector,handler){
      for(const el of parent.querySelectorAll(selector))el.onclick=async()=>{
        el.disabled=true;
        try{await handler(el)}
        catch(e){if(shown(el))notify(e.name==='Error'?e.message:'이 기기의 알림 권한과 HTTPS 설정을 확인하세요.')}
        finally{el.disabled=false}
      };
    }
    async function update(request){
      const next=await api('monitor',request);
      if(shown(parent))render(next);
    }
    bind('#runCheck',()=>update({op:'check'}));
    bind('#toggleChecks',()=>update({op:'settings',enable:!data.enabled}));
    bind('#pushSwitch',el=>togglePush(data,el));
    bind('[data-ack]',el=>update({op:'ack',id:events[+el.dataset.ack].id}));
    bind('[data-download]',async el=>{
      const entry=events[+el.dataset.download];
      const {content,sha256}=await api('monitor',{op:'download',id:entry.id});
      if(sha256!==entry.sha256)throw new Error('처음 기록한 해시와 달라 내려받지 않았어요.');
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([content],{type:'application/json'}));
      a.download='captain-agent-'+entry.id+'.json';
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    });
    async function poll(){
      if(!shown(parent))return;
      try{
        if(!document.hidden){
          const next=await api('monitor',{op:'status'});
          if(!shown(parent))return;
          if(next.events[0]?.id!==latest||next.checking!==data.checking||next.last!==data.last||next.enabled!==data.enabled)return render(next);
        }
      }catch{/* Retry without erasing the current report. */}
      setTimeout(poll,data.checking?4000:15000);
    }
    setTimeout(poll,data.checking?4000:15000);
  }
  return {monitor,load};
}
