import {stripWakeWord} from './wake-word.mjs';

const digits='공일이삼사오육칠팔구';
const english='zero one two three four five six seven eight nine'.split(' ');
const clean=value=>value.normalize('NFKC').trim().replace(/\s+/g,' ');

// Never extract a plausible substring from a malformed phone number, a URI,
// an extension, or instructions for a second action.
function phoneNumber(raw){
  const value=clean(raw).toLowerCase()
    .replace(/[공영일이삼사오육칠팔구]/g,d=>d==='영'?'0':digits.indexOf(d))
    .replace(/\b(?:zero|one|two|three|four|five|six|seven|eight|nine)\b/g,d=>english.indexOf(d));
  if(value.length>32||!/^(?:\+\d{1,3}[ -]?)?(?:\(\d{2,4}\)[ -]?)?\d+(?:[ -]\d+)*$/.test(value))return '';
  const number=value.replace(/[ ()-]/g,'');
  if(number.startsWith('+')&&!number.startsWith('+82'))return /^\+[1-9]\d{7,14}$/.test(number)?number:'';
  const local=number.startsWith('+82')?'0'+number.slice(3):number;
  return /^(?:0[17]0\d{8}|0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4])\d{7,8}|050[1-8]\d{7,8}|080\d{7}|1[568]\d{6})$/.test(local)?number:'';
}

