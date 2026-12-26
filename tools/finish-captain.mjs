import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,open,readFile,realpath,rename,rm,symlink,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {captainGit,captainSelection} from '../server/work.mjs';
import {requirePrivateScan} from '../server/git-privacy.mjs';

const exec=promisify(execFile);
const ref='refs/heads/main';
const destination=/^https:\/\/github\.com\/userena\/captain-agent(?:\.git)?$/i;
const permitted=/^(?:public|server|test|tools)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:mjs|js|html|css)$/;
function requireState(ok,message='작업 상태가 바뀌었어요. 변경을 섞지 않고 중지했어요.'){
  if(!ok)throw Error(message);
}
async function remote(git){
  for(const args of [['--all'],['--push','--all']]){
    requireState(destination.test((await git(['remote','get-url',...args,'origin'])).trim()),'캡틴 전용 GitHub 주소를 확인하세요.');
  }
  return (await git(['ls-remote','--exit-code','origin',ref])).trim().split(/\s+/)[0];
}
async function guard(git,base){
  requireState(/^[a-f0-9]{40}$/.test(base)&&(await git(['symbolic-ref','HEAD'])).trim()===ref);
  requireState((await git(['rev-parse','HEAD'])).trim()===base);
  requireState(!(await git(['diff','--cached','--name-only',base])).trim(),'다른 작업의 스테이징이 남아 있어요.');
  requireState(await remote(git)===base,'GitHub와 로컬의 시작 커밋이 달라요. 먼저 동기화하세요.');
}
async function captainSelectionInCheckout(dir,names,message){
  const personal=/(?:[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+(?!invalid\b)[a-z]{2,}\b|(?:[a-z]:[\\/]+users|\/users|\/home)[\\/]+[\w.-]+|https:\/\/chatgpt\.com\/dots\/[a-f0-9-]{36}~[a-f0-9]{32})/i;
  if(personal.test(message))return false;
  for(const name of names){
    if(personal.test(await readFile(join(dir,name),'utf8')))return false;
  }
  return true;
}
async function verifyCaptain(dir){
  const env={CAPTAIN_NO_SCREENSHOTS:'1'};
  for(const key of Object.keys(process.env)){
    if(/^(?:SystemRoot|WINDIR|ComSpec|ProgramFiles(?:\(x86\))?|SystemDrive|USERPROFILE|LOCALAPPDATA|APPDATA|HOME|TEMP|TMP|TMPDIR|PATH|PATHEXT|LANG)$/i.test(key))env[key]=process.env[key];
  }
  for(const args of [['--test','--test-concurrency=2','--test-reporter=tap','test/*.test.mjs'],['test/browser.mjs'],['test/studio-browser.mjs'],['tools/ipad-voice-replay.mjs']]){
    const {stdout}=await exec(process.execPath,args,{cwd:dir,env,shell:false,windowsHide:true,timeout:240000,maxBuffer:8*1024*1024}).catch(cause=>{
      const count=cause.stdout?.match(/^not ok /gm)?.length;
      throw Error(args[0]+' 검사 중지'+(count?' · 실패 '+count+'건':'')+'. 해당 검사를 다시 실행해 원인을 확인하세요.',{cause});
    });
    if(args[0]==='--test'){
      const tests=Number(/^# tests (\d+)\s*$/m.exec(stdout)?.[1]);
      const passed=Number(/^# pass (\d+)\s*$/m.exec(stdout)?.[1]);
      requireState(tests>0&&tests===passed,'테스트 누락 또는 실패를 확인하세요.');
      console.log('자동 검사 '+passed+'건 통과');
    }else if(args[0]==='test/browser.mjs'){
      requireState(/\d+ viewports.*passed/.test(stdout),'브라우저 검사 결과를 확인하세요.');
      console.log('화면 검사 통과');
    }else if(args[0]==='test/studio-browser.mjs'){
      requireState(stdout.match(/studio, .* passed/g)?.length===3,'개발 도구 화면 검사를 확인하세요.');
      console.log('개발 도구 화면 3개 통과');
    }else{
      const result=JSON.parse(stdout);
      requireState(result.status==='passed'&&result.framesSent===0&&result.mic==='resumed');
      console.log('아이패드 음성 모의 검사 통과');
    }
  }
  return true;
}

export async function finishCaptain({root,base,files,message,excluded=[],git=captainGit(root),verify=verifyCaptain}){
  requireState(Array.isArray(files)&&files.length>0&&files.length<=60&&new Set(files).size===files.length);
  const names=[...files].sort();
  requireState(names.every(f=>typeof f==='string'&&permitted.test(f)&&!excluded.includes(f)),'이전 작업, 삭제 또는 자동 게시 범위 밖의 파일이 있어요.');
  root=await realpath(root);
  requireState(!relative(root,await realpath((await git(['rev-parse','--show-toplevel'])).trim())),'Git 저장소와 실제 작업 폴더가 달라요.');
  await guard(git,base);
  const selection=async()=>{
    const valid=await captainSelection(root,git,message);
    requireState(names.every(f=>valid.includes(f)),'작업 파일과 민감 정보 검사를 확인하세요.');
  };
  await selection();
  const index=(await git(['rev-parse','--path-format=absolute','--git-path','index'])).trim();
  const alternate=index+'.pang-'+randomUUID();
  const env={GIT_INDEX_FILE:alternate};
  const stage=async()=>{
    await git(['read-tree',base],env);
    await git(['add','--',...names],env);
    await git(['diff','--cached','--check'],env);
    const changed=(await git(['diff','--cached','--name-only','-z','--diff-filter=AM',base],env)).split('\0').filter(Boolean).sort();
    requireState(JSON.stringify(changed)===JSON.stringify(names));
    return (await git(['write-tree'],env)).trim();
  };
  const tmp=await realpath(tmpdir());
  const folder=await mkdtemp(join(tmp,'pang-verified-'));
  let commit;
  try{
    const tree=await stage();
    await requirePrivateScan(root,tree,{message});
    await git(['checkout-index','--all','--prefix='+folder.replaceAll('\\','/')+'/'],env);
    await symlink(join(root,'node_modules'),join(folder,'node_modules'),'junction');
    const snapshot=await captainSelectionInCheckout(folder,names,message);
    requireState(snapshot,'개인 경로나 연락처가 포함된 변경은 게시하지 않아요.');
    requireState(await verify(folder)===true,'검증을 통과하지 못했어요.');
    await guard(git,base);
    await selection();
    requireState(await stage()===tree);
    const lock=index+'.lock';
    const handle=await open(lock,'wx');
    try{
      await handle.close();
      requireState(!(await git(['diff','--cached','--name-only',base])).trim());
      requireState((await git(['rev-parse','HEAD'])).trim()===base&&(await git(['symbolic-ref','HEAD'])).trim()===ref);
      await git(['commit','-m',message],env);
      commit=(await git(['rev-parse','HEAD'])).trim();
      requireState((await git(['rev-parse',commit+'^'])).trim()===base&&(await git(['rev-parse',commit+'^{tree}'])).trim()===tree);
      await rename(alternate,index);
    }finally{await unlink(lock)}
    await requirePrivateScan(root,commit,{history:true,base});
    requireState(await remote(git)===base,'커밋 후 원격 상태가 바뀌어 푸시를 중지했어요.');
    await git(['push','--no-force','--no-follow-tags','--recurse-submodules=no','origin',commit+':'+ref]);
    requireState(await remote(git)===commit,'GitHub에서 커밋을 확인하지 못했어요.');
    await requirePrivateScan(root,commit);
    return commit;
  }finally{
    await unlink(alternate).catch(()=>{});
    if(dirname(folder)===tmp&&basename(folder).startsWith('pang-verified-')&&await realpath(folder)===folder){
      await rm(folder,{recursive:true,force:true,maxRetries:3});
    }
  }
}

async function cli(){
  const root=await realpath(fileURLToPath(new URL('../',import.meta.url)));
  const git=captainGit(root);
  const [op,id,message,...files]=process.argv.slice(2);
  const dir=(await git(['rev-parse','--absolute-git-dir'])).trim();
  if(op==='begin'){
    const token=randomUUID();
    const base=(await git(['rev-parse','HEAD'])).trim();
    await guard(git,base);
    const excluded=(await git(['status','--porcelain=v1','--no-renames','--untracked-files=all','-z'])).split('\0').filter(Boolean).map(line=>line.slice(3));
    await writeFile(join(dir,'pang-'+token+'.json'),JSON.stringify({base,excluded,at:Date.now()}),{flag:'wx',mode:0o600});
    console.log(token);
    return;
  }
  requireState(op==='finish'&&/^[a-f0-9-]{36}$/.test(id),'작업 시작 번호를 확인하세요.');
  const path=join(dir,'pang-'+id+'.json');
  const task=JSON.parse(await readFile(path,'utf8'));
  requireState(Date.now()-task.at<86400000,'작업 시작 후 하루가 지났어요.');
  const commit=await finishCaptain({root,base:task.base,excluded:task.excluded,files,message});
  await unlink(path);
  console.log('GitHub main 확인 완료 '+commit);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  cli().catch(err=>{
    console.error(err.cmd?'자동 마무리 중지. 실패한 검사와 로컬 및 GitHub 상태를 확인하세요.':err.message);
    process.exitCode=1;
  });
}
