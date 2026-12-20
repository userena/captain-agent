import assert from 'node:assert/strict';
import test from 'node:test';
import {createVoiceProvider} from '../server/retell.mjs';

const env={RETELL_API_KEY:'test-credential',RETELL_AGENT_ID:'agent_mock',RETELL_FROM_NUMBER:'+12025550123'};
const call={place:'테스트 식당',number:'+82223450000',purpose:'hours'};
const slot={date:'2034-11-30',time:'18:30'};
const reference={call_id:'mock_01',call_type:'phone_call',agent_id:env.RETELL_AGENT_ID};
function fixture(overrides={}){
  const sent=[],responses=[];
  const provider=createVoiceProvider({env:{...env,...overrides},fetchImpl:async(url,options)=>{
    sent.push({url,...options});
    const item=responses.shift();
    if(item instanceof Error)throw item;
    return item instanceof Response?item:Response.json(item??reference);
  }});
  return {...provider,sent,responses,async read(call_status,extra={}){
    responses.push({...reference,call_status,...extra});
    return provider.status(reference.call_id);
  }};
}

test('unconfigured or malformed Retell settings never contact the provider',async()=>{
  for(const invalid of [{RETELL_API_KEY:''},{RETELL_API_KEY:'bad\nheader'},{RETELL_AGENT_ID:undefined},
    {RETELL_AGENT_ID:'../agent'},{RETELL_FROM_NUMBER:'02-000-0000'}]){
    const f=fixture(invalid);
    assert.equal(f.ready,false);
    await assert.rejects(f.start(call,'one-key'),/설정/);
    await assert.rejects(f.status('mock'),/설정/);
    assert.equal(f.sent.length,0);
  }
});

test('one scoped v2 request identifies the AI before asking the venue and caps the call at three minutes',async()=>{
  const f=fixture({RETELL_URL:'https://invalid.example/'});
  assert.equal(f.ready,true);
  assert.equal(await f.start({...call,privateNote:'not for the provider'},'one-key'),reference.call_id);
  assert.equal(f.sent.length,1);
  const req=f.sent[0],body=JSON.parse(req.body);
  assert.equal(req.url,'https://api.retellai.com/v2/create-phone-call');
  assert.equal(req.method,'POST');
  assert.equal(req.redirect,'error');
  assert.equal(req.credentials,'omit');
  assert.ok(req.signal instanceof AbortSignal);
  assert.equal(req.headers.Authorization,'Bearer '+env.RETELL_API_KEY);
  assert.equal(body.from_number,env.RETELL_FROM_NUMBER);
  assert.equal(body.to_number,call.number);
  assert.equal(body.override_agent_id,env.RETELL_AGENT_ID);
  assert.equal(body.idempotency_key,'one-key');
  assert.doesNotMatch(req.body,/not for the provider|test-credential/);
  const {agent,retell_llm:llm}=body.agent_override;
  assert.equal(agent.max_call_duration_ms,180000);
  assert.equal(agent.language,'ko-KR');
  assert.equal(agent.data_storage_setting,'basic_attributes_only');
  assert.equal(agent.voicemail_option.action.type,'hangup');
  assert.equal(agent.ivr_option.action.type,'hangup');
  assert.match(llm.begin_message,/AI 비서.*테스트 식당/);
  assert.equal(llm.allow_begin_message_interruption,false);
  assert.deepEqual(llm.general_tools.map(x=>x.type),['end_call']);
  assert.deepEqual(llm.knowledge_base_ids,[]);
  assert.match(body.retell_llm_dynamic_variables.captain_task,/영업시간만/);
});

