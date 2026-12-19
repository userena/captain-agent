const $=selector=>document.querySelector(selector);
const phases={active:'진행 중',idle:'대기 중',completed:'완료',interrupted:'중단됨',failed:'오류',unknown:'상태 확인 필요'};
const modes={parallel:'나눠서 진행',review:'검토와 검증',direct:'직접 지시',report:'진행 보고 받기'};
export function createTeam({modal,close,notify,safe,svg,api,respond,getState,pair}){
  async function execute(data,label,resume){
    const button=$('#teamConfirm');
    if(!button||button.disabled)return;
    button.disabled=$('#teamBack').disabled=true;
    button.textContent='전달 중…';
    try{
      const result=await api('agents',{...data,confirm:true});
      if(data.op==='interrupt'&&button.isConnected&&$('#sheet').open){
        await resume(true);
        const status=$('#teamStatus');
        if(status)status.textContent=result.reply+' '+status.textContent;
        return;
      }
      if(button.isConnected)close();
      respond(label,result.reply,{receipt:result.receipt});
    }catch(e){
      if(button.isConnected&&$('#sheet').open){
        button.disabled=$('#teamBack').disabled=false;
        button.textContent='다시 시도';
        notify(e.message);
      }
    }
  }
  function review(data,target,label,resume){
    const stop=data.op==='interrupt';
    modal(stop?'실행 중인 작업을 중단할까요?':'업무를 전달할까요?',`
      <strong>${safe(target)} · ${stop?'작업 중단':safe(modes[data.mode])}</strong>
      <p class="teamTask">${safe(label)}</p>
      <p>${stop?'이 에이전트의 현재 작업만 멈춰요. 이미 변경한 파일은 그대로 남아요.':'Codex에서 실행할 때 승인이 필요할 수 있어요. 대기열에 등록되면 캡틴이 답장을 기다려요.'}</p>
      <button class="primary" id="teamConfirm">${svg(stop?'Square':'Send')}${stop?'이 작업 중단':'Codex에 전달'}</button>
      <button class="soft" id="teamBack">${svg('ChevronLeft')}돌아가기</button>`);
    $('#teamConfirm').onclick=()=>execute(data,label,resume);
    $('#teamBack').onclick=()=>resume();
  }

  const palettes={rose:'로즈',lilac:'라일락',sky:'하늘',mint:'민트',peach:'피치'};
  const label=item=>item.profile?.name||item.name;
  const toneFor=(profile,index)=>Object.hasOwn(palettes,profile?.color)?profile.color:Object.keys(palettes)[index%5];
  const badge=color=>`<span class="buddy ${color}" aria-hidden="true"><i></i></span>`;
  function edit(item,index,done){
    const profile=item.profile||{};
    const color=toneFor(profile,index);
    modal('에이전트 편집',`<form id="agentEdit" class="stack">
      <div class="agentPreview">${badge(color)}<div><small>Codex · ${safe(item.name)}</small><strong>${safe(label(item))}</strong></div></div>
      <label>표시 이름<input name="name" maxlength="24" value="${safe(profile.name||'')}" placeholder="${safe(item.name)}"></label>
      <label>담당 역할<input name="role" maxlength="60" value="${safe(profile.role||'')}" placeholder="예) 서버 운영과 비용 확인"></label>
      <label>자주 시킬 업무<input name="draft" maxlength="300" value="${safe(profile.draft||'')}" placeholder="예) 오류를 검토하고 원인만 보고해 줘"></label>
      <div class="agentColors" role="group" aria-label="캐릭터 색상">${Object.keys(palettes).map(k=>`<button type="button" class="${k}" aria-label="${palettes[k]}" aria-pressed="${k===color}" data-tone="${k}">${svg('Check')}</button>`).join('')}</div>
      <p>지시를 누르면 담당 역할과 자주 시킬 업무가 입력돼요. 보내기 전에 수정할 수 있어요.</p>
      <button class="primary" type="submit">카드 저장</button><button id="cancelEdit" type="button" class="soft">취소</button></form>`);
    const form=$('#agentEdit'),submit=form.querySelector('[type=submit]');
    let tone=color;
    form.elements.name.oninput=()=>form.querySelector('strong').textContent=form.elements.name.value||item.name;
    for(const b of form.querySelectorAll('[data-tone]'))b.onclick=()=>{
      tone=b.dataset.tone;
      form.querySelector('.buddy').className='buddy '+tone;
      for(const s of form.querySelectorAll('[data-tone]'))s.setAttribute('aria-pressed',s===b);
    };
    $('#cancelEdit').onclick=()=>done();
    form.onsubmit=async e=>{
      e.preventDefault();
      if(submit.disabled)return;
      submit.disabled=true;
      try{
        const profile={...Object.fromEntries(new FormData(form)),color:tone};
        const result=await api('agents',{op:'edit',id:item.id,profile,confirm:true});
        item.profile=result.profile;
        if(form.isConnected&&$('#sheet').open)done();
      }catch(e){notify(e.message);submit.disabled=false}
    };
  }
  async function show(task='',cached=null,initial={}){
    const state=getState();
    if(state.guest||state.paired===false)return pair();
    const back='<button type="button" class="soft" data-do="studio">'+svg('ChevronLeft')+'개발실로</button>';
    if(!state.codex)return modal('에이전트 관리','<p>PC에 Codex를 설치하고 설정에 작업을 맡길 대화 ID를 등록하세요.</p><button class="soft" data-do="settings">설정 보기</button>'+back);
    modal('에이전트 관리',`<div id="agentBoard" class="stack">
      <div class="agentLead"><img alt="" src="/api/avatar"><div><small>TEAM LEAD</small><strong>캡틴</strong><span id="agentCount">팀을 불러오고 있어요</span></div>
        <button type="button" class="round" id="refreshAgents" aria-label="에이전트 새로고침">${svg('RefreshCw')}</button></div>
      <div class="agentSwitch"><button aria-pressed="true" data-group="all">전체</button><button aria-pressed="false" data-group="active">진행 중</button><button aria-pressed="false" data-group="completed">완료</button>
        <small id="agentLive"></small></div>
      <div id="agentList"></div>
      <p id="teamStatus" role="status"></p>
      <form class="stack" id="assign">
        <label>작업 방식<select name="mode">${Object.entries(modes).map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}</select></label>
        <label id="targetLabel" hidden>담당 에이전트<select name="target"><option value="">연결된 주 대화</option></select></label>
        <label id="taskLabel">할 일<textarea name="task" maxlength="1200" placeholder="앱의 화면과 서버를 나눠서 점검하고 결과를 모아 줘.">${safe(task)}</textarea></label>
        <button class="primary">${svg('ListChecks')}전달 전 확인</button>
      </form>
      <button type="button" class="soft" id="agentReport">${svg('ListChecks')}팀 진행 보고 요청</button>
      ${back}</div>`);
    const form=$('#assign'),{mode,target,task:input}=form.elements, status=$('#teamStatus'),list=$('#agentList');
    const refresh=$('#refreshAgents');
    let data=cached,group=initial.group||'all',timer,stale=false;
    let previousId=initial.id;
    input.dataset.suggested=initial.suggested||'';
    const visible=()=>form.isConnected&&$('#sheet').open;
    function sync(){
      $('#targetLabel').hidden=mode.value!=='direct';
      $('#taskLabel').hidden=mode.value==='report';
    }
    mode.value=initial.mode||'parallel';
    function updateDraft(){
      const profile=mode.value==='direct'&&data?.items.find(item=>item.id===target.value)?.profile;
      const draft=[profile?.role&&'담당 역할은 '+profile.role+'입니다.',profile?.draft].filter(Boolean).join('\n');
      if(!input.value.trim()||input.value===input.dataset.suggested)input.value=draft;
      input.dataset.suggested=draft;
    }
    mode.onchange=()=>{sync();updateDraft()};
    target.onchange=updateDraft;
    sync();
    function resume(reload=false){return show(input.value,reload?null:data,{mode:mode.value,id:target.value,group,suggested:input.dataset.suggested})}
    $('#agentReport').onclick=()=>review({op:'send',mode:'report',id:''},'연결된 주 대화','팀의 진행 상황과 결과를 요약해 줘',resume);
    form.onsubmit=e=>{
      e.preventDefault();
      const id=mode.value==='direct'?target.value:'';
      if(id&&(stale||!data?.items.some(item=>item.id===id&&!item.archived)))return notify('목록을 새로고침하고 담당자를 다시 선택하세요.');
      const job=mode.value==='report'?'에이전트 진행 상황을 요약해 줘':input.value.trim();
      if(!job)return notify('전달할 업무를 적어 주세요.');
      review({op:'send',mode:mode.value,task:job,id},id?target.selectedOptions[0].textContent:'연결된 주 대화',job,resume);
    };
    function draw(){
      if(!data)return;
      const previous=target.value||previousId;
      previousId='';
      const active=data.items.filter(item=>item.status==='active').length;
      $('#agentCount').textContent=`에이전트 ${data.items.length}명${data.live?' · '+active+'명 진행 중':''}`;
      $('#agentLive').textContent=data.live?'실시간 연결':'저장된 기록';
      status.textContent=data.reply;
      target.options.length=1;
      list.replaceChildren();
      data.items.forEach((item,index)=>{
        const title=label(item),tone=toneFor(item.profile,index);
        if(!item.archived)target.add(new Option(title,item.id));
        if(group!=='all'&&group!==item.status)return;
        const entry=document.createElement('article');
        entry.className='agentCard '+tone;
        entry.innerHTML=`<button type="button" class="editAgent" aria-label="${safe(title)} 편집">${badge(tone)}${svg('Pencil')}<strong>${safe(title)}</strong>
          <small>${safe(item.profile?.role||'Codex 에이전트')}</small></button>
          <span class="agentPhase ${item.status==='active'?'online':item.status==='completed'?'done':''}">${item.archived?'보관됨':safe(phases[item.status]||item.status)}</span>
          <div><button class="directTask" type="button">${svg('Send')}지시</button></div>`;
        entry.querySelector('.editAgent').onclick=()=>edit(item,index,resume);
        const direct=entry.querySelector('.directTask');
        direct.disabled=!!item.archived;
        direct.setAttribute('aria-label',title+'에게 지시');
        direct.onclick=()=>{
          mode.value='direct';target.value=item.id;
          sync();updateDraft();input.focus();input.scrollIntoView({block:'center'});
        };
        if(data.live&&!item.archived&&item.status==='active'&&item.canStop&&item.turnId){
          const stop=document.createElement('button');
          stop.type='button';stop.textContent='중단';
          stop.setAttribute('aria-label',title+' 작업 중단');
          stop.onclick=()=>review({op:'interrupt',id:item.id,turnId:item.turnId},title,title+' 작업 중단',resume);
          entry.querySelector('div').append(stop);
        }
        list.append(entry);
      });
      if(!list.children.length)list.innerHTML='<p>해당하는 에이전트가 없어요.</p>';
      if(previous&&data.items.some(i=>i.id===previous&&!i.archived))target.value=previous;
      if(previous&&!target.value&&mode.value==='direct'){
        target.add(new Option('이전 담당자 연결 끊김',previous));target.value=previous;
      }
    }
    const filters=document.querySelectorAll('#agentBoard [data-group]');
    for(const btn of filters)btn.setAttribute('aria-pressed',btn.dataset.group===group);
    for(const btn of filters)btn.onclick=()=>{
      group=btn.dataset.group;
      for(const other of filters)other.setAttribute('aria-pressed',other===btn);
      draw();
    };
    function schedule(){
      clearTimeout(timer);
      timer=setTimeout(()=>{if(visible()){if(document.hidden)schedule();else update()}},data?.live?15000:45000);
    }
    async function update(){
      refresh.disabled=true;
      try{
        const next=await api('agents',{op:'list'});
        if(!visible())return;
        stale=false;
        data=next;draw();
      }catch(e){
        if(visible()){
          stale=true;
          $('#agentLive').textContent='연결 확인 필요';
          $('#agentCount').textContent='마지막 확인 정보';
          status.textContent='목록을 갱신하지 못했어요. 진행 보고 받기로 주 대화에 요청할 수 있어요.';
          list.querySelectorAll('button').forEach(b=>b.disabled=true);
        }
      }finally{refresh.disabled=false;filters.forEach(btn=>btn.disabled=stale);if(visible())schedule()}
    }
    refresh.onclick=update;
    if(data){draw();updateDraft();schedule()}else await update();
  }
  return show;
}
