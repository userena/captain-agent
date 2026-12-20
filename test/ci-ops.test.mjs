import assert from 'node:assert/strict';
import test from 'node:test';
import {createCiOps} from '../server/ci-ops.mjs';

const project={label:'샘플 앱',repo:'example/workspace',branch:'main',check:'windows.yml',deploy:'deploy.yml'};
const commit='a'.repeat(40),other='b'.repeat(40);
function fixture(fields={},token='mock-token'){
  const p={...project,...fields},sent=[],progress=[];
  const row={id:6,event:'push',path:'.github/workflows/windows.yml',head_branch:'main',head_sha:commit,
    status:'completed',conclusion:'success',repository:{full_name:p.repo}};
  const f={p,row,head:commit,now:0,run:{...row,id:42,event:'workflow_dispatch',path:'.github/workflows/deploy.yml@main'}};
  const api=createCiOps({
    directory:'mock',env:{CAPTAIN_ACTIONS_TOKEN:token},readJSON:()=>({projects:[p]}),now:()=>f.now,
    sleep:async ms=>{f.now+=ms},
    fetchImpl:async(url,options)=>{
      sent.push({url,...options});
      if(f.fail||options.method==='POST'&&f.failDispatch)throw new Error('private error');
      if(url.endsWith('/branches/main'))return Response.json({name:'main',commit:{sha:f.head}});
      if(url.includes('event=workflow_dispatch')){
        if(f.failManual)throw new Error('private error');
        return Response.json({workflow_runs:f.manual?[f.manual]:[]});
      }
      if(url.includes('/runs?'))return Response.json({workflow_runs:[row]});
      if(url.endsWith('/dispatches'))return f.dispatch??Response.json({workflow_run_id:42,run_url:'https://example.org/'});
      if(url.endsWith('/runs/42'))return Response.json(f.run);
      throw new Error('unexpected request');
    }
  });
  Object.assign(f,{api,sent,progress,go:(action='deploy')=>api.run('ci0',action,commit,msg=>progress.push(msg))});
  return f;
}

test('private projects make no anonymous requests and public status is read only',async()=>{
  const hidden=fixture({},'');
  assert.equal((await hidden.api.list())[0].commit,'');
  await assert.rejects(hidden.go());
  assert.equal(hidden.sent.length,0);
  const f=fixture({public:true},'');
  assert.deepEqual(await f.api.list(),[{key:'ci0',kind:'ci',label:project.label,state:'success',commit,actions:[]}]);
  assert.equal(f.sent.length,2);
  assert.ok(f.sent.every(req=>!req.headers.Authorization&&req.method==='GET'));
  assert.match(f.sent[1].url,/workflows\/windows\.yml\/runs\?branch=main&event=push&per_page=1$/);
});

test('coalesced list caches failures for 60s and never trusts a different branch, event, workflow or SHA',async()=>{
  const f=fixture();
  f.fail=true;
  const [a,b]=await Promise.all([f.api.list(),f.api.list()]);
  assert.deepEqual(a,b);
  assert.equal(a[0].state,'unknown');
  f.fail=false;
  f.now=59999;
  await f.api.list();
  assert.equal(f.sent.length,2);
  f.now++;
  const [ready]=await f.api.list();
  assert.deepEqual(ready.actions,['ciTest','deploy']);
  ready.actions.length=0;
  assert.deepEqual((await f.api.list())[0].actions,['ciTest','deploy']);
  for(const edit of [{head_sha:other},{path:'other.yml'},{head_branch:'topic'},{event:'pull_request'},
    {repository:{full_name:'another/repo'}},{status:'queued'},{conclusion:'failure'}]){
    const x=fixture();
    Object.assign(x.row,edit);
    const [entry]=await x.api.list();
    assert.deepEqual(entry.actions,['ciTest']);
    assert.equal(entry.state,edit.status?'running':edit.conclusion?'failed':'unknown');
    await assert.rejects(x.go());
    assert.ok(x.sent.every(req=>req.method==='GET'));
  }
});

test('workflow dispatch pins approved production commit and polls the returned ID at the fixed API origin',async()=>{
  for(const action of ['ciTest','deploy']){
    const f=fixture(),file=action==='deploy'?project.deploy:project.check;
    f.run.path='.github/workflows/'+file;
    if(action==='ciTest')f.row.conclusion='failure';
    const task=f.go(action);
    await assert.rejects(f.go(action));
    assert.match(await task,/성공/);
    assert.ok(f.progress.length>0);
    const posts=f.sent.filter(x=>x.method==='POST');
    assert.equal(posts.length,1);
    assert.ok(posts[0].url.endsWith('/workflows/'+file+'/dispatches'));
    assert.deepEqual(JSON.parse(posts[0].body),{ref:'main',inputs:action==='deploy'?{commit}:{}});
    assert.ok(f.sent.at(-1).url.endsWith('/actions/runs/42'));
    for(const req of f.sent){
      assert.ok(req.url.startsWith('https://api.github.com/repos/example/workspace/'));
      assert.equal(req.redirect,'error');
      assert.equal(req.headers.Authorization,'Bearer mock-token');
      assert.equal(req.headers['X-GitHub-Api-Version'],'2026-03-10');
    }
  }
});

