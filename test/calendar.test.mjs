import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {calendarIntent,createCalendar} from '../server/calendar.mjs';

const today=new Date(2027,11,30,14,0).getTime();
const event={op:'save',title:'정기 회의',note:'회의실 A',date:'2027-12-30',time:'15:00',remind:10};
function fixture(){
  const state={ms:today,saved:null,writes:0,readonly:false};
  const path=join('fake','calendar.json');
  const open=()=>createCalendar({
    dataDir:'fake',now:()=>state.ms,
    readJSON:(file,fallback)=>{assert.equal(file,path);return structuredClone(state.saved??fallback)},
    writeJSON:(file,value)=>{
      assert.equal(file,path);
      if(state.readonly)throw new Error('private file path');
      state.saved=structuredClone(value);
      state.writes++;
    },
  });
  return {state,open,...open()};
}

test('Korean and English speech drafts use the laptop clock without changing the calendar',()=>{
  const task=text=>calendarIntent(text,today)?.task;
  assert.deepEqual(task('오늘 일정 보여줘'),{view:'date',date:'2027-12-30'});
  assert.deepEqual(task('What is on my calendar tomorrow?'),{view:'date',date:'2027-12-31'});
  assert.equal(task('일정 관리').view,'upcoming');
  const expected={view:'edit',date:'2027-12-31',time:'15:00',title:'회의',remind:10};
  assert.deepEqual(task('내일 오후 3시 회의 일정 추가'),expected);
  assert.deepEqual(task('캡틴, 내일 오후 세 시에 회의 일정 추가해 줘.'),expected);
  assert.deepEqual(task('Add a meeting to my calendar tomorrow at 3 PM'),{...expected,title:'meeting'});
  assert.deepEqual(task('Schedule a meeting tomorrow at 3:30 pm'),{...expected,title:'meeting',time:'15:30'});
  assert.deepEqual(task('모레 오전 9시 반 검진 일정 등록 30분 전 알림'),{
    view:'edit',date:'2028-01-01',time:'09:30',title:'검진',remind:30,
  });
  assert.equal(task('1월 4일 정오 식사 일정 등록').date,'2028-01-04');
  assert.equal(task('내일 오전 열두 시 알람 일정 추가').time,'00:00');
  assert.equal(task('내일 오후 12시 미팅 일정 추가').time,'12:00');
  assert.equal(task('내일 운동 일정 추가').time,'');
  assert.equal(calendarIntent('내일 날씨 알려줘',today),null);
  assert.equal(calendarIntent('조명 켜줘',today),null);
});

test('devices share saved data, chronological order and version checks across restarts',()=>{
  const {open,state,request}=fixture();
  assert.equal(request({op:'status'}).today,event.date);
  assert.equal(state.writes,0);
  const [item]=request(event).items;
  const {id,version}=item;
  assert.equal(item.at,today+3600000);
  assert.equal(item.remindAt,today+50*60000);
  const [earlier,later]=request({...event,time:'14:30',title:'준비'}).items;
  assert.equal(earlier.title,'준비');
  assert.equal(later.id,id);
  const next=open().request;
  const updated=next({...event,id,version,note:'회의실 B'}).items[1];
  assert.equal(updated.version,2);
  assert.throws(()=>next({...event,id,version}),/다른 기기/);
  assert.throws(()=>next({op:'remove',id,version}),/다른 기기/);
  const done=next({op:'done',id,version:2,done:true}).items[1];
  assert.equal(done.done,true);
  assert.equal(done.note,'회의실 B');
  next({op:'remove',id,version:3});
  assert.deepEqual(open().request({op:'status'}).items,[earlier]);
});

test('due reminders exclude notes, are acknowledged across devices and expire without repeated disk writes',()=>{
  const {tick,request,state,open}=fixture();
  const [item]=request(event).items;
  const {id,title,at,remindAt}=item;
  state.ms=remindAt-1;
  assert.deepEqual(tick().due,[]);
  state.ms++;
  assert.deepEqual(tick().due,[{id,title,at,remindAt}]);
  assert.deepEqual(request({op:'due'}),tick());
  assert.equal(state.writes,1);
  assert.deepEqual(request({op:'dismiss',id}).due,[]);
  const next=open();
  assert.deepEqual(next.tick().due,[]);
  next.request({...event,id,version:1,time:'15:05'});
  state.ms+=5*60000;
  assert.equal(next.tick().due.length,1);
  state.ms=at+65*60000;
  assert.equal(next.tick().due.length,0);
});

test('no reminders when disabled or completed, immediate reminders at the scheduled minute',()=>{
  const {state,request,tick}=fixture();
  request({...event,remind:null});
  const item=request({...event,remind:0,title:'산책'}).items.find(e=>e.title==='산책');
  state.ms=item.at;
  assert.equal(tick().due.length,1);
  request({op:'done',id:item.id,version:item.version,done:true});
  assert.deepEqual(tick().due,[]);
});

test('invalid dates, accidental duplicates and storage failures preserve the previous data',()=>{
  const {state,open,request}=fixture();
  for(const changes of [{date:'2027-02-29'},{date:'2027-04-31'},{time:'24:00'},{time:'3pm'},
    {title:'   '},{title:'여\n러'},{note:'가'.repeat(1201)},{remind:-5},{remind:'10'}]){
    assert.throws(()=>request({...event,...changes}));
  }
  assert.equal(state.writes,0);
  const saved=request(event);
  assert.throws(()=>request(event),/이미/);
  state.readonly=true;
  assert.throws(()=>request({...event,title:'휴식'}),/저장하지 못했어요/);
  assert.deepEqual(request({op:'status'}).items,saved.items);
  state.saved={items:[{id:'missing'}]};
  const damaged=open();
  assert.throws(()=>damaged.request(event),/기존 일정/);
  assert.equal(state.writes,1);
});

test('ICS export uses UTC, escaped text, UTF-8 folding and a stable UID with an optional alarm',()=>{
  const {request}=fixture();
  const title='회의, 검토; '+ '한글과🌱'.repeat(10);
  const [item]=request({...event,title,note:'첫 줄\r\n둘째 줄\\끝'}).items;
  request({...event,title:'다른 일정',remind:null});
  const {ics}=request({op:'ics',id:item.id});
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  for(const line of ics.split('\r\n'))assert.ok(Buffer.byteLength(line)<=75);
  const text=ics.replace(/\r\n /g,'');
  assert.ok(text.includes('DTSTART:'+new Date(item.at).toISOString().replace(/[-:]|\.\d{3}/g,'')));
  assert.ok(text.includes('UID:'+item.id+'@captain-agent.local'));
  assert.ok(text.includes('DESCRIPTION:첫 줄\\n둘째 줄\\\\끝'));
  assert.ok(text.includes('SUMMARY:회의\\, 검토\\; '+ '한글과🌱'.repeat(10)));
  assert.ok(text.includes('TRIGGER:-PT10M'));
  assert.doesNotMatch(text,/다른 일정/);
  const all=request({op:'ics'}).ics;
  assert.equal(all.match(/BEGIN:VEVENT/g).length,2);
  assert.equal(all.match(/BEGIN:VALARM/g).length,1);
});
