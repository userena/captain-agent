const titles={status:'상태 확인',lock:'화면 잠금',louder:'소리 키우기',quieter:'소리 줄이기',mute:'음소거 전환',
  selfTest:'자가 점검',projectTest:'운영실에서 프로젝트 테스트',
  playPause:'재생 · 일시 정지',browser:'브라우저 열기',vscode:'VS Code 열기',terminal:'터미널 열기',xcode:'Xcode 열기'};

export function computerPanel({modal,safe,button,api,getState,refresh,notify,submit}){
  const $=s=>document.querySelector(s);
  async function list(){
    await refresh(true);
    const {owner,devices}=getState();
    const nodes=devices.map((d,index)=>({...d,index})).filter(d=>['pc','computer'].includes(d.kind));
    const intro='노트북에서 설정 → 내 컴퓨터 → 컴퓨터 추가로 각 컴퓨터의 연결 파일을 받으세요.';
    modal('내 컴퓨터',`<div class="rowlist">${nodes.map(d=>button('device:'+d.index,d.name+' · '+(d.online?'연결됨':'오프라인'),d.kind==='pc'?'Monitor':'Laptop')).join('')}</div>
      <p>기기 이름으로 불러 주세요. “맥북 소리 줄여 줘”, “작업실 PC에서 VS Code 열어 줘”</p>
      ${owner?`<form class="stack" id="addComputer"><label>새 컴퓨터 이름<input name="name" required maxlength="24" placeholder="맥북 또는 작업실 PC"></label>
      <button class="primary">컴퓨터 추가</button></form>
      <p>집 Wi-Fi의 기기들이 볼 수 있는 이름을 써 주세요. 제어할 Mac 또는 Windows마다 전용 파일 하나를 준비해요.</p>`:'<p>'+intro+'</p>'}`);
    if(!owner)return;
    $('#addComputer').onsubmit=async e=>{
      e.preventDefault();
      const form=e.target,name=form.elements.name.value.trim();
      const submit=form.querySelector('button');
      submit.disabled=true;
      try{
        const {script}=await api('computers',{op:'add',name});
        if(!form.isConnected||!$('#sheet').open)return;
        modal(name+' 연결',`<p>1. 아래 전용 파일을 내려받아 이 컴퓨터에만 안전하게 옮겨 주세요. 파일에 연결 키가 들어 있어요. 공개하거나 다른 컴퓨터와 공유하지 마세요.</p>
          <button class="primary" id="saveComputer">연결 파일 받기</button>
          <p>2. 대상 컴퓨터에 Node.js 22.14 이상이 필요해요. 파일을 둔 폴더의 터미널에서 실행해 주세요.</p>
          <code>node home-computer.mjs</code>
          <p>3. 창을 열어 두면 iPad에서 제어할 수 있어요. Ctrl+C로 멈출 수 있고, 목록에서 해제하면 파일이 무효화돼요.</p>
          ${button('computers','연결 상태 확인','RefreshCw','soft')}`);
        $('#saveComputer').onclick=()=>{
          const link=document.createElement('a');
          link.download='home-computer.mjs';
          link.href=URL.createObjectURL(new Blob([script],{type:'application/octet-stream'}));
          link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
        };
        $('#sheet').addEventListener('close',()=>{const b=$('#saveComputer');if(b)b.onclick=null},{once:true});
        await refresh(true);
      }catch(error){notify(error.message)}finally{submit.disabled=false}
    };
  }
  function show({id,name,platform,online,actions}){
    modal(name,`<p>${online?(platform==='darwin'?'macOS':'Windows')+' · 연결됨':'컴퓨터에서 전용 연결 파일을 실행한 다음 새로고침해 주세요.'}</p>
      <div class="rowlist">${actions.map(a=>'<button type="button" class="soft" data-host="'+a+'">'+safe(titles[a])+'</button>').join('')}</div>
      ${button('computers','컴퓨터 목록 새로고침','RefreshCw','soft')}
      ${getState().owner?'<button id="dropComputer" class="soft">이 컴퓨터 연결 해제</button>':''}`);
    for(const b of document.querySelectorAll('[data-host]')){
      const action=b.dataset.host;
      if(action==='projectTest')b.dataset.do='operations';
      else b.onclick=()=>submit({text:name+' '+titles[action],route:'device',id,action});
    }
    if($('#dropComputer'))$('#dropComputer').onclick=()=>{
      modal('연결을 해제할까요?',`<p>${safe(name)}의 연결 파일을 더 이상 사용할 수 없게 돼요.</p><button class="primary" id="confirmDrop">연결 해제</button>`);
      $('#confirmDrop').onclick=async()=>{
        try{await api('computers',{op:'remove',id});await list()}catch(e){notify(e.message)}
      };
    };
  }
  return {list,show};
}
