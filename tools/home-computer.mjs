// Captain Agent • opt-in home computer, Node.js 22+. No inbound listener.
// Run: node home-computer.mjs [config.json]    Stop: Ctrl+C
import {execFile,spawn} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {existsSync,lstatSync,readFileSync} from 'node:fs';
import {request} from 'node:https';
import {isIPv4} from 'node:net';
import {freemem,homedir,totalmem} from 'node:os';
import {win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const jobId=value=>typeof value==='string'&&/^[0-9a-f]{32}$/.test(value);
const fatal=message=>Object.assign(new Error(message),{fatal:true});
const exec=promisify(execFile);
const common=['status','lock','louder','quieter','mute','playPause','browser','vscode','terminal'];
const bundledConfig = null;

function connection(config){
  try{
    const {id,secret,url,ca}=config;
    if(Object.keys(config).length!==4||!jobId(id)||typeof secret!=='string'||!/^[0-9a-f]{64}$/.test(secret))throw 0;
    const home=new URL(url);
    if(!isIPv4(home.hostname)||!/^(10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(home.hostname)||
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

export function createHomeComputer(config,{platform=process.platform,send=request,run=launch,exists=existsSync}={}){
  if(!['win32','darwin'].includes(platform))throw fatal('Windows 또는 macOS에서 실행하세요.');
  const hub=connection(config);
  const actions=platform==='darwin'?[...common,'xcode']:common;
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
      try{reply=await execute(job.action,platform,run,exists);ok=true}
      catch{reply='컴퓨터에서 실행하지 못했어요. 앱 설치와 제어 권한을 확인하세요.'}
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
    let config=process.argv[2]?null:bundledConfig;
    if(!config){
      const file=process.argv[2]||new URL('./config.json',import.meta.url);
      const info=lstatSync(file);
      if(process.argv.length>3||!info.isFile()||info.size>16384)throw new Error();
      config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    }
    client=createHomeComputer(config);
  }catch(error){
    throw error.fatal?error:fatal('설정 파일을 확인하세요. 사용법은 node home-computer.mjs [config.json] 입니다.');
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
