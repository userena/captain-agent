import {createDeveloper} from './developer.js';
import {createLabPanel} from './lab.js';
import {createDatabasePanel} from './database.js';

const names={pang:'캡틴',gemini:'Gemini',claude:'Claude'};
const phases={opening:'첫 의견',challenge:'반론',summary:'정리'};
const modes={manual:'직접 전달 · Wi-Fi',account:'노트북 로그인 · 컴퓨터 유즈',auto:'API 자동 응답'};
const links={gemini:'https://gemini.google.com/app',claude:'https://claude.ai/new',pang:'https://chatgpt.com/'};
const stamp=t=>new Date(t).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const $=selector=>document.querySelector(selector);
const visible=node=>node?.isConnected && $('#sheet').open;
const active=room=>room?.state==='waiting'||room?.state==='running';

export function createStudioPanel(ctx) {
  const {getState,api,modal,safe,notify,row,svg,button,field,respond,pair,canReport,pref,save}=ctx;
  const guest=()=>getState()?.paired===false;
  const back=row('studio','개발실로','ChevronLeft');
  const members=Object.keys(names);
  async function action(el,fn) {
    if (el.disabled) return;
    el.disabled=true;
    try {await fn()}catch(e){if(visible(el))notify(e.message)}
    finally {el.disabled=false}
  }
  const bind=(selector,fn)=>{const el=$(selector);if(el)el.onclick=()=>action(el,fn)};
  function submit(selector,fn) {
    const form=$(selector);
    form.onsubmit=e=>{e.preventDefault();const values=Object.fromEntries(new FormData(form));
      action(form.querySelector('button[type="submit"]'),()=>fn(values,form))};
  }
  const pending=new Map(Object.entries(pref('pendingStudio',{})||{}));
  function track(kind,id) {pending.set(id,kind);save('pendingStudio',Object.fromEntries(pending))}
  let checking=false;
  async function checkReports(){
    if(checking||!pending.size||!getState()||guest()||document.hidden||!canReport())return;
    checking=true;
    try{
      const {reports}=await api('reports');
      if(guest()||document.hidden||!canReport())return;
      const result=reports.find(r=>pending.get(r.id)===r.kind);
      if(result){
        pending.delete(result.id);
        save('pendingStudio',Object.fromEntries(pending));
        respond(result.kind==='lab'?result.distro+' · '+result.suite:'AI 토론방',result.reply,{read:true});
      }
    }catch{/* Retry after reconnect. */}finally{ checking=false }
  }
  setInterval(checkReports,5000);
  document.addEventListener('visibilitychange',checkReports);

  function studio(){
    const device=getState().devices.find(d=>d.kind==='pc')?.name||'내 노트북';
    const tile=(id,icon,title,caption)=>`<button type="button" data-do="${id}">${svg(icon)}<strong>${title}</strong><small>${caption}</small></button>`;
    modal('Captain Agent 개발실',`<div class="studioDevice">${svg('Laptop')}<div><small>실행하는 컴퓨터</small><strong>${safe(device)}</strong></div>${svg('Wifi')}</div>
      <p>${guest()?'집 Wi-Fi에 연결했어요. 앱 테스트와 서버·DB 상태를 바로 요청할 수 있어요.':'노트북이 켜져 있으면 이 화면을 닫아도 테스트와 토론은 계속돼요.'}</p>
      <section class="studioGrid">
        ${tile('lab','ListChecks','Linux 테스트','WSL · Ubuntu')}
        ${tile('dev','SquareTerminal','개발 도구','터미널 · VS Code · Docker')}
        ${tile('debate','MessageCircle','AI 토론방','캡틴 · Gemini · Claude')}
        ${tile('team','Bot','에이전트 관리','Codex 작업 지시')}
        ${tile('database','Archive','데이터베이스','PostgreSQL · Aurora')}
        ${tile('apple','Tablet','Apple 개발자','앱 · TestFlight')}
        ${tile('remote','Monitor','Mac · Linux','Xcode · 원격 테스트')}
        ${tile('reports','History','노트북 보고서','테스트와 토론 결과')}
      </section>
      ${row('monitor','서비스 감시 · 이상 징후','Bell')}${row('models','AI 연결 설정','Settings')}${row('join','Wi-Fi로 토론 참여','Wifi')}`);
  }

  async function reports(){
    if(guest())return pair();
    modal('노트북 보고서','<p id="recentReports">최근 결과를 읽고 있어요…</p>'+back);
    const content=$('#recentReports');
    const {reports}=await api('reports');
    if(!visible(content))return;
    modal('노트북 보고서',`<p>노트북에 최근 결과 20개를 보관해요. 원본 로그와 전체 대화는 서버를 재시작하면 사라져요.</p>
      ${reports.map(r=>`<div class="record"><time>${stamp(r.ended)}</time><strong>${r.kind==='lab'?safe(r.distro+' · '+r.suite):'AI 토론방'}</strong>${safe(r.reply)}</div>`).join('')||'<p>아직 완료된 작업이 없어요.</p>'}
      ${back}`);
  }
  async function models(){
    if(guest())return pair();
    modal('AI 연결 설정','<p id="modelLoading">노트북의 연결을 확인하고 있어요…</p>'+back);
    const node=$('#modelLoading');
    const {models:all}=await api('discuss',{op:'status'});
    if(!visible(node))return;
    const owner=getState().owner;
    modal('AI 연결 설정',`<p>캡틴의 토론은 ${all.codex.ready?'노트북의 Codex CLI를 사용해요.':'노트북에 Codex가 필요해요.'}
      ${all.account.ready?'기존 계정은 토론방에서 컴퓨터 유즈를 선택하세요. 로그인 여부는 전송할 때 확인해요.':'컴퓨터 유즈를 쓰려면 노트북에서 Codex 대화를 연결하세요.'}
      Wi-Fi로 다른 기기에서 한 차례씩 참여할 수도 있어요.</p>
      <strong>선택 사항 · API 연결</strong>
      <p>${owner?'키는 현재 Windows 사용자 계정으로 암호화해서 저장해요. 환경변수에 있는 키를 우선 사용해요.':'키와 모델 변경은 노트북 설정 화면에서 할 수 있어요.'} 키 등록 상태는 결제나 인증 성공을 보장하지 않아요.</p>
      ${['gemini','claude'].map(k=>`<section class="studioCard"><strong>${names[k]} · ${all[k].ready?'키 등록됨':'키 없음'}</strong>
        ${owner?`<form class="stack" id="settings-${k}" autocomplete="off">
          ${field('model','모델 ID',all[k].model,'required maxlength="84"')}
          ${field('key','API 키','','type="password" maxlength="512" autocomplete="new-password" placeholder="비우면 기존 키 유지"')}
          <button type="submit" class="soft">${names[k]} 설정 저장</button>
          ${all[k].ready?`<button type="button" class="text" id="clear-${k}">저장된 키 삭제</button>`:''}</form>`:`<p>${safe(all[k].model)}</p>`}</section>`).join('')}
      ${row('debate','토론방 열기','MessageCircle')}${back}`);
    if(!owner)return;
    for(const provider of ['gemini','claude']){
      const update=async data=>{
        const form=$('#settings-'+provider);
        form.elements.key.value='';
        await api('discuss',{op:'configure',provider,...data});
        if(visible(form))await models();
      };
      submit('#settings-'+provider,update);
      bind('#clear-'+provider,()=>update({clear:true}));
    }
  }

  function manual(provider,prompt,onAnswer,invite=false){
    $('#turnTools').innerHTML=`<details><summary>전달할 질문 보기</summary><textarea readonly aria-label="공유할 토론 내용">${safe(prompt)}</textarea></details>
      <div class="turnLinks"><button type="button" class="soft" id="copyTurn">${svg('Copy')}질문 복사</button>
      <a class="btn soft" href="${links[provider]}" target="_blank" rel="noreferrer noopener">${names[provider]} 열기 ${svg('ExternalLink')}</a></div>
      <form class="stack" id="answerTurn"><label>${names[provider]}의 답변<textarea name="text" required maxlength="2400" placeholder="답변을 여기에 붙여 넣으세요"></textarea></label>
      <p>등록한 답변은 다음 참여자에게 공유돼요.</p>
      <button type="submit" class="primary">답변 등록하고 계속</button></form>
      ${invite?'<button type="button" id="inviteTurn" class="soft">다른 기기를 이 차례에 초대</button><p id="turnCode" role="status"></p>':''}`;
    bind('#copyTurn',async()=>{
      const input=$('#turnTools textarea');
      try{await navigator.clipboard.writeText(input.value)}
      catch{input.closest('details').open=true;input.select();if(!document.execCommand('copy'))throw new Error('선택된 질문을 복사해 주세요.')}
      if(visible(input))$('#copyTurn').textContent='복사했어요';
    });
    submit('#answerTurn',({text},form)=>onAnswer(text,form));
  }
  function join(){
    modal('Wi-Fi로 토론 참여',`<p>다른 기기에서 만든 초대 번호를 입력하세요. 이 차례의 질문과 앞선 발언만 전달받아요.</p>
      <form class="stack" id="seatForm">${field('code','토론 초대 번호','','inputmode="numeric" pattern="[0-9]{8}" required maxlength="8" placeholder="8자리"')}
      <button type="submit" class="primary">토론에 참여하기</button></form>${back}`);
    submit('#seatForm',async ({code},form)=>{
      const {provider,prompt,token,turn}=await api('seat',{op:'join',code});
      if(!visible(form))return;
      modal(names[provider]+' 발언',`<div id="turnTools" class="stack"></div>${back}`);
      manual(provider,prompt,async(text,form)=>{
        await api('seat',{op:'contribute',confirm:true,text,turn,token});
        if(visible(form))modal('답변을 전달했어요','<p>노트북에서 토론을 이어 가요.</p>'+back);
      });
    });
  }

  function compose(all,topic=''){
    function select(k){
      const ai=all[k==='pang'?'codex':k].ready;
      return `<label class="member ${k}"><strong>${names[k]}</strong><select name="${k}">
        ${k!=='pang'&&all.account.ready?'<option value="account">노트북 로그인 · 컴퓨터 유즈</option>':''}
        ${ai?`<option value="auto">${k==='pang'?'Codex로 토론 진행':'API · '+safe(all[k].model)}</option>`:''}
        <option value="manual">직접 전달 · Wi-Fi 초대</option>
        ${k!=='pang'?'<option value="">참여 안 함</option>':''}</select></label>`;
    }
    modal('AI 토론방',`<form id="meeting" class="stack">
      <label>함께 이야기할 주제<textarea name="topic" maxlength="1000" required placeholder="예) 앱 첫 화면에서 어떤 기능을 먼저 보여줄까?">${safe(topic)}</textarea></label>
      <div class="rowlist">${members.map(select).join('')}</div>
      <label>토론 방식<select name="rounds"><option value="2">의견 → 반론 → 캡틴 정리</option><option value="1">의견 → 캡틴 정리</option></select></label>
      <p>기존 계정은 노트북에서 로그인한 브라우저로 요청해요. 직접 전달을 고르면 다른 기기에서 참여할 수 있어요.</p>
      <button type="submit" class="primary">참여자와 공유 내용 확인</button></form>
      ${row('models','AI 연결 설정','Settings')}${row('join','초대 번호로 참여','Wifi')}${back}`);
    submit('#meeting',data=>{
      const choices=Object.fromEntries(members.filter(k=>data[k]).map(k=>[k,data[k]]));
      if(Object.keys(choices).length<2)throw new Error('함께할 AI를 한 명 이상 선택해 주세요.');
      const selected=Object.entries(choices);
      const rounds=Number(data.rounds);
      modal('토론을 시작할까요?',`<div class="studioCard"><strong>토론 주제</strong><p>${safe(data.topic)}</p></div>
        <div class="stack">${selected.map(([k,mode])=>`<div><b>${names[k]}</b> · ${k==='pang'&&mode==='auto'?'Codex':modes[mode]}</div>`).join('')}</div>
        <p>최대 ${selected.length*rounds+1}번 발언해요. 주제와 앞선 답변이 다음 참여자에게 전달돼요. 개인 정보와 비밀은 빼 주세요. 서비스에 따라 사용량이나 비용이 발생할 수 있어요.</p>
        ${selected.some(([,mode])=>mode==='account')?'<p>연결된 Codex 대화에 컴퓨터 유즈를 요청하고 Gemini 또는 Claude에서 새 대화를 열어 전송해요. 이미 전달한 요청은 토론을 중단해도 남아요.</p>':''}
        <button class="primary" id="startDiscussion">이대로 토론 시작</button><button class="soft" id="editDiscussion">수정하기</button>`);
      bind('#editDiscussion',()=>{
        compose(all,data.topic);
        for(const k of [...members,'rounds'])$('#meeting').elements[k].value=data[k];
      });
      bind('#startDiscussion',async()=>{
        const el=$('#startDiscussion');
        const result=await api('discuss',{op:'start',confirm:true,topic:data.topic,rounds,modes:choices});
        track('discuss',result.room.id);
        if(visible(el))showRoom(result);
      });
    });
  }

  function showRoom({models,room}){
    const waiting=room.state==='waiting';
    const turn=room.next?.turn;
    const request=(op,extra={})=>api('discuss',{op,id:room.id,turn,confirm:true,...extra});
    const source={manual:'직접 전달',wifi:'Wi-Fi 참여',account:'컴퓨터 유즈',auto:'자동'};
    modal('AI 토론방',`<div class="stack" id="liveRoom">
      <strong>${safe(room.topic)}</strong>
      <div class="progressTrack" role="progressbar" aria-valuenow="${room.entries.length}" aria-valuemin="0" aria-valuemax="${room.total}">${Array.from({length:room.total},(_,i)=>'<i class="'+(i<room.entries.length?'done':'')+'"></i>').join('')}</div>
      <div class="discussionLog">${room.entries.map(item=>`<article class="studioCard ${item.provider}"><small>${names[item.provider]} · ${phases[item.phase]} · ${source[item.source]}</small><p>${safe(item.text)}</p></article>`).join('')}</div>
      <p role="status">${room.state==='success'?'캡틴이 토론을 정리했어요.':safe(room.reply)}</p>
      ${waiting?'<section class="stack" id="turnTools"></section>':''}
      ${active(room)?'<button class="soft" id="endRoom">토론 중단</button>':'<button class="primary" id="newRoom">새 토론 시작</button>'}
      ${back}</div>`);
    const node=$('#liveRoom');
    const log=node.querySelector('.discussionLog');
    log.scrollTop=log.scrollHeight;
    bind('#newRoom',()=>compose(models));
    bind('#endRoom',async()=>{
      const next=await request('cancel');
      if(visible(node))showRoom(next);
    });
    if(waiting){
      manual(room.next.provider,room.next.prompt,async text=>{
        const next=await request('answer',{text});
        if(visible(node))showRoom(next);
      },true);
      bind('#inviteTurn',async()=>{
        const {code}=await request('invite');
        if(visible(node))$('#turnCode').textContent='초대 번호 '+code+' · 10분 이내에 다른 기기의 개발실에서 입력하세요. 이 차례의 질문과 앞선 발언을 공유해요.';
      });
    }
    async function poll(){
      if(!visible(node))return;
      if(!document.hidden)try{
        const next=await api('discuss',{op:'status'});
        if(!visible(node))return;
        if(next.room?.id!==room.id || next.room?.state!==room.state || next.room?.next?.turn!==turn)
          return next.room?showRoom(next):compose(next.models);
      }catch{/* Retry without erasing a partially entered response. */}
      setTimeout(poll,3500);
    }
    if(active(room))setTimeout(poll,3500);
  }
  async function debate(task={}){
    if(guest())return modal('AI 토론방',`<p>초대받은 차례에 참여할 수 있어요. 새 토론은 노트북에서 열어 주세요.</p>
      ${button('join','초대 번호로 참여','Wifi','primary')}${row('connect','집 Wi-Fi에서 가능한 작업','Wifi')}`);
    modal('AI 토론방','<p id="checkingRoom">노트북에서 토론방을 열고 있어요…</p>'+back);
    const node=$('#checkingRoom');
    const data=await api('discuss',{op:'status'});
    if(!visible(node))return;
    if(data.room&&(active(data.room)||!task.topic))showRoom(data);
    else compose(data.models,task.topic);
  }
  return {studio,models,reports,debate,join,lab:createLabPanel({...ctx,track}),database:createDatabasePanel(ctx),...createDeveloper(ctx)};
}
