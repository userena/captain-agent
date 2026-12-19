const bytes=n=>n>=2**30?(n/2**30).toFixed(1)+' GiB':n>=2**20?(n/2**20).toFixed(1)+' MiB':Math.ceil(n/1024)+' KiB';
const $=s=>document.querySelector(s);

export function createActions({submit,getState,api,modal,close,notify,respond,safe,button,row,svg,field,refresh,showPair,voice,pcCommand}){
  const primary=(action,title,icon)=>button(action,title,icon,'primary');
  const privateOnly=()=>getState().paired===false;
  let countTimer;
  const form=(id,run)=>{
    const form=$('#'+id);
    form.onsubmit=async e=>{
      e.preventDefault();
      const submit=form.querySelector('button');
      submit.disabled=true;
      try{await run(new FormData(form))}
      catch(err){notify(err.message)}
      finally{submit.disabled=false}
    };
  };
  function click(id,run){
    const el=$('#'+id);
    if(!el)return;
    el.onclick=async()=>{
      el.disabled=true;
      try{await run()}catch(err){notify(err.message)}
      finally{el.disabled=false}
    };
  }
  const confirm=(id,label,icon='Check')=>`<button type="button" id="${id}" class="primary">${svg(icon)}${label}</button>`;
  async function run(title,path,data,show){
    if(privateOnly())return showPair();
    modal(title,'<p id="loading" role="status">확인하고 있어요…</p>');
    const mark=$('#loading');
    try{
      const result=await api(path,data);
      if($('#sheet').open&&mark.isConnected)show(result);
      else if(result.reply&&data.op!=='status'&&data.op!=='preview')notify(result.reply);
    }catch(e){
      if(mark.isConnected)mark.textContent=e.message;
      else notify(e.message);
    }
  }

  function organizer(){
    const title='바탕화면 정리';
    function preview(data){
      const {items,reply,token,canUndo}=data;
      modal(title,`<p>${safe(reply)}</p>${items.length?`<div class="listbox">${items.map(f=>`<div><strong>${safe(f.name)}</strong><small>${safe(f.folder)}</small></div>`).join('')}</div>`:''}
        ${token?`<p>바탕화면의 원본을 위 폴더로 옮겨요. 같은 이름이 있으면 건너뛰고 폴더와 바로가기는 그대로 둬요.</p>${confirm('move',items.length+'개 이동하기','FolderSync')}`:row('organize','다시 확인','RefreshCw')}
        ${canUndo?'<button id="undo" class="soft">'+svg('Undo2')+'최근 정리 되돌리기</button>':''}`);
      click('move',()=>run(title,'organize',{op:'apply',token},preview));
      click('undo',()=>{
        modal('최근 정리를 되돌릴까요?',`<p>마지막으로 옮긴 파일을 바탕화면으로 돌려놓아요. 같은 이름이 있거나 바뀐 파일은 건너뛰어요.</p>${confirm('restore','되돌리기','Undo2')}`);
        click('restore',()=>run(title,'organize',{op:'undo'},preview));
      });
    }
    return run(title,'organize',{op:'preview'},preview);
  }

  function showLow(s){
    $('#lowSpace').hidden=!s?.low;
    if(s?.low)$('#lowSpace').innerHTML=svg('CircleAlert')+'저장 공간이 '+bytes(s.free)+' 남았어요 '+svg('ChevronRight');
  }
  function storage(data={op:'preview'}){
    return run('저장 공간','storage',data,s=>{
      showLow(s);
      modal('저장 공간',`<div class="capacity"><strong>${bytes(s.free)} 남음</strong><small>전체 ${bytes(s.total)}</small>
        <progress max="${s.total}" value="${s.total-s.free}"></progress></div>
        <p>${safe(s.reply)}</p>
        ${s.groups?.length?'<div class="listbox">'+s.groups.map(g=>`<div>${safe(g.name)} · ${g.count}개 <b>${bytes(g.bytes)}</b></div>`).join('')+'</div>':''}
        ${s.token&&s.count?confirm('toClean',bytes(s.bytes)+' 정리 검토','Trash2'):''}
        <hr><strong>자동 정리 · ${s.auto?'켜짐':'꺼짐'}</strong>
        <p>저장 공간이 부족할 때 14일이 지난 임시 파일을 정리해요. 개인 사진과 문서, 다운로드 폴더는 건드리지 않아요.</p>
        ${getState().owner?'<button id="autoClean" class="soft">자동 정리 '+(s.auto?'끄기':'켜기')+'</button>':'<p>자동 정리는 PC에서 설정해요.</p>'}
        ${row('storage','다시 확인','RefreshCw')}`);
      click('toClean',()=>{
        modal('임시 파일을 삭제할까요?',`<p>미리 확인한 ${s.count}개 중 그대로인 파일만 삭제해요. 최대 ${bytes(s.bytes)}를 확보할 수 있어요. 삭제하면 되돌릴 수 없어요.</p>${confirm('clean','임시 파일 삭제','Trash2')}${row('storage','취소','X')}`);
        click('clean',()=>storage({op:'clean',token:s.token}));
      });
      click('autoClean',()=>storage({op:'settings',auto:!s.auto}));
    });
  }

  function work(tab='work',data={op:'status'}){
    const aws=tab==='aws';
    const owner=getState().admin;
    const title=aws?'AWS 연결':'GitHub · 내 작업';
    return run(title,'work',data,s=>{
      const options=[...new Set(['',...s.profiles,s.profile])].map(p=>`<option value="${safe(p)}" ${p===s.profile?'selected':''}>${safe(p||'기본 프로필')}</option>`).join('');
      const account=aws?`<div class="account">${svg('Cloud')} AWS · ${safe(s.aws)}</div>
          <p>현재 프로필은 ${safe(s.profile||'기본값')}입니다. AWS CLI에서 로그인 상태만 확인해요. 키는 PC에 그대로 둬요.</p>
          <a class="btn soft" href="https://console.aws.amazon.com/" target="_blank" rel="noreferrer">${svg('ExternalLink')}AWS 콘솔 열기</a>`:
        `<div class="account">${svg('GitBranch')} ${safe(s.github)}</div>
        ${s.repo?`<strong>${safe(s.repo)} · ${safe(s.branch||'브랜치 없음')}</strong>`:''}
        ${s.remote?`<a href="https://github.com/${safe(s.remote)}" target="_blank" rel="noreferrer">${safe(s.remote)} ↗</a><p>마지막으로 확인한 원격 기록 기준 · 앞선 커밋 ${s.ahead}개</p>`:'<p>연결한 GitHub 원격 저장소가 없어요.</p>'}
        ${s.note?`<p>${safe(s.note)}</p>`:''}
        ${s.canCommit?`<form class="stack" id="commitForm"><strong>변경 파일 ${s.files.length}개</strong><div class="listbox">
          ${s.files.map((f,i)=>`<label class="check"><input type="checkbox" name="file" value="${i}"><small>${safe(f.status)}</small>${safe(f.name)}</label>`).join('')}</div>
          ${field('message','커밋 메시지','','maxlength="240" required placeholder="변경한 내용을 적어 주세요"')}
          <button class="soft">${svg('GitCommitHorizontal')}선택한 파일 검토</button></form>`:''}
        ${s.canPush?confirm('toPush','푸시할 브랜치 확인','ArrowUp'):''}
        ${owner&&s.canConnect?`<form id="connectRepo" class="stack">${field('url','GitHub 원격 주소','','type="url" required placeholder="https://github.com/계정/저장소.git"')}<button class="soft">origin 연결</button></form>`:''}`;
      modal(title,`${s.reply?`<p role="status" class="success">${safe(s.reply)}</p>`:''}${account}
        ${owner?`<hr><form class="stack" id="workSettings">
          ${aws?'<label>AWS 프로필<select name="profile">'+options+'</select></label>':field('repo','PC의 작업 폴더',owner.repo,'placeholder="Git 저장소의 전체 경로"')}
          <button class="soft">${svg('Check')}${aws?'프로필':'폴더'} 저장</button></form>`:''}
        ${row(tab,'다시 확인','RefreshCw')}`);
      const op=payload=>work(tab,{token:s.token,...payload});
      if(owner)form('workSettings',async fields=>{
        await api('config',{type:'work',profile:owner.profile,repo:owner.repo,...Object.fromEntries(fields)});
        await refresh();
        return work(tab);
      });
      if($('#commitForm'))form('commitForm',fields=>{
        const files=fields.getAll('file').map(i=>s.files[Number(i)].name);
        if(!files.length)return notify('커밋할 파일을 선택해 주세요.');
        const message=fields.get('message').trim();
        if(!message)return notify('커밋 메시지를 입력해 주세요.');
        modal('로컬에 커밋할까요?',`<strong>${safe(s.repo)} · ${safe(s.branch)}</strong><p>${safe(message)}</p><div class="listbox">${files.map(f=>'<div>'+safe(f)+'</div>').join('')}</div><p>푸시는 별도로 확인받아요.</p>${confirm('commit',files.length+'개 커밋','GitCommitHorizontal')}${row('work','취소','X')}`);
        click('commit',()=>op({op:'commit',files,message}));
      });
      click('toPush',()=>{
        modal('GitHub에 푸시할까요?',`<strong>${safe(s.remote)} · ${safe(s.branch)}</strong><p>이 브랜치의 커밋을 GitHub로 보냅니다. 저장소 설정에 따라 배포가 시작될 수 있어요.</p>${confirm('push','푸시하기','ArrowUp')}${row('work','취소','X')}`);
        click('push',()=>op({op:'push'}));
      });
      if($('#connectRepo'))form('connectRepo',fields=>op({op:'connect',url:fields.get('url').trim()}));
    });
  }


  function youtube(){
    if(privateOnly())return showPair();
    const ctrls=[['previous','이전 영상','SkipBack'],['play','재생','CirclePlay'],['pause','일시정지','Pause'],
      ['next','다음 영상','SkipForward'],['back','10초 전','RotateCcw'],['forward','10초 후','RotateCw'],
      ['mute','음소거','VolumeX'],['unmute','소리 켜기','Volume2']];
    modal('유튜브 · 컴퓨터 유즈',`<p>${getState().codex?'연결된 Codex가 PC의 유튜브 탭에서 작업해요. 버튼을 누르면 요청을 보내고, 결과는 작업 기록에 남겨요.':'PC 설정에서 Codex 대화를 먼저 연결하세요.'}</p>
      <form id="mediaRequest" class="stack">
        ${field('query','듣고 싶은 노래 또는 영상 링크','','required maxlength="1400" placeholder="가수와 곡 제목, 유튜브 주소"')}
        <div class="mediaRow"><button class="primary" value="watch">${svg('CirclePlay')}재생 요청</button><button class="soft" value="search">${svg('Search')}검색만</button></div>
      </form>
      <div class="remoteGrid">${ctrls.map(([action,label,icon])=>`<button class="soft" type="button" data-media="${action}">${svg(icon)}${label}</button>`).join('')}</div>
      <label>유튜브 음량 <output id="mediaVol">50%</output><input id="mediaSlider" type="range" min="0" max="100" value="50"></label>
      <div class="mediaRow"><button class="soft" id="setVolume">${svg('Volume2')}음량 적용</button><button class="soft" data-media="status">재생 상태</button></div>
      <button class="soft" data-media="home">${svg('ExternalLink')}PC에서 유튜브 홈 열기</button>
      <p>“유튜브에서 재즈 틀어 줘”라고 말해도 돼요. 실행까지 시간이 걸리거나 PC에서 승인이 필요할 수 있어요.</p>`);
    const send=(action,label,args={})=>submit({route:'youtube',action,text:'유튜브 '+label,...args});
    $('#mediaRequest').onsubmit=e=>{
      e.preventDefault();
      const query=e.currentTarget.elements.query.value.trim();
      const link=/^(?:https?:\/\/|(?:www\.)?youtu(?:be\.com|\.be)\/)/i.test(query);
      if(!query)return notify('검색어나 영상 주소를 입력하세요.');
      const search=e.submitter?.value==='search';
      if(search&&link)return notify('영상 링크는 재생 요청을 눌러 주세요.');
      send(link?'load':search?'search':'watch',query+(search?' 검색':' 재생'),link?{url:query}:{query});
    };
    $('#sheetBody').querySelectorAll('[data-media]').forEach(btn=>btn.onclick=()=>send(btn.dataset.media,btn.textContent));
    const slider=$('#mediaSlider');
    slider.oninput=()=>$('#mediaVol').textContent=slider.value+'%';
    $('#setVolume').onclick=()=>send('volume','음량 '+slider.value+'%',{value:Number(slider.value)});
  }
  function wake(){
    const w=getState().wake;
    if(privateOnly())return showPair();
    modal('PC 깨우기 준비',`<p>컴퓨터가 멈추면 Captain Agent 서버도 쉬어요. PC를 켜 둔 지금 아래 값을 휴대폰의 깨우기 앱에 저장하세요.</p>
      ${w?`<div class="listbox"><div>MAC <strong>${safe(w.mac)}</strong></div><div>브로드캐스트 <strong>${safe(w.broadcast)}</strong></div><div>포트 <strong>UDP ${w.port}</strong></div></div>`:row('connect','집 Wi-Fi 연결','Wifi')}
      <a class="btn soft" target="_blank" rel="noreferrer" href="https://apps.apple.com/kr/app/wake-me-up-wake-on-lan/id1465416032">iPhone · iPad에서 Wake Me Up 열기 ↗</a>
      <a class="btn soft" target="_blank" rel="noreferrer" href="https://play.google.com/store/apps/details?id=com.alpwarestudio.wakeon">Android에서 Wakeon 열기 ↗</a>
      <p>위 주소는 집 Wi-Fi 기준이에요. 유선으로 깨울 때는 이더넷 MAC으로 바꾸세요. 무선은 장치와 펌웨어가 모두 지원해야 해요. 먼저 절전 상태에서 테스트하세요. 완전히 종료한 뒤 무선 부팅은 보장되지 않아요.</p>`);
  }
  function power(){
    modal('컴퓨터 전원',`<p>${safe(getState().devices.find(d=>d.kind==='pc')?.name||'내 컴퓨터')} · ${$('#connection').classList.contains('off')?'연결 확인 필요':'켜짐'}</p>
      ${row('wake','PC 깨우기 설정','Wifi')}${row('pc:lock','화면 잠금','LockKeyhole')}${row('pc:shutdown','컴퓨터 끄기','Power')}
      <p>종료하면 이 PC에서 실행 중인 캡틴도 멈춰요. 다시 켠 뒤 캡틴을 실행하세요.</p>`);
  }
  function shutdown(ticket,seconds){
    modal('컴퓨터를 종료할까요?',`<p>열려 있는 작업을 먼저 저장하세요. 종료하면 휴대폰과 iPad에서도 캡틴 연결이 끊겨요. 종료 후 무선으로 켜지지 않을 수 있어요.</p>
      ${row('close','취소','X')}${confirm('countdown',seconds+'초 후 종료','Power')}`);
    click('countdown',()=>{
      modal('종료 대기 중',`<div class="code" id="seconds">${seconds}</div><p>이 창을 닫거나 다른 앱으로 이동하면 취소돼요.</p>${primary('close','종료 취소','X')}`);
      const counter=$('#seconds');
      const stop=()=>{clearInterval(countTimer);countTimer=undefined};
      let remaining=seconds;
      let last=Date.now();
      countTimer=setInterval(()=>{
        if(!counter.isConnected||!$('#sheet').open||document.hidden||Date.now()-last>2500){
          stop();if(counter.isConnected&&$('#sheet').open)close();return;
        }
        last=Date.now();
        counter.textContent=--remaining;
        if(!remaining){
          stop();close();
          pcCommand('shutdown',{ticket,confirm:true});
        }
      },1000);
    });
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&countTimer)close()});
  $('#sheet').addEventListener('close',()=>{if(countTimer){clearInterval(countTimer);countTimer=undefined;notify('종료를 취소했어요.')}});
  return {youtube,organize:organizer,storage:()=>storage(),work:()=>work(),aws:()=>work('aws'),power,wake,shutdown,showLow};
}
