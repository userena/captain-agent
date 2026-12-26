import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createTeamInbox} from '../server/team-inbox.mjs';
import {createDotPipeline} from '../server/dot-pipeline.mjs';

test('only an approved team can run after acknowledgement and only its own caller can retrieve it',async()=>{
  let now=0,start,release,checks=0;
  const inbox=createTeamInbox(()=>now);
  const later=new Promise(resolve=>{release=resolve});
  const began=new Promise(resolve=>{start=resolve});
  const approvals=[];
  const service=createDotPipeline({pipeline:assert.fail,verify:async()=>{checks++;return {ok:true,passed:25,failed:0}},
    single:async id=>id+' 검토',finish:async()=> '한 번씩 점검하세요.'});
  const ctx={secure:true,guest:true,conversation:'a'.repeat(32),caller:'tablet',allowed:async()=>true,
    review:async({text})=>{approvals.push(text);return true},
    direct:async()=>{start();await later;return {name:'사용 흐름',roles:['A','B']}},
    deferTeam:run=>inbox.defer('tablet',run,()=> 'trace')};
  const topic='셋이 아이패드 화면을 검토해 줘';
  const nope=await service.command(topic,{...ctx,review:async()=>false});
  assert.match(nope.reply,/승인되지/);
  const receipt=await service.command(topic,ctx);
  assert.equal(receipt.type,'queued');assert.ok(receipt.team);
  await began;
  const id=receipt.receipt,read=who=>inbox.collect([id],who,{replies:{}});
  assert.deepEqual(read('tablet'),{replies:{}});
  assert.match((await service.command(topic,ctx)).reply,/처리 중/);
  release();await tick();
  assert.deepEqual(read('other'),{replies:{}});
  const done=read('tablet');
  assert.match(done.replies[id],/3\/3 응답\nDot 지휘 · 사용 흐름\n캡틴 자동 검사 25개 통과/);
  assert.equal(done.traces[id],'trace');
  assert.equal((await service.command('아까 결과 다시 말해줘',ctx)).reply,done.replies[id]);
  assert.equal(checks,1);assert.equal(approvals.length,1);
  now=600001;
  assert.deepEqual(read('tablet'),{replies:{}});
});
test('disconnects and failures never publish a partial report',async()=>{
  const inbox=createTeamInbox();
  const job=inbox.defer('tablet',async()=>{throw Error('private')});
  await tick();
  assert.match(inbox.collect([job.receipt],'tablet',{replies:{}}).replies[job.receipt],/중단/);
});
