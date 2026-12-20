import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarIntent,deviceCalendar} from '../public/calendar-core.js';
import {sightIntent} from '../public/sight.js';

function browser(){
  const store=new Map();
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
  return body=>deviceCalendar(body,storage);
}
test('an automatic calendar remains local across refresh without sharing with other browsers',()=>{
  const ipad=browser(),phone=browser();
  const {task}=calendarIntent('내일 오후 4시 회의 일정 추가해 줘');
  assert.equal(task.view,'edit');
  const {items:[item]}=ipad({op:'save',date:task.date,time:task.time,title:'회의',remind:10});
  assert.equal(ipad({op:'list'}).items[0].id,item.id);
  assert.match(ipad({op:'ics',id:item.id}).ics,/SUMMARY:회의/);
  assert.deepEqual(phone({op:'list'}).items,[]);
  assert.throws(()=>phone({op:'remove',id:item.id,version:item.version}));
  assert.deepEqual(ipad({op:'remove',id:item.id,version:item.version}).items,[]);
});
test('Korean and English camera actions distinguish controls, scene questions and conversation',()=>{
  for(const [phrase,action] of [
    ['팡팡아, 지금 뭐가 보여?','see'],['What can you see now?','see'],
    ['카메라 열어 줘','open'],['turn on the camera','open'],
    ['후면 카메라로 바꿔 줘','flip'],['switch camera','flip'],
    ['카메라 꺼 줘','off'],['turn off the camera','off'],
    ['카메라로 보지 마',''],['카메라 추천해 줘',''],['What should we eat?','']
  ])assert.equal(sightIntent(phrase),action,phrase);
});
