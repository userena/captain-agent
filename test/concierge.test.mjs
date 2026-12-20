import assert from 'node:assert/strict';
import test from 'node:test';
import {createConcierge,parseConcierge} from '../public/concierge.js';

test('Korean and English business calls parse whole numbers and preserve the actual question',()=>{
  for(const text of ['팡팡이, 02-2234-5678로 전화해 줘!','공이 이이삼사 오육칠팔에 전화 걸어줘','Call 02 2234 5678 please'])
    assert.equal(parseConcierge(text).number,'0222345678',text);
  assert.equal(parseConcierge('call +82 2 2234-5678').number,'0222345678');
  assert.equal(parseConcierge('Hey PangPang, call The Ivy and ask about parking').ask,'about parking');
  const shop=parseConcierge('성수 꽃집에 전화해서 장미 재고 물어봐 줘');
  assert.equal(shop.place,'성수 꽃집');
  assert.equal(shop.ask,'장미 재고 물어봐 줘');
  for(const text of ['엄마한테 전화해줘','Call Mom','call 010-2234-5678','call +1 (415) 555-0123','call 911','call 119','Call *123#','Call 02-2234-5678;123',
    'Call 02-2234-5678,9','call https://example.invalid','call 02-2234-5678 and send this'])
    assert.equal(parseConcierge(text).invalid,true,text);
  for(const text of ['전화 걸지 마','예약 취소해 줘','예약 일정을 추가해 줘','유튜브 전화 검색해 줘',
    '오늘 무슨 일이 있어?','don’t call me','do not call','컴퓨터 종료 예약해 줘',null])
    assert.equal(parseConcierge(text),null,text);
});

test('booking phrases draft details and never imply that a reservation exists',()=>{
  const ko=parseConcierge('팡팡아, 성수 식당에 전화해서 2099-02-02 오후 7시 반에 두 명 예약해 줘');
  assert.deepEqual(ko,{kind:'booking',place:'성수 식당',date:'2099-02-02',time:'19:30',people:2,number:''});
  const en=parseConcierge('call The Ivy and book a table for two tomorrow at 6pm');
  assert.equal(en.place,'The Ivy');
  assert.equal(en.people,2);
  assert.equal(en.time,'18:00');
});

// Minimal form double. No browser navigation, calls, or external requests.
function fixture(ready=true){
  let nodes={},page='';
  const sent=[],calendar=[],notices=[],requests=[],results=[],copies=[];
  const api=async(endpoint,data)=>{
    assert.equal(endpoint,'calls');
    requests.push(data);
    return data.op==='status'?{ready,secure:true}:{id:'job',state:'calling',reply:'요청 중'};
  };
  const root={querySelector:selector=>nodes[selector.slice(1)]};
  function modal(title,html){
    page=html;
    for(const n of Object.values(nodes))n.isConnected=false;
    nodes={};
    for(const match of html.matchAll(/<[^>]* id="(\w+)"[^>]*>/g)){
      nodes[match[1]]={
        isConnected:true,value:match[0].match(/ value="([^"]*)"/)?.[1]||'',
        setAttribute(key,value){this[key]=value},removeAttribute(key){delete this[key]},getAttribute(key){return this[key]},
      };
    }
    if(nodes.callPurpose)nodes.callPurpose.value=html.match(/<option value="(\w+)" selected/)?.[1];
  }
  const start=createConcierge({root,modal,api,onCall:r=>results.push(r),respond:()=>{},close:()=>{},
    clipboard:{writeText:v=>copies.push(v)},submit:v=>sent.push(v),calendar:v=>calendar.push(v),
    safe:v=>String(v).replaceAll('"','&quot;').replaceAll('<','&lt;'),notify:v=>notices.push(v)});
  return {start,sent,calendar,notices,requests,results,copies,confirm:()=>{nodes.confirmBusiness.checked=true;nodes.confirmBusiness.onchange()},html:()=>page,node:id=>nodes[id],click:(id,trusted=true)=>nodes[id].onclick({isTrusted:trusted})};
}