test('queries cannot silently authorize a reservation, and a booking is limited to one exact slot',async()=>{
  const f=fixture();
  for(const [fields,text] of [
    [{purpose:'ask',ask:'유아 의자가 있나요?'},/유아 의자가/],
    [{purpose:'availability',...slot},/2034-11-30 18:30 한국 시간 예약 가능 여부만/],
    [{purpose:'availability',...slot,people:4},/4명 예약 가능 여부만/],
    [{purpose:'book',...slot,people:2},/2034-11-30 18:30 한국 시간 2명 예약 한 건만/]
  ]){
    await f.start({...call,...fields},'request_'+f.sent.length);
    const body=JSON.parse(f.sent.at(-1).body);
    const prompt=body.retell_llm_dynamic_variables.captain_task;
    assert.match(prompt,text);
    assert.match(prompt,fields.purpose==='book'?/대체 조건.*거절/:/예약, 변경, 취소, 주문은 금지/);
    assert.match(prompt,/결제/);
    assert.match(prompt,/개인정보/);
    assert.doesNotMatch(prompt,/undefined|null|\+82/);
    assert.doesNotMatch(body.agent_override.retell_llm.begin_message,/2034|유아 의자/);
  }
});

test('invalid recipients, substitution tokens, incomplete jobs and malformed IDs do not send requests',async()=>{
  const f=fixture();
  for(const fields of [
    {number:'+821012345678'},{number:'112'},{number:'+12025550124'},{place:'{{contact_memory}}'},
    {purpose:'ask',ask:'a@demo.test'},{purpose:'ask',ask:'010-0000-0000'},{purpose:'ask',ask:'a'.repeat(81)},
    {purpose:'pay'},{purpose:'book',...slot},{purpose:'book',...slot,people:0},
    {purpose:'availability',...slot,time:'23:60'},{purpose:'availability',date:'tomorrow'}
  ])await assert.rejects(f.start({...call,...fields},'request'),/통화 요청/);
  for(const invalid of ['abc','key?123','x'.repeat(256),null])await assert.rejects(f.start(call,invalid));
  for(const invalid of ['..','/other','a?token','https://example.org',null])await assert.rejects(f.status(invalid));
  assert.equal(f.sent.length,0);
});

test('status requests distinguish hangups from unsuccessful connections and never infer a booking',async()=>{
  const f=fixture(),analysis={call_analysis:{call_summary:'예상 답변'}};
  for(const state of ['registered','ongoing'])assert.deepEqual(await f.read(state,analysis),{state:'calling',summary:''});
  for(const state of ['not_connected','error'])assert.deepEqual(await f.read(state,analysis),{state:'failed',summary:''});
  for(const reason of ['dial_no_answer','voicemail_reached','ivr_reached','max_duration_reached'])
    assert.deepEqual(await f.read('ended',{...analysis,disconnection_reason:reason}),{state:'failed',summary:''});
  assert.deepEqual(await f.read('ended',{transcript:'private'}),{state:'ended',summary:''});
  assert.deepEqual(await f.read('ended',{...analysis,disconnection_reason:'user_hangup'}),{state:'ended',summary:'예상 답변'});
  for(const req of f.sent){
    assert.equal(req.url,'https://api.retellai.com/v2/get-call/mock_01');
    assert.equal(req.method,'GET');
    assert.equal(req.redirect,'error');
    assert.equal(req.body,undefined);
  }
});

test('reports use only bounded analysis, prefer scrubbed content and withhold sensitive fields',async()=>{
  const f=fixture();
  const result=await f.read('ended',{transcript:'private',call_analysis:{call_summary:'private'},
    scrubbed_call_analysis:{call_summary:'ignored',custom_analysis_data:{captain_summary:
      '오전 9시 영업 시작.\n test-credential agent_mock mock_01 +12025550123 010-0000-0000 a@demo.test https://example.org/ '+'가'.repeat(500)}}});
  assert.match(result.summary,/^오전 9시 영업 시작/);
  assert.doesNotMatch(result.summary,/ignored|private|mock|test-credential|http|@|0000|1202555|\n/);
  assert.ok(result.summary.length<=360);
});

test('transport errors, redirects and malformed or mismatched results neither retry nor echo provider data',async()=>{
  const f=fixture();
  for(const res of [new Error('private'),new Response('private',{status:307}),new Response('private',{status:401}),
    new Response('private'),{call_id:'../private'},{...reference,agent_id:'private'}]){
    const before=f.sent.length;
    f.responses.push(res);
    await assert.rejects(f.start(call,'no-retry'),e=>!e.message.includes('private'));
    assert.equal(f.sent.length,before+1);
  }
  await assert.rejects(f.read('ended',{call_id:'another'}));
  await assert.rejects(f.read('unexpected'));
});
