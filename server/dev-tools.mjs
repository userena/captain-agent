import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const label = 'com.docker.compose.project.working_dir';
const fullId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const actions = new Map([['dockerStart','start'],['dockerStop','stop'],['dockerRestart','restart']]);
const gui = ['vscode','ubuntu','terminal','dockerOpen'];
const appPath = (...paths) => paths.find(file => existsSync(file));
function terminalPath(local){
  const file=win32.join(local,'Microsoft','WindowsApps','wt.exe');
  // Windows can launch an app execution alias even when stat cannot follow it.
  try{return existsSync(file)||lstatSync(file).isSymbolicLink()?file:undefined}
  catch{return undefined}
}

async function run(file,args,timeout = 8000) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:DOCKER_|WSLENV|ELECTRON_RUN_AS_NODE)/i.test(key)));
  return exec(file,args,{windowsHide:true,shell:false,timeout,maxBuffer:256*1024,env});
}

async function discover() {
  if (process.platform !== 'win32') return {};
  const local = win32.join(homedir(),'AppData','Local');
  const system = win32.join(process.env.SystemRoot || 'C:\\Windows','System32');
  const programs = process.env.ProgramFiles || 'C:\\Program Files';
  const desktop = [win32.join(programs,'Docker','Docker'),win32.join(local,'Programs','DockerDesktop')];
  const apps = {
    wt:terminalPath(local),
    ps:appPath(win32.join(system,'WindowsPowerShell','v1.0','powershell.exe')),
    code:appPath(win32.join(local,'Programs','Microsoft VS Code','Code.exe'),win32.join(programs,'Microsoft VS Code','Code.exe')),
    desktop:appPath(...desktop.map(root => win32.join(root,'Docker Desktop.exe'))),
    docker:appPath(...desktop.map(root => win32.join(root,'resources','bin','docker.exe'))),
    wsl:appPath(win32.join(system,'wsl.exe')),
  };
  if (apps.wsl) {
    // Listing distributions does not open a terminal or start an Ubuntu instance.
    const list = async running => {
      const { stdout } = await run(apps.wsl,['--list',...(running ? ['--running'] : []),'--quiet']);
      return stdout.replace(/[\0\uFEFF]/g,'').split(/\r?\n/).map(s=>s.trim());
    };
    try {
      const distros = (await list(false)).filter(name => /^Ubuntu(?:-\d{2}\.\d{2})?(?:-LTS)?$/i.test(name));
      apps.ubuntu = distros.find(name=>name === 'Ubuntu') || distros[0];
      apps.running = !!apps.ubuntu && (await list(true)).includes(apps.ubuntu);
    } catch { /* WSL may be present without an installed distribution. */ }
  }
  return apps;
}

async function launch(file,args,cwd) {
  await new Promise((resolve,reject) => {
    const child = spawn(file,args,{cwd,detached:true,stdio:'ignore',shell:false,windowsHide:false});
    child.once('error',reject);
    child.once('spawn',() => { child.unref(); resolve(); });
  });
}

