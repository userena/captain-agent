import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const root=fileURLToPath(new URL('../',import.meta.url));
const revision=value=>typeof value==='string'&&/^[0-9a-f]{40}$/.test(value);
const stale='검사 대상 커밋이나 파일이 달라졌어요. 노트북에서 변경 내용을 확인해 주세요.';
const browser='test/browser.mjs',studio='test/studio-browser.mjs',pack='tools/package-release.mjs';

function environment(){
  const env={GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never',CAPTAIN_NO_SCREENSHOTS:'1'};
  for(const key of ['SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','ProgramFiles','ProgramFiles(x86)',
    'APPDATA','LOCALAPPDATA','USERPROFILE','TEMP','TMP','TMPDIR','HOME','USER','LANG','LC_ALL']){
    if(process.env[key])env[key]=process.env[key];
  }
  return env;
}

// Ignore local glob expansion. Only regular test files tracked at the approved
// revision may be passed to node --test, even when ignored files exist nearby.
function tests(entryList,stage){
  const names=[],required=new Set(stage?[browser,studio,pack,'tools/home-computer.mjs']:[]);
  for(const item of entryList.split('\0')){
    const tab=item.indexOf('\t'),name=item.slice(tab+1);
    const unit=/^test\/[^/]*\.test\.mjs$/.test(name);
    if(!unit&&!required.has(name))continue;
    if(!/^100(?:644|755) blob [a-f0-9]{40}$/.test(item.slice(0,tab)))throw new Error();
    if(unit){
      if(!/^test\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.test\.mjs$/.test(name))throw new Error();
      names.push(name);
    }
    required.delete(name);
  }
  if(!names.length||required.size)throw new Error();
  return names;
}

export function createReleaseCheck({execute=promisify(execFile),fs={lstat,readFile}}={}){
  let busy=false;
  async function command(file,args,timeout=15000){
    const {stdout}=await execute(file,args,{cwd:root,env:environment(),shell:false,windowsHide:true,
      encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:4*1024*1024});
    return stdout;
  }
  const git=(...args)=>command('git',args);
  async function inspect(){
    try{
      if((await git('rev-parse','--show-prefix')).trim())throw new Error();
      const commit=(await git('rev-parse','--verify','HEAD')).trim();
      if(!revision(commit))throw new Error();
      const status=await git('status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=none');
      return {commit,clean:status===''};
    }catch{throw new Error('노트북에서 앱 저장소와 Git 상태를 확인하지 못했어요.')}
  }
  async function verifyZip(name,output){
    const dir=join(root,'test-results'),release=join(dir,'release'),file=join(release,name);
    for(const path of [dir,release])if(!(await fs.lstat(path)).isDirectory())throw new Error();
    const zip=await fs.lstat(file),sidecar=await fs.lstat(file+'.sha256');
    if(!zip.isFile()||zip.size<22||zip.size>32*1024*1024||!sidecar.isFile()||sidecar.size>256)throw new Error();
    const bytes=await fs.readFile(file);
    if(bytes.length!==zip.size||bytes.readUInt32LE(0)!==0x04034b50)throw new Error();
    const hash=createHash('sha256').update(bytes).digest('hex');
    const line=await fs.readFile(file+'.sha256','utf8');
    const [saved,count,label,digest,...extra]=output.trim().split(' ');
    if(saved!==name||!/^\d+$/.test(count)||label!=='files'||digest!==hash||extra.length||
       line!==hash+'  '+name+'\n')throw new Error();
  }
  async function run(action,commit,progress=()=>{}){
    if(!['test','stage'].includes(action)||!revision(commit))throw new Error('검사 종류와 커밋을 확인해 주세요.');
    if(busy)throw new Error('이미 노트북에서 앱을 검사하고 있어요.');
    busy=true;
    let failure='앱 검사를 준비하지 못했어요.';
    const current=async()=>{
      failure=stale;
      const state=await inspect();
      if(!state.clean||state.commit!==commit)throw new Error();
    };
    const step=async(label,args,timeout=180000)=>{
      await progress(label);
      await current();
      failure=label+' 단계에서 실패했거나 시간이 초과됐어요.';
      return command(process.execPath,args,timeout);
    };
    try{
      await progress('앱 커밋과 작업 폴더 확인');
      await current();
      failure='커밋에 포함된 테스트와 실행 파일을 확인하지 못했어요.';
      const entries=await git('ls-tree','-r','-z','--full-tree',commit,'--','test',pack,'tools/home-computer.mjs');
      const files=tests(entries,action==='stage');
      await step('앱 단위 테스트',['--test','--test-concurrency=2',...files]);
      const short=commit.slice(0,12);
      if(action==='test'){
        await current();
        return '커밋 '+short+' · 단위 테스트 파일 '+files.length+'개를 통과했어요.';
      }
      await step('휴대폰·태블릿 화면 검사',[browser]);
      await step('개발실 화면 검사',[studio]);
      const output=await step('로컬 ZIP 준비',[pack],60000);
      const name='captain-agent-'+short+'.zip';
      failure='로컬 ZIP의 이름과 SHA-256 체크섬을 확인하지 못했어요.';
      await progress('ZIP 체크섬 검증');
      await verifyZip(name,output);
      await current();
      return '앱과 화면 검사를 통과했어요. 노트북에 '+name+'을 준비하고 SHA-256을 확인했어요.';
    }catch{throw new Error(failure)}
    finally{busy=false}
  }
  return {inspect,run};
}
