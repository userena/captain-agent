import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRuntime} from '../server/runtime.mjs';
import {createTeamInbox} from '../server/team-inbox.mjs';
import {devIntent} from '../server/dev-intent.mjs';
import {createDevVoice} from '../server/dev-voice.mjs';
import {openDeveloperCli} from '../server/dev-tools.mjs';

async function fixture(t,execute){
  const directory=await mkdtemp(join(tmpdir(),'pang-speech-'));
  const unexpected=()=>assert.fail('should stay on this laptop');
  const runtime=createRuntime({directory,current:()=>null,devExecute:execute,
    chat:unexpected,dispatch:unexpected,fetchImpl:unexpected});
  t.after(async()=>{runtime.close();await rm(directory,{recursive:true,force:true})});
  return runtime;
}

test('speech queues a single fixed CLI command, reports safe counts and keeps its receipt private',async t=>{
  const pending=Promise.withResolvers(),calls=[];
  const env=await fixture(t,async (...args)=>{calls.push(args);return pending.promise});
  let now=0;
  const box=createTeamInbox(()=>now);
  const service=env.getService({deferTeam:(run,kind)=>box.defer('owner',run,undefined,kind)});
  const start=()=>service.submit({text:'팡팡아, 터미널에서 전체 테스트 돌려 줘',voiceDot:true,mode:'setup',args:['ignored']});
  const first=await start();
  assert.equal(first.type,'queued');
  assert.match(first.reply,/전체 테스트/);
  assert.match((await start()).reply,/진행 중/);
  assert.match((await env.getService().submit({text:'테스트 진행 상황 알려줘'})).reply,/진행 중/);
  assert.equal(calls.length,1);
  const [file,args,opts]=calls[0];
  assert.equal(file,process.execPath);
  assert.deepEqual(args,[resolve('tools/dev.mjs'),'test']);
  assert.equal(opts.shell,false);
  assert.equal(opts.env.NODE_OPTIONS,undefined);
  assert.equal(opts.cwd,resolve('.'));
  now=11*60_000;
  assert.deepEqual(box.collect([first.receipt],'owner',{replies:{}}),{replies:{}});
  pending.resolve({stdout:'private-line\nWindows · 12개 통과\nUbuntu · 10개 통과 · 2개 제외 · 0개 실패\nDocker · 4개 통과 · 1개 제외 · 0개 실패\n'});
  await new Promise(done=>setImmediate(done));
  const read=caller=>box.collect([first.receipt],caller,{replies:{}}).replies[first.receipt];
  const result=read('owner');
  assert.equal(read('stranger'),undefined);
  assert.match(result,/12개.*10개.*4개/);
  assert.doesNotMatch(result,/private-line/);
  await service.submit({text:'테스트 환경 확인해 줘'});
  assert.equal((await service.submit({text:'팡 테스트 결과 보여줘'})).reply,result);
  now+=600001;
  assert.equal(read('owner'),undefined);
});

test('untrusted callers and unrecognized commands never run tests or fall through to chat',async t=>{
  const calls=[];
  const env=await fixture(t,async (...args)=>{calls.push(args);throw Error('private-process-output')});
  for(const context of [{guest:true,secure:true},{caller:'other',secure:false},{caller:'other',secure:true,authorized:()=>false}]){
    const res=await env.getService(context).submit({text:'도커 테스트 해줘',owner:true,secure:true});
    assert.match(res.reply,/노트북|연결/);
  }
  for(const text of ['터미널에서 파일 삭제해 줘','pang setup','CLI로 도커 테스트 && 배포']){
    assert.match((await env.getService().submit({text,voiceDot:true})).reply,/정해진/);
  }
  assert.equal(calls.length,0);
  const result=await env.getService().submit({text:'개발 환경 점검해 줘'});
  assert.equal(calls.length,1);
  assert.equal(calls[0][1][1],'check');
  assert.match(result.reply,/실패|못했/);
  assert.doesNotMatch(result.reply,/private-process-output/);
});

test('only a local caller can launch an empty agent session in the registered project',async()=>{
  const launches=[];
  const start=async (...args)=>launches.push(args);
  const openCli=op=>openDeveloperCli(op,'project','codex.exe',{start,installed:()=>true,root:async()=> 'registered',terminal:()=> 'wt.exe'});
  const voice=createDevVoice({dev:assert.fail,execute:assert.fail,openCli});
  const local={local:true,allowed:async()=>true};
  for(const [text,expected] of [
    ['팡팡아 코덱스 씨엘아이 열어 줘',/codex\.exe$/],
    ['제미나이 CLI 켜 줘',/gemini\.js$/],
    ['안티그래비티 터미널 열어 줘',/agy\.exe$/],
  ]){
    const mode=devIntent(text);
    const remote=await voice(mode,{...local,local:false,pairedSecure:true});
    assert.match(remote.reply,/노트북에서 직접/);
    assert.equal((await voice(mode,local)).type,'action');
    assert.match((await voice(mode,local)).reply,/이미/);
    const [file,args,cwd]=launches.at(-1);
    assert.match(file,/wt\.exe$/);
    assert.deepEqual(args.slice(0,4),['-w','new','-d','registered']);
    assert.equal(cwd,'registered');
    assert.equal(args.length,mode==='geminiCli'?6:5);
    assert.match(args.at(-1),expected);
  }
  assert.equal(devIntent('코덱스 CLI 실행하고 내 파일 보내 줘'),'help');
  await assert.rejects(openCli('shell'));
  assert.equal(launches.length,3);
});
