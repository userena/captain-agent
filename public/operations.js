const verbs={selfTest:'자가 점검',projectTest:'프로젝트 테스트',test:'전체 테스트',stage:'검사 후 ZIP 만들기',
  dockerCheck:'엔진 점검',containerStart:'컨테이너 시작',containerStop:'컨테이너 중지',containerRestart:'컨테이너 재시작',
  reboot:'재부팅',stop:'중지',start:'시작',snapshot:'스냅샷 백업',ciTest:'GitHub 테스트',deploy:'운영 배포'};
const states={success:'통과',failed:'실패',running:'실행 중',review:'승인 대기',available:'사용 가능',unknown:'미확인',
  exited:'중지됨',created:'생성됨',paused:'일시 정지',restarting:'재시작 중',dead:'오류',
  clean:'준비됨',modified:'변경 있음',online:'연결됨',offline:'오프라인',stopped:'중지됨',stopping:'중지 중',pending:'준비 중',
  unavailable:'저장소 없음',rebooting:'재부팅 중',backing_up:'백업 중',starting:'시작 중'};
const labels={app:'노트북 · 로컬 버전',ec2:'EC2 · 서버',db:'RDS · 데이터베이스',ci:'GitHub Actions',computer:'연결 컴퓨터'};
const why={test:'이 버전의 전체 단위 테스트를 실행합니다.',stage:'단위 테스트와 모바일·개발실 화면 검사 후 ZIP을 만들고 체크섬을 검증합니다. 운영 서비스는 유지됩니다.',
  containerStart:'등록된 컨테이너를 시작합니다.',containerStop:'서비스가 중단될 수 있어요.',containerRestart:'컨테이너를 재시작합니다. 연결이 끊길 수 있어요.',
  stop:'연결된 서비스가 중단됩니다. 저장장치 비용은 계속 발생할 수 있습니다.',start:'서버 사용료가 발생할 수 있습니다.',
  reboot:'작업 중인 연결이 끊길 수 있습니다.',snapshot:'데이터베이스 백업을 요청합니다. 저장 요금이 발생할 수 있습니다.',
  deploy:'운영 서비스가 바뀝니다. 커밋, 배포 대상과 복구 방법을 확인하세요.',ciTest:'등록된 GitHub Actions 검사를 시작합니다. 사용량이 발생할 수 있습니다.',
  projectTest:'해당 컴퓨터에서 허용한 폴더의 테스트를 그 계정 권한으로 실행합니다.'};
