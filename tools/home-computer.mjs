// Captain Agent • opt-in home computer, Node.js 22+. No inbound listener.
// Run: node home-computer.mjs [config.json] [--project ABS_PATH]    Stop: Ctrl+C
// --project allows running that trusted package's test code as your user.
// Install dependencies yourself. npm offline mode does not sandbox test code.
import {execFile,spawn} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {request} from 'node:https';
import {isIPv4} from 'node:net';
import {availableParallelism,freemem,homedir,totalmem} from 'node:os';
import {posix,win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const jobId=value=>typeof value==='string'&&/^[0-9a-f]{32}$/.test(value);
const fatal=message=>Object.assign(new Error(message),{fatal:true});
const exec=promisify(execFile);
const common=['status','lock','louder','quieter','mute','playPause','browser','vscode','terminal','selfTest'];
const bundledConfig = null;

function connection(config){
  try{
    const {id,secret,url,ca}=config;
    if(Object.keys(config).length!==4||!jobId(id)||typeof secret!=='string'||!/^[0-9a-f]{64}$/.test(secret))throw 0;
    const home=new URL(url);
    const numeric=isIPv4(home.hostname)&&/^(10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(home.hostname);
    const named=home.port==='4378'&&/^captain-[0-9a-f]{12}\.local$/.test(home.hostname);
    if(!(numeric||named)||
       !['4377','4378'].includes(home.port)||home.protocol!=='https:'||![home.origin,home.origin+'/'].includes(url))throw 0;
    if(typeof ca!=='string'||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\n-----END CERTIFICATE-----$/.test(ca.trim()))throw 0;
    const cert=new X509Certificate(ca);
    if(!cert.ca)throw 0;
    return {id,secret,origin:home.origin,ca:cert.toString()};
  }catch{throw fatal('노트북에서 발급한 컴퓨터 설정 파일을 확인하세요.')}
}

// Only named, fixed OS commands exist. No message text, paths or parameters
// from the hub are passed to the operating system.
const appleScripts=new Map([
  ['lock','tell application "System Events" to keystroke "q" using {control down, command down}'],
  ['louder','set v to output volume of (get volume settings)\nif v > 95 then set v to 95\nset volume output volume (v + 5)'],
  ['quieter','set v to output volume of (get volume settings)\nif v < 5 then set v to 5\nset volume output volume (v - 5)'],
  ['mute','if output muted of (get volume settings) then\nset volume without output muted\nelse\nset volume with output muted\nend if'],
  ['playPause','tell application "Music" to playpause'],
]);
const bundles=new Map([
  ['terminal','com.apple.Terminal'],['browser','com.apple.Safari'],
  ['xcode','com.apple.dt.Xcode'],['vscode','com.microsoft.VSCode'],
]);

const windowsAPI=`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HomeKeys {
  [StructLayout(LayoutKind.Sequential)]
  struct Key {public ushort vk,scan; public uint flags,time; public UIntPtr extra;}
  // INPUT's union must be the size of MOUSEINPUT on both 32 and 64 bits.
  [StructLayout(LayoutKind.Sequential)]
  struct Input {public uint type; public Key key; public uint pad1,pad2;}
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("user32.dll")] static extern uint SendInput(uint n,Input[] inputs,int size);
  public static bool Press(ushort code) {
    var down=new Input{type=1,key=new Key{vk=code,flags=1}};
    var up=down; up.key.flags |= 2;
    return SendInput(2,new[]{down,up},Marshal.SizeOf(typeof(Input)))==2;
  }
}
'@
`;
const winCalls=new Map([['lock','LockWorkStation()'],['louder','Press(0xAF)'],
  ['quieter','Press(0xAE)'],['mute','Press(0xAD)'],['playPause','Press(0xB3)']]);

function windows(action,exists){
  const join=win32.join;
  const ps=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  if(winCalls.has(action))return [ps,['-NoProfile','-NonInteractive','-Command',
    windowsAPI+'if(-not [HomeKeys]::'+winCalls.get(action)+'){exit 1}']];
  const local=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local');
  const dirs=[process.env.ProgramFiles||'C:\\Program Files',process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)',join(local,'Programs')];
  if(action==='terminal'){
    const terminal=join(local,'Microsoft','WindowsApps','wt.exe');
    return exists(terminal)?[terminal,[],true]:[ps,['-NoProfile','-NoLogo'],true];
  }
  const apps=action==='vscode'?['Microsoft VS Code\\Code.exe']:
    ['Microsoft\\Edge\\Application\\msedge.exe','Google\\Chrome\\Application\\chrome.exe','Mozilla Firefox\\firefox.exe'];
  const file=apps.flatMap(name=>dirs.map(dir=>join(dir,name))).find(exists);
  if(!file)throw new Error();
  return [file,action==='browser'?['about:blank']:['--new-window'],true];
}

async function launch(file,args,options){
  if(!options.detached)return exec(file,args,options);
  await new Promise((resolve,reject)=>{
    const child=spawn(file,args,options);
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve()});
  });
}

