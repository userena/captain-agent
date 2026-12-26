import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createVoiceCheck} from '../server/voice-check.mjs';
import {createDotPipeline,recognize} from '../server/dot-pipeline.mjs';
import {createDesktopRelay} from '../server/desktop-relay.mjs';
import {enqueue} from '../server/assistant.mjs';
import {localQueue} from '../server/local-queue.mjs';
import {spokenReply} from '../public/spoken-reply.js';

test('four reviewers have their own spoken progress and only the decision is read back',()=>{
  const check=createVoiceCheck(()=>0);
  check.finish(check.start('owner',true),{reply:'4/4 응답\n팡팡이 판단 · 동의해요.'});
  assert.deepEqual(check.snapshot().checks,[{at:0,stage:'team',responses:4,audio:'pending'}]);
  assert.match(spokenReply('3/4 응답\n검토 중'),/세 명/);
  assert.equal(spokenReply('4/4 응답\n팡팡이 판단 · 동의해요.\nGemini · private'),'동의해요.');
});

test('voice check records no speech or device identifiers and expires',()=>{
  let now=0;
  const check=createVoiceCheck(()=>now);
  assert.equal(check.start('device',false),undefined);
  const id=check.start('device',true);
  assert.equal(check.finish(id,{reply:'3/3 응답\nprivate'}),id);
  assert.equal(check.ack('other',id,'ended'),false);
  assert.equal(check.ack('device',id,'private'),false);
  assert.equal(check.ack('device',id,'ended'),true);
  assert.equal(check.ack('device',id,'ended'),false);
  assert.deepEqual(check.snapshot().checks,[{at:0,stage:'team',responses:3,audio:'ended'}]);
  now=600000;
  assert.deepEqual(check.snapshot().checks,[]);
  now*=2;
  assert.equal(check.start('device',true),undefined);
});
test('home guest needs one explicit desktop review for each HTTPS team topic',async()=>{
  const service=createDotPipeline({single:assert.fail,pipeline:assert.fail});
  let n=0;
  const ctx={caller:'guest:tablet',secure:true,guest:true,conversation:'a'.repeat(32),
    allowed:async()=>true,review:async({text})=>{assert.match(text,/아이패드/);n++;return false}};
  const say='팡팡아, 셋이 아이패드에서 음성 버튼이 두 번 눌리는 문제를 나눠서 검토해 줘';
  assert.equal(recognize('세 사람이 아이패드 음성 버튼을 봐줘').op,'team');
  for(const changed of [{secure:false},{conversation:undefined},{allowed:async()=>false}])
    await assert.rejects(service.command(say,{...ctx,...changed}));
  for(const cmd of ['더스크렛 테스트','더스크렛 로그인 상태','안티그래비티 한도','제미나이 로그인 창 열어줘'])
    await assert.rejects(service.command(cmd,ctx),/페어링/);
  assert.equal(n,0);
  assert.match((await service.command(say,ctx)).reply,/승인되지/);
  assert.equal(n,1);
});
test('timeout and active writer keep the receipt without a second dispatch',async()=>{
  const thread='11111111-2222-3333-4444-555555555555';
  for(const err of [true,false]){
    let calls=0;
    const relay=createDesktopRelay({queue:prompt=>enqueue('fixture',thread,prompt,async()=>{
      calls++;
      if(err)throw Object.assign(Error('private'),{killed:true});
      return {stderr:'thread already has an active writer'};
    }),read:async()=> 'ok'});
    const job=await relay.send({caller:'owner',text:'test',target:'dot',dotUrl:'https://chatgpt.com/dots/'+thread+'~'+'b'.repeat(32)});
    assert.equal(job.resumeUnconfirmed,true);
    assert.equal(calls,1);
    assert.doesNotMatch(job.reply,/private/);
    assert.equal((await relay.replies([job.receipt],'owner')).replies[job.receipt],'ok');
  }
});
test('only one local socket launches and an existing one stays untouched',async()=>{
  let starts=0;
  const opts={sleep:async()=>{},run:async()=>({stdout:JSON.stringify({status:starts?'running':'none'})}),
    launch:(cli,args)=>{assert.deepEqual(args,['app-server','--listen','unix://']);starts++;
      return Object.assign(new EventEmitter(),{unref(){},exitCode:null})}};
  const guarded=localQueue({...opts,occupied:()=>true});
  assert.equal(await guarded('fixture'),false);
  const ensure=localQueue({...opts,occupied:()=>false});
  assert.deepEqual(await Promise.all([ensure('fixture'),ensure('fixture')]),[true,true]);
  assert.equal(await ensure('fixture'),true);
  assert.equal(starts,1);
});
