const reminders=[[null,'알림 없음'],[0,'시작할 때'],[5,'5분 전'],[10,'10분 전'],[15,'15분 전'],
  [30,'30분 전'],[60,'1시간 전'],[120,'2시간 전'],[1440,'하루 전']];
const when=e=>e.date+' · '+e.time;
const visible=el=>el.isConnected && el.closest('dialog')?.open;

export function createCalendarPanel({api,modal,safe,notify,svg,getState}){
  let refresh;
  function show(title,render){
    clearTimeout(refresh);
    const jobs=[];
    const action=(label,icon,fn,cls='soft')=>'<button type="button" class="'+cls+'" data-cal="'+
      (jobs.push(fn)-1)+'">'+(icon?svg(icon):'')+safe(label)+'</button>';
    const form=(fields,label,fn)=>'<form class="stack" data-cal="'+(jobs.push(fn)-1)+'">'+fields+
      '<button type="submit" class="primary">'+safe(label)+'</button></form>';
    modal(title,'<div class="stack" data-calendar>'+render(action,form)+'</div>');
    const pane=document.querySelector('#sheetBody [data-calendar]');
    let busy=false;
    for(const element of pane.querySelectorAll('[data-cal]')){
      const submit=element.tagName==='FORM';
      element.addEventListener(submit?'submit':'click',async event=>{
        event.preventDefault();
        if(busy||!visible(pane))return;
        busy=true;
        pane.setAttribute('aria-busy','true');
        const buttons=pane.querySelectorAll('button');
        buttons.forEach(b=>b.disabled=true);
        try{
          await jobs[element.dataset.cal](submit?Object.fromEntries(new FormData(element)):undefined);
        }catch(error){
          if(visible(pane))notify(error.message);
        }finally{
          buttons.forEach(b=>b.disabled=false);
          busy=false;
          pane.removeAttribute('aria-busy');
        }
      });
    }
    return pane;
  }
  async function calendar(task={}){
    const loading=show('일정',()=>'<p role="status">일정을 가져오고 있어요…</p>');
    let state;
    try{state=await api('calendar',{op:'status'})}
    catch(error){
      if(visible(loading))show('일정',a=>'<p>'+safe(error.message)+'</p>'+a('다시 확인','RefreshCw',()=>calendar(task)));
      return;
    }
    if(!visible(loading))return;
    let view=task.view==='date'?'date':'upcoming';
    let date=task.date||state.today;
    let page=0;
    const perPage=20;
    const record=e=>'<div class="record"><time>'+safe(when(e))+'</time><strong>'+
      safe((e.done?'완료 · ':'')+e.title)+'</strong>'+safe(e.note)+'</div>';
    const zone=()=>'<p>'+(getState?.()?.paired===false?'이 브라우저에만 저장 · ':'노트북 시간 기준 · ')+safe(state.zone)+'</p>';
    const listTask=()=>({view,date});
    async function request(data,display){
      const current=document.querySelector('#sheetBody [data-calendar]');
      const next=await api('calendar',data);
      if(visible(current))display(next);
    }
    const download=e=>request({op:'ics',...(e&&{id:e.id})},({ics})=>{
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([ics],{type:'text/calendar;charset=utf-8'}));
      link.download='captain-agent-'+(e?.date||'calendar')+'.ics';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    });
    const change=(data,selected)=>request(data,next=>{
      state=next;
      if(selected){date=selected;view='date';page=0}
      list(state.reply);
    });
    function edit(e){
      const chosen=e.remind===undefined?10:e.remind;
      const options=reminders.map(([n,label])=>'<option value="'+(n??'')+'"'+
        (n===chosen?' selected':'')+'>'+label+'</option>').join('');
      show(e.id?'일정 수정':'새 일정',(a,form)=>zone()+
        form('<label>제목<input required maxlength="100" name="title" placeholder="예 · 팀 회의" value="'+safe(e.title||'')+'"></label>'+
          '<label>날짜<input required type="date" name="date" value="'+safe(e.date??state.today)+'"></label>'+
          '<label>시작 시간<input required type="time" name="time" value="'+safe(e.time||'')+'"></label>'+
          '<label>알림<select name="remind">'+options+'</select></label>'+
          '<label>메모<textarea maxlength="1200" name="note" rows="3">'+safe(e.note||'')+'</textarea></label>',
        e.id?'변경 사항 저장':'일정 저장',data=>change({op:'save',...data,remind:data.remind===''?null:Number(data.remind),
          ...(e.id&&{id:e.id,version:e.version})},data.date))+
        '<p>앱을 열어 두면 알림을 확인할 수 있어요. 외부 캘린더로 전송하지 않아요.</p>'+
        a('저장하지 않고 목록으로','ChevronLeft',()=>calendar(listTask())));
    }
    function detail(e){
      const target={id:e.id,version:e.version};
      const remove=()=>show('일정을 삭제할까요?',a=>record(e)+
        a('모든 기기에서 삭제','Trash2',()=>change({op:'remove',...target}),'primary')+
        a('취소','ChevronLeft',()=>detail(e)));
      show('일정 상세',a=>record(e)+
        '<p>'+safe(reminders.find(([n])=>n===e.remind)?.[1]||'알림 없음')+
        (e.dismissed?' · 알림 확인함':'')+' · '+safe(state.zone)+'</p>'+
        a(e.done?'완료 취소':'완료로 표시','CircleCheck',()=>change({op:'done',...target,done:!e.done}),'primary')+
        '<div class="mediaRow">'+a('수정','Pencil',()=>edit(e))+a('삭제','Trash2',remove)+'</div>'+
        a('ICS 파일 받기','Download',()=>download(e))+a('목록 새로고침','RefreshCw',()=>calendar(listTask())));
    }
    function list(message=''){
      const filtered=state.items.filter(e=>view==='date'?e.date===date:view==='done'?e.done:
        view==='all'||(!e.done&&e.at>=state.now));
      page=Math.min(page,Math.max(0,Math.ceil(filtered.length/perPage)-1));
      const portion=filtered.slice(page*perPage,(page+1)*perPage);
      const choose=(next,selected=state.today)=>{view=next;date=selected;page=0;list()};
      const title=view==='date'?(date===state.today?'오늘':date===state.tomorrow?'내일':date):
        view==='done'?'완료한 일정':view==='all'?'전체 일정':'다가오는 일정';
      const pane=show('내 일정',a=>{
        const tab=(label,key,day)=>a(label,'',()=>choose(key,day),
          view===key&&(!day||date===day)?'primary':'soft');
        const upcoming=portion.map(e=>a((e.done?'완료 · ':'')+
          (view==='date'?e.time:when(e))+'  '+e.title,e.done?'CircleCheck':'Clock3',()=>detail(e))).join('');
        return (message?'<p role="status">'+safe(message)+'</p>':'')+
          '<div class="mediaRow">'+tab('오늘','date',state.today)+tab('다가오는 일정','upcoming')+
          tab('전체','all')+tab('완료','done')+'</div>'+
          '<label>날짜로 보기<input type="date" data-day value="'+safe(view==='date'?date:'')+'"></label>'+
          a('일정 추가','Plus',()=>edit({date:view==='date'?date:state.today}),'primary')+
          '<strong>'+safe(title)+' · '+filtered.length+'건</strong>'+
          (upcoming||'<p>표시할 일정이 없어요.</p>')+
          (page?a('이전 20건','ChevronLeft',()=>{page--;list()}):'')+
          ((page+1)*perPage<filtered.length?a('다음 20건','ChevronRight',()=>{page++;list()}):'')+
          zone()+a('목록 새로고침','RefreshCw',()=>calendar(listTask()))+
          (state.items.length?a('전체 일정 ICS 받기','Download',()=>download()):'');
      });
      pane.querySelector('[data-day]').addEventListener('change',event=>{
        if(event.target.value)choose('date',event.target.value);
      });
      const poll=async()=>{
        if(!visible(pane))return;
        if(!document.hidden && !pane.hasAttribute('aria-busy') && !pane.querySelector('[data-day]:focus')){
          try{
            const next=await api('calendar',{op:'status'});
            if(!visible(pane))return;
            if(!pane.hasAttribute('aria-busy') && !pane.querySelector('[data-day]:focus')){
              const changed=state.today!==next.today || JSON.stringify(state.items)!==JSON.stringify(next.items) ||
                (view==='upcoming'&&filtered.some(e=>e.at<next.now));
              state=next;
              if(changed){
                const dialog=pane.closest('dialog');
                const top=dialog.scrollTop;
                list();
                dialog.scrollTop=top;
                return;
              }
            }
          }catch(error){if(visible(pane))notify(error.message);return}
        }
        refresh=setTimeout(poll,30000);
      };
      refresh=setTimeout(poll,30000);
    }
    const existing=state.items.find(e=>e.id===task.id);
    if(existing)detail(existing);
    else if(task.view==='edit')edit({...task,id:undefined});
    else {
      if(['all','done'].includes(task.view))view=task.view;
      list();
    }
  }
  return calendar;
}
