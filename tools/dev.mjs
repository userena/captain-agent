import {execFile,spawn} from 'node:child_process';
import {existsSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {locateCodex} from '../server/assistant.mjs';
import {discoverCli} from '../server/pipeline-cli.mjs';
import {tailnet} from '../server/away-devices.mjs';
import {requirePrivateScan} from '../server/git-privacy.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const win=process.platform==='win32';
const exec=promisify(execFile);
const system=process.env.SystemRoot||'C:\\Windows';
const wsl=join(system,'System32','wsl.exe');
const ts=join(process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe');
const agy=join(process.env.LOCALAPPDATA||homedir(),'agy','bin','agy.exe');
const options={cwd:root,timeout:18000,maxBuffer:2*1024*1024,shell:false,windowsHide:true};
const modes=['check','test','windows','linux','docker','setup','connect','demo','privacy','shell','dusklet'];

export function selectMode(args){
  if(!args.length)return 'check';
  if(args.length===1&&modes.includes(args[0]))return args[0];
  throw Error('명령 확인 · pang '+modes.join(' | '));
}

export function networkSummary(status,serve){
  const net=tailnet(status);
  const owned=Object.values(status.Peer??{}).filter(peer=>peer?.TailscaleIPs?.some(ip=>net.identity(ip)));
  if(!serve||typeof serve!=='object'||Array.isArray(serve))throw Error();
  const published=cfg=>Object.values(cfg?.AllowFunnel??{}).includes(true)||
    Object.values(cfg?.Foreground??{}).some(published)||Object.values(cfg?.Services??{}).some(published);
  return {peers:owned.length,https:net.https,publicSharing:published(serve),warned:!!status.Health?.length};
}

function run(file,args,cwd=root,env=process.env){
  return new Promise(resolve=>{
    const child=spawn(file,args,{cwd,env,shell:false,stdio:'inherit'});
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
}
async function linux(action){
  const args=['/usr/bin/python3','-I','-u','tools/linux-check.py',action];
  const env={...process.env};
  delete env.WSLENV;
  return win?run(wsl,['-d','Ubuntu','--cd',root,'--exec',...args],root,env):run(args[0],args.slice(1));
}
async function windows(){
  const report=await exec(process.execPath,['--test','--test-concurrency=2','--test-reporter=tap','test/*.test.mjs'],
    {...options,timeout:480000,maxBuffer:16*1024*1024}).catch(()=>null);
  const tests=Number(report?.stdout.match(/^# tests (\d+)\s*$/m)?.[1]);
  const passed=Number(report?.stdout.match(/^# pass (\d+)\s*$/m)?.[1]);
  const ok=tests>0&&tests===passed;
  console.log(ok?'Windows · '+passed+'개 통과':'Windows 검사 미통과 · npm test로 세부 결과를 확인하세요.');
  return ok;
}
async function privacy(){
  try{
    const result=await requirePrivateScan(root,'HEAD',{history:true});
    console.log('공개 전 검사 · 커밋 '+result.commits+'개 통과');
    return true;
  }catch{console.error('민감 정보 검사 미통과 · node tools/check-privacy.mjs --history HEAD로 확인하세요.');return false}
}
async function check(){
  if(!win)return linux('check');
  const {available}=await discoverCli();
  const agyOK=existsSync(agy)&&await exec(agy,['login','--status'],options).then(()=>true,()=>false);
  const google=existsSync(join(homedir(),'.gemini','oauth_creds.json'));
  console.log('Windows · Node '+process.version+' · Codex '+(available.codex?'설치됨':'확인 필요')+
    ' · Antigravity '+(agyOK?'로그인됨':'확인 필요')+' · Gemini '+(!available.gemini?'미설치':
    google?'로그인 기록 있음':agyOK?'CLI 설치됨, 팀 검토는 Antigravity 경유':'로그인 확인 필요'));
  let safe=true;
  try{
    const json=async args=>JSON.parse((await exec(ts,args,options)).stdout);
    const network=networkSummary(await json(['status','--json']),await json(['serve','status','--json']));
    console.log('Tailscale · 다른 본인 기기 '+network.peers+'대 온라인 · HTTPS '+(network.https?'사용 가능':'승인 필요')+
      ' · 공개 중계 '+(network.publicSharing?'켜짐':'꺼짐')+(network.warned?' · 상태 경고 확인 필요':''));
    safe=!network.publicSharing&&!network.warned;
  }catch{safe=false;console.log('Tailscale 상태 확인 필요')}
  const local=await linux('check');
  return local&&safe&&available.codex&&agyOK&&available.gemini;
}
export async function main(args){
  const mode=selectMode(args);
  if(mode==='privacy')return privacy();
  if(win&&!process.env.CODEX_APP_RUNTIME_CLI_PATH&&['check','connect'].includes(mode)){
    const cli=await locateCodex();
    if(cli)process.env.CODEX_APP_RUNTIME_CLI_PATH=cli;
  }
  if(mode==='check')return check();
  if(['setup','docker','linux'].includes(mode))return linux(mode);
  if(mode==='demo'||mode==='connect')return run(process.execPath,['tools/captain-pipeline.mjs',mode]);
  if(mode==='test'){
    const clean=await privacy();
    const native=!win||await windows();
    const other=await linux('both');
    return clean&&native&&other;
  }
  if(!win)throw Error('이 명령은 Windows 터미널에서 사용할 수 있어요.');
  if(mode==='windows')return windows();
  const folder=mode==='dusklet'?resolve(root,'../루시드 드림 위치'):root;
  if(!existsSync(join(folder,'.git')))throw Error('Git 프로젝트를 찾지 못했어요.');
  return run(wsl,['-d','Ubuntu','--cd',folder,'--exec','/bin/bash','-il'],folder);
}

if(process.argv[1]&&existsSync(process.argv[1])&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv.slice(2)).then(ok=>{if(!ok)process.exitCode=1}).catch(err=>{
    console.error(/^[가-힣]/.test(err.message)?err.message:'개발 도구를 실행할 수 없어요. pang check로 연결을 확인하세요.');
    process.exitCode=1;
  });
}
