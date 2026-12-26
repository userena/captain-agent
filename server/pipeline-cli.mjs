import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {statSync} from 'node:fs';
import {mkdir, mkdtemp, rmdir, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, delimiter, isAbsolute, join, relative, sep} from 'node:path';
import {promisify} from 'node:util';
import {codexText} from './discussion.mjs';

const run = promisify(execFile);
const packages = {
  codex:'@openai/codex/bin/codex.js',
  gemini:'@google/gemini-cli/dist/index.js',
  claude:'@anthropic-ai/claude-code/cli.js',
};

function installed(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

// Don't run "where", a shell shim, a project-local CLI or a UNC share.
function local(path) {
  if (!path || !isAbsolute(path) || /^[/\\]{2}|[\0-\x1f]/.test(path)) return false;
  if (process.platform==='win32' && !/^[a-z]:[\\/]/i.test(path)) return false;
  const part = relative(process.cwd(),path);
  return part==='..' || part.startsWith('..'+sep) || isAbsolute(part);
}
function locate(provider,env,isFile) {
  const exe = process.platform==='win32' ? provider+'.exe' : provider;
  const bundled = env.CODEX_APP_RUNTIME_CLI_PATH;
  if (provider==='codex' && local(bundled) && basename(bundled).toLowerCase()===exe && isFile(bundled))
    return {file:bundled};
  const dirs = (env.PATH||'').split(delimiter);
  const home = env.USERPROFILE || env.HOME;
  if (home) dirs.push(join(home,'.local','bin'));
  if (env.APPDATA) dirs.push(join(env.APPDATA,'npm'));
  for (const dir of new Set(dirs.filter(local))) {
    const file = join(dir,exe);
    if (isFile(file)) return {file};
    if (provider==='claude') {
      const native=join(dir,'node_modules','@anthropic-ai','claude-code','bin','claude.exe');
      if (isFile(native)) return {file:native};
    }
    if(provider==='gemini'){
      const bundle=join(dir,'node_modules','@google','gemini-cli','bundle','gemini.js');
      if(isFile(bundle)) return {file:process.execPath,entry:bundle};
    }
    const entry = join(dir,'node_modules',packages[provider]);
    if (isFile(entry)) return {file:process.execPath,entry};
  }
}

function environment(source) {
  const env = {};
  for (const key of ['PATH','PATHEXT','SystemRoot','WINDIR','APPDATA','LOCALAPPDATA',
    'USERPROFILE','HOME','TEMP','TMP','TMPDIR','LANG']) if (source[key]) env[key]=source[key];
  return env;
}

// Never replace a machine policy. Gemini ignores supplemental policies when
// a system policy exists, so don't start in that case.
function managedGemini(env) {
  if (env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH) return true;
  const root = process.platform==='win32' ? 'C:\\ProgramData\\gemini-cli' :
    process.platform==='darwin' ? '/Library/Application Support/GeminiCli' : '/etc/gemini-cli';
  try { return !!statSync(root,{throwIfNoEntry:false}); } catch { return true; }
}

async function generateGeminiControls(write,env) {
  env.NO_BROWSER='true';
  const disabled = 'captain-disabled-'+randomUUID();
  env.GEMINI_CLI_SYSTEM_SETTINGS_PATH=await write('settings.json',JSON.stringify({
    security:{auth:{enforcedType:'oauth-personal'}},
    hooksConfig:{enabled:false}, skills:{enabled:false}, admin:{extensions:{enabled:false},mcp:{enabled:false}},
    tools:{core:[disabled],discoveryCommand:'',callCommand:''},
    context:{fileName:disabled+'.md',includeDirectories:[],includeDirectoryTree:false},
    general:{enableAutoUpdate:false,enableAutoUpdateNotification:false,sessionRetention:{enabled:false}},
    telemetry:{enabled:false},
  }));
  const policy=await write('deny.toml','[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n');
  // An empty parent .env stops dotenv discovery before reaching user files.
  await write('.env','');
  if (policy.includes(',')) throw new Error();
  return ['--output-format','json','--extensions','none','--allowed-mcp-server-names',disabled,
    '--admin-policy',policy];
}

const claudeFlags = ['--print','--safe-mode','--tools','','--strict-mcp-config','--disallowedTools','*',
  '--disable-slash-commands','--no-session-persistence','--max-turns','1','--permission-mode','dontAsk',
  '--input-format','text','--output-format','json'];

function resultText(provider,stdout) {
  const data=JSON.parse(stdout);
  if (data.error) throw new Error();
  if (provider==='gemini' && data.stats?.tools?.totalCalls===0) return data.response;
  if (provider==='claude' && data.type==='result' && data.subtype==='success' && data.is_error===false)
    return data.result;
  throw new Error();
}

async function printText(provider,text,execute,source,signal) {
  const root=await mkdtemp(join(tmpdir(),'captain-pipeline-'));
  const cwd=join(root,'work');
  const files=[];
  async function write(name,value) {
    const path=join(root,name);
    await writeFile(path,value,{flag:'wx',mode:0o600});
    files.push(path);
    return path;
  }
  try {
    await mkdir(cwd,{mode:0o700});
    const env=environment(source);
    const args=provider==='gemini' ? await generateGeminiControls(write,env) : [...claudeFlags];
    signal?.throwIfAborted();
    const job=execute(args,{cwd,env,signal,windowsHide:true,shell:false,timeout:90_000,maxBuffer:1024*1024});
    job.child.stdin.on('error',()=>{});
    // Gemini expands @mentions before its tool policy. Escape the marker in
    // the JSON prompt so it cannot include a local file or directory.
    job.child.stdin.end(provider==='gemini' ? text.replaceAll('@','\\u0040') : text);
    const {stdout}=await job;
    return resultText(provider,stdout);
  } finally {
    for (const file of files) await unlink(file);
    await rmdir(cwd);
    await rmdir(root);
  }
}

// File discovery is deliberately silent. Availability does not imply an
// authenticated account, a usable quota, or consent to contact the provider.
export async function discoverCli({env=process.env,isFile=installed,execute=run,codex=codexText,
  geminiManaged=managedGemini(env)}={}) {
  const commands=new Map();
  for (const name of Object.keys(packages)) {
    const command=locate(name,env,isFile);
    if (command && !(name==='gemini' && geminiManaged)) commands.set(name,command);
  }
  const available=Object.fromEntries(Object.keys(packages).map(key=>[key,commands.has(key)]));
  async function ask(provider,text,{signal}={}) {
    const command=commands.get(provider);
    if (!command || typeof text!=='string' || !text.trim() || text.length>32000 || /^\s*[!/]/.test(text))
      throw new Error('사용할 수 있는 CLI와 요청 내용을 확인해 주세요.');
    const invoke=(args,options)=>execute(command.file,command.entry ? [command.entry,...args] : args,options);
    try {
      signal?.throwIfAborted();
      const reply=provider==='codex' ?
        await codex(command.file,text,{chatOnly:true,signal,execute:(_file,args,opts)=>invoke(args,opts)}) :
        await printText(provider,text,invoke,env,signal);
      signal?.throwIfAborted();
      if (typeof reply!=='string' || !reply.trim() || reply.length>8000) throw new Error();
      return reply.trim();
    } catch {
      if (signal?.aborted) throw new DOMException('요청이 취소됐어요.','AbortError');
      throw new Error('CLI 응답을 확인하지 못했어요. 설치 버전과 로그인 상태를 확인해 주세요.');
    }
  }
  return {available,ask};
}
