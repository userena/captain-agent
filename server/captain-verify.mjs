import childProcess from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const files=[
  'test/voice-check.test.mjs','test/pang-team.test.mjs','test/desktop-relay.test.mjs',
  'test/agent-incidents.test.mjs','test/relay-health.test.mjs','test/pang-decision.test.mjs',
  'test/avatar.test.mjs','test/speech.test.mjs','test/wake-word.test.mjs','test/dot-pipeline.test.mjs',
    'test/device-senses.test.mjs','test/team-director.test.mjs','test/voice-boundaries.test.mjs',
    'test/team-inbox.test.mjs','test/spoken-reply.test.mjs','test/gemini-review.test.mjs'
];
const failure=reason=>({ok:false,passed:0,failed:0,reason});

function summarize(error,stdout){
  if(error?.killed)return failure('timeout');
  if(error&&error.code!==1)return failure('unavailable');
  // Only accept a complete TAP footer for this flat, mandatory suite. A
  // successful exit alone does not rule out an empty or partly skipped run.
  const output=stdout.replace(/\r\n/g,'\n').trimEnd();
  const result=/\n1\.\.(\d+)\n# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)\n# duration_ms \d+(?:\.\d+)?$/.exec(output);
  if(!result)return failure('incomplete');
  const [plan,total,passed,failed,cancelled,skipped,todo]=result.slice(1).map(Number);
  if(!Number.isSafeInteger(total)||total!==plan||total<files.length||
      total!==passed+failed+cancelled+skipped+todo)return failure('incomplete');
  const ok=!error&&total===passed;
  return {ok,passed,failed,reason:ok?'':failed?'failed':'incomplete'};
}

let active;
function start(){
  // Run without test-worker descendants so abort/timeout also ends the tests.
  // In particular, do not forward NODE_OPTIONS, provider credentials or PATH.
  const env={CAPTAIN_VERIFY_CHILD:'1'};
  for(const key of ['SystemRoot','WINDIR','TEMP','TMP','TMPDIR']){
    if(process.env[key])env[key]=process.env[key];
  }
  const run={waiters:new Set()};
  const args=['--test','--experimental-test-isolation=none','--test-reporter=tap',...files];
  run.child=childProcess.execFile(process.execPath,args,
    {cwd:root,env,shell:false,windowsHide:true,encoding:'utf8',maxBuffer:512*1024,
      timeout:30000,killSignal:'SIGKILL'},
    (error,stdout)=>{
      if(active===run)active=undefined;
      const report=summarize(error,stdout);
      for(const finish of run.waiters)finish(report);
    });
  return run;
}

export function createCaptainVerify(){
  return async ({signal}={})=>{
    if(signal?.aborted)return failure('cancelled');
    if(process.env.CAPTAIN_VERIFY_CHILD==='1')return failure('unavailable');
    try{active??=start()}catch{return failure('unavailable')}
    const run=active;
    return new Promise(resolve=>{
      function finish(report){
        signal?.removeEventListener('abort',cancel);
        run.waiters.delete(finish);
        resolve({...report});
      }
      function cancel(){
        finish(failure('cancelled'));
        // A disconnected tablet cannot cancel another caller's verification.
        if(!run.waiters.size){
          if(active===run)active=undefined;
          run.child.kill('SIGKILL');
        }
      }
      run.waiters.add(finish);
      signal?.addEventListener('abort',cancel,{once:true});
    });
  };
}
