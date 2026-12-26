const programs={
  terminal:['Windows 터미널 열기','SquareTerminal'],ubuntu:['Ubuntu 터미널 열기','SquareTerminal'],
  vscode:['VS Code 열기','Files'],dockerOpen:['Docker Desktop 열기','Monitor'],
  dockerList:['컨테이너 목록 보기','ListChecks'],
};
const dockerActions={dockerStart:['시작','Play'],dockerStop:['중지','Square'],dockerRestart:['재시작','RotateCw']};
const containerStates={running:'실행 중',restarting:'재시작 중',exited:'종료됨',created:'생성됨',paused:'일시 정지',dead:'비정상 종료'};
const remoteActions={open:['Xcode 열기','ExternalLink'],build:['Xcode 빌드','Play'],test:['테스트 실행','ListChecks'],stop:['작업 중지','Square']};
const buildStates={VALID:'처리 완료',PROCESSING:'처리 중',INVALID:'유효하지 않음',FAILED:'처리 실패',EXPIRED:'만료됨'};
const dateFormat=new Intl.DateTimeFormat('ko-KR',{dateStyle:'medium',timeStyle:'short'});

export function createDeveloper({getState,api,modal,close,notify,respond,safe,svg,row,field,pair}){
  let timer;
  const owner=()=>getState()?.owner===true;
  const guest=()=>getState()?.paired===false;
  const visible=pane=>pane.isConnected && pane.closest('dialog')?.open;
  const note=text=>'<p>'+safe(text)+'</p>';
  const record=(title,detail)=>'<div class="record"><strong>'+safe(title)+'</strong>'+safe(detail)+'</div>';

  // Each panel owns its handlers. Ignore late replies after navigation or closing the sheet.
  function show(title,content){
    clearTimeout(timer);
    const handlers=[];
    const action=(label,icon,handler,style='soft')=>
      '<button class="'+style+'" type="button" data-job="'+(handlers.push(handler)-1)+'">'+svg(icon)+safe(label)+'</button>';
    const form=(inputs,label,handler)=>
      '<form class="stack" autocomplete="off" data-job="'+(handlers.push(handler)-1)+'">'+inputs+
      '<button type="submit" class="primary">'+safe(label)+'</button></form>';
    modal(title,'<div class="stack" data-developer>'+content(action,form)+
      '<p role="status" hidden>요청을 처리하고 있어요…</p></div>'+row('studio','개발실로','ChevronLeft'));
    const pane=document.querySelector('#sheetBody [data-developer]');
    const progress=pane.querySelector('[role=status]');
    const buttons=pane.querySelectorAll('button');
    for(const el of pane.querySelectorAll('[data-job]')){
      const isForm=el.tagName==='FORM';
      el.addEventListener(isForm?'submit':'click',async event=>{
        event.preventDefault();
        if(!progress.hidden || !visible(pane))return;
        if(guest())return pair();
        document.querySelector('#sheetError').hidden=true;
        progress.hidden=false;
        buttons.forEach(b=>b.disabled=true);
        try{
          await handlers[el.dataset.job](isForm?Object.fromEntries(new FormData(el)):undefined);
        }catch(error){
          if(visible(pane))notify(error.message);
        }finally{
          progress.hidden=true;
          buttons.forEach(b=>b.disabled=false);
        }
      });
    }
    return pane;
  }

  async function request(endpoint,data,render){
    const pane=document.querySelector('#sheetBody [data-developer]');
    const result=await api(endpoint,data);
    if(visible(pane))render(result);
  }
  async function load(title,endpoint,render){
    if(guest())return pair();
    const pane=show(title,()=>note('상태를 확인하고 있어요…'));
    try{await request(endpoint,{op:'status'},render)}
    catch(error){
      if(visible(pane))show(title,a=>note(error.message)+a('다시 확인','RefreshCw',()=>load(title,endpoint,render)));
    }
  }
  function confirm(title,message,label,run,back){
    show(title,a=>note(message)+a(label,'Check',run,'primary')+a('취소','ChevronLeft',back));
  }

  // Local programs receive only a known operation. The server selects the Git folder.
  const dev=async(task={})=>load('PC 개발 도구','dev',s=>{
    const selected=Object.hasOwn(programs,task.op)?task.op:'';
    const repo=getState()?.admin?.repo;
    const ready={...s,dockerOpen:s.dockerDesktop,dockerList:s.engine||s.ubuntu};
    const launch=op=>op==='dockerList'?containers():request('dev',{op},result=>{
      close();
      respond(programs[op][0],result.reply);
    });
    show('PC 개발 도구',a=>{
      const option=op=>a(...programs[op],()=>launch(op),op===selected?'primary':'soft');
      const folder=owner()&&!repo?'PC 설정에서 Git 작업 폴더를 먼저 지정해 주세요.':
        'PC에 등록한 Git 프로젝트'+(repo?' · '+repo.split(/[\\/]/).filter(Boolean).at(-1):'');
      const unavailable=selected&&!ready[selected]?
        note(programs[selected][0]+' 요청을 지금 실행할 수 없어요. '+(selected==='dockerList'?'':'PC에서 설치 상태를 확인해 주세요.')):'';
      return record('작업 위치',folder)+unavailable+(selected&&ready[selected]?option(selected):'')+
        Object.keys(programs).filter(op=>ready[op]&&op!==selected&&op!=='dockerList').map(option).join('')+
        record('Docker'+(s.engine?' · 연결됨':''),s.reply)+
        (ready.dockerList&&selected!=='dockerList'?option('dockerList'):'')+a('상태 새로고침','RefreshCw',()=>dev(task));
    });
  });

  const containers=()=>request('dev',{op:'dockerList'},s=>{
    show('Docker 컨테이너',a=>note(s.reply)+s.containers.map(item=>
      a(item.name+' · '+(containerStates[item.state]||item.state),'Command',()=>container(item))).join('')+
      a('목록 새로고침','RefreshCw',containers)+a('PC 개발 도구로','ChevronLeft',dev));
  });
  function container(item){
    const {id,name,image,state}=item;
    const ops=['running','restarting'].includes(state)?['dockerStop','dockerRestart']:
      ['created','exited'].includes(state)?['dockerStart']:[];
    const change=op=>{
      const label=dockerActions[op][0];
      confirm('컨테이너 '+label,name+' ('+image+') 컨테이너를 '+label+'할까요? '+
        (op==='dockerStart'?'등록된 서비스가 실행돼요.':'사용 중인 서비스 연결이 끊길 수 있어요.'),
        label,()=>request('dev',{op,id,confirm:true},s=>{
          show('Docker',a=>note(s.reply)+a('목록 다시 보기','ListChecks',containers,'primary'));
        }),()=>container(item));
    };
    const logs=()=>request('dev',{op:'dockerLogs',id},s=>show('컨테이너 로그',a=>
      record(name,s.reply)+(s.logs?'<textarea readonly aria-label="최근 로그" rows="9">'+safe(s.logs)+'</textarea>':'')+
      a('로그 새로고침','RefreshCw',logs)+a('컨테이너로','ChevronLeft',()=>container(item))));
    show('컨테이너 관리',a=>record(name,image+' · '+(containerStates[state]||state))+
      a('최근 로그 보기','FileText',logs)+ops.map(op=>a(...dockerActions[op],()=>change(op))).join('')+
      a('목록 다시 보기','ChevronLeft',containers));
  }

  const remote=async(task={})=>load('원격 개발','remote',s=>remotePanel(s,task.op));
  function remotePanel(s,selected){
    const {host,platform,state}=s;
    const running=state==='running';
    const options=running?['stop']:platform==='macOS'?['open','build','test']:platform==='Linux'?['test']:[];
    const start=op=>{
      const label=remoteActions[op][0];
      confirm(label,host+' ('+platform+')에서 '+(op==='stop'?'진행 중인 작업을 중지할까요?':
        '등록한 프로젝트에 다음 작업을 요청할까요? '+label),label,
      ()=>request('remote',{op,host,confirm:true},remotePanel),()=>remote());
    };
    const pane=show('원격 개발',a=>{
      const option=op=>a(...remoteActions[op],()=>start(op),op===selected?'primary':'soft');
      const hint=Object.hasOwn(remoteActions,selected)&&!options.includes(selected)&&platform?
        note(running?'진행 중인 작업이 끝난 뒤 다시 선택해 주세요.':selected==='stop'?'중지할 작업이 없어요.':'Xcode 작업은 Mac에서 사용할 수 있어요.'):'';
      return '<div class="record"><strong>'+safe([host,platform].filter(Boolean).join(' · ')||'Mac 또는 Linux')+
        '</strong><span data-reply aria-live="polite">'+safe(s.reply)+'</span></div>'+hint+
        (options.includes(selected)?option(selected):'')+options.filter(op=>op!==selected).map(option).join('')+
        '<div class="record" data-logs'+(s.logs?'':' hidden')+'>'+safe(s.logs)+'</div>'+
        (host?a('연결 상태 확인','RefreshCw',()=>remote({op:selected})):'')+
        (owner()&&!running?a(host?'연결 설정 변경':'원격 컴퓨터 설정','Settings',()=>remoteSettings(s)):'');
    });
    if(!running)return;
    const poll=async()=>{
      if(!visible(pane)||guest())return;
      if(!document.hidden && pane.querySelector('[role=status]').hidden){
        try{
          const next=await api('remote',{op:'status',host});
          if(!visible(pane)||guest())return;
          if(next.state!=='running'||next.platform!==platform)return remotePanel(next);
          pane.querySelector('[data-reply]').textContent=next.reply;
          const logs=pane.querySelector('[data-logs]');
          logs.textContent=next.logs;
          logs.hidden=!next.logs;
        }catch(error){
          if(visible(pane))notify(error.message);
          return;
        }
      }
      timer=setTimeout(poll,5000);
    };
    timer=setTimeout(poll,5000);
  }
  function remoteSettings(s){
    if(!owner())return;
    const save=host=>owner()&&request('remote',{op:'configure',host},remotePanel);
    const back=()=>remotePanel(s);
    show('원격 컴퓨터 설정',(a,form)=>note('PC의 OpenSSH 설정에 등록한 호스트 별칭을 입력하세요. 원격 컴퓨터에 Captain Agent 도구와 프로젝트 설정이 필요해요.')+
      form(field('host','호스트 별칭',s.host,'required maxlength="63" placeholder="my-mac" autocapitalize="none" spellcheck="false"'),
        '별칭 저장',data=>save(data.host.trim()))+
      (s.host?a('연결 설정 지우기','Trash2',()=>confirm('연결 설정 지우기',s.host+'의 별칭만 지워요. SSH 설정과 파일은 유지돼요.',
        '설정 지우기',()=>save(''),()=>remoteSettings(s))):'')+a('원격 개발로','ChevronLeft',back));
  }

  // Status only reads the local configuration. Apple is contacted on an explicit tap.
  const apple=async()=>load('App Store Connect','apple',applePanel);
  function applePanel(s){
    show('App Store Connect',a=>note(s.reply)+
      (s.ready?a('내 앱 목록 보기','ListChecks',apps,'primary'):'')+
      (owner()?a(s.ready?'팀 키 설정 변경':'팀 키 설정','LockKeyhole',()=>appleSettings(s)):'')+
      (owner()&&s.ready?a('연결 설정 지우기','Trash2',()=>confirm('Apple 연결 해제',
        '이 PC의 Captain Agent 설정만 지워요. 원본 파일과 Apple에 등록한 키는 유지돼요.','설정 지우기',
        ()=>owner()&&request('apple',{op:'clear'},applePanel),()=>applePanel(s))):''));
  }
  function appleSettings(s){
    if(!owner())return;
    const save=({issuer,keyId,keyPath})=>{
      if(!owner())return;
      issuer=issuer.trim();
      keyId=keyId.trim().toUpperCase();
      keyPath=keyPath.trim();
      if(!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(issuer)||!/^[A-Z\d]{10}$/.test(keyId))
        return notify('Issuer ID와 10자리 Key ID를 확인해 주세요.');
      if(!/^[A-Z]:[\\/][^:\r\n]+\.p8$/i.test(keyPath)||/-----BEGIN/i.test(keyPath))
        return notify('비공개 키 내용은 입력하지 마세요. PC에 있는 .p8 파일의 전체 경로만 입력해 주세요.');
      return request('apple',{op:'configure',issuer,keyId,keyPath},applePanel);
    };
    show('App Store Connect 팀 키',(a,form)=>
      note('프로젝트와 동기화 폴더 밖에 둔 팀 키를 사용하세요. 키 내용은 붙여넣지 마세요.')+
      form(field('issuer','Issuer ID','','required maxlength="36" autocapitalize="none" spellcheck="false"')+
        field('keyId','Key ID','','required maxlength="10" autocapitalize="characters" spellcheck="false"')+
        field('keyPath','.p8 파일의 PC 전체 경로','','required placeholder="C:\\Users\\사용자명\\.appstoreconnect\\private_keys\\AuthKey_XXXXXXXXXX.p8" spellcheck="false"'),
        'PC에 설정 저장',save)+a('취소','ChevronLeft',()=>applePanel(s)));
  }
  const apps=()=>request('apple',{op:'apps'},appList);
  function appList(s){
    const builds=app=>request('apple',{op:'builds',appId:app.id},result=>
      show('TestFlight 빌드',a=>record(app.name,result.reply)+result.builds.map(b=>{
        const uploaded=Date.parse(b.uploaded);
        return record('빌드 '+b.version+' · '+(buildStates[b.state]||'상태 미확인'),
          Number.isFinite(uploaded)?dateFormat.format(uploaded):'업로드 날짜 미확인');
      }).join('')+a('빌드 새로고침','RefreshCw',()=>builds(app))+a('내 앱으로','ChevronLeft',()=>appList(s))));
    show('내 앱',a=>note(s.reply+(s.apps.length?' 앱을 눌러 TestFlight 빌드를 확인하세요.':''))+
      s.apps.map(app=>a(app.name+' · '+app.bundleId,'ChevronRight',()=>builds(app))).join('')+
      a('앱 목록 새로고침','RefreshCw',apps)+a('Apple 설정으로','ChevronLeft',apple));
  }

  return {dev,remote,apple};
}
