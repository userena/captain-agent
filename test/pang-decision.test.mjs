import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDotPipeline,recognize} from '../server/dot-pipeline.mjs';
import {createDesktopRelay} from '../server/desktop-relay.mjs';
import {createPhoneReview} from '../server/phone-review.mjs';
import {crossRequest,crossReview,reviewers} from '../server/cross-review.mjs';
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

const crossTopic='녹음 오류를 교차 검증해 줘';

test('spoken cross-review modes have fixed destinations and preserve the subject',()=>{
  for(const [prefix,manual,withPhone] of [
    ['',false,true],['폰 없이 ',false,false],['휴대폰 없이 ',false,false],['노트북에서만 ',false,false],
    ['내 제미나이랑 ',true,false],['폰 없이 내 제미나이와 ',true,false],
    ['내 제미나이와 폰 없이 ',true,false],['내 제미나이 에이전트와 클로드까지 ',true,true]
  ]){
    const req={op:'cross',task:'녹음 오류를',manual,withPhone};
    assert.deepEqual(crossRequest(prefix+crossTopic),req);
    assert.deepEqual(recognize(prefix+crossTopic),req);
    for(const viaAgy of [false,true]){
      const ids=reviewers(req,viaAgy).map(r=>r.id).sort();
      assert.deepEqual(ids,['codex','agy',manual?'manual':viaAgy?'gemini-usage':'gemini',...(withPhone?['phone']:[])].sort());
    }
  }
  for(const neg of [crossTopic+'?', '취소 '+crossTopic, '제미나이 빼고 '+crossTopic, '내 제미나이와 교차 검증해 줘'])
    assert.equal(crossRequest(neg),undefined);
  assert.deepEqual(crossRequest('팡팡아, 녹음 오류를 내 제미나이와 교차 검증해 줘'),
    {op:'cross',task:'녹음 오류를',manual:true,withPhone:false});
});

function reviewFixture({missing,round,offline=false}={}){
  const calls=[],approvals=[];
  let probes=0;
  async function ask(id,prompt,step){
    const {topic,other}=JSON.parse(prompt.slice(prompt.indexOf('{')));
    const phase=step??(other.length?2:1);
    calls.push({id,topic,other,phase});
    if(missing===id&&phase===round)throw Error('offline');
    return phase===1?id+'의견':'[진행] '+id+' 반례를 확인하세요.';
  }
  const pipeline=service({
    single:(id,t)=>ask(id,t),finish:t=>ask('codex',t),
    phone:{ready:async()=>{probes++;return !offline},request:(n,t)=>ask('phone',t,n)},
    geminiReview:{request:(n,t)=>ask('manual',t,n)}
  });
  const run=(prefix='',ctx={})=>pipeline.command(prefix+crossTopic,{...context,implement:assert.fail,
    review:async r=>{approvals.push(r.text);return true},...ctx});
  return {calls,approvals,probes:()=>probes,run};
}

test('automatic and manual Gemini routes exchange only the other reviewers’ initial notes',async()=>{
  for(const [prefix,gemini,phone] of [
    ['','gemini',true],['폰 없이 ','gemini',false],['내 제미나이와 ','manual',false],
    ['내 제미나이랑 클로드까지 ','manual',true]
  ]){
    const peers=['codex','agy',gemini,...(phone?['phone']:[])].sort();
    const {run,calls,approvals,probes}=reviewFixture({offline:!phone});
    const {reply}=await run(prefix);
    assert.equal(approvals.length,1);
    assert.match(approvals[0],/Gemini/);
    assert.equal(approvals[0].includes('직접 입력(Gemini)'),gemini==='manual');
    assert.equal(approvals[0].includes('Claude'),phone);
    assert.equal(probes(),phone?1:0);
    assert.deepEqual(calls.map(c=>c.phase),peers.map(()=>1).concat(peers.map(()=>2)));
    for(const phase of [1,2]){
      const round=calls.filter(x=>x.phase===phase);
      assert.deepEqual(round.map(x=>x.id).sort(),peers);
      for(const {id,topic,other} of round){
        assert.equal(topic,'녹음 오류를');
        assert.deepEqual(other.slice().sort(),phase===1?[]:peers.filter(x=>x!==id).map(x=>x+'의견').sort());
      }
    }
    assert.equal(reply.split('\n')[0],peers.length+'/'+peers.length+' 응답');
    assert.match(spokenReply(reply),phone?/네 의견/:/세 의견/);
    assert.match(spokenReply(reply),/반례/);
    assert.equal(reply.includes('Claude'),phone);
  }
});

test('3/4 replies never become a three-person consensus, including second-round loss',async()=>{
  for(const missing of ['gemini','phone']){
    for(const round of [1,2]){
      const {run,calls}=reviewFixture({missing,round});
      const {reply}=await run();
      assert.equal(calls.length,4*round);
      assert.match(reply,/^3\/4 응답/);
      if(round===1)assert.match(spokenReply(reply),missing==='phone'?/휴대폰/:/제미나이/);
      assert.doesNotMatch(spokenReply(reply),/권해요/);
      assert.match(spokenReply(reply),/\?$/);
    }
  }
});

test('three-person review stops on 2/3 and never switches Gemini routes',async()=>{
  for(const [prefix,missing] of [['폰 없이 ','gemini'],['내 제미나이랑 ','manual']]){
    const {run,calls}=reviewFixture({missing,round:1});
    const {reply}=await run(prefix);
    assert.deepEqual(calls.map(c=>c.id).sort(),['agy','codex',missing]);
    assert.match(reply,/^2\/3 응답/);
    assert.match(spokenReply(reply),/제미나이/);
  }
});

test('missing registrations, non-owner manual requests and denial are rejected before any provider calls',async()=>{
  const {run,calls,approvals,probes}=reviewFixture({offline:true});
  await assert.rejects(run('',{guest:true}));
  for(const prefix of ['내 제미나이랑 ','내 제미나이랑 클로드까지 '])
    assert.match((await run(prefix,{caller:'tablet'})).reply,/노트북/);
  const unavailable=await service().command('내 제미나이와 '+crossTopic,{...context,review:assert.fail});
  assert.match(unavailable.reply,/노트북/);
  assert.equal(probes(),0);
  assert.match((await run('내 제미나이와 예시 ')).reply,/보내지 않았어요/);
  assert.match((await run('폰 없이 내 제미나이와 클로드까지 ')).reply,/보내지 않았어요/);
  assert.match((await run('내 제미나이와 '+[10,42,55,73].join('.')+' ')).reply,/민감정보/);
  assert.match((await run()).reply,/등록된 휴대폰/);
  assert.match((await run('폰 없이 ',{review:async()=>false})).reply,/승인되지/);
  assert.deepEqual([calls,approvals],[[],[]]);
});

test('revoking access between rounds prevents any opinion from reaching another reviewer',async()=>{
  let active=true;
  const ids=[];
  const members=reviewers({withPhone:false},true);
  await assert.rejects(crossReview('검토 요청',{members,allowed:async()=>active,agent:async id=>{
    ids.push(id);
    if(ids.length===members.length)active=false;
    return '첫 의견';
  }}),/중단/);
  assert.deepEqual(ids.sort(),['agy','codex','gemini-usage']);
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
