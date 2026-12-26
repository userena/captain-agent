import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createGeminiReview} from '../server/gemini-review.mjs';
import {handler} from '../server/http.mjs';
import {createDotPipeline} from '../server/dot-pipeline.mjs';
import {createTeamInbox} from '../server/team-inbox.mjs';
import {assistant,defaults} from '../server/assistant.mjs';

const context={allowed:async()=>true};
const receive={op:'receive'};
const submit=(id,text)=>({op:'submit',id,text});

test('a single desktop approval covers two manual rounds and delivery to the requesting session',async t=>{
  const manual=createGeminiReview({ttl:2000}),inbox=createTeamInbox();
  t.after(manual.close);
  let approvals=0,peerCalls=0;
  function respond(prompt){
    peerCalls++;
    return prompt.includes('먼저 독립적으로')?'반례를 점검해요.':'[진행] 기준을 정하고 다시 확인해요.';
  }
  const pipeline=createDotPipeline({geminiReview:manual,verify:async()=>({ok:true,passed:2,failed:0}),
    phone:{ready:assert.fail,request:assert.fail},single:async(id,q)=>{assert.equal(id,'agy');return respond(q)},
    finish:async q=>respond(q)});
  const service=assistant({prefs:defaults,orchestrate:q=>pipeline.command(q,{...context,caller:'owner',secure:true,
    review:async({text})=>{approvals++;assert.match(text,/직접 입력\(Gemini\)/);assert.doesNotMatch(text,/Claude/);return true},
    deferTeam:fn=>inbox.defer('owner',fn)})});
  const queued=await service.submit({text:'팡팡아, 폰 없이 내 제미나이와 녹음 오류를 교차 검증해 줘'});
  assert.ok(queued.team);
  for(const i of [1,2]){
    await tick();
    const ticket=await manual.handle(receive);
    assert.equal(ticket.round,i);
    assert.equal(ticket.prompt.includes('반례를 점검해요.'),i===2);
    await manual.handle(submit(ticket.id,i===1?'권한을 확인해요.':'[진행] 좋아요.'));
  }
  await tick();
  const results=caller=>inbox.collect([queued.receipt],caller,{replies:{}}).replies[queued.receipt];
  assert.equal(results('tablet'),undefined);
  assert.match(results('owner'),/^3\/3 응답\n팡팡이 판단 · .*권해요/);
  assert.equal(peerCalls,4);
  assert.equal(approvals,1);
});

function fixture(t,options){
  const review=createGeminiReview(options);
  t.after(review.close);
  const start=async(round=1,ctx=context)=>{
    const response=review.request(round,'검토 주제',ctx);
    response.catch(()=>{});
    await tick();
    const ticket=await review.handle(receive);
    assert.match(ticket.id,/^[a-f0-9]{32}$/);
    assert.deepEqual(ticket,{id:ticket.id,round,prompt:'검토 주제'});
    return {response,id:ticket.id};
  };
  return {...review,start};
}

test('manual Gemini review only accepts a valid answer for the pending round once',async t=>{
  const {handle,request,start}=fixture(t);
  assert.deepEqual(await handle(receive),{});
  const first=await start();
  await assert.rejects(request(1,'다른 검토',context));
  await assert.rejects(handle({...receive,owner:true}));
  await assert.rejects(handle({...submit(first.id,'첫 의견'),round:1}));
  for(const text of ['','한'.repeat(161),'password=private','https://example.org','의견\n다른 내용',[10,42,55,73].join('.')])
    await assert.rejects(handle(submit(first.id,text)));
  assert.deepEqual(await handle(submit(first.id,' 첫 의견 ')),{ok:true});
  assert.equal(await first.response,'첫 의견');
  assert.deepEqual(await handle(receive),{});
  await assert.rejects(handle(submit(first.id,'중복')));

  const second=await start(2);
  assert.notEqual(first.id,second.id);
  await assert.rejects(handle(submit(first.id,'[진행] 늦은 답')));
  for(const text of ['판단 없음','[진행]','[통과] 진행','[보류] '+'한'.repeat(236)])
    await assert.rejects(handle(submit(second.id,text)));
  const notes=['[질문] 어떤 오류인가요?','[보류] 확인해 주세요.'];
  const results=await Promise.allSettled(notes.map(note=>handle(submit(second.id,note))));
  assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal(await second.response,notes[results.findIndex(r=>r.status==='fulfilled')]);
  assert.deepEqual(await handle(receive),{});
});

test('manual Gemini rejects unavailable or invalid requests without making a ticket',async t=>{
  const {request,handle}=fixture(t);
  for(const [round,prompt,ctx] of [
    [3,'검토',context],[1,'',context],[2,'글'.repeat(1201),context],
    [1,'검토',{allowed:async()=>false}],[1,'검토',{...context,signal:AbortSignal.abort()}]
  ])await assert.rejects(request(round,prompt,ctx));
  assert.deepEqual(await handle(receive),{});
});

test('manual review expires on revoke, abort, close or deadline and cannot be revived',async t=>{
  let now=0,allowed=true;
  const {start,handle,close}=fixture(t,{now:()=>now});
  for(const reason of ['revoke','abort','close','deadline']){
    const controller=new AbortController();
    const {response,id}=await start(1,{allowed:async()=>allowed,signal:controller.signal});
    const rejected=assert.rejects(response,/미확인/);
    if(reason==='revoke')allowed=false;
    if(reason==='abort')controller.abort();
    if(reason==='close')close();
    if(reason==='deadline')now+=150000;
    await assert.rejects(handle(submit(id,'늦은 의견')));
    await rejected;
    allowed=true;
    assert.deepEqual(await handle(receive),{});
    await assert.rejects(handle(submit(id,'뒤늦게 도착한 의견')));
  }
});

test('manual review times out even when no one polls for the prompt',async t=>{
  const {request,handle}=fixture(t,{ttl:5});
  await assert.rejects(request(1,'검토',context),/미확인/);
  assert.deepEqual(await handle(receive),{});
});

test('only the laptop can read or submit a manual Gemini answer over HTTP',async t=>{
  const {start,handle}=fixture(t);
  const {id,response}=await start();
  async function post(local,data){
    const address=n=>[192,168,10,n].join('.');
    const network=local?undefined:{address:address(2),netmask:'255.255.255.0'};
    const host=(network?.address||'127.0.0.1')+':4377';
    const serve=handler({network,access:{verify:()=>true,client:()=>'tablet'},verifyHome:async()=>true,
      geminiReview:handle});
    const result={};
    await serve({url:'/api/gemini-review',method:'POST',socket:{remoteAddress:local?'127.0.0.1':address(3),localPort:4377},
      headers:{host,origin:'http://'+host,'content-type':'application/json','x-captain-agent':'1'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(data))}
    },{setHeader(){},writeHead(status){result.status=status},end(bytes){result.body=JSON.parse(bytes)}});
    return result;
  }
  for(const data of [receive,submit(id,'다른 기기'),{...receive,owner:true}]){
    const denied=await post(false,data);
    assert.equal(denied.status,403);
    assert.ok(!JSON.stringify(denied).includes(id));
  }
  assert.deepEqual(await post(true,receive),{status:200,body:{id,round:1,prompt:'검토 주제'}});
  assert.deepEqual(await post(true,submit(id,'검토 의견')),{status:200,body:{ok:true}});
  assert.equal(await response,'검토 의견');
});