function placeName(value){
  const place=clean(value);
  if(!place||place.length>80||!place.isWellFormed()||
      /[@<>#&=:\\/;?·\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:\d[\s()-]*){7}|비밀|인증\s*(?:코드|번호)|카드\s*번호|계좌|password|token|api[ _-]?key|https?\.|www\./i.test(place)||
      /^(?:엄마|아빠|부모님|친구|언니|오빠|누나|동생|형|선생님|남편|아내|연락처|mom|dad|my friend|my wife|my husband)(?:\s|$)/i.test(place))return '';
  return place;
}

function booking(value){
  let place=value.replace(/(?:에게|으로|에|로)?\s*전화(?:해서|로|해|를\s*걸어)?/g,' ');
  const take=pattern=>{const m=place.match(pattern);if(m)place=place.replace(m[0],' ');return m};
  const day=take(/\b(\d{4}-\d\d-\d\d)\b|오늘|내일|모레|\b(?:today|tomorrow)\b/i);
  const clock=take(/(오전|아침|오후|저녁|밤)?\s*(\d{1,2})\s*(?:시\s*(?:([0-5]?\d)분|(반))?|:([0-5]\d)\s*([ap]m)?|([ap]m)\b)(?:에)?/i);
  const count=take(/(\d{1,2})\s*(?:명|인)(?:으로)?|\bfor\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine)\b(?:\s+(?:people|guests))?/i);
  const draft={kind:'booking',number:''};
  if(day){
    const d=new Date();
    d.setDate(d.getDate()+(/모레/.test(day[0])?2:/내일|tomorrow/i.test(day[0])?1:0));
    draft.date=day[1]||[d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
  }
  if(clock){
    const period=clock[1]||clock[6]||clock[7],hour=Number(clock[2]);
    const minute=Number(clock[3]||clock[5]||(clock[4]?30:0));
    if(period?hour>0&&hour<=12:hour<24){
      const h=period?hour%12+(/오후|저녁|밤|p/i.test(period)?12:0):hour;
      draft.time=String(h).padStart(2,'0')+':'+String(minute).padStart(2,'0');
    }
  }
  if(count)draft.people=Number(count[1]||count[2])||english.indexOf(count[2]?.toLowerCase());
  const venue=clean(place).replace(/^(?:a table|a reservation|a booking)\b\s*/i,'').trim()
    .replace(/^(?:(?:at|for|in)\s+)+|\s+(?:at|for|on|please)$/gi,'').trim();
  draft.number=phoneNumber(venue);
  draft.place=draft.number?'':placeName(venue);
  return draft;
}

export function parseConcierge(text){
  if(typeof text!=='string'||text.length>1400)return null;
  const phrase=stripWakeWord(clean(text)).replace(/[.!?。]+$/,'').trim()
    .replace(/^(?:(?:컴퓨터\s*유즈(?:로)?|computer use|please)\s+)+/i,'');
  if(!phrase||/^(?:유튜브|youtube|다음\s*곡)|(?:하지\s*마|걸지\s*마|걸지\s*않|하지\s*않|don't|do not|취소|cancel)/i.test(phrase))return null;
  if(/^(?:전화(?:\s*및\s*예약)?|통화|phone|dial|call|전화\s*맡기기)$/i.test(phrase))return {kind:'phone',number:'',place:''};
  if(/(?:일정|스케줄|캘린더|달력|컴퓨터\s*종료|종료\s*예약|\b(?:calendar|shutdown|schedule)\b)/i.test(phrase))return null;
  const combined=/^call\s+(.+?)\s+(?:and|to)\s+(?:book|reserve)\s+(.+)$/i.exec(phrase);
  if(combined)return booking(combined[2]+' at '+combined[1]);
  const request=/^(.*?)\s*예약(?:을)?\s*(?:좀\s*)?(?:해|하기|하고 싶어|잡아|준비해|찾아|조회|검색|알아봐|문의해|가능한지\s*물어봐)?\s*(?:줘|주세요|줄래)?$/.exec(phrase)||
    /^(?:book|reserve|make a reservation|find a table|예약)\s+(.+)$/i.exec(phrase);
  if(request)return booking(request[1]);
  const ask=/^(.+?)(?:한테|에게|으로|에|로)?\s*전화(?:해서|를?\s*걸어서)\s*(.+)$/.exec(phrase)||
    /^call\s+(.+?)\s+(?:and|to)\s+ask\s+(.+)$/i.exec(phrase);
  const phone=/^(?:call|dial|phone)\s+(.+?)(?:\s+please)?$/i.exec(phrase)||
    /^(.*?)(?:한테|에게|으로|에|로)?\s*전화(?:를)?\s*(?:좀\s*)?(?:걸어|해|걸기|하기|연결해)?\s*(?:줘|주세요|줄래)?$/.exec(phrase)||
    /^전화(?:\s*걸어\s*줘)?\s+(.+)$/.exec(phrase);
  if(phone||ask){
    const target=(ask||phone)[1].trim(),number=phoneNumber(target);
    const place=number||/\d|[*#+;,]|[공영일이삼사오육칠팔구]{3}/.test(target)?'':placeName(target);
    return {kind:'phone',number,place,invalid:!!target&&!number&&!place,...(ask&&{ask:placeName(ask[2])})};
  }
  if(/^(?:booking|reservation|reservations)$/i.test(phrase))return booking('');
  return null;
}

const purposes={
  hours:'영업시간 문의',ask:'업체에 문의',availability:'예약 가능 여부만 확인',book:'이 조건으로 예약 한 건 요청',
};

// Nothing is sent when the sheet opens. A call requires a local review and
// a second, explicit touch. Only the approved business details reach the relay.
export function createConcierge({modal,safe,notify,submit,calendar,root=document}){
  const $=id=>root.querySelector('#'+id);
  function bind(id,action){
    const node=$(id);
    node.onclick=async event=>{
      if(!event.isTrusted||!node.isConnected||node.disabled)return;
      node.disabled=true;
      try{await action()}
      catch{notify('요청을 처리하지 못했어요. 노트북에서 진행 상태를 확인해 주세요.')}
      finally{if(node.isConnected)node.disabled=false}
    };
  }
  function review(d){
    const when=d.date?d.date+' '+d.time:'';
    const recipient=d.place||'공개 대표번호로 확인';
    const text=['업체 '+recipient,d.number&&'공개 대표번호 '+d.number,'목적 '+purposes[d.purpose],
      d.ask&&'질문 '+d.ask,when&&'현지 시각 '+when,d.people&&'인원 '+d.people+'명'].filter(Boolean).join(' · ');
    if(text.length>280||/[\p{C}\p{Zl}\p{Zp}]/u.test(text))return notify('업체명과 질문의 길이, 특수문자를 확인해 주세요.');
    modal('전화 요청 확인',`<section class="voiceCard">
      <small>CALL-E · 업체 통화 1회</small>
      <strong class="record">${safe(recipient)}</strong>
      <span>${safe(d.number||'공식 채널에서 지점과 공개 전화번호 확인 필요')}</span>
      <b>${safe(purposes[d.purpose])}</b>
      ${d.ask?'<span class="record">'+safe(d.ask)+'</span>':''}
      ${when?'<span>'+safe(when)+' · 현지 시각'+(d.people?' · '+safe(d.people)+'명':'')+'</span>':''}
      <p>국내 발신 지원 여부와 이용료를 먼저 확인해요. 통화 요금이 발생하거나 지원 여부가 불분명하면 발신 전에 멈춰요. 위 업체명과 번호, 요청 내용은 노트북과 CALL-E에 전달될 수 있어요.</p>
      <p>업체가 공개한 연락처가 맞는지 확인해 주세요. ${d.purpose==='book'?'입력한 조건으로만 예약을 요청해요.':'문의만 진행해요.'} 결제나 개인정보 제공이 필요하면 멈춥니다.</p>
    </section>
    <button type="button" class="primary" id="delegateCall">비서에게 전화 맡기기</button>
    <button type="button" class="soft" id="callEdit">내용 수정하기</button>
    <small>지금은 검토 단계예요. 실제 통화와 예약 결과는 노트북의 답장을 확인하세요.</small>`);
    let sent=false;
    bind('callEdit',()=>show(d));
    bind('delegateCall',()=>{
      if(sent)return;
      sent=true;
      return submit({route:'handoff',target:'call',text});
    });
  }
  function show(intent){
    const choice=intent.purpose||(intent.kind==='booking'?'availability':'ask');
    const options=Object.entries(purposes).map(([key,name])=>
      `<option value="${key}" ${choice===key?'selected':''}>${name}</option>`).join('');
    modal('전화 · 예약 비서',`<section class="voiceCard">
      <small>CALL-E · 업체 전화 대행</small>
      <strong>어디에 전화할까요?</strong>
      <label>업체명과 지점<input id="venueName" maxlength="80" autocomplete="off" placeholder="예시 · 식당 이름과 성수점" value="${safe(intent.place)}"></label>
      <label>업체 공개 전화번호<input id="callNumber" type="tel" inputmode="tel" autocomplete="off" maxlength="48" placeholder="알고 있다면 지역번호와 함께" value="${safe(intent.number)}"></label>
      <small>${intent.invalid?'상대방을 확인하지 못했어요. ':''}개인 연락처는 사용할 수 없어요. 대표번호를 모르면 정확한 상호와 지점을 적어 주세요.</small>
      <a id="venueSearch" class="btn soft" target="_blank" rel="noopener noreferrer" hidden>지도에서 업체명으로 찾아보기</a>
    </section>
    <section class="voiceCard">
      <label>통화 목적<select id="callPurpose">${options}</select></label>
      <label id="callQuestion">문의 내용<input id="callAsk" autocomplete="off" maxlength="80" placeholder="예시 · 주차가 가능한지 물어봐 줘" value="${safe(intent.ask||'')}"></label>
      <div class="stack" id="visitFields">
        <label>희망 날짜<input type="date" id="visitDate" value="${safe(intent.date||'')}"></label>
        <label>현지 시간<input type="time" id="visitTime" value="${safe(intent.time||'')}"></label>
        <label>인원<input type="number" id="visitPeople" min="1" max="99" inputmode="numeric" placeholder="예약 요청 시 필수" value="${safe(intent.people||'')}"></label>
      </div>
      <small>개인 이름, 연락처, 인증번호, 결제 정보는 적지 마세요.</small>
    </section>
    <button type="button" class="primary" id="bookingReview">전화 요청 검토</button>
    <button type="button" class="soft" id="bookingCalendar">이미 확정된 예약을 일정에 추가</button>`);
    const purpose=$('callPurpose'),venue=$('venueName'),search=$('venueSearch');
    const bookingMode=()=>['availability','book'].includes(purpose.value);
    const place=()=>placeName(venue.value);
    const link=()=>place()?'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(place()):'';
    venue.oninput=()=>{
      search.hidden=!place();
      if(place())search.setAttribute('href',link());else search.removeAttribute('href');
    };
    search.onclick=event=>{
      if(!event.isTrusted||!search.isConnected||!link()||search.getAttribute('href')!==link())event.preventDefault();
    };
    venue.oninput();
    purpose.onchange=()=>{
      $('callQuestion').hidden=purpose.value!=='ask';
      $('visitFields').hidden=$('bookingCalendar').hidden=!bookingMode();
    };
    purpose.onchange();
    function visit(){
      const date=$('visitDate').value,time=$('visitTime').value,people=$('visitPeople').value;
      const day=new Date(date+'T00:00:00Z');
      if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==date||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)||people&&!/^[1-9]\d?$/.test(people)){
        notify('날짜와 시간을 확인해 주세요. 인원은 1~99명까지 입력할 수 있어요.');
        return;
      }
      return {date,time,people};
    }
    bind('bookingCalendar',()=>{
      if(!bookingMode())return;
      if(!place())return notify('일정에 표시할 업체명을 입력해 주세요.');
      const d=visit();
      if(d)return calendar({view:'edit',title:place()+' 예약',date:d.date,time:d.time,note:d.people?d.people+'명':'',remind:10});
    });
    bind('bookingReview',()=>{
      const raw=$('callNumber').value.trim(),number=phoneNumber(raw);
      if(raw&&!number)return notify('공개 전화번호를 다시 확인하세요. 내선번호나 특수문자는 사용할 수 없어요.');
      if(venue.value.trim()&&!place())return notify('개인정보를 제외하고 업체명과 지점만 입력하세요.');
      if(!number&&(!place()||place().length<3||!/[\p{L}]/u.test(place())))return notify('지점을 찾을 수 있는 업체명이나 확인한 공개 대표번호를 입력하세요.');
      if(!Object.hasOwn(purposes,purpose.value))return;
      const d={place:place(),number,purpose:purpose.value};
      if(d.purpose==='ask'){
        d.ask=placeName($('callAsk').value);
        if(!d.ask)return notify('개인정보를 제외하고 업체에 물어볼 내용을 입력하세요.');
      }
      if(bookingMode()){
        const info=visit();
        if(!info)return;
        if(d.purpose==='book'&&!info.people)return notify('예약할 인원을 입력하세요.');
        Object.assign(d,info);
      }
      review(d);
    });
  }
  return text=>{
    const intent=parseConcierge(text);
    if(!intent)return false;
    show(intent);
    return true;
  };
}
