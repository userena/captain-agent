import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {basename} from 'node:path';
import test from 'node:test';
import {createReleaseCheck} from '../server/release-check.mjs';

const commit='ab'.repeat(20),short=commit.slice(0,12);
const name='captain-agent-'+short+'.zip';
const bytes=Buffer.concat([Buffer.from('504b0304','hex'),Buffer.alloc(32)]);
const hash=createHash('sha256').update(bytes).digest('hex');
const browser='test/browser.mjs',studio='test/studio-browser.mjs',pack='tools/package-release.mjs';
const paths=['test/a.test.mjs','test/한글.txt','test/b.test.mjs','test/helpers/skip.test.mjs',
  browser,studio,pack,'tools/home-computer.mjs'];
const entry=path=>'100644 blob '+commit+'\t'+path+'\0';

function fixture(){
  const commands=[],git=[],progress=[],reads=[];
  const state={head:commit,dirty:false,tree:paths.map(entry).join(''),zip:bytes,
    sidecar:hash+'  '+name+'\n',output:name+' 80 files '+hash+'\n'};
  async function execute(file,args,opts){
    assert.equal(opts.windowsHide,true);
    assert.equal(opts.shell,false);
    assert.ok(opts.timeout>0&&opts.timeout<=180000);
    assert.equal(opts.env.GIT_OPTIONAL_LOCKS,'0');
    assert.equal(opts.env.CAPTAIN_NO_SCREENSHOTS,'1');
    assert.equal(opts.env.NODE_OPTIONS,undefined);
    assert.equal(opts.env.RETELL_API_KEY,undefined);
    if(args[0]===state.fail)throw new Error('private stdout path secret');
    if(file==='git'){
      git.push(args);
      if(args[0]==='rev-parse')return {stdout:args[1]==='--show-prefix'?(state.prefix??''):' '+state.head+'\n'};
      if(args[0]==='status')return {stdout:state.dirty?'?? untracked\0':''};
      if(args[0]==='ls-tree'){
        assert.ok(args.includes(commit));
        return {stdout:state.tree};
      }
      assert.fail('unexpected Git command');
    }
    assert.equal(file,process.execPath);
    commands.push(args);
    state.after?.(args[0]);
    return {stdout:args[0]===pack?state.output:'private log data'};
  }
  const fs={
    async lstat(file){
      const key=basename(file);
      if(['test-results','release'].includes(key))return {isDirectory:()=>state.link!==key};
      return {isFile:()=>state.link!==key,size:key===name?bytes.length:state.sidecar.length};
    },
    async readFile(file){
      const key=basename(file);
      reads.push(key);
      if(key===name)return state.zip;
      if(key===name+'.sha256')return state.sidecar;
      assert.fail('unapproved file read');
    }
  };
  const check=createReleaseCheck({execute,fs});
  return {check,state,commands,git,progress,reads,run:(action='stage')=>check.run(action,commit,s=>progress.push(s))};
}

test('inspect returns only exact Git revision and status, rejecting parent repos and CLI errors',async()=>{
  const {check,state}=fixture();
  assert.deepEqual(await check.inspect(),{commit,clean:true});
  state.dirty=true;
  assert.deepEqual(await check.inspect(),{commit,clean:false});
  for(const change of [{head:'short'},{head:commit,prefix:'nested/'},{prefix:'',fail:'status'}]){
    Object.assign(state,change);
    await assert.rejects(check.inspect(),e=>/Git/.test(e.message)&&!/private|secret/.test(e.message));
  }
});

test('invalid actions, malformed or changed commits and dirty trees never launch node',async()=>{
  const {check,state,run,commands,git}=fixture();
  for(const [action,id] of [['push',commit],['stage','HEAD'],['test',short],['test',commit+'\n'],['test',[commit]]]){
    await assert.rejects(check.run(action,id));
  }
  assert.equal(git.length,0);
  state.head='b'.repeat(40);
  await assert.rejects(run(),/달라졌/);
  state.head=commit;state.dirty=true;
  await assert.rejects(run('test'),/달라졌/);
  assert.deepEqual(commands,[]);
});

test('only regular, explicitly tracked top-level tests run, without browser or packaging for test',async()=>{
  const f=fixture();
  const result=await f.run('test');
  assert.match(result,new RegExp(short+'.*2개'));
  assert.deepEqual(f.commands,[['--test','--test-concurrency=2',paths[0],paths[2]]]);
  assert.deepEqual(f.reads,[]);
  for(const tree of ['',entry('test/bad*.test.mjs'),entry('test/a.test.mjs').replace('100644','120000')]){
    const invalid=fixture();invalid.state.tree=tree;
    await assert.rejects(invalid.run('test'),/실행 파일/);
    assert.deepEqual(invalid.commands,[]);
  }
  const missing=fixture();
  missing.state.tree=entry('test/a.test.mjs');
  await assert.rejects(missing.run(),/실행 파일/);
  assert.deepEqual(missing.commands,[]);
});

test('stage executes both UI suites and packaging before verifying local ZIP and sidecar',async()=>{
  const f=fixture(),reply=await f.run();
  assert.deepEqual(f.commands.map(a=>a[0]),['--test',browser,studio,pack]);
  assert.equal(f.progress.length,6);
  assert.deepEqual(f.reads,[name,name+'.sha256']);
  assert.ok(reply.includes(name)&&reply.includes('SHA-256'));
  assert.doesNotMatch(reply,/private|test-results|배포 완료|secret/);
});

test('every subprocess failure is sanitized, halts the pipeline and releases the lock',async()=>{
  for(const command of ['--test',browser,studio,pack]){
    const f=fixture();f.state.fail=command;
    await assert.rejects(f.run(),e=>/실패/.test(e.message)&&!/private|secret/.test(e.message));
    assert.equal(f.commands.length,['--test',browser,studio,pack].indexOf(command));
    assert.deepEqual(f.reads,[]);
    f.state.fail=null;
    await f.run('test');
  }
});

test('suppress overlap, re-check HEAD before creating artifacts and after tests and packaging',async()=>{
  for(const at of ['--test',studio,pack]){
    const f=fixture();f.state.after=id=>{if(id===at)f.state.head='a'.repeat(40)};
    const pending=f.run(at==='--test'?'test':'stage');
    await assert.rejects(f.run(),/이미/);
    await assert.rejects(pending,/달라졌/);
    assert.equal(f.commands.at(-1)[0],at);
  }
  const dirty=fixture();
  dirty.state.after=id=>{if(id===studio)dirty.state.dirty=true};
  await assert.rejects(dirty.run(),/달라졌/);
  assert.equal(dirty.commands.at(-1)[0],studio);
});

test('never trust a mismatched, stale, missing, or linked release',async()=>{
  for(const patch of [{sidecar:''},{output:'private'},{output:'other.zip 20 files '+hash},{sidecar:hash+'  other.zip\n'},
    {zip:Buffer.alloc(bytes.length)},{zip:Buffer.concat([bytes.subarray(0,-1),Buffer.from('a')])},
    ...['test-results','release',name,name+'.sha256'].map(link=>({link}))]){
    const f=fixture();Object.assign(f.state,patch);
    await assert.rejects(f.run(),/체크섬/);
  }
});