export function homeArguments(args){
  const words=[...args];
  const config=words.length&&!words[0].startsWith('-')?words.shift():undefined;
  if(!words.length)return {config};
  if(words.length!==2||words[0]!=='--project'||!words[1])throw fatal('사용법은 node home-computer.mjs [config.json] [--project 절대경로] 입니다.');
  return {config,project:words[1]};
}

// Never look up npm in the project or on PATH. Pin the local manifest on
// launch and require a fresh opt-in if it changes while the helper is running.
function trustedProject(project,platform,node,fs){
  const path=platform==='win32'?win32:posix;
  try{
    if(typeof project!=='string'||!path.isAbsolute(project)||!path.basename(project)||
       /[\x00-\x1f]|^(?:\\\\|\/\/)/.test(project)||platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(project))throw 0;
    const cwd=fs.realpathSync(project);
    if(path.relative(project,cwd)||!path.basename(cwd)||!fs.lstatSync(cwd).isDirectory())throw 0;
    const manifest=path.join(cwd,'package.json');
    function read(){
      if(fs.realpathSync(project)!==cwd||fs.realpathSync(cwd)!==cwd)throw 0;
      const file=fs.lstatSync(manifest);
      if(!file.isFile()||file.size>512*1024)throw 0;
      return fs.readFileSync(manifest,'utf8');
    }
    const original=read();
    const script=JSON.parse(original.replace(/^\uFEFF/,'')).scripts?.test;
    if(typeof script!=='string'||!script.trim())throw 0;
    const bin=path.dirname(node);
    const prefix=platform==='win32'?bin:path.resolve(bin,'..','lib');
    const npm=path.join(prefix,'node_modules','npm','bin','npm-cli.js');
    if(!fs.lstatSync(npm).isFile())throw 0;
    return ()=>{
      if(read()!==original)throw new Error();
      return {cwd,args:[npm,'--offline','--ignore-scripts','--no-fund','--no-audit',
        '--update-notifier=false','--workspaces=false','test']};
    };
  }catch{throw fatal('신뢰하는 로컬 프로젝트의 절대경로, package.json의 test 스크립트와 Node.js에 포함된 npm을 확인하세요.')}
}

// npm starts a separate test process. Stop its tree on timeout or Ctrl+C.
function stopTree(child){
  if(!Number.isSafeInteger(child.pid)||child.pid<=1||child.exitCode!==null)return;
  if(process.platform==='win32'){
    const file=win32.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe');
    execFile(file,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,timeout:3000},
      error=>{if(error)child.kill('SIGKILL')});
  }else{
    try{process.kill(-child.pid,'SIGKILL')}catch{child.kill('SIGKILL')}
  }
}

export function runNodeCheck(file,args,{timeout,signal,...options},start=spawn,stop=stopTree){
  return new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const child=start(file,args,options);
    let done=false;
    function finish(ok){
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      if(ok)resolve();else reject(new Error());
    }
    function cancel(){
      if(done)return;
      finish(false);
      stop(child);
    }
    const timer=setTimeout(cancel,timeout);
    signal?.addEventListener('abort',cancel,{once:true});
    child.once('error',()=>finish(false));
    child.once('close',code=>finish(code===0));
  });
}

async function check(action,{platform,node,project,runCheck},signal){
  const self=action==='selfTest';
  if(self){
    const total=totalmem(),free=freemem();
    if(!(availableParallelism()>=1&&total>0&&free>=0&&free<=total&&
         Number.isFinite(Date.now())&&Number(process.versions.node.split('.')[0])>=22))throw new Error();
  }
  const {cwd,args}=self?{cwd:homedir(),args:['--check',fileURLToPath(import.meta.url)]}:project();
  const env={};
  for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP',
    'PATH','PATHEXT','HOME','USER','LANG','LC_ALL','TMPDIR'])if(process.env[key])env[key]=process.env[key];
  await runCheck(node,args,{cwd,env,signal,timeout:self?10000:120000,
    windowsHide:true,detached:platform==='darwin',shell:false,stdio:'ignore'});
  return self?'연결 프로그램 문법과 CPU, 메모리, 시계 점검을 통과했어요.':'등록한 프로젝트의 npm 테스트를 통과했어요.';
}

async function execute(action,platform,run,exists){
  if(action==='status'){
    const gib=n=>(n/1024**3).toFixed(1)+' GiB';
    return (platform==='win32'?'Windows':'macOS')+' 연결됨. 메모리 '+gib(totalmem())+' 중 '+gib(freemem())+' 사용 가능해요.';
  }
  const [file,args,gui]=platform==='win32'?windows(action,exists):bundles.has(action)
    ?['/usr/bin/open',['-b',bundles.get(action)]]:['/usr/bin/osascript',['-e',appleScripts.get(action)]];
  await run(file,args,{shell:false,cwd:homedir(),...(gui?{detached:true,stdio:'ignore'}:
    {windowsHide:true,timeout:10000,maxBuffer:16384})});
  if(action==='lock')return '화면 잠금을 요청했어요.';
  if(bundles.has(action))return '앱을 열도록 요청했어요.';
  if(action==='playPause'&&platform==='darwin')return '음악 앱에 재생 또는 일시 정지를 요청했어요.';
  return '미디어 제어를 요청했어요.';
}