async function repository(path) {
  try {
    if (!/^[a-z]:[\\/]/i.test(path) || /[\x00-\x1f;&|<>%"$!^`]/.test(path) || path.slice(2).includes(':')) throw new Error();
    const cwd = await realpath(path);
    if (win32.relative(path,cwd) || !win32.basename(cwd) || !(await lstat(cwd)).isDirectory()) throw new Error();
    const git = await lstat(win32.join(cwd,'.git'));
    if (!git.isDirectory() && !git.isFile()) throw new Error();
    return cwd;
  } catch { throw new Error('PC 설정에 등록한 Git 프로젝트 폴더를 확인해 주세요.'); }
}

export async function openDeveloperCli(op,repo,codex,{start=launch,root=repository,installed=existsSync,terminal=terminalPath}={}){
  const local=win32.join(homedir(),'AppData','Local');
  const wt=terminal(local);
  const gemini=win32.join(homedir(),'AppData','Roaming','npm','node_modules','@google','gemini-cli');
  let command;
  if(op==='codexCli'&&codex&&win32.basename(codex).toLowerCase()==='codex.exe')command=[codex];
  if(op==='agyCli')command=[win32.join(local,'agy','bin','agy.exe')];
  if(op==='geminiCli'){
    const bundle=win32.join(gemini,'bundle','gemini.js');
    command=[process.execPath,installed(bundle)?bundle:win32.join(gemini,'dist','index.js')];
  }
  if(!wt||!command||!command.every(path=>!/[;\r\n"]/.test(path)&&installed(path)))
    throw Error('노트북에서 CLI 설치와 Windows 터미널을 확인해 주세요.');
  const cwd=await root(repo);
  await start(wt,['-w','new','-d',cwd,...command],cwd);
}

async function openApp(apps,op,cwd,start) {
  const openTerminal = (file,args) => apps.wt
    ? start(apps.wt,['-w','new','-d',cwd,file,...args],cwd) : start(file,args,cwd);
  try {
    if (op === 'terminal' && apps.ps) await openTerminal(apps.ps,['-NoLogo','-NoProfile']);
    else if (op === 'ubuntu' && apps.ubuntu) await openTerminal(apps.wsl,['-d',apps.ubuntu,'--cd',cwd]);
    else if (op === 'vscode' && apps.code) await start(apps.code,['--new-window',cwd],cwd);
    else if (op === 'dockerOpen' && apps.desktop) await start(apps.desktop,[],cwd);
    else return false;
    return true;
  } catch { throw new Error('프로그램을 열지 못했어요. PC에서 설치와 실행 권한을 확인해 주세요.'); }
}

// Suppress entire sensitive lines. Limit text after scrubbing, never before it.
function safeLogs(raw) {
  const secret = /authorization|cookie|bearer\s|basic\s|password|passwd|\b(?:pwd|pin)\b|secret|token|credential|api[_. -]?key|private[_. -]?key|access[_. -]?key|비밀번호|인증|토큰|비밀|:\/\/[^\s/]+@|[?&][\w.-]+=|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)|[\w+/.=-]{28,}/i;
  const text = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'');
  if (/-----BEGIN|-----END/.test(text)) return '[보안 정보가 포함된 로그를 숨겼어요.]';
  return text.split(/\r?\n/).map(line=>secret.test(line)?'[민감 정보 숨김]':line).join('\n').trim().slice(-4000);
}

function dockerClient(apps,execute,linux) {
  // No caller-controlled context, executable, command text or network endpoint.
  const file = linux ? apps.wsl : apps.docker;
  const prefix = linux ? ['-d',apps.ubuntu,'--cd','/','--exec','/usr/bin/env','-i','HOME=/nonexistent',
    'PATH=/usr/bin:/bin','/usr/bin/docker','--host','unix:///var/run/docker.sock']
    : ['--host','npipe:////./pipe/docker_engine'];
  return (args,timeout) => execute(file,[...prefix,...args],timeout);
}

async function engineReady(client,waking,sleep) {
  for (const wait of waking ? [0,300,700,1200,1800] : [0]) {
    if (wait) await sleep(wait);
    try {
      const {stdout} = await client(['version','--format','{{.Server.Version}}'],waking ? 2000 : 8000);
      if (stdout.trim()) return true;
    } catch (error) {
      if (error.code === 'EACCES' || /permission denied|access is denied/i.test(error.stderr)) return false;
    }
  }
  return false;
}

async function listContainers(client,cwd) {
  const format = '[{{json .ID}},{{json .Names}},{{json .State}},{{json .Image}},{{json (.Label "' + label + '")}}]';
  const {stdout} = await client(['container','ls','--all','--no-trunc','--filter','label=' + label + '=' + cwd,'--format',format]);
  const rows = [];
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    const [id,name,state,image,dir] = JSON.parse(line);
    if (dir !== cwd || !fullId(id) || ![name,state,image].every(s=>typeof s==='string' && !/[\x00-\x1f]/.test(s))) continue;
    rows.push({id,name:name.slice(0,120),state:state.slice(0,32),image:image.slice(0,180)});
  }
  return rows;
}

export function createDevTools({getRepo,detect = discover,execute = run,start = launch,root = repository,sleep = delay}) {
  let installed;
  return async function tools({op,id,confirm}) {
    if (![...gui,'status','dockerList','dockerLogs'].includes(op) && !actions.has(op)) {
      throw new Error('지원하지 않는 개발 도구 요청이에요.');
    }
    const apps = await detect();
    const status = {
      terminal:!!apps.ps,vscode:!!apps.code,ubuntu:!!apps.ubuntu,
      dockerDesktop:!!apps.desktop,docker:!!apps.docker || (!!apps.ubuntu && installed===apps.ubuntu),engine:false,
    };
    if (gui.includes(op)) {
      const cwd = await root(await getRepo());
      const name = {terminal:'터미널',ubuntu:'Ubuntu',vscode:'VS Code',dockerOpen:'Docker Desktop'}[op];
      if (!await openApp(apps,op,cwd,start)) throw new Error('PC에서 ' + name + ' 설치를 확인해 주세요.');
      return {...status,reply:name + ' 열기를 요청했어요.'};
    }
    const coldList = op === 'dockerList' && !!apps.ubuntu && !apps.running;
    const windows = apps.docker && dockerClient(apps,execute,false);
    let client = windows, linux = false;
    // Keep the working Windows engine when Ubuntu is idle. Only an explicit
    // list request may wake WSL, and only its read-only version probe retries.
    if (coldList) {
      await root(await getRepo());
      if (windows) status.engine = await engineReady(windows,false,sleep);
    }
    if (apps.ubuntu && (apps.running || coldList && !status.engine)) {
      const ubuntu = dockerClient(apps,execute,true);
      try {
        const {stdout} = await ubuntu(['--version'],coldList ? 15000 : 8000);
        linux = /^Docker version /i.test(stdout.trim());
        installed = linux ? apps.ubuntu : null;
      } catch { installed = null; }
      if (linux) client = ubuntu;
    }
    status.docker = linux || !!apps.docker || (!!apps.ubuntu && installed===apps.ubuntu);
    if (linux || windows && !coldList) status.engine = await engineReady(client,coldList,sleep);
    const note = status.engine ? '로컬 Docker 엔진에 연결됐어요.' :
      apps.ubuntu && !apps.running && !coldList ? 'Ubuntu가 꺼져 있어요. 컨테이너 목록을 요청하면 Ubuntu를 시작할 수 있어요.' :
      status.docker ? 'Docker 엔진 연결과 사용 권한을 확인해 주세요.' : 'Docker CLI 설치를 확인해 주세요.';
    if (op === 'status') return {...status,reply:note};
    if (!status.engine) throw new Error(note);
    const cwd = await root(await getRepo());
    const composeDir = linux ? '/mnt/' + cwd[0].toLowerCase() + cwd.slice(2).replaceAll('\\','/') : cwd;
    let containers;
    try { containers = await listContainers(client,composeDir); }
    catch { throw new Error('Docker 프로젝트 목록을 확인하지 못했어요.'); }
    if (op === 'dockerList') return {...status,containers,reply:`이 Git 폴더의 Compose 컨테이너는 ${containers.length}개예요.`};
    if (!fullId(id) || !containers.some(item=>item.id === id)) throw new Error('현재 프로젝트 목록에서 컨테이너를 다시 선택해 주세요.');
    if (op === 'dockerLogs') {
      try {
        const {stdout,stderr} = await client(['container','logs','--tail','60',id]);
        const logs = safeLogs(stdout + '\n' + (stderr || ''));
        return {...status,logs,reply:logs ? '최근 로그에서 민감해 보이는 줄을 숨겼어요.' : '표시할 로그가 없어요.'};
      } catch { throw new Error('Docker 로그를 읽지 못했어요.'); }
    }
    if (confirm !== true) throw new Error('컨테이너 작업을 먼저 확인해 주세요.');
    if (cwd !== await root(await getRepo())) throw new Error('프로젝트가 바뀌었어요. 목록을 새로고침해 주세요.');
    try { await client(['container',actions.get(op),id],35000); }
    catch { throw new Error('Docker 작업을 확인하지 못했어요. 다시 요청하기 전에 상태를 확인해 주세요.'); }
    return {...status,reply:'선택한 컨테이너의 ' + ({dockerStart:'시작',dockerStop:'중지',dockerRestart:'재시작'})[op] + ' 요청을 처리했어요.'};
  };
}
