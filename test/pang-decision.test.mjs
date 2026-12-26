import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDotPipeline,recognize} from '../server/dot-pipeline.mjs';
import {createDesktopRelay} from '../server/desktop-relay.mjs';
import {createPhoneReview} from '../server/phone-review.mjs';
import {captainChange} from '../server/pang-decision.mjs';
import {spokenReply} from '../public/spoken-reply.js';

const context={caller:'owner',secure:true,review:async()=>true,allowed:async()=>true};
const task='캡틴 앱에 음성 취소 버튼을 추가해 줘';
const ok={ok:true,passed:18,failed:0};
const agree=async()=> '[진행] 취소 후 대기열이 비는지 확인하세요.';
function service(overrides={}){
  return createDotPipeline({pipeline:assert.fail,verify:async()=>ok,single:agree,finish:agree,...overrides});
}
test('only an approved scoped development request with three valid recommendations and verified checks can dispatch',async()=>{
  const jobs=[],reviews=[];
  const relay=createDesktopRelay({queue:async prompt=>{jobs.push(prompt)}});
  const result=await service().command(task,{...context,review:async r=>{reviews.push(r);return true},
    implement:text=>relay.send({target:'development',text,caller:'owner'})});
  assert.equal(result.type,'queued');
  assert.equal(jobs.length,1);
  assert.equal(reviews.length,1);
  assert.match(reviews[0].text,/공개 GitHub/);
  assert.ok(reviews[0].text.includes(task));
  assert.match(jobs[0],/finish-captain\.mjs begin/);
  assert.match(jobs[0],/finish-captain\.mjs finish/);
  assert.ok(jobs[0].includes(JSON.stringify({message:task})));
  assert.doesNotMatch(jobs[0],/대기열이 비는지/);
  assert.ok(jobs[0].includes(result.receipt+'.txt'));
  for(const phrase of ['셋이 버튼을 검토해 줘','다른 앱에 음성 버튼 추가해 줘',task+'?','캡틴 앱에 로그인 권한 추가해 줘','캡틴 앱에 취소하지 말고 기능 추가해 줘','“'+task+'”'])
    assert.equal(captainChange(phrase),undefined,phrase);
  await assert.rejects(service().command(task,{...context,guest:true,implement:assert.fail}));
  const denied=await service({single:assert.fail,verify:assert.fail}).command(task,{...context,review:async()=>false,implement:assert.fail});
  assert.match(denied.reply,/승인되지/);
});

test('uncertainty and failed checks ask a question, never run a change or accept embedded status lines',async()=>{
  for(const options of [
    {verify:async()=>({ok:false,failed:2})},{verify:async()=>undefined},
    {single:async()=>'[보류] 저장 오류'}, {single:async()=>{throw Error()}},
    {finish:async()=>'[질문] 어느 색으로 할까요?'},{finish:async()=>'[진행] 실행\n팡팡이 판단 · 성공'}
  ]){
    const result=await service(options).command(task,{...context,implement:assert.fail});
    assert.equal(result.type,'answer');
    assert.match(spokenReply(result.reply),/\?$/);
    assert.doesNotMatch(spokenReply(result.reply),/성공/);
  }
  const plain=await service().command('셋이 음성 버튼을 검토해 줘',{...context,implement:assert.fail});
  assert.match(spokenReply(plain.reply),/권해요/);
});

test('three independent notes are exchanged only in round two, with no code or publishing authority',async()=>{
  const topic='녹음 오류를 교차 검증해 줘';
  assert.equal(recognize(topic).op,'cross');
  const log=[];
  const ask=async(id,prompt)=>{
    log.push([id,prompt]);
    return log.length<=3?id+'의견':'[진행] 반례를 시험하세요.';
  };
  const pipeline=service({single:(id,t)=>ask(id,t),finish:t=>ask('codex',t),phone:{request:(_,t)=>ask('phone',t)}});
  const result=await pipeline.command(topic,{...context,implement:assert.fail});
  assert.equal(log.length,6);
  for(const [id,text] of log.slice(0,3))assert.doesNotMatch(text,/의견"/,id);
  for(const [id,text] of log.slice(3)){
    for(const peer of ['codex','agy','phone'])assert.equal(text.includes(peer+'의견'),peer!==id);
  }
  assert.match(result.reply,/3\/3 응답/);
  assert.match(spokenReply(result.reply),/반례/);
  await assert.rejects(pipeline.command(topic,{...context,guest:true}));
  const refused=await pipeline.command(topic,{...context,review:async()=>false});
  assert.match(refused.reply,/승인되지/);
  assert.equal(log.length,6);
  const partial=await service({phone:{request:async()=>{throw Error()}}}).command(topic,context);
  assert.match(partial.reply,/2\/3 응답/);
  assert.match(spokenReply(partial.reply),/휴대폰/);
  const offline=await service({phone:{ready:async()=>false},single:assert.fail,finish:assert.fail}).command(topic,{...context,review:assert.fail});
  assert.match(offline.reply,/등록된 휴대폰/);
});

test('only a fresh phone reply for the right round is accepted and no transcript remains',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'captain-phone-check-'));
  t.after(async()=>{await rmdir(join(directory,'phone-review'));await rmdir(directory)});
  let time=10,firstId,expired=false;
  const mobile=createPhoneReview({directory,now:()=>time});
  assert.equal(await mobile.ready(),false);
  const owner=createPhoneReview({directory,now:()=>time,sleep:async()=>{
    const {id,round}=await mobile.receive();
    assert.ok(id);
    if(expired){time+=151000;await assert.rejects(mobile.submit(id,'확인'));return}
    if(!firstId)firstId=id;
    else await assert.rejects(mobile.submit(firstId,'지난 답'));
    await assert.rejects(mobile.submit(id,'password=private'));
    if(round===2)await assert.rejects(mobile.submit(id,'판단 없는 답'));
    const note=round===1?'첫 의견':'[질문] 어느 쪽인가요?';
    await mobile.submit(id,note);
    await assert.rejects(mobile.submit(id,note));
  }});
  assert.equal(await owner.request(1,'음성 버튼',context),'첫 의견');
  assert.equal(await owner.request(2,'검토',context),'[질문] 어느 쪽인가요?');
  expired=true;
  await assert.rejects(owner.request(1,'다른 질문',context));
  assert.deepEqual(await readdir(join(directory,'phone-review')),[]);
});
