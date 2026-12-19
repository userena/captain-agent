import test from 'node:test';
import assert from 'node:assert/strict';
import {assistant, queueCommand, defaults, updatePreferences} from '../server/assistant.mjs';

const thread = '11111111-2222-3333-4444-555555555555';
test('Codex uses a configured UUID and one argument for the complete prompt', async()=>{
  const text = '--message hello & "x"\n한글';
  let observed;
  const result = await queueCommand('codex.exe',thread,text,async (...args)=>{observed = args;return {stderr:'resume failed'}});
  assert.equal(observed[2].shell,false);
  assert.deepEqual(observed[1],['queue','--thread',thread,'--message='+text,'--resume']);
  assert.match(result,/확인/);
  await assert.rejects(queueCommand('codex.exe','--other',text));
});

test('credentials never appear in browser responses and cannot be reused at another host', async()=>{
  const add = {type:'ha',name:'거실 불',entity:'light.living',url:'http://192.168.0.3:8123',token:'test_token'};
  const prefs = updatePreferences(defaults,add);
  assert.throws(()=>updatePreferences(prefs,{...add,url:'http://192.168.0.9',token:''}));
  const svc = assistant({prefs, devices:{list:async()=>[]}});
  for (const owner of [true,false]) assert.ok(!JSON.stringify(await svc.snapshot(owner)).includes(add.token));
  assert.deepEqual(updatePreferences(prefs,{type:'remove',id:'ha:light.living'}),defaults);
  assert.throws(()=>updatePreferences(defaults,{type:'assistant',pcName:'PC',dot:'outside@example.com'}));
});

test('only a deliberate Codex send queues an external job',async()=>{
  const queue = [];
  const svc = assistant({prefs:{...defaults,thread},cli:'codex.exe',queue:async(...args)=>{queue.push(args);return 'queued'}});
  assert.equal((await svc.submit({text:'메일 내용 요약해 줘'})).type,'delegate');
  assert.equal((await svc.submit({text:'Dot에게 할 일 정리해 줘'})).type,'delegate');
  assert.equal(queue.length,0);
  assert.equal((await svc.submit({route:'codex',text:'할 일 정리해 줘'})).type,'queued');
  assert.deepEqual(queue,[['codex.exe',thread,'할 일 정리해 줘']]);
});

test('calendar words never shadow explicit handoffs or run a queued desktop task automatically',async()=>{
  const queue=[];
  const env=assistant({prefs:{...defaults,thread},cli:'mock',queue:async(...args)=>{queue.push(args);return 'queued'},
    pc:{list:async()=>[]},devices:{catalog:()=>[]}});
  for(const [text,target] of [['닷에게 오늘 일정 보여줘','dot'],['캡틴아, 컴퓨터 유즈로 내일 회의 일정 추가','computer'],
    ['Ask Codex to check my calendar','codex']]){
    assert.equal((await env.submit({text})).target,target);
  }
  assert.equal((await env.submit({text:'캡틴아 내일 오후 세 시 회의 일정 추가'})).panel,'calendar');
  assert.equal((await env.submit({text:'Show my calendar'})).panel,'calendar');
  assert.equal((await env.submit({text:'Open routines'})).panel,'routines');
  assert.equal((await env.submit({text:'Open devices'})).panel,'companion');
  assert.equal(queue.length,0);
  await env.submit({text:'오늘 일정 보여줘',route:'codex',computerUse:true});
  assert.equal(queue.length,1);
  assert.match(queue[0][2],/Computer Use/);
});
