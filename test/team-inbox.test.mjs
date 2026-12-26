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
test('an authorized child job keeps the original receipt until its real answer arrives',async()=>{
  let now=0,reads=0,completed=0,spoken='';
  const inbox=createTeamInbox(()=>now),child='b'.repeat(32);
  const job=inbox.defer('tablet',async()=>({type:'queued',receipt:child,reply:'대기 중',delivered:text=>{spoken=text}}),
    result=>{completed++;return 'trace'});
  const id=job.receipt;
  await tick();
  const get=async(caller,value)=>{
    await inbox.lookup(id,caller,async key=>{reads++;assert.equal(key,child);return value});
    return inbox.collect([id],caller,{replies:{}});
  };
  assert.deepEqual(await get('other','wrong'),{replies:{}});
  assert.equal(reads,0);
  assert.deepEqual(await get('tablet',null),{replies:{}});
  assert.equal(completed,0);
  now=610000;
  const result={replies:{[id]:'검증 완료'},traces:{[id]:'trace'}};
  assert.deepEqual(await Promise.all([get('tablet','검증 완료'),get('tablet','검증 완료')]),[result,result]);
  assert.equal(completed,1);
  assert.equal(spoken,'검증 완료');
  assert.deepEqual(await get('other',''),{replies:{}});
  assert.equal(await inbox.lookup('c'.repeat(32),'tablet',async()=> 'ordinary'),'ordinary');
  now+=600001;
  assert.deepEqual(inbox.collect([id],'tablet',{replies:{}}),{replies:{}});
});
test('Dot directs one approved Captain change and the tablet recalls delivery rather than queue acknowledgement',async()=>{
  const inbox=createTeamInbox();
  const question='닷아, 캡틴 앱에 음성 취소 버튼을 추가해 줘';
  const change=question.split(', ')[1],child='a'.repeat(32);
  const events=[];
  const yes=async()=> '[진행] 버튼을 확인해요.';
  const service=createDotPipeline({pipeline:assert.fail,verify:async()=>({ok:true,passed:18,failed:0}),single:yes,finish:yes});
  const ctx={caller:'tablet',secure:true,allowed:async()=>true,
    review:async({text})=>{assert.match(text,/Dot 지휘 .*공개 GitHub/);events.push('approved');return true},
    direct:async text=>{events.push('directed');assert.equal(text,change);return {name:'사용 흐름',roles:['A','B']}},
    implement:async text=>{events.push('queued');assert.equal(text,change);return {type:'queued',receipt:child,reply:'접수'}},
    deferTeam:run=>inbox.defer('tablet',run)};
  const ticket=await service.command(question,ctx);
  await tick();
  assert.equal(ticket.team,true);
  assert.deepEqual(events,['approved','directed','queued']);
  const id=ticket.receipt;
  assert.deepEqual(inbox.collect([id],'tablet',{replies:{}}),{replies:{}});
  await inbox.lookup(id,'tablet',async key=>{assert.equal(key,child);return '테스트를 통과했고 깃허브에 올렸어요.'});
  const delivered=inbox.collect([id],'tablet',{replies:{}}).replies[id];
  assert.match(delivered,/깃허브/);
  assert.equal((await service.command('아까 결과 다시 말해줘',ctx)).reply,delivered);
  const other=await service.command(question,{...ctx,direct:async()=>null,implement:assert.fail});
  await tick();
  assert.match(inbox.collect([other.receipt],'tablet',{replies:{}}).replies[other.receipt],/시작하지 않았어요/);
});
test('automatic home access needs one exact PC approval, a Dot direction and same-caller delivery',async()=>{
  const task='캡틴 앱에서 음성 버튼을 고쳐 줘';
  const caller='guest:192.168.0.3',inbox=createTeamInbox(),jobs=[],steps=[];
  const yes=async()=>'[진행] 상태를 확인해요.';
  const service=createDotPipeline({pipeline:assert.fail,verify:async()=>({ok:true,passed:12,failed:0}),single:yes,finish:yes});
  const child='e'.repeat(32);
  const ctx={caller,guest:true,secure:true,conversation:'d'.repeat(32),allowed:async()=>true,
    review:async({text,target})=>{
      assert.equal(target,'operation');
      assert.ok(text.endsWith(task)&&text.includes('공개 GitHub')&&text.includes('Dot'));
      steps.push('approved');
      return true;
    },
    direct:async()=>{steps.push('directed');return {name:'검증 설계',roles:['A','B']}},
    implement:async value=>{jobs.push(value);return {type:'queued',receipt:child,reply:'대기 중'}},
    deferTeam:run=>inbox.defer(caller,run)};
  for(const change of [{secure:false},{caller:'unpaired'},{conversation:''},{direct:null},{deferTeam:null},{review:null}]){
    await assert.rejects(service.command(task,{...ctx,...change}));
  }
  const denied=await service.command(task,{...ctx,review:async()=>false});
  assert.match(denied.reply,/승인되지/);
  assert.deepEqual(jobs,[]);
  assert.deepEqual(steps,[]);
  const ticket=await service.command(task,ctx);
  assert.equal(ticket.development,true);
  await tick();
  assert.deepEqual(steps,['approved','directed']);
  assert.deepEqual(jobs,[task]);
  const id=ticket.receipt;
  const fetch=async(ids,who)=>{
    if(ids.includes(child))assert.equal(who,caller);
    return {replies:ids.includes(child)?{[child]:'통과했어요.'}:{}};
  };
  assert.deepEqual(await inbox.guestReplies([id],'guest:192.168.0.4',fetch),{replies:{}});
  assert.deepEqual(await inbox.guestReplies([id],caller,fetch),{replies:{[id]:'통과했어요.'}});
  assert.deepEqual(jobs,[task]);
});
test('one spoken clarification is enough even when a reviewer adds an explanation',async()=>{
  const {decideTeam}=await import('../server/pang-decision.mjs');
  const vote={vote:'진행',note:'좋아요.'};
  const result=decideTeam([vote,vote,{vote:'질문',name:'Codex',note:'짧은 예문을 듣고 말투를 골라 볼까요? 다음 제안도 살펴봐요.'}]);
  assert.equal(result.proceed,false);
  assert.equal(result.message,'짧은 예문을 듣고 말투를 골라 볼까요?');
});
test('disconnects and failures never publish a partial report',async()=>{
  const inbox=createTeamInbox();
  const job=inbox.defer('tablet',async()=>{throw Error('private')});
  await tick();
  assert.match(inbox.collect([job.receipt],'tablet',{replies:{}}).replies[job.receipt],/중단/);
});
