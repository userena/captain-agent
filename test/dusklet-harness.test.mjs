import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDusklet} from '../server/dusklet-harness.mjs';

function fixture({dirty=false,broken=false,missing=false,changed=false}={}){
  const calls=[],models=[];
  let heads=0;
  async function exec(file,args){
    calls.push(args[0]);
    if(file===process.execPath){
      if(broken) throw Error('private');
      return '# pass 1\n# fail 0\n# skipped 0';
    }
    if(file==='aws') return {sts:'True',cloudformation:'dusklet-owner-data-123',dynamodb:'ACTIVE'}[args[0]];
    if(args[0]==='remote') return 'https://github.com/userena/lucid-dream-witch.git';
    if(args[0]==='rev-parse') return args[1]==='HEAD'?(++heads>1&&changed?'b':'a').repeat(40):'HEAD';
    if(args[0]==='ls-remote') return 'a'.repeat(40)+' refs/heads/release/dusklet-owner';
    if(args[0]==='status') return dirty?' M server.js':'';
    if(args[0]==='merge-base') return '';
    throw Error('unexpected command');
  }
  const ask=async name=>{models.push(name);return '검토 결과'};
  const pipeline=createDusklet({exec,api:{status:()=>({gemini:{ready:true}}),ask},
    discover:async()=>({available:{codex:true,gemini:!missing},ask})});
  return {calls,models,pipeline};
}
const task='편지 저장 검토';
test('docker listing has a single fixed development-tool path and no separate WSL launch',async()=>{
  const calls=[];
  const pipeline=createDusklet({exec:assert.fail,api:{},dev:async request=>{
    calls.push(request);
    return {ubuntu:true,engine:false};
  }});
  await pipeline('dockerList');
  assert.deepEqual(calls,[{op:'dockerList'}]);
});

test('gate is read only and rejects dirty or changing candidates',async()=>{
  for(const options of [{},{dirty:true},{changed:true}]){
    const {pipeline,calls}=fixture(options);
    assert.equal((await pipeline('gate')).ok,!options.dirty&&!options.changed);
    assert.equal(calls.includes('push'),false);
    if(options.dirty) assert.ok(!calls.includes('--test'));
  }
});
test('missing CLI never silently switches to API or another provider',async()=>{
  const {pipeline,models}=fixture({missing:true});
  assert.equal((await pipeline('review',{task})).ok,false);
  assert.deepEqual(models,[]);
  assert.ok((await pipeline('review-codex',{task})).ok);
  assert.ok((await pipeline('review-api',{task})).ok);
  assert.deepEqual(models,['codex','gemini','codex']);
});
test('failed tests, private inputs and unknown commands never reach models',async()=>{
  const {pipeline,models}=fixture({broken:true});
  assert.equal((await pipeline('review',{task})).ok,false);
  assert.deepEqual(models,[]);
  const safe=fixture();
  await assert.rejects(safe.pipeline('review',{task:'token=private'}));
  await assert.rejects(safe.pipeline('push'));
  assert.deepEqual(safe.models,[]);
});
