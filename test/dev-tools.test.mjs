import assert from 'node:assert/strict';
import test from 'node:test';
import { createDevTools } from '../server/dev-tools.mjs';

const cwd = 'C:\\Code\\내 프로젝트';
const linuxPath = '/mnt/c/Code/내 프로젝트';
const id = 'a'.repeat(64);
const installed = {wt:'wt.exe',ps:'pwsh.exe',code:'Code.exe',wsl:'wsl.exe',ubuntu:'Ubuntu',running:true};

// All programs, file lookups and Docker responses are simulated.
function setup({apps=installed,offline=false,bootFailures=0,getRepo=()=>cwd,logs='',stderr=''}={}) {
  const calls=[],windows=[],waits=[];
  const tools = createDevTools({
    getRepo, detect:async()=>apps, root:async path=>path,
    sleep:async ms=>waits.push(ms),
    start:async (...args)=>windows.push(args),
    execute:async (file,args,timeout)=>{
      calls.push({file,args,timeout});
      if (args.includes('--version')) return {stdout:'Docker version 29.9.3, build test'};
      if (args.includes('version')) {
        if (offline || bootFailures-- > 0) throw new Error('private diagnostics');
        return {stdout:'29.9.3'};
      }
      if (args.includes('ls')) {
        const directory = file===installed.wsl ? linuxPath : cwd;
        return {stdout:[
          [id,'project-db','running','postgres:16',directory],
          ['b'.repeat(64),'other','running','redis:7',directory + '/other'],
          ['bad','unknown','running','unknown',directory],
        ].map(item=>JSON.stringify(item)).join('\n')};
      }
      if (args.includes('logs')) return {stdout:logs,stderr};
      return {stdout:id};
    },
  });
  return {tools,windows,calls,waits};
}

test('GUI actions always use the owner-configured project and fixed arguments',async()=>{
  const {tools,calls,windows}=setup({apps:{...installed,desktop:'desktop.exe'}});
  for(const op of ['terminal','vscode','ubuntu','dockerOpen']) {
    await tools({op,path:'C:\\Wrong',command:'unsafe'});
  }
  assert.deepEqual(windows,[
    ['wt.exe',['-w','new','-d',cwd,'pwsh.exe','-NoLogo','-NoProfile'],cwd],
    ['Code.exe',['--new-window',cwd],cwd],
    ['wt.exe',['-w','new','-d',cwd,'wsl.exe','-d','Ubuntu','--cd',cwd],cwd],
    ['desktop.exe',[],cwd],
  ]);
  await assert.rejects(tools({op:'exec'}));
  assert.equal(calls.length,0);
});

test('invalid owner paths never launch a terminal', async()=>{
  for (const path of ['', 'relative', 'C:\\project;new-tab', '\\\\host\\share']) {
    const start=()=>assert.fail('no application should be started');
    const tools=createDevTools({getRepo:()=>path,detect:async()=>installed,start});
    await assert.rejects(tools({op:'terminal'}),/Git/);
  }
});

test('only the fixed Ubuntu Unix socket and exact project label can select containers',async()=>{
  const {tools,calls}=setup({apps:{...installed,docker:'docker.exe'}});
  const state=await tools({op:'dockerList',host:'tcp://example.invalid',repo:'C:\\Wrong'});
  assert.ok(state.docker && state.engine);
  assert.deepEqual(state.containers,[{id,name:'project-db',state:'running',image:'postgres:16'}]);
  for(const {file,args} of calls) {
    assert.equal(file,'wsl.exe');
    assert.ok(args.includes('/usr/bin/docker'));
    assert.equal(args[args.indexOf('--host')+1],'unix:///var/run/docker.sock');
  }
  assert.ok(calls.at(-1).args.includes('label=com.docker.compose.project.working_dir=' + linuxPath));
});

test('a stopped engine never triggers startup and an idle distro is not launched',async()=>{
  const {tools,calls}=setup({offline:true});
  const status=await tools({op:'status'});
  assert.equal(status.docker,true);
  assert.equal(status.engine,false);
  await assert.rejects(tools({op:'dockerStart',id,confirm:true}),/엔진/);
  assert.ok(calls.every(({args})=>!args.includes('start')));
  const idle=setup({apps:{...installed,running:false}});
  assert.equal((await idle.tools({op:'status'})).engine,false);
  for(const op of ['dockerLogs','dockerStart','dockerStop','dockerRestart'])
    await assert.rejects(idle.tools({op,id,confirm:true}),/Ubuntu/);
  assert.equal(idle.calls.length,0);
});

