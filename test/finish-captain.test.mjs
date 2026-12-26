import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {finishCaptain} from '../tools/finish-captain.mjs';

const exec=promisify(execFile);
const target='public/app.js';
const content='export const greeting = "안녕";\n';

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'captain-finish-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const root=join(dir,'work'),remote=join(dir,'remote.git');
  await mkdir(root);
  const inherited=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  const run=async(args,env={})=>(await exec('git',args,{
    cwd:root,windowsHide:true,env:{...inherited,...env,GIT_CONFIG_NOSYSTEM:'1',
      GIT_CONFIG_GLOBAL:join(dir,'no-config'),GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'}
  })).stdout;
  const git=async(args,env)=>{
    if(args.join(' ').match(/^remote get-url (?:--push )?(?:--all )?origin$/))
      return 'https://github.com/userena/captain-agent.git\n';
    return run(args,env);
  };
  const write=(file,text)=>writeFile(join(root,file),text);
  const head=async()=>(await run(['rev-parse','HEAD'])).trim();
  const published=async()=>(await run(['--git-dir',remote,'rev-parse','refs/heads/main'])).trim();
  await run(['init','-q','-b','main']);
  await run(['config','user.name','Test']);
  await run(['config','user.email','test@example.invalid']);
  await run(['init','-q','--bare','-b','main',remote]);
  await run(['remote','add','origin',remote]);
  await mkdir(join(root,'public'));
  await mkdir(join(root,'node_modules'));
  await write(target,'');
  await write('public/other.js','');
  await run(['add','--',target,'public/other.js']);
  await run(['commit','-qm','Initial files']);
  await run(['push','-qu','origin','main']);
  const base=await head();
  await write(target,content);
  return {root,base,head,published,run,write,finish:opts=>finishCaptain({
    root,base,files:[target],git,message:'Make the greeting friendlier',verify:async()=>true,...opts
  })};
}

test('publishes the verified change to a local bare remote and preserves unrelated edits',async t=>{
  const f=await fixture(t);
  const alias=join(f.root,'..','short-work-path');
  await symlink(f.root,alias,'junction');
  await f.write('public/other.js','unrelated');
  let checks=0;
  await f.finish({root:alias,verify:async dir=>{
    checks++;
    assert.notEqual(dir,f.root);
    assert.equal(await readFile(join(dir,target),'utf8'),content);
    assert.equal(await readFile(join(dir,'public/other.js'),'utf8'),'');
    return true;
  }});
  assert.equal(checks,1);
  const head=await f.head();
  assert.notEqual(head,f.base);
  assert.equal(await f.published(),head);
  assert.equal((await f.run(['diff','--name-only',f.base,head])).trim(),target);
  assert.equal(await f.run(['show','HEAD:'+target]),content);
  assert.equal(await readFile(join(f.root,'public/other.js'),'utf8'),'unrelated');
  assert.equal((await f.run(['status','--porcelain'])).trimEnd(),' M public/other.js');
});

test('failed verification, an outdated task or an edit during verification cannot publish',async t=>{
  const f=await fixture(t);
  let checks=0;
  await assert.rejects(f.finish({base:'1'.repeat(40),verify:async()=>{checks++;return true}}));
  assert.equal(checks,0);
  await assert.rejects(f.finish({verify:async()=>{checks++;return false}}));
  assert.equal(checks,1);
  await assert.rejects(f.finish({verify:async()=>{
    checks++;
    await f.write(target,'changed in another window');
    return true;
  }}));
  assert.equal(checks,2);
  assert.equal(await f.head(),f.base);
  assert.equal(await f.published(),f.base);
  assert.equal(await readFile(join(f.root,target),'utf8'),'changed in another window');
  assert.equal(await f.run(['diff','--cached','--name-only']),'');
});

test('unowned files, credentials, personal data and unrelated paths cannot be published',async t=>{
  const f=await fixture(t);
  const stop=async opts=>assert.rejects(f.finish({verify:async()=>{throw Error('unexpected verification')},...opts}),err=>err.message!=='unexpected verification');
  await stop({excluded:[target]});
  for(const name of ['../app.js','server/.env.js','tools/../app.js','public/a.png','.github/workflows/windows.yml'])await stop({files:[name]});
  await f.write(target,'const key = "ghp_'+'w'.repeat(24)+'";');
  await stop({});
  await f.write(target,'// '+['user','example.com'].join('@'));
  await stop({});
  await f.write(target,'// '+[10,23,135,79].join('.'));
  await stop({});
  await f.write(target,content);
  await stop({message:['DESKTOP','MOCK123'].join('-')});
  assert.equal(await f.head(),f.base);
  assert.equal(await f.published(),f.base);
});

test('pre-staged work is never mixed into the next Captain commit',async t=>{
  const f=await fixture(t);
  await f.write('public/other.js','staged separately');
  await f.run(['add','--','public/other.js']);
  await assert.rejects(f.finish());
  assert.equal(await f.head(),f.base);
  assert.equal(await f.published(),f.base);
  assert.equal(await f.run(['show',':public/other.js']),'staged separately');
  assert.equal((await f.run(['diff','--cached','--name-only'])).trim(),'public/other.js');
});