async function exchange(connection,payload,send,signal){
  const body=JSON.stringify(payload);
  const deadline=AbortSignal.timeout(35000);
  const response=await new Promise((resolve,reject)=>{
    const req=send(connection.origin+'/api/home-poll',{
      method:'POST',agent:false,ca:connection.ca,rejectUnauthorized:true,
      signal:signal?AbortSignal.any([deadline,signal]):deadline,
      headers:{Origin:connection.origin,Authorization:'Bearer '+connection.secret,
        'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),'X-Captain-Agent':'1'},
    },resolve);
    req.once('error',reject);
    req.end(body);
  });
  if(response.statusCode!==200){
    response.destroy();
    if([401,403].includes(response.statusCode))throw fatal('연결이 해제됐어요. 노트북에서 등록과 집 Wi-Fi를 확인하세요.');
    throw new Error();
  }
  let size=0;
  const parts=[];
  for await(const chunk of response){
    if((size+=chunk.length)>8192)throw new Error();
    parts.push(chunk);
  }
  const data=JSON.parse(Buffer.concat(parts).toString('utf8'));
  if(data?.job!==null&&!jobId(data?.job?.id))throw new Error();
  return data.job;
}

export function createHomeComputer(config,{platform=process.platform,send=request,run=launch,exists=existsSync,
  project,node=process.execPath,fs={lstatSync,readFileSync,realpathSync},runCheck=runNodeCheck}={}){
  if(!['win32','darwin'].includes(platform))throw fatal('Windows 또는 macOS에서 실행하세요.');
  const hub=connection(config);
  const checks={platform,node,runCheck,project:project===undefined?null:trustedProject(project,platform,node,fs)};
  const actions=platform==='darwin'?[...common,'xcode']:[...common];
  if(checks.project)actions.push('projectTest');
  // Keep the last result until the next poll succeeds. A retried delivery
  // reuses its result instead of toggling a key for a second time.
  const completed=new Map();
  let result,pending;
  async function poll(signal){
    const job=await exchange(hub,{id:hub.id,platform,actions,result},send,signal);
    signal?.throwIfAborted();
    result=undefined;
    if(!job)return null;
    if(completed.has(job.id))return result=completed.get(job.id);
    let ok=false,reply='허용되지 않은 컴퓨터 작업이에요.';
    if(Object.keys(job).length===2&&actions.includes(job.action)){
      const test=job.action==='selfTest'||job.action==='projectTest';
      try{reply=await (test?check(job.action,checks,signal):execute(job.action,platform,run,exists));ok=true}
      catch{reply=test?'점검이나 테스트를 완료하지 못했어요. 해당 컴퓨터에서 확인하세요.':'컴퓨터에서 실행하지 못했어요. 앱 설치와 제어 권한을 확인하세요.'}
    }
    result=Object.freeze({id:job.id,ok,reply});
    completed.set(job.id,result);
    if(completed.size>128)completed.delete(completed.keys().next().value);
    return result;
  }
  return {poll(signal){return pending??=poll(signal).finally(()=>{pending=null})}};
}

async function main(){
  let client;
  try{
    const options=homeArguments(process.argv.slice(2));
    let config=options.config?null:bundledConfig;
    if(!config){
      const file=options.config||new URL('./config.json',import.meta.url);
      const info=lstatSync(file);
      if(!info.isFile()||info.size>16384)throw new Error();
      config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    }
    client=createHomeComputer(config,{project:options.project});
    if(options.project)console.log('프로젝트 테스트 허용 중 · 이 폴더의 npm test가 내 계정 권한으로 실행됩니다. 테스트 자체의 네트워크 접근은 제한되지 않습니다.');
  }catch(error){
    throw error.fatal?error:fatal('설정 파일을 확인하세요. 사용법은 node home-computer.mjs [config.json] [--project 절대경로] 입니다.');
  }
  console.log('Captain Agent · 이 창을 열어 둔 동안 원격 제어 요청을 받습니다. 종료하려면 Ctrl+C를 누르세요.');
  const stop=new AbortController();
  for(const name of ['SIGINT','SIGTERM'])process.once(name,()=>stop.abort());
  let retry=0;
  while(!stop.signal.aborted){
    try{
      const result=await client.poll(stop.signal);
      if(!retry||retry>1)console.log('노트북과 연결됐어요.');
      retry=1;
      if(result)console.log(result.reply);
      else await delay(500,undefined,{signal:stop.signal});
    }catch(error){
      if(stop.signal.aborted)break;
      if(error.fatal)throw error;
      if(retry<=1)console.error('노트북과 연결할 수 없어 집 Wi-Fi와 인증서를 다시 확인합니다.');
      retry=Math.min(30,Math.max(2,retry*2));
      await delay(retry*1000,undefined,{signal:stop.signal}).catch(()=>{});
    }
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  main().catch(error=>{console.error(error.fatal?error.message:'연결을 중단했어요.');process.exitCode=1});
}
