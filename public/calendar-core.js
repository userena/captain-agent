import {stripWakeWord} from './wake-word.mjs';

const offsets=[null,0,5,10,15,30,60,120,1440];
const pad=n=>String(n).padStart(2,'0');
const day=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
const shifted=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n,12);
const stamp=ms=>new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g,'');
const validId=id=>typeof id==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const validVersion=n=>Number.isSafeInteger(n)&&n>0;

// Use the calendar owner's time zone for both speech drafts and saved wall times.
function localTime(date,time){
  if(typeof date!=='string'||!/^(?:19|20|21)\d\d-\d\d-\d\d$/.test(date)||
      typeof time!=='string'||!/^\d\d:\d\d$/.test(time))throw new Error('날짜와 시간을 입력해 주세요.');
  const d=new Date(date+'T'+time+':00');
  if(!Number.isFinite(d.getTime()) || day(d)!==date || pad(d.getHours())+':'+pad(d.getMinutes())!==time)
    throw new Error('달력에 있는 날짜와 시간을 확인해 주세요.');
  return d.getTime();
}

export function calendarIntent(text,now=Date.now()){
  if(typeof text!=='string'||text.length>1400)return null;
  let value=stripWakeWord(text.normalize('NFKC'))
    .replace(/[.!?。]+$/,'').replace(/\s+/g,' ');
  const noun=/(?:일정|스케줄|캘린더|달력|\b(?:calendar|schedule|agenda|event)\b)/i;
  if(!noun.test(value))return null;
  const add=/(?:추가|등록|만들어|잡아|넣어|새\s*일정|\b(?:add|create|new|book)\b|^(?:please )?schedule (?!today\b|tomorrow\b|for\b|next\b)\S+)/i.test(value);
  const today=new Date(now);
  let date;
  const consume=(match)=>{value=(value.slice(0,match.index)+' '+value.slice(match.index+match[0].length)).trim()};
  const numeric=/(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})(?:일)?(?:에)?/.exec(value);
  const month=/(\d{1,2})월\s*(\d{1,2})일(?:에)?/.exec(value);
  const relative=/(?:오늘|내일|모레)(?:은|에)?|\b(?:day after tomorrow|today|tomorrow)\b/i.exec(value);
  const week=/(이번\s*주|다음\s*주)?\s*([일월화수목금토])요일(?:에)?|\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(value);
  if(numeric){
    date=numeric[1]+'-'+pad(numeric[2])+'-'+pad(numeric[3]);
    consume(numeric);
  }else if(month){
    const candidate=today.getFullYear()+'-'+pad(month[1])+'-'+pad(month[2]);
    date=candidate<day(today)?(today.getFullYear()+1)+candidate.slice(4):candidate;
    consume(month);
  }else if(relative){
    date=day(shifted(today,/모레|day after/i.test(relative[0])?2:/내일|tomorrow/i.test(relative[0])?1:0));
    consume(relative);
  }else if(week){
    const weekday=week[2]?'일월화수목금토'.indexOf(week[2]):
      ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'].indexOf(week[4].toLowerCase());
    const diff=(weekday+6)%7-(today.getDay()+6)%7;
    date=day(shifted(today,week[1]||week[3]?diff+(/다음|next/i.test(week[0])?7:0):(diff+7)%7));
    consume(week);
  }
  if(!add){
    if(!/보여|열어|확인|알려|있어|뭐|조회|관리|다가오는|목록|예정|오늘|내일|모레|요일|\b(?:show|open|view|check|what|today|tomorrow|upcoming|list|my)\b/i.test(text) &&
      !/^(?:일정|캘린더|달력|스케줄|calendar|schedule|agenda)$/i.test(value))return null;
    return {panel:'calendar',task:date?{view:'date',date}:{view:'upcoming'}};
  }
  let remind=10;
  const alarm=/(\d+)\s*분\s*전(?:에)?\s*(?:알림|알려\s*줘)|(?:remind me )?(\d+)\s*(?:min|minutes?)\s+before/i.exec(value);
  if(alarm && offsets.includes(Number(alarm[1]??alarm[2]))){
    remind=Number(alarm[1]??alarm[2]);
    consume(alarm);
  }
  const hours=['','한','두','세','네','다섯','여섯','일곱','여덟','아홉','열','열한','열두'];
  value=value.replace(/열\s*(한|두)\s*시/g,'열$1시')
    .replace(/(열한|열두|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*시/g,(_,word)=>hours.indexOf(word)+'시');
  const clock=/(오전|오후|아침|저녁|밤)?\s*(\d{1,2})\s*(?:시\s*(?:(\d{1,2})분|반)?|:(\d{2})\s*([ap])\.?m\.?|:(\d{2})|\s*([ap])\.?m\.?\b)(?:에)?/i.exec(value);
  const special=/정오|자정|\b(?:noon|midnight)\b/i.exec(value);
  let time='';
  if(clock){
    const period=clock[1]||clock[5]||clock[7];
    const hour=Number(clock[2]);
    const min=Number(clock[3]??clock[4]??clock[6]??(clock[0].includes('반')?30:0));
    if(min<60 && (period?hour>0&&hour<=12:hour<24)){
      const h=period?hour%12+(/오후|저녁|밤|p/i.test(period)?12:0):hour;
      time=pad(h)+':'+pad(min);
      consume(clock);
    }
  }else if(special){
    time=/정오|noon/i.test(special[0])?'12:00':'00:00';
    consume(special);
  }
  const title=value.replace(/(?:일정|스케줄|캘린더|달력)(?:으로|에|을|를|에다)?/g,' ')
    .replace(/(?:추가|등록|만들어|잡아|넣어)(?:해)?\s*(?:줘|주세요|해줘|해 주세요)?\s*$/,' ')
    .replace(/^(?:please\s+)?(?:add|create|schedule|book|new)\b\s*(?:a |an )?/i,'')
    .replace(/\b(?:to|on|in)\s+(?:my\s+)?(?:calendar|agenda|schedule)\b/gi,' ')
    .replace(/^(?:an?\s+)?(?:event|meeting event)\b\s*(?:called|named|for)?/i,'')
    .replace(/\s+/g,' ').trim().replace(/^(?:(?:at|on|for|called|named)\s+|새\s+)+|(?:\s+(?:at|on|for|please))+$/gi,'')
    .replace(/^(?:at|on|for|새)$/i,'').trim();
  return {panel:'calendar',task:{view:'edit',date:date??day(today),time,title,remind}};
}

