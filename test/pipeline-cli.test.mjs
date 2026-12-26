import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {discoverCli} from '../server/pipeline-cli.mjs';

const bin = join(tmpdir(),'captain-test-cli');
const name = provider => process.platform==='win32' ? provider+'.exe' : provider;
const env = {PATH:['.',resolve('.'),bin].join(delimiter), ANTHROPIC_API_KEY:'secret',
  GOOGLE_API_KEY:'private', NODE_OPTIONS:'--require=untrusted', GEMINI_API_KEY:'secret'};
const isFile = path => ['gemini','claude','codex'].some(p=>path===join(bin,name(p)));
const options = {env,isFile,geminiManaged:false};
function child(stdout) {
  return Object.assign(Promise.resolve({stdout:JSON.stringify(stdout)}), {child:{stdin:new PassThrough()}});
}

test('discovery checks for installed CLI files without running commands or exposing paths',async t=>{
  const execute=t.mock.fn(assert.fail);
  const {available,ask}=await discoverCli({...options,execute,isFile:path=>path.startsWith(bin) &&
    (path.endsWith('.cmd')||path.endsWith('.ps1')||path===join(bin,name('codex')))});
  assert.deepEqual(available,{gemini:false,claude:false,codex:true});
  for (const p of ['constructor','toString','gemini','claude']) await assert.rejects(ask(p,'test'));
  assert.equal(execute.mock.callCount(),0);
  const noPath=await discoverCli({env:{PATH:'.'+delimiter+resolve('.')},isFile:()=>true,execute});
  assert.deepEqual(noPath.available,{gemini:false,claude:false,codex:false});
  const managed=await discoverCli({env:{...env,GEMINI_CLI_SYSTEM_SETTINGS_PATH:'configured'},isFile,execute});
  assert.equal(managed.available.gemini,false);
  await assert.rejects(managed.ask('gemini','blocked'));
  assert.equal(execute.mock.callCount(),0);
});

test('CLI adapters isolate work, keep prompts on stdin, and accept only tool-free success',async t=>{
  const prompt='작업 & "이름" @private.txt';
  const signal = new AbortController().signal;
  const codex=t.mock.fn(async ()=>'코덱스');
  const execute=t.mock.fn((exe,args,opts)=>{
    assert.deepEqual(readdirSync(opts.cwd),[]);
    if (exe===join(bin,name('gemini'))) {
      const config=JSON.parse(readFileSync(opts.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH,'utf8'));
      assert.equal(config.hooksConfig.enabled,false);
      assert.equal(config.admin.mcp.enabled,false);
      assert.equal(config.admin.extensions.enabled,false);
      assert.equal(config.security.auth.enforcedType,'oauth-personal');
      assert.equal(opts.env.NO_BROWSER,'true');
      assert.equal(args[args.indexOf('--extensions')+1],'none');
      const policy=readFileSync(args[args.indexOf('--admin-policy')+1],'utf8');
      assert.match(policy,/toolName\s*=\s*"\*"/);
      assert.match(policy,/decision\s*=\s*"deny"/);
      return child({response:' 제미나이 ',stats:{tools:{totalCalls:0}}});
    }
    assert.equal(exe,join(bin,name('claude')));
    assert.equal(args[args.indexOf('--tools')+1],'');
    for (const option of ['--strict-mcp-config','--no-session-persistence','--disable-slash-commands','--safe-mode'])
      assert.ok(args.includes(option));
    return child({type:'result',subtype:'success',is_error:false,result:'클로드'});
  });
  const {available,ask}=await discoverCli({...options,execute,codex});
  assert.deepEqual(available,{codex:true,gemini:true,claude:true});
  assert.equal(await ask('claude',prompt,{signal}),'클로드');
  assert.equal(await ask('gemini',prompt,{signal}),'제미나이');
  assert.equal(await ask('codex',prompt,{signal}),'코덱스');
  assert.equal(codex.mock.calls[0].arguments[2].chatOnly,true);
  for(const {arguments:[exe,args,opts], result} of execute.mock.calls){
    assert.equal(opts.signal,signal);
    assert.equal(opts.shell,false);
    assert.equal(opts.windowsHide,true);
    assert.ok(opts.timeout > 0 && opts.timeout<=120000);
    assert.ok(!JSON.stringify(opts.env).includes('secret'));
    assert.equal(opts.env.GOOGLE_API_KEY,undefined);
    assert.equal(opts.env.NODE_OPTIONS,undefined);
    assert.ok(!args.join(' ').includes('이름'));
    const stdin=result.child.stdin.read().toString();
    assert.ok(stdin.includes('이름'));
    if(exe===join(bin,name('gemini')))assert.ok(!stdin.includes('@'));
    assert.ok(!existsSync(opts.cwd));
  }
});

test('npm shims are skipped in favor of a direct JS or native package entry',async t=>{
  const entry=join(bin,'node_modules','@google','gemini-cli','dist','index.js');
  const native=join(bin,'node_modules','@anthropic-ai','claude-code','bin','claude.exe');
  const execute=t.mock.fn(file=>child(file===native ?
    {type:'result',subtype:'success',is_error:false,result:'OK'} : {response:'OK',stats:{tools:{totalCalls:0}}}));
  const {ask}=await discoverCli({...options,isFile:p=>p===entry||p===native||p.endsWith('.cmd'),execute});
  assert.equal(await ask('gemini','검토'),'OK');
  const [exe,args,opts]=execute.mock.calls[0].arguments;
  assert.equal(exe,process.execPath);
  assert.equal(args[0],entry);
  assert.equal(opts.shell,false);
  assert.equal(await ask('claude','초안'),'OK');
  assert.equal(execute.mock.calls[1].arguments[0],native);
});

test('raw provider errors, tool activity, and cancelled runs never reach another stage',async t=>{
  for (const [p,response] of [['claude',{type:'result',is_error:true,result:'secret'}],
    ['gemini',{response:'secret',stats:{tools:{totalCalls:1}}}],['gemini',{error:'secret'}],['claude',null]]){
    const execute=t.mock.fn(()=>{if (!response) throw new Error('secret');return child(response)});
    const {ask}=await discoverCli({...options,execute});
    await assert.rejects(ask(p,'작업'),e=>!e.message.includes('secret'));
    assert.equal(execute.mock.callCount(),1);
    assert.ok(!existsSync(execute.mock.calls[0].arguments[2].cwd));
    await assert.rejects(ask(p,'작업',{signal:AbortSignal.abort()}),{name:'AbortError'});
    assert.equal(execute.mock.callCount(),1);
  }
});

test('bundled Gemini entry is discovered without invoking the Windows shim',async()=>{
  const cli=await discoverCli({...options,isFile:p=>p===join(bin,'node_modules','@google','gemini-cli','bundle','gemini.js')});
  assert.equal(cli.available.gemini,true);
});