const pending=j=>j.state==='running'||j.state==='review';
const clock=at=>new Date(at).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
export function createOperationsPanel({modal,api,safe,svg,button,notify,getState,showDevice,report}){
  const sheet=document.querySelector('#sheet');
  const $=selector=>sheet.querySelector(selector);
  let requests=[],timer,refreshing=false;
  const visible=node=>node?.isConnected&&sheet.open;
  const chip=state=>'<span class="opState '+(['online','success','available','clean'].includes(state)?'ok':state==='failed'?'bad':'')+'">'+safe(states[state]||state)+'</span>';
  function drawJobs(jobs){
    const box=$('[data-ops-jobs]');
    if(!visible(box))return;
    box.innerHTML=jobs.length?jobs.slice(0,8).map(j=>`<article>
      <div class="opTop"><b>${safe(j.label)} · ${safe(verbs[j.action])}</b>${chip(j.state)}</div>
      <small>${clock(j.at)} · ${safe(j.message)}</small></article>`).join(''):'<small>이 기기에서 시작한 작업의 진행 상황과 결과가 여기에 표시돼요.</small>';
  }
  async function poll(){
    clearTimeout(timer);
    if(refreshing)return;
    const open=visible($('[data-ops-jobs]'));
    if(!open&&!requests.length)return;
    refreshing=true;
    try{
      if(document.hidden)return;
      const {jobs}=await api('operations',{op:'jobs'});
      drawJobs(jobs);
      for(const receipt of requests.slice()){
        const done=jobs.find(j=>j.id===receipt);
        if(!pending(done||{})){
          requests=requests.filter(r=>r!==receipt);
          if(done&&!open)report(done.label+' · '+verbs[done.action],done.message);
          if(open&&done)$('#opsAgain')?.classList.add('hasChange');
        }
      }
    }catch{/* A lost status poll must never replay an action. */}
    finally{
      refreshing=false;
      if(requests.length||visible($('[data-ops-jobs]')))timer=setTimeout(poll,requests.length?4000:15000);
    }
  }
  function card(t,i){
    const icon={computer:'Laptop',docker:'Archive',ec2:'Cloud',db:'Archive',ci:'GitBranch',app:'SquareTerminal'}[t.kind];
    const type=t.kind==='docker'?'Docker · Ubuntu':t.kind==='computer'?(t.platform==='darwin'?'macOS':t.platform==='win32'?'Windows':labels.computer):labels[t.kind];
    const inactive=t.kind==='ci'&&!t.actions.includes('deploy')?'운영 배포가 연결되지 않았거나 검사 대기 중이에요.':
      t.kind==='computer'&&t.state==='offline'?'이 컴퓨터에서 연결 파일을 실행해 주세요.':
      t.state==='modified'?'변경 내용을 커밋한 뒤 실행할 수 있어요.':
      t.kind==='db'&&!t.actions.length?'상태 조회만 가능해요.':'';
    return `<article class="opCard">
      <div class="opTop"><div class="opBadge">${svg(icon)}</div><div class="opTitle">
      <small>${safe(type)}${t.commit?' · '+safe(t.commit.slice(0,8)):''}</small><strong>${safe(t.label)}</strong></div>${chip(t.state)}</div>
      ${inactive?'<small>'+safe(inactive)+'</small>':''}
      <div class="opActions">${t.kind==='computer'?'<button data-machine="'+i+'">기기 제어</button>':''}
      ${t.actions.filter(a=>Object.hasOwn(verbs,a)).map(a=>'<button data-target="'+i+'" data-op="'+a+'" class="'+(['stop','reboot','deploy'].includes(a)?'warn':'')+'">'+safe(verbs[a])+'</button>').join('')}</div>
    </article>`;
  }
  function draw(data){
    const {targets,jobs}=data;
    const group=(title,kinds)=>{
      const rows=targets.map((t,i)=>kinds.includes(t.kind)?card(t,i):'').join('');
      return rows?'<h3>'+title+'</h3><div class="opCards">'+rows+'</div>':'';
    };
    const online=targets.filter(t=>t.state==='online').length+1;
    modal('운영실',`<div class="ops">
      <div class="opHero"><div><small>HOME NETWORK</small><strong>컴퓨터 ${online}대 연결 중</strong>
      <span>노트북 포함 · ${clock(Date.now())} 조회</span></div>
      <button id="opsAgain" aria-label="운영 상태 새로고침">${svg('RefreshCw')}</button></div>
      <div class="opQuick">${button('pcMenu','노트북 제어','Monitor')}${button('computers','컴퓨터 관리','Laptop')}${button('monitor','감시 알림','Bell')}</div>
      <section class="opActivity"><h3>최근 작업</h3><div data-ops-jobs aria-live="polite"></div></section>
      ${data.missing?.length?'<p>'+safe(data.missing.join(' · '))+' 상태를 가져오지 못했어요.</p>':''}
      ${button('screenWork','컴퓨터 유즈 · Docker와 Mac','SquareTerminal','soft')}
      ${group('다른 컴퓨터',['computer'])}
      ${group('Docker',['docker'])}
      ${group('테스트와 배포',['app','ci'])}
      ${group('서버와 데이터베이스',['ec2','db'])}
      <small>상태는 최대 1분간 저장돼요. 서버 변경과 배포 전에는 대상과 버전을 다시 확인해요.</small>
    </div>`);
    drawJobs(jobs);
    $('#opsAgain').onclick=()=>open();
    for(const b of sheet.querySelectorAll('[data-machine]'))b.onclick=()=>{
      const item=getState().devices.find(d=>d.id===targets[+b.dataset.machine].key);
      if(item)showDevice(item);else notify('컴퓨터 관리에서 연결을 확인해 주세요.');
    };
    for(const b of sheet.querySelectorAll('[data-target]'))b.onclick=()=>{
      const t=targets[+b.dataset.target],a=b.dataset.op;
      if(a==='selfTest'||a==='dockerCheck')return launch(t,a,b,data);
      modal(verbs[a],`<div class="opConfirm"><strong>${safe(t.label)}</strong>
        ${t.commit?'<code>'+safe(t.commit)+'</code>':''}<p>${safe(why[a])}</p>
        <small>다음 단계에서 노트북에 표시되는 이번 작업을 승인해 주세요.</small></div>
        <button class="primary" id="confirmOperation">실행 요청</button><button class="soft" id="opsBack">돌아가기</button>`);
      $('#opsBack').onclick=()=>draw(data);
      $('#confirmOperation').onclick=e=>launch(t,a,e.currentTarget,data);
    };
    clearTimeout(timer);
    timer=setTimeout(poll,jobs.some(pending)?3000:15000);
  }
  async function launch(t,action,b,data){
    b.disabled=true;b.textContent='요청 중…';
    try{
      const {job}=await api('operations',{op:'start',key:t.key,action,...(t.commit&&{commit:t.commit})});
      requests.push(job.id);
      if(visible(b))draw({...data,jobs:[job,...data.jobs]});
      else notify(job.message);
      clearTimeout(timer);timer=setTimeout(poll,1800);
    }catch(e){if(visible(b)){draw(data);notify(e.message)}}
  }
  async function open(){
    modal('운영실','<div class="ops" id="opsLoading"><div class="opHero"><strong>기기와 서버 상태를 확인하고 있어요…</strong></div></div>');
    const loading=$('#opsLoading');
    try{
      const data=await api('operations',{op:'status'});
      if(visible(loading))draw(data);
    }catch(e){if(visible(loading))modal('운영실','<p>'+safe(e.message)+'</p>'+button('operations','다시 확인','RefreshCw','soft')+button('mobileVoice','HTTPS 연결 안내','Wifi','soft'))}
  }
  return open;
}
