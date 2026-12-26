import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createCaptainVerify} from '../server/captain-verify.mjs';

function mockRun(t){
  const jobs=[];
  t.mock.method(childProcess,'execFile',(file,args,options,finish)=>{
    const job={file,args,options,finish,killed:false};
    jobs.push(job);
    return {kill(signal){assert.equal(signal,'SIGKILL');job.killed=true}};
  });
  return jobs;
}

function tap(passed,failed=0,skipped=0){
  const total=passed+failed+skipped;
  return ['TAP version 13','# command output must remain private','1..'+total,'# tests '+total,
    '# suites 0','# pass '+passed,'# fail '+failed,'# cancelled 0','# skipped '+skipped,
    '# todo 0','# duration_ms 9.32',''].join('\r\n');
}

test('coalesces callers, ignores supplied arguments and sends no CLI output or secret environment',async t=>{
  const jobs=mockRun(t),verify=createCaptainVerify();
  const a=verify({args:['--eval','external'],cwd:'external',env:{KEY:'secret'}});
  const b=createCaptainVerify()();
  assert.equal(jobs.length,1);
  const {file,args,options,finish}=jobs[0];
  assert.equal(file,process.execPath);
  assert.equal(options.shell,false);
  assert.equal(options.windowsHide,true);
  assert.equal(options.env.CAPTAIN_VERIFY_CHILD,'1');
  assert.ok(Object.keys(options.env).every(k=>['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','CAPTAIN_VERIFY_CHILD'].includes(k)));
  assert.deepEqual(args,['--test','--experimental-test-isolation=none','--test-reporter=tap',
    'test/voice-check.test.mjs','test/pang-team.test.mjs','test/desktop-relay.test.mjs',
    'test/agent-incidents.test.mjs','test/relay-health.test.mjs','test/pang-decision.test.mjs',
    'test/avatar.test.mjs','test/speech.test.mjs','test/wake-word.test.mjs','test/dot-pipeline.test.mjs',
    'test/device-senses.test.mjs','test/team-director.test.mjs','test/voice-boundaries.test.mjs',
    'test/team-inbox.test.mjs','test/spoken-reply.test.mjs','test/gemini-review.test.mjs']);
  finish(null,tap(27),'private stderr');
  assert.deepEqual(await a,{ok:true,passed:27,failed:0,reason:''});
  assert.deepEqual(await b,await a);
});

test('requires successful exit and complete, consistent, nonempty TAP totals',async t=>{
  const jobs=mockRun(t),verify=createCaptainVerify();
  const failed={code:1,message:'private failure'};
  for(const [error,output,passed,count,reason] of [
    [failed,tap(14,2),14,2,'failed'],[null,tap(14,2),14,2,'failed'],
    [failed,tap(16),16,0,'incomplete'],[null,tap(0),0,0,'incomplete'],
    [null,tap(16,0,1),16,0,'incomplete'],[null,tap(16).replace('tests 16','tests 15'),0,0,'incomplete'],
    [null,'# pass 42\n# fail 0',0,0,'incomplete'],
    [{killed:true},tap(10),0,0,'timeout'],[{code:'ENOENT'},'',0,0,'unavailable']
  ]){
    const pending=verify();
    jobs.shift().finish(error,output,'private stderr');
    assert.deepEqual(await pending,{ok:false,passed,failed:count,reason});
  }
});

test('cancellation detaches one caller, then stops the last child and ignores late completion',async t=>{
  const jobs=mockRun(t),verify=createCaptainVerify();
  const cancelled={ok:false,passed:0,failed:0,reason:'cancelled'};
  assert.deepEqual(await verify({signal:AbortSignal.abort()}),cancelled);
  assert.equal(jobs.length,0);
  const first=new AbortController(),second=new AbortController();
  const a=verify(first),b=verify(second);
  first.abort();
  assert.deepEqual(await a,cancelled);
  assert.equal(jobs[0].killed,false);
  second.abort();
  assert.deepEqual(await b,cancelled);
  assert.equal(jobs[0].killed,true);
  const next=verify();
  jobs[0].finish({killed:true},'');
  const shared=verify();
  assert.equal(jobs.length,2);
  jobs[1].finish(null,tap(32));
  assert.equal((await next).ok,true);
  assert.equal((await shared).passed,32);
});

test('the fixed offline Captain suite runs through the installed Node executable',async()=>{
  const report=await createCaptainVerify()();
  assert.equal(report.reason,'');
  assert.ok(report.ok&&report.passed>=7);
  assert.equal(report.failed,0);
});
