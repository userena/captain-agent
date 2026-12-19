import test from 'node:test';
import assert from 'node:assert/strict';
import {assistant,defaults} from '../server/assistant.mjs';
import {teamIntent,teamRouter} from '../server/team.mjs';
const root='11111111-1111-1111-1111-111111111111';
const agent='22222222-2222-2222-2222-222222222222';
function fixture(guest=false){
  const calls=[];
  const args={prefs:{...defaults,thread:root},cli:'test-cli',guest,
    queue:async (...a)=>{calls.push(a);return '대기열에 추가했어요'},
    adapter:async data=>({items:[{id:agent}],reply:data.op})};
  return {calls,team:teamRouter(args),svc:assistant(args)};
}
test('team voice intents open review only',async()=>{
  const {svc,calls}=fixture();
  const result=await svc.submit({text:'캡틴아, 에이전트들한테 오류를 찾아 달라고 해줘'});
  assert.equal(result.panel,'team');
  assert.match(result.task,/오류/);
  assert.deepEqual(calls,[]);
  assert.equal(teamIntent('하네스 진행 상황 알려줘').task,'');
  assert.equal(teamIntent('닷에게 에이전트 부탁해'),null);
});
test('team dispatch requires named modes, explicit approval and current agent membership',async()=>{
  const {calls,team}=fixture();
  const task={op:'send',task:'변경 파일 점검',mode:'parallel'};
  await assert.rejects(team(task));
  await assert.rejects(team({...task,mode:'shell',confirm:true}));
  await assert.rejects(team({...task,mode:'direct',id:root,confirm:true}));
  await assert.rejects(team({op:'interrupt',id:root,turnId:'turn',confirm:true}));
  assert.equal(calls.length,0);
  const result=await team({...task,confirm:true});
  assert.match(result.receipt,/^[a-f0-9]{32}$/);
  assert.equal(calls[0][1],root);
  assert.ok(calls[0][2].includes(result.receipt));
  await team({...task,mode:'direct',id:agent,confirm:true});
  assert.equal(calls[1][1],agent);
  await assert.rejects(fixture(true).team({...task,confirm:true}));
});
test('YouTube commands request computer use, replies cannot be inferred from queueing',async()=>{
  const {svc,calls}=fixture();
  const data=await svc.submit({text:'유튜브에서 재즈 틀어 줘'});
  assert.equal(data.type,'queued');
  assert.ok(calls[0][2].includes('컴퓨터 유즈'));
  assert.ok(calls[0][2].includes(data.receipt));
  assert.match(calls[0][2],/youtube\.com\/results/);
  const other=fixture(true);
  assert.equal((await other.svc.submit({text:'유튜브 다음 영상'})).panel,'youtube');
  assert.equal(other.calls.length,0);
});

test('agent card edits stay within the parent thread and do not queue commands',async()=>{
  let card;
  const agentPrefs={get:()=>card,set:(thread,id,data)=>{assert.equal(thread,root);assert.equal(id,agent);card=data}};
  const router=teamRouter({agentPrefs,prefs:{thread:root},cli:'test',adapter:async()=>({items:[{id:agent}]})});
  const profile={name:'바다',role:'테스트',draft:'점검해 줘',color:'sky'};
  const request={op:'edit',id:agent,profile,confirm:true};
  for(const patch of [{confirm:false},{id:root},{profile:{...profile,color:'bad'}},{profile:{...profile,draft:'a'.repeat(301)}}])
    await assert.rejects(router({...request,...patch}));
  assert.deepEqual((await router(request)).profile,profile);
  assert.deepEqual((await router({op:'list'})).items[0].profile,profile);
});
test('Korean studio requests select reviews, never execute an external command',async()=>{
  const {svc,calls}=fixture();
  for(const [text,panel] of [['캡틴아 우분투에서 테스트 돌려 줘','lab'],['제미나이랑 클로드랑 토론하자','debate'],
    ['캡틴아, DB 상태 보여 줘','database'],['디비 확인해 줘','database'],['애플 개발자 열어 줘','apple'],
    ['캡틴아, 서버 이상 알려 줘','monitor'],['VS 코드 열어 줘','dev'],['엑스코드 빌드해 줘','remote']]){
    const result=await svc.submit({text});
    assert.equal(result.panel,panel,text);
  }
  assert.deepEqual(calls,[]);
});