test('explicit cold listing waits only for the selected Ubuntu daemon using its fixed socket',async()=>{
  const apps={...installed,ubuntu:'Ubuntu-24.04',running:false};
  const {tools,calls,windows,waits}=setup({apps,bootFailures:2});
  const s=await tools({op:'dockerList',distro:'Other',host:'other'});
  assert.ok(s.engine && s.containers.length===1);
  assert.equal(windows.length,0);
  assert.equal(waits.length,2);
  const prefix=['-d',apps.ubuntu,'--cd','/','--exec','/usr/bin/env','-i','HOME=/nonexistent',
    'PATH=/usr/bin:/bin','/usr/bin/docker','--host','unix:///var/run/docker.sock'];
  for(const {file,args} of calls){
    assert.equal(file,apps.wsl);
    assert.deepEqual(args.slice(0,prefix.length),prefix);
  }
  assert.deepEqual(calls.map(c=>c.args[prefix.length]),['--version','version','version','version','container']);
  assert.equal(calls.at(-1).args[prefix.length+1],'ls');
  const stalled=setup({apps,offline:true});
  await assert.rejects(stalled.tools({op:'dockerList'}),/Docker 엔진/);
  assert.equal(stalled.calls.length,6);
  assert.ok(stalled.calls.slice(1).every(c=>c.timeout===2000 && c.args.includes('version')));
});

test('an idle distro stays idle with a healthy Windows engine, and can wake if the pipe is down',async()=>{
  const apps={...installed,running:false,docker:'docker.exe'};
  const ready=setup({apps});
  assert.ok((await ready.tools({op:'dockerList'})).engine);
  assert.ok(ready.calls.every(c=>c.file===apps.docker&&c.args[1]==='npipe:////./pipe/docker_engine'));
  const fallback=setup({apps,bootFailures:1});
  assert.ok((await fallback.tools({op:'dockerList'})).engine);
  assert.deepEqual(fallback.calls.map(c=>c.file),[apps.docker,apps.wsl,apps.wsl,apps.wsl]);
});

test('confirmed changes require a currently listed full ID and cannot cross a project switch',async()=>{
  const {tools,calls}=setup();
  for(const invalid of ['b'.repeat(64),id.slice(0,10),'--help','../abc']) {
    await assert.rejects(tools({op:'dockerStop',id:invalid,confirm:true}));
  }
  await assert.rejects(tools({op:'dockerStop',id,confirm:'true'}));
  assert.ok(calls.every(({args})=>!args.includes('stop')));
  for(const action of ['Start','Stop','Restart']) {
    await tools({op:'docker'+action,id,confirm:true});
    assert.deepEqual(calls.at(-1).args.slice(-3),['container',action.toLowerCase(),id]);
  }
  let i=0;
  const swap=setup({getRepo:()=>i++ ? cwd + '2' : cwd});
  await assert.rejects(swap.tools({op:'dockerStart',id,confirm:true}),/바뀌/);
  assert.ok(swap.calls.every(({args})=>!args.includes('start')));
});

test('Windows fallback uses the local named pipe, redacts log lines and caps output',async()=>{
  const {tools,calls}=setup({
    apps:{docker:'docker.exe'},
    logs:'safe text\n'.repeat(450)+'Authorization: Bearer leak\npassword=leak\nhttps://user:leak@example.org/\n',
    stderr:'x-api-key: leak\n정상 응답',
  });
  const {logs}=await tools({op:'dockerLogs',id});
  assert.ok(logs.length<=4000);
  assert.doesNotMatch(logs,/leak/);
  assert.match(logs,/정상 응답/);
  assert.ok(calls.every(({args})=>args[1]==='npipe:////./pipe/docker_engine'));
  assert.deepEqual(calls.at(-1).args.slice(-5),['container','logs','--tail','60',id]);
});