const escapeText=text=>text.replace(/\\/g,'\\\\').replace(/\n/g,'\\n').replace(/[;,]/g,'\\$&');
function fold(line){
  let output='',bytes=0;
  for(const char of line){
    const width=Buffer.byteLength(char);
    if(bytes+width>75){output+='\r\n ';bytes=1}
    output+=char;
    bytes+=width;
  }
  return output;
}
function ics(items){
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Captain Agent//Local Calendar//KO','CALSCALE:GREGORIAN'];
  for(const e of items){
    lines.push('BEGIN:VEVENT','UID:'+e.id+'@captain-agent.local','DTSTAMP:'+stamp(e.updated),
      'DTSTART:'+stamp(e.at),'SUMMARY:'+escapeText((e.done?'[완료] ':'')+e.title));
    if(e.note)lines.push('DESCRIPTION:'+escapeText(e.note));
    if(!e.done && e.remind!==null)lines.push('BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:일정 알림',
      'TRIGGER:'+(e.remind?'-PT'+e.remind+'M':'PT0M'),'END:VALARM');
    lines.push('END:VEVENT');
  }
  return [...lines,'END:VCALENDAR'].map(fold).join('\r\n')+'\r\n';
}

function details({title,note='',date,time,remind=10}){
  const clean=s=>typeof s==='string' && s.isWellFormed() && !/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
  if(!clean(title)||title.includes('\n')||!title.trim()||title.length>100)throw new Error('제목은 1~100자로 입력해 주세요.');
  if(typeof note==='string')note=note.replace(/\r\n?/g,'\n');
  if(!clean(note)||note.length>1200)throw new Error('메모는 1,200자까지 입력할 수 있어요.');
  if(!offsets.includes(remind))throw new Error('알림 시간을 확인해 주세요.');
  const at=localTime(date,time);
  return {title:title.trim(),note:note.trim(),date,time,at,remind,remindAt:remind===null?null:at-remind*60000};
}

