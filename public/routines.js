const names={agents:'에이전트 진행 상황',test:'앱 자체 테스트',storage:'저장 공간 점검',monitor:'서비스 감시 보고'};
const detail={agents:'연결한 Codex 대화의 하위 에이전트 상태를 확인합니다.',test:'앱에 포함된 명령·음성·반복 작업 검사만 실행합니다.',storage:'여유 공간을 확인합니다. 자동 정리가 켜져 있을 때만 기존 기준으로 임시 파일을 정리합니다.',monitor:'감시를 먼저 켜 주세요. 기존 감시 결과를 요약하고 필요하면 다시 조회합니다.'};
const periods=[15,30,60,180,360,720,1440];
const duration=m=>m===1440?'매일':m<60?m+'분마다':m/60+'시간마다';
const date=t=>t?new Date(t).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'실행 전';
export function createRoutinesPanel({api,getState,modal,safe,notify,svg}){
  let serial=0;
  const btn=(id,op,title)=>'<button class="soft" type="button" data-routine="'+op+'" data-id="'+id+'">'+title+'</button>';
  function render({items,reply}){
    const owner=getState().owner;
    const cards=items.map(job=>{
      const {id,enabled,running}=job;
      const state=running?'실행 중':enabled?'예약됨':'일시정지';
      return '<article class="routine"><div><strong>'+names[job.kind]+'</strong><small>'+state+'</small></div>'+
        '<p>'+duration(job.minutes)+(enabled?' · 다음 '+date(job.nextAt):'')+'</p>'+
        '<p>'+date(job.lastAt)+' '+safe(job.lastResult||'')+'</p><footer>'+
        (owner&&!running?btn(id,'run','지금 실행')+btn(id,'edit','주기 변경'):'')+
        (enabled?btn(id,'pause','일시정지'):owner&&!running?btn(id,'resume','다시 시작'):'')+
        btn(id,'remove','삭제')+'</footer></article>';
    }).join('');
    const editor=owner?'<form id="schedule" class="stack"><label>작업<select name="kind">'+
      Object.entries(names).map(([v,label])=>'<option value="'+v+'">'+label+'</option>').join('')+
      '</select></label><p id="purpose"></p><label>실행 간격<select name="minutes">'+periods.map(m=>'<option value="'+m+'" '+(m===60?'selected':'')+'>'+duration(m)+'</option>').join('')+
      '</select></label><button class="primary" type="submit">반복 일정 저장</button></form>':'<p>작업을 등록하거나 다시 시작하려면 노트북에서 열어 주세요.</p>';
    modal('반복 작업','<section id="routines" class="stack"><p>노트북이 깨어 있고 앱 서버가 실행 중일 때 동작합니다. 세 번 연속 실패하면 멈춥니다.</p>'+
      (reply?'<div role="status">'+safe(reply)+'</div>':'')+
      (cards||'<strong>등록된 반복 작업이 없어요.</strong>')+
      btn('','status','새로고침')+editor+'</section>');
    const root=document.querySelector('#routines');
    const form=root.querySelector('form');
    if(form){
      const select=form.elements.kind;
      select.onchange=()=>{
        const job=items.find(item=>item.kind===select.value);
        form.elements.minutes.value=String(job?.minutes||60);
        root.querySelector('#purpose').textContent=detail[select.value];
        form.querySelector('button').textContent=job?'간격 변경 및 시작':'반복 일정 저장';
      };
      select.onchange();
      form.onsubmit=e=>{e.preventDefault();void send({op:'save',kind:select.value,minutes:+form.elements.minutes.value})};
    }
    root.onclick=e=>{
      const el=e.target.closest('button[data-routine]');
      if(!el)return;
      const {routine:op,id}=el.dataset;
      if(op==='edit'){
        form.elements.kind.value=id;form.elements.kind.onchange();
        return form.elements.minutes.focus();
      }
      if(op==='remove'&&!confirm(names[id]+' 반복 일정만 삭제할까요?'))return;
      void send(id?{op,id}:{op});
    };
    async function send(data){
      for(const el of root.querySelectorAll('button'))el.disabled=true;
      const key=++serial;
      try{
        const snapshot=await api('routines',data);
        if(key===serial&&root.isConnected&&root.closest('dialog')?.open)render(snapshot);
      }catch(e){if(root.isConnected)notify(e.message)}
      finally{for(const el of root.querySelectorAll('button'))el.disabled=false}
    }
  }
  return async()=>{
    const key=++serial;
    modal('반복 작업','<p id="routinesWait">'+svg('RefreshCw')+' 노트북에서 확인하고 있어요.</p>');
    const snapshot=await api('routines',{op:'status'});
    if(key===serial&&document.querySelector('dialog[open] #routinesWait'))render(snapshot);
  };
}