test('a newer manual check for the same SHA blocks deploy even when push passed',async()=>{
  for(const [status,conclusion,expected] of [
    ['completed','failure','failed'],['completed','cancelled','failed'],
    ['in_progress',null,'running'],['queued',null,'running'],['unexpected',null,'unknown']
  ]){
    const f=fixture();
    assert.ok((await f.api.list())[0].actions.includes('deploy'));
    f.manual={...f.row,id:8,event:'workflow_dispatch',status,conclusion};
    await assert.rejects(f.go(),/검사 결과/);
    const [entry]=await f.api.list();
    assert.equal(entry.state,expected);
    assert.deepEqual(entry.actions,['ciTest']);
    assert.ok(f.sent.every(x=>x.method==='GET'));
    assert.ok(f.sent.some(x=>x.url.endsWith('/workflows/windows.yml/runs?branch=main&event=workflow_dispatch&head_sha='+commit+'&per_page=1')));
  }
});

test('manual check ordering honors reruns and never substitutes for a successful push',async()=>{
  const f=fixture();
  f.manual={...f.row,id:4,event:'workflow_dispatch',conclusion:'failure'};
  assert.deepEqual((await f.api.list())[0].actions,['ciTest','deploy']);
  f.row.run_started_at='2030-01-01T12:00:00Z';
  Object.assign(f.manual,{run_attempt:2,run_started_at:'2030-01-01T12:30:00Z'});
  await assert.rejects(f.go());
  f.manual.conclusion='success';
  assert.deepEqual((await f.api.list())[0].actions,['ciTest','deploy']);
  f.row.conclusion='failure';
  await assert.rejects(f.go());
  assert.ok(f.sent.every(x=>x.method==='GET'));
});

test('an unavailable or unrelated manual run withholds deployment while preserving test dispatch',async()=>{
  for(const edit of [f=>f.failManual=true,f=>f.manual={...f.row,event:'workflow_dispatch',head_sha:other}]){
    const f=fixture();
    edit(f);
    assert.deepEqual((await f.api.list())[0].actions,['ciTest']);
    await assert.rejects(f.go());
    assert.ok(f.sent.every(x=>x.method==='GET'));
    f.run.path='.github/workflows/windows.yml';
    assert.match(await f.go('ciTest'),/성공/);
  }
});

test('stale approval, replaced settings, missing deploy or unknown operations cannot dispatch',async()=>{
  for(const edit of [f=>f.head=other,f=>f.row.conclusion='failure',f=>f.p.repo='example/other']){
    const f=fixture();
    await f.api.list();
    edit(f);
    await assert.rejects(f.go());
    assert.ok(f.sent.every(x=>x.method==='GET'));
  }
  const f=fixture({deploy:undefined});
  assert.deepEqual((await f.api.list())[0].actions,['ciTest']);
  await assert.rejects(f.go());
  await assert.rejects(f.go('other'));
  await assert.rejects(f.api.run('ci1','ciTest',commit));
  await assert.rejects(f.api.run('ci0','ciTest','main'));
  assert.ok(f.sent.every(x=>x.method==='GET'));
  for(const fields of [{repo:'../x'},{repo:'abc/..'},{check:'../deploy.yml'},{deploy:'windows.yml'},
    {branch:'../main'},{public:'true'},{token:'private'}]){
    const bad=fixture(fields);
    await assert.rejects(bad.api.list());
    assert.equal(bad.sent.length,0);
  }
});

test('no POST retries or inferred success on failures, invalid IDs, substituted commits and timeout',async()=>{
  for(const edit of [f=>f.failDispatch=true,f=>f.dispatch=new Response(null,{status:204}),
    f=>f.dispatch=Response.json({workflow_run_id:'42'}),f=>f.run.id=12,f=>f.run.head_sha=other,
    f=>f.run.event='push',f=>f.run.conclusion='cancelled',f=>f.run.status='in_progress']){
    const f=fixture();
    edit(f);
    await assert.rejects(f.go(),e=>!e.message.includes('private')&&!e.message.includes('mock-token'));
    assert.equal(f.sent.filter(x=>x.method==='POST').length,1);
    if(f.run.status==='in_progress'){
      assert.equal(f.now,360000);
      assert.ok(f.progress.length>1);
    }
  }
});
