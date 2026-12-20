import test from 'node:test';
import assert from 'node:assert/strict';
import {runRelay} from '../tools/captain-computer-use/scripts/relay.mjs';
import {createDesktopRelay} from '../server/desktop-relay.mjs';
import {enqueue} from '../server/assistant.mjs';

const id='e'.repeat(32);
const source='11111111-1111-4111-8111-111111111111';
const target='22222222-2222-4222-8222-222222222222';
function setup({owner=true,configured=true,computerUse='enabled',thread=source,timeout=false}={}){
  const jobs=[];
  const post=async(endpoint,data)=>{
    if(endpoint==='state')return {owner,codex:configured,admin:{thread:target}};
    if(endpoint==='control-status')return {configured,computerUse};
    if(endpoint==='replies')return {replies:{[id]:'화면 확인 완료'}};
    assert.equal(endpoint,'command');
    jobs.push(data);
    if(timeout)throw new Error('timeout');
    return {type:'queued',receipt:id};
  };
  const call=(mode,task='계산기를 열어 줘',receipt)=>runRelay({mode,id:receipt,input:[task],post,thread});
  return {call,jobs};
}

test('local Dot handoff sends a single screen task and can read only the requested receipt',async()=>{
  const {call,jobs}=setup();
  assert.deepEqual(await call('status'),{configured:true,computerUse:'enabled',sourceKnown:true,currentThread:false});
  assert.deepEqual(await call('send'),{state:'queued',receipt:id});
  assert.deepEqual(await call('result','',id),{state:'answered',reply:'화면 확인 완료'});
  assert.deepEqual(await call('result','','f'.repeat(32)),{state:'pending'});
  assert.deepEqual(jobs,[{route:'handoff',target:'computer',text:'계산기를 열어 줘'}]);
});

test('an already assigned task, disabled host, or invalid input cannot enter the queue',async()=>{
  for(const options of [{thread:''},{thread:target},{configured:false},{computerUse:'disabled'},{computerUse:'unknown'}]){
    const {call,jobs}=setup(options);
    assert.equal((await call('send')).state,'not_sent');
    assert.equal(jobs.length,0);
  }
  const {call,jobs}=setup();
  for(const text of ['','a\nb','[Captain Agent 답장]','a'.repeat(1401)])await assert.rejects(call('send',text));
  await assert.rejects(call('result','','bad'));
  await assert.rejects(setup({owner:false}).call('send'));
  assert.equal(jobs.length,0);
  const delayed=setup({timeout:true});
  await assert.rejects(delayed.call('send'));
  assert.equal(delayed.jobs.length,1);
});

test('Codex resume warnings are visible without revealing CLI output or repeating the task',async()=>{
  const calls=[];
  const queue=task=>enqueue('fixture-cli',target,task,async(...args)=>{
    calls.push(args);
    return {stderr:'private diagnostic'};
  });
  const result=await createDesktopRelay({queue}).send({target:'computer',caller:'owner',text:'메모장을 열어 줘'});
  assert.equal(result.type,'queued');
  assert.equal(result.resumeUnconfirmed,true);
  assert.match(result.reply,/확인되지/);
  assert.ok(!JSON.stringify(result).includes('private diagnostic'));
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].at(-1),'--resume');
  assert.match(calls[0][1][3],/\[Computer Use\]/);
  assert.match(calls[0][1][3],/메모장을 열어 줘/);
});