function restore(data){
  if(!Array.isArray(data?.items)||data.items.length>500)throw new Error();
  const seen=new Set();
  return data.items.map(row=>{
    const {id,version,done,dismissed,updated}=row;
    if(!validId(id)||seen.has(id)||!validVersion(version)||typeof done!=='boolean'||
      typeof dismissed!=='boolean'||!Number.isSafeInteger(updated)||!Number.isFinite(new Date(updated).getTime()))throw new Error();
    seen.add(id);
    return {id,version,done,dismissed,updated,...details(row)};
  });
}

export function createCalendarCore({file,readJSON,writeJSON,randomUUID,now=Date.now}){
  let items;
  try{items=restore(readJSON(file,{items:[]}))}catch{items=null}
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  function snapshot(reply=''){
    const ms=now();
    const today=new Date(ms);
    return {items:items.map(item=>({...item})),today:day(today),tomorrow:day(shifted(today,1)),zone,now:ms,reply};
  }
  // Due state is derived from the clock. A restart never needs to replay timers or write a separate inbox.
  function tick(){
    const ms=now();
    const due=(items??[]).filter(e=>!e.done && !e.dismissed && e.remindAt!==null &&
      e.remindAt<=ms && ms<e.at+3600000).map(({id,title,at,remindAt})=>({id,title,at,remindAt}));
    return {due,now:ms};
  }
  function commit(next,reply){
    next.sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
    try{writeJSON(file,{items:next})}
    catch{throw new Error('일정을 저장하지 못했어요. PC의 저장 공간을 확인해 주세요.')}
    items=next;
    return snapshot(reply);
  }
  function request(data={}){
    if(!items)throw new Error('기존 일정 파일을 읽을 수 없어 변경하지 않았어요. PC에서 확인해 주세요.');
    const {op,id,version}=data??{};
    if(op==='status'||op==='list')return snapshot();
    if(op==='due')return tick();
    if(!['save','done','dismiss','remove','ics'].includes(op))throw new Error('일정 작업을 확인해 주세요.');
    const saved=items.find(item=>item.id===id);
    if(id!==undefined && !saved)throw new Error('이미 삭제된 일정이에요. 목록을 새로고침해 주세요.');
    if(op==='ics')return {ics:ics(saved?[saved]:items)};
    if(!saved && op!=='save')throw new Error('일정을 선택해 주세요.');
    if(saved && (op!=='dismiss'||version!==undefined) && version!==saved.version)
      throw new Error('다른 기기에서 바꾼 일정이에요. 목록을 새로고침한 뒤 확인해 주세요.');
    const others=items.filter(e=>e!==saved);
    if(op==='remove')return commit(others,'일정을 삭제했어요.');
    if(op==='dismiss'){
      if(!saved.dismissed && tick().due.some(entry=>entry.id===id))commit([...others,{...saved,dismissed:true}],'');
      return tick();
    }
    const identity={id:id??randomUUID(),version:(saved?.version??0)+1,updated:now()};
    if(op==='done'){
      if(typeof data.done!=='boolean')throw new Error('완료 상태를 확인해 주세요.');
      return commit([...others,{...saved,...identity,done:data.done}],data.done?'완료로 표시했어요.':'다시 할 일로 표시했어요.');
    }
    if(others.length>=500)throw new Error('저장 가능한 일정은 500개예요. 지난 일정을 정리해 주세요.');
    const next=details(data);
    if(others.some(item=>item.at===next.at && item.title===next.title))throw new Error('같은 시간에 같은 제목의 일정이 이미 있어요.');
    const dismissed=!!saved?.dismissed && saved.at===next.at && saved.remind===next.remind;
    return commit([...others,{...identity,...next,done:saved?.done??false,dismissed}],saved?'일정을 수정했어요.':'일정을 저장했어요.');
  }
  return {request,tick};
}

// Keep home visitors' events in their own browser, including when offline.
export function deviceCalendar(data,storage=localStorage){
  const randomUUID=()=>{
    if(crypto.randomUUID)return crypto.randomUUID();
    const b=crypto.getRandomValues(new Uint8Array(16));
    b[6]=b[6]&15|64;b[8]=b[8]&63|128;
    return Array.from(b,(n,i)=>([4,6,8,10].includes(i)?'-':'')+n.toString(16).padStart(2,'0')).join('');
  };
  return createCalendarCore({file:'captain.deviceAgenda',randomUUID,
    readJSON:(key,fallback)=>JSON.parse(storage.getItem(key))??fallback,
    writeJSON:(key,value)=>storage.setItem(key,JSON.stringify(value))
  }).request(data);
}
