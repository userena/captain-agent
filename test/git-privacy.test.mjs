import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {privacyKinds,privateFile,requirePrivateScan,scanGit} from '../server/git-privacy.mjs';
import {fileURLToPath} from 'node:url';

if(process.env.GITHUB_ACTIONS==='true'){
  test('GitHub checks the exact checked-out revision before packaging',async()=>{
    const root=fileURLToPath(new URL('../',import.meta.url));
    const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
    assert.ok(head===process.env.GITHUB_SHA);
    await requirePrivateScan(root,head);
  });
}

const githubKey=['ghp','R8jf3pLw4'.repeat(4)].join('_');
const googleKey=['AI','za','P2bL4rf'.repeat(5)].join('');
const openaiKey=['sk','proj','Z6xkJ2mQa'.repeat(9)].join('-');
const address=[10,42,73,91].join('.');
const device=['DESKTOP','LX7Q4WY'].join('-');
const profile=['C:','Users','private-profile','Documents'].join('\\');

async function repository(t){
  const root=await mkdtemp(join(tmpdir(),'captain-privacy-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  Object.assign(env,{GIT_CONFIG_GLOBAL:join(root,'no-config'),GIT_CONFIG_NOSYSTEM:'1',
    GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'});
  const git=(args,input)=>execFileSync('git',args,{cwd:root,windowsHide:true,env,input,encoding:'utf8'}).trim();
  git(['init','-q','-b','main']);
  git(['config','user.name','Test']);
  git(['config','user.email','test@example.invalid']);
  const stage=async(file,content)=>{
    await writeFile(join(root,file),content);
    git(['add','-f','--',file]);
  };
  const commit=message=>git(['commit','-q','-F','-'],message);
  const tree=()=>git(['write-tree']);
  return {root,stage,commit,tree};
}

function checkRedaction(report,...values){
  const serialized=JSON.stringify(report);
  for(const value of values)assert.ok(!serialized.includes(value),'A private value appeared in the scan report');
  for(const finding of report.findings){
    assert.deepEqual(Object.keys(finding).sort(),['file','kind','line']);
    assert.match(finding.kind,/[가-힣]/);
  }
}

test('privacy checks detect credentials and device details without returning their values',()=>{
  const samples={
    githubKey,googleKey,openaiKey,address,device,profile,
    mac:['d4','8e','76','5f','a1','0b'].join(':'),
    macProfile:['','Users','private-profile','Desktop'].join('/'),
    deviceId:JSON.stringify({deviceId:['private','hardware',42].join('-')}),
    vpnName:['workstation','private-network','ts','net'].join('.'),
    vpnAddress:[100,93,21,42].join('.'),
    pairing:JSON.stringify({pairingCode:['123','456'].join('')}),
    token:JSON.stringify({token:'x'.repeat(32)}),
    signedLink:'https://example.invalid/?sig='+'a'.repeat(30),
  };
  for(const [label,value] of Object.entries(samples)){
    const kinds=privacyKinds(value);
    assert.ok(Array.isArray(kinds)&&kinds.length>0,label);
    assert.ok(kinds.every(kind=>/[가-힣]/.test(kind)&&!kind.includes(value)),label);
  }
});

test('references, loopback and documentation examples remain usable',()=>{
  for(const text of ['process.env.OPENAI_API_KEY','http://localhost:1234',
    [127,0,0,1].join('.'),[192,0,2,42].join('.'),'test@example.invalid','https://github.com/example/project']){
    assert.deepEqual(privacyKinds(text),[]);
  }
  for(const file of ['.env','.env.example','server/.env.local','.local/replies/message.txt','config/private.pem']){
    assert.equal(privateFile(file),true,file);
  }
  for(const file of ['server/runtime.mjs','test/git-privacy.test.mjs']){
    assert.equal(privateFile(file),false,file);
  }
});

test('history detects a removed credential and a separate private commit message',async t=>{
  const {root,stage,commit}=await repository(t);
  await stage('notes.md','draft\n'+githubKey+'\n');
  commit('Draft notes');
  await stage('notes.md','revised\n');
  commit('Revise notes\n\n'+device);
  await stage('notes.md','final\n');
  commit('Complete notes');
  const current=await scanGit(root,'HEAD');
  assert.equal(current.files,1);
  assert.deepEqual(current.findings,[]);
  const history=await scanGit(root,'HEAD',{history:true});
  checkRedaction(history,githubKey,device,'Draft notes','Revise notes');
  assert.equal(history.commits,3);
  assert.equal(history.blobs,3);
  assert.ok(history.findings.some(f=>f.file==='notes.md'&&f.line===2&&privacyKinds(githubKey).includes(f.kind)));
  assert.ok(history.findings.some(f=>privacyKinds(device).includes(f.kind)));
});

test('private paths are checked even when a safe filename has the same blob',async t=>{
  const {root,stage,commit}=await repository(t);
  await stage('README.md','shared\n');
  commit('Initial file');
  await stage('config.pem','shared\n');
  commit('Duplicate content');
  for(const history of [false,true]){
    const report=await scanGit(root,'HEAD',{history});
    assert.equal(report.blobs,1);
    assert.ok(report.findings.some(f=>f.line===0));
    checkRedaction(report,'shared','config.pem');
  }
});

test('a sensitive filename stays hidden when the contents also trigger a finding',async t=>{
  const {root,stage,tree}=await repository(t);
  await stage(device+'.txt',openaiKey+'\n');
  const report=await scanGit(root,tree());
  checkRedaction(report,device,openaiKey);
  assert.ok(report.findings.some(f=>f.line===0));
  assert.ok(report.findings.some(f=>f.line===1&&privacyKinds(openaiKey).includes(f.kind)));
});

test('staged tree and proposed commit message are checked independently of the working copy',async t=>{
  const {root,stage,tree}=await repository(t);
  await stage('app.js','clean\n');
  const clean=tree();
  await stage('app.js',googleKey+'\n');
  const staged=tree();
  await writeFile(join(root,'app.js'),'clean\n');
  assert.deepEqual((await scanGit(root,clean)).findings,[]);
  const report=await scanGit(root,staged);
  checkRedaction(report,googleKey);
  assert.ok(report.findings.some(f=>f.file==='app.js'&&f.line===1));
  const proposed=await scanGit(root,clean,{message:'Update app\n\n'+address});
  checkRedaction(proposed,address,'Update app');
  assert.ok(proposed.findings.some(f=>privacyKinds(address).includes(f.kind)));
});