test('only a verified business and a trusted final tap submit one call',async()=>{
  const b=fixture();
  assert.equal(b.start('How are you?'),false);
  assert.equal(b.start('성수 꽃집에 전화해서 장미 재고 물어봐 줘'),true);
  assert.doesNotMatch(b.html(),/tel:|예약 완료/);
  assert.match(b.node('venueSearch').href,/^https:\/\/www\.google\.com\/maps\/search\//);
  b.node('callNumber').value='02-2234-5678';
  await b.click('bookingReview',false);
  assert.equal(b.node('delegateCall'),undefined);
  await b.click('bookingReview');
  assert.match(b.html(),/국내 발신 지원/);
  assert.match(b.html(),/통화 요금/);
  await b.click('delegateCall');
  b.confirm();
  await b.click('delegateCall',false);
  assert.deepEqual(b.requests,[{op:'status'}]);
  assert.deepEqual(b.sent,[]);
  await b.click('delegateCall');
  await b.click('delegateCall');
  assert.deepEqual(b.requests,[{op:'status'},{op:'start',call:{place:'성수 꽃집',number:'0222345678',purpose:'ask',ask:'장미 재고 물어봐 줘'}}]);
  assert.deepEqual(b.results,[{id:'job',state:'calling',reply:'요청 중'}]);
});

test('an unconfigured line leaves only local copy and web preparation available',async()=>{
  const b=fixture(false);
  b.start('성수 꽃집에 전화해서 장미 재고 물어봐 줘');
  b.node('callNumber').value='02-2234-5678';
  await b.click('bookingReview');
  assert.equal(b.node('delegateCall'),undefined);
  await b.click('copyCallBrief');
  assert.match(b.copies[0],/장미 재고/);
  await b.click('webBooking');
  assert.equal(b.sent[0].target,'computer');
  assert.doesNotMatch(b.sent[0].text,/장미|0222345678/);
  assert.deepEqual(b.requests,[{op:'status'}]);
});

test('appointments are explicit, editable and the calendar draft is separate from any call',async()=>{
  const b=fixture();
  b.start('성수 식당 2099-02-02 오후 6시 예약해줘');
  assert.equal(b.node('callPurpose').value,'availability');
  b.node('callPurpose').value='book';
  b.node('callNumber').value='02-2234-5678';
  await b.click('bookingReview');
  assert.match(b.notices.at(-1),/인원/);
  b.node('visitPeople').value='3';
  await b.click('bookingCalendar');
  assert.deepEqual(b.calendar,[{view:'edit',title:'성수 식당 예약',date:'2099-02-02',time:'18:00',note:'3명',remind:10}]);
  await b.click('bookingReview');
  await b.click('callEdit');
  b.node('visitPeople').value='4';
  await b.click('bookingReview');
  assert.equal(b.sent.length,0);
  b.confirm();
  await b.click('delegateCall');
  assert.deepEqual(b.requests.at(-1),{op:'start',call:{place:'성수 식당',number:'0222345678',purpose:'book',date:'2099-02-02',time:'18:00',people:4}});
});

test('unknown recipients, private contact names, embedded credentials and dial modifiers block review',async()=>{
  const b=fixture();
  b.start('전화 및 예약');
  b.node('callPurpose').value='hours';
  await b.click('bookingReview');
  b.node('venueName').value='엄마';
  await b.click('bookingReview');
  b.node('venueName').value='성수 식당';
  b.node('callNumber').value='02 2234 5678;33';
  await b.click('bookingReview');
  b.node('callNumber').value='02-2234-5678';
  b.node('callPurpose').value='ask';
  b.node('callAsk').value='인증번호 123456';
  await b.click('bookingReview');
  assert.equal(b.notices.length,4);
  assert.equal(b.node('delegateCall'),undefined);
  assert.deepEqual(b.sent,[]);
});
