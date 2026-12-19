import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createRoutines} from '../server/routines.mjs';

const minute=60_000;
function fixture(overrides={}){
  const state={time:1_800_000_000_000,calls:[],saved:null,readonly:false};
  const file=join('fake','routines.json');
  const open=()=>createRoutines({
    dataDir:'fake',now:()=>state.time,
    readJSON:(path,fallback)=>{assert.equal(path,file);return structuredClone(state.saved??fallback)},
    writeJSON:(path,data)=>{
      assert.equal(path,file);
      if(state.readonly)throw new Error('private file path');
      state.saved=structuredClone(data);
    },
    handlers:{
      ...Object.fromEntries(['monitor','storage','agents','test'].map(kind=>[kind,async(...args)=>{
        state.calls.push({kind,args});return '확인 완료';
      }])),
      ...overrides,
    },
  });
  const service=open();
  const save=(kind,minutes=15)=>service.request({op:'save',kind,minutes},true);
  const advance=minutes=>{state.time+=minutes*minute};
  const status=async()=>(await service.request({op:'status'},false)).items;
  return {...service,state,open,save,advance,status};
}

test('new installations are empty and only the owner can schedule an allowed job or run it',async()=>{
  const {state,request,save,status,tick}=fixture({shell:async()=>{throw new Error()}});
  await tick();
  assert.deepEqual(await status(),[]);
  assert.equal(state.saved,null);
  for(const owner of [false,undefined,'true']){
    await assert.rejects(request({op:'save',kind:'test',minutes:15},owner),/PC/);
  }
  await assert.rejects(save('shell'));
  await assert.rejects(save('test','15'));
  await assert.rejects(save('test',1));
  await assert.rejects(request({op:'save',kind:'test',minutes:15,args:['custom']},true));
  for(const minutes of [15,30,60,180,360,720,1440])await save('test',minutes);
  const items=await status();
  assert.equal(items.length,1);
  assert.equal(items[0].nextAt,state.time+1440*minute);
  assert.deepEqual(state.calls,[]);
  const id=items[0].id;
  const paused=await request({op:'pause',id},false);
  assert.equal(paused.items[0].nextAt,0);
  for(const op of ['run','resume'])await assert.rejects(request({op,id},false),/PC/);
  const once=await request({op:'run',id},true);
  assert.equal(once.items[0].enabled,false);
  assert.equal(once.items[0].nextAt,0);
  assert.equal(once.items[0].lastResult,'확인 완료');
  assert.deepEqual(state.calls,[{kind:'test',args:[]}]);
  await request({op:'resume',id},true);
  assert.ok((await status())[0].enabled);
  assert.deepEqual((await request({op:'remove',id},false)).items,[]);
});

test('sleep and restart coalesce missed intervals into one run and reserve the next time before execution',async()=>{
  const {state,advance,save,tick,open}=fixture();
  await save('monitor');
  advance(14);
  await tick();
  assert.equal(state.calls.length,0);
  advance(720);
  await open().tick();
  await open().tick();
  assert.equal(state.calls.length,1);
  const {items:[item]}=await open().request({op:'status'},false);
  assert.equal(item.nextAt,state.time+15*minute);
  assert.equal(item.lastAt,state.time);
  assert.equal(item.running,false);
  item.enabled=false;
  advance(15);
  await open().tick();
  assert.equal(state.calls.length,2);
});

test('a job cannot overlap itself, and mobile pause or removal wins while a handler is running',async()=>{
  const pending=Promise.withResolvers();
  let count=0;
  const {save,state,tick,advance,open,request,status}=fixture({storage:async()=>{count++;return pending.promise}});
  await save('storage');
  await save('agents');
  advance(15);
  const running=tick();
  assert.equal((await status())[0].running,true);
  assert.equal(state.saved.items[0].nextAt,state.time+15*minute);
  const recovered=(await open().request({op:'status'},false)).items[0];
  assert.equal(recovered.running,false);
  assert.match(recovered.lastResult,/완료 여부/);
  await tick();
  await assert.rejects(request({op:'run',id:'storage'},true),/실행 중/);
  await request({op:'pause',id:'storage'},false);
  await request({op:'remove',id:'agents'},false);
  pending.resolve('정리 완료');
  await running;
  advance(180);
  await tick();
  assert.equal(count,1);
  assert.equal(state.calls.length,0);
  const items=await status();
  assert.equal(items.length,1);
  assert.equal(items[0].lastResult,'정리 완료');
  assert.equal(items[0].enabled,false);
  assert.equal(items[0].nextAt,0);
});

test('removing a running job does not recreate it at completion',async()=>{
  const pending=Promise.withResolvers();
  const {save,request,status,open}=fixture({agents:()=>pending.promise});
  await save('agents');
  const running=request({op:'run',id:'agents'},true);
  await request({op:'remove',id:'agents'},false);
  await assert.rejects(save('agents'));
  pending.resolve('대기 중 1개');
  await running;
  assert.deepEqual(await status(),[]);
  assert.deepEqual((await open().request({op:'status'},false)).items,[]);
});

test('three consecutive failures persist across restarts, pause only that job and do not leak handler errors',async()=>{
  let fail=true;
  const {state,save,advance,open}=fixture({test:async()=>{
    if(fail)throw new Error('secret credential');
    return '테스트 20개 통과';
  }});
  await save('test');
  await save('monitor');
  for(let i=0;i<5;i++){
    advance(15);
    await open().tick();
  }
  const next=open();
  const {items:[failed,other]}=await next.request({op:'status'},false);
  assert.equal(failed.failures,3);
  assert.equal(failed.enabled,false);
  assert.equal(failed.nextAt,0);
  assert.match(failed.lastResult,/3회/);
  assert.equal(other.enabled,true);
  assert.equal(state.calls.length,5);
  assert.doesNotMatch(JSON.stringify(state.saved),/secret/);
  fail=false;
  await next.request({op:'resume',id:'test'},true);
  advance(15);
  await next.tick();
  assert.equal(state.saved.items[0].failures,0);
  assert.equal(state.saved.items[0].lastResult,'테스트 20개 통과');
});

test('malformed schedules stay inactive and failed reservations cannot start a handler',async()=>{
  const {state,open,save,tick,status,advance}=fixture();
  await save('monitor');
  state.saved.items[0].kind='other';
  advance(15);
  const broken=open();
  await broken.tick();
  assert.deepEqual((await broken.request({op:'status'},false)).items,[]);
  state.readonly=true;
  await tick();
  assert.deepEqual(state.calls,[]);
  assert.equal((await status())[0].running,false);
  await assert.rejects(save('test'),/저장하지 못했어요/);
  state.readonly=false;
  await tick();
  assert.equal(state.calls.length,1);
});

test('only short summaries are saved, and a long job does not trigger a catch-up loop',async()=>{
  const {state,advance,save,tick}=fixture({monitor:async()=>{
    advance(30);
    return 'token: private';
  }});
  await save('monitor');
  advance(15);
  await tick();
  const [item]=state.saved.items;
  assert.doesNotMatch(item.lastResult,/private/);
  assert.equal(item.nextAt,state.time+15*minute);
});
