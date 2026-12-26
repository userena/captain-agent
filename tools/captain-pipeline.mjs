import {runDusklet} from './dusklet.mjs';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {statfs} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createRegistry,devices,localMachine,tailnet} from '../server/away-devices.mjs';
import {createWorkspace} from '../server/away.mjs';
import {discoverCli} from '../server/pipeline-cli.mjs';
import {createPipeline} from '../server/pipeline.mjs';

const directory=fileURLToPath(new URL('../.local/',import.meta.url));
const usage='node tools/captain-pipeline.mjs status | quota dusklet | status dusklet | verify dusklet | gate dusklet | watch dusklet | terminal dusklet | ubuntu dusklet | dockerList dusklet | run-api dusklet --send | run-codex dusklet --send | demo | local | serve | connect | preview <agent|dusklet> | run <agent|dusklet> --send';
const run=promisify(execFile);
const cli=join(process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe');
const safe={timeout:10000,maxBuffer:2*1024*1024,windowsHide:true,shell:false};
async function network() {
  if (process.platform!=='win32') throw new Error();
  const {stdout}=await run(cli,['status','--json'],{...safe,timeout:4000});
  return tailnet(JSON.parse(stdout));
}

export async function checkConnect(net,execute=run){
  if(!net?.https)throw Error('Tailscale 관리 화면에서 HTTPS 사용을 먼저 확인해 주세요. 인증서 발급 시 기기 이름이 공개 기록에 남을 수 있어요.');
  const shell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const check="$ErrorActionPreference='Stop'; $ports=443,4380,4381; "+
    "$tcp=Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in $ports }; "+
    "$udp=Get-NetUDPEndpoint | Where-Object { $_.LocalPort -in $ports }; "+
    "if(!$tcp -and !$udp){'free'}";
  const listeners=await execute(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',check],safe)
    .catch(()=>null);
  if(listeners?.stdout?.trim()!=='free')throw Error('연결에 쓸 포트가 사용 중이거나 상태를 확인할 수 없어요.');
  const config=await execute(cli,['serve','status','--json'],safe)
    .then(({stdout})=>JSON.parse(stdout)).catch(()=>null);
  if(!config||Array.isArray(config)||typeof config!=='object'||Object.keys(config).length)
    throw Error('기존 Tailscale 중계 설정이 있거나 비어 있는지 확인할 수 없어요. 기존 설정은 그대로 두었어요.');
}

export function foreground(tty,launch=spawn,events=process){
  const child=launch(cli,['serve','http://127.0.0.1:4380'],{
    shell:false,windowsHide:true,detached:false,stdio:['ignore',process.stdout,process.stdout]
  });
  let stopped=false,failed=false;
  const close=()=>tty.close();
  const signals=['SIGINT','SIGTERM','SIGBREAK','SIGHUP'];
  const kill=()=>{if(!child.killed&&child.exitCode===null&&child.signalCode===null)child.kill()};
  const early=()=>{
    if(!stopped){failed=true;close()}
  };
  const done=new Promise(resolve=>child.once('close',()=>{early();resolve()}));
  child.on('error',early);
  for(const signal of signals)events.once(signal,close);
  events.once('exit',kill);
  return async()=>{
    stopped=true;
    kill();
    await done;
    events.off('exit',kill);
    for(const signal of signals)events.off(signal,close);
    if(failed)throw Error('Tailscale 중계가 종료되어 기기 연결을 멈췄어요.');
  };
}

async function space() {
  const fs=await statfs(process.env.SystemRoot||directory);
  return fs.bavail*fs.bsize;
}

function registry() {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const path=join(directory,'away-devices.json');
  let saved=[];
  try {saved=JSON.parse(readFileSync(path,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
  return createRegistry({saved,save(list){
    const tmp=join(directory,randomUUID()+'.tmp');
    writeFileSync(tmp,JSON.stringify(list),{flag:'wx',mode:0o600,flush:true});
    renameSync(tmp,path);
  }});
}

async function serve(mode) {
  const remote=mode!=='local';
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('기기 등록은 노트북의 대화형 터미널에서만 시작할 수 있어요.');
    process.exitCode=1;
    return;
  }
  const net=remote?await network().catch(()=>null):null;
  const authority=net?.host;
  if (remote && !authority) {
    console.error('등록된 Tailscale 개인 기기와 연결을 확인할 수 없어 원격 서비스를 시작하지 않았어요.');
    process.exitCode=1;
    return;
  }
  if(mode==='connect'){
    try{await checkConnect(net)}catch(error){
      console.error(error.message);
      process.exitCode=1;
      return;
    }
  }
  const sessions=registry();
  const workspace=createWorkspace({registry:sessions,discover:discoverCli,space});
  const servers=[];
  async function listen(port,options) {
    const server=createServer({maxHeaderSize:8192,headersTimeout:10000,requestTimeout:15000},workspace(options));
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    servers.push(server);
  }
  let tty,stop;
  try {
    await listen(4381);
    if(remote)await listen(4380,{network,authority});
    tty=createInterface({input:process.stdin,output:process.stdout,historySize:0});
    if(mode==='connect')stop=foreground(tty);
    console.log('Windows 전용 http://127.0.0.1:4381/  ·  pair windows');
    if(remote) {
      console.log('사설망용 중계 준비 · Tailscale Serve 연결 후 https://'+authority+'/');
      console.log('pair <macbook|ipad1|ipad2|phone> [해당 기기의 Tailscale IP]');
      console.log('같은 운영체제의 기기가 한 대만 온라인일 때 주소를 생략할 수 있어요. 아이폰과 아이패드는 같은 종류로 봐요.');
    }
    console.log('list · revoke <기기> · exit');
    for await (const line of tty) {
      const [op,slot,ip,...rest]=line.trim().split(/\s+/);
      try {
        if (op==='exit' && !slot) break;
        if (op==='list' && !slot) {
          console.log(sessions.active().join(', ')||'등록 기기 없음');
          continue;
        }
        if (!Object.hasOwn(devices,slot) || rest.length) throw new Error();
        if (op==='revoke' && !ip) {
          sessions.revoke(slot);
          console.log(devices[slot]+' 연결 해제');
          continue;
        }
        if (op!=='pair') throw new Error();
        let id;
        if (slot==='windows' && !ip) id=localMachine;
        else if (remote && slot!=='windows') {
          const current=await network();
          if(tty.closed)break;
          if (current.host!==authority) throw new Error();
          id=current.pairingIdentity(slot,ip);
          if(!id&&!ip){
            console.error('기기 한 대를 특정하지 못했어요. 연결할 기기의 Tailscale IP를 뒤에 적어 주세요.');
            continue;
          }
        }
        const code=sessions.issue(slot,id);
        console.log(devices[slot]+' · 5분간 한 번만 사용 · '+code);
      } catch { console.error('기기 이름과 사설망 주소, 온라인 상태, 기존 등록을 확인하세요.'); }
    }
  } finally {
    tty?.close();
    process.stdin.unref?.();
    const stopping=stop?.();
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
    try{await stopping}catch(error){console.error(error.message);process.exitCode=1}
  }
}

async function main([op='status',project,flag,...rest]) {
  if (rest.length) throw new Error();
  if(project==='dusklet'&&op!=='preview') return runDusklet(op,flag);
  if (op==='status' && !project) {
    const {available}=await discoverCli();
    let vpn=false;
    try {await network();vpn=true;} catch { /* No connection, no network changes. */ }
    return {available,vpn,freeMiB:Math.floor(await space()/1048576)};
  }
  if (op==='demo' && !project) {
    const calls=[];
    const pipeline=createPipeline({available:{codex:true,gemini:true,claude:true},
      ask:async provider=>{calls.push(provider);return '모의 응답';}});
    for (const target of ['dusklet','agent']) {
      const result=await pipeline({project:target,task:'로컬 연결 시험',confirm:true});
      if (result.state!=='completed') throw new Error();
    }
    return {simulation:true,externalCalls:0,projects:['dusklet','agent'],calls};
  }
  if (['local','serve','connect'].includes(op) && !project && !flag) return serve(op);
  if (!(op==='preview' && flag===undefined || op==='run' && flag==='--send') ||
      !['dusklet','agent'].includes(project)) {
    console.error(usage);
    process.exitCode=2;
    return;
  }
  if (process.stdin.isTTY) console.error('작업 한 줄을 입력하세요. 비밀 정보는 넣지 마세요.');
  const input=createInterface({input:process.stdin,crlfDelay:Infinity,historySize:0});
  let task='';
  for await (const line of input) {
    task+=(task?'\n':'')+line;
    if (task.length>1200) throw new Error();
    if (process.stdin.isTTY) break;
  }
  const pipeline=createPipeline(await discoverCli());
  const result=await pipeline({project,task,confirm:op==='run'});
  if (result.state==='blocked') process.exitCode=3;
  return result;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))try {
  const result=await main(process.argv.slice(2));
  if (result) console.log(JSON.stringify(result,null,2));
} catch {
  console.error('시작 또는 처리에 실패했어요. 입력, 설치 상태, 사설망 연결과 저장 공간을 확인하세요.');
  process.exitCode=1;
}
