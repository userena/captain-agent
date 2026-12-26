import {createPipeline} from './pipeline.mjs';
import {discoverCli} from './pipeline-cli.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createDevTools} from './dev-tools.mjs';
import {createProviders} from './providers.mjs';
import {locateCodex} from './assistant.mjs';
import {codexText} from './discussion.mjs';

const run=promisify(execFile);
const root=fileURLToPath(new URL('../../루시드 드림 위치/',import.meta.url));
const remote='https://github.com/userena/lucid-dream-witch.git';
const ref='refs/heads/release/dusklet-owner';
const suites={
  owner:['owner-access','owner-cloud','owner-oidc','owner-persistent'],
  journal:['school-mail','wizard-bond','wizard-post'],
  world:['town-arcane-journey','town-defense','town-ward-field','town-tabletop','town-journey']
};
async function execute(file,args,cwd) {
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',AWS_EC2_METADATA_DISABLED:'true'};
  for(const key of Object.keys(env)) if(/^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|CONFIG.*|TRACE.*)$/i.test(key)) delete env[key];
  const {stdout}=await run(file,args,{cwd,env,windowsHide:true,shell:false,
    timeout:file===process.execPath?120000:20000,maxBuffer:2048*1024});
  return stdout.trim();
}

export function createDusklet({exec=execute,dev=createDevTools({getRepo:async()=>root}),
  discover=discoverCli,locate=locateCodex,chat=codexText,api=createProviders({dataDir:fileURLToPath(new URL('../.local/',import.meta.url))})}={}) {
  const aws=(...args)=>exec('aws',[...args,'--profile','dusklet-project','--region','ap-southeast-2',
    '--no-cli-pager','--no-cli-auto-prompt','--output','text'],root);
  async function cloud(){
    const identity=await aws('sts','get-caller-identity','--query',"ends_with(Account, '5429')");
    if(identity!=='True') throw Error('project');
    const table=await aws('cloudformation','describe-stacks','--stack-name','dusklet-owner-data',
      '--query',"Stacks[0].Outputs[?OutputKey=='Table'].OutputValue | [0]");
    if(!/^dusklet-owner-data-[\w.-]+$/.test(table)) throw Error('stack');
    return await aws('dynamodb','describe-table','--table-name',table,'--query','Table.TableStatus')==='ACTIVE';
  }
  return async function pipeline(action='status',{task='',signal,onStage=()=>{}}={}){
    if(action==='dockerList'&&process.platform==='win32'){
      const tools=await dev({op:'status'});
      if(tools.ubuntu&&!tools.engine)await exec('wsl.exe',['-d','Ubuntu','--','docker','version','--format','{{.Server.Version}}'],root);
    }
    if(['ubuntu','terminal','dockerList'].includes(action)) return dev({op:action});
    if(!['status','verify','gate','review','review-api','review-codex'].includes(action)) throw Error('지원하지 않는 작업');
    const gate=action==='gate';
    const cwd=gate?join(root,'output','owner-release-game-mail'):root;
    const git=(...args)=>exec('git',args,cwd);
    const result={action,ok:true,stages:{}};
    async function stage(name,fn){
      signal?.throwIfAborted();
      let ok=false;
      try{ok=!!await fn()}catch{signal?.throwIfAborted()}
      result.stages[name]=ok;
      if(!ok) result.ok=false;
      onStage(name,ok);
      return ok;
    }
    const head=()=>git('rev-parse','HEAD');
    if(!await stage('repository',async()=>{
      if(await git('remote','get-url','origin')!==remote) return false;
      result.head=await head();
      return /^[a-f0-9]{40}$/.test(result.head);
    })) return result;
    if(action==='status'||gate){
      await stage('github',async()=>{
        const line=await git('ls-remote','--exit-code',remote,ref);
        const [sha,branch]=line.split(/\s+/);
        if(branch!==ref||!/^[a-f0-9]{40}$/.test(sha)) return false;
        result.release=sha;
        return true;
      });
      await stage('aws-db',cloud);
      if(action==='status'){
        await stage('tools',async()=>{
          result.tools=await dev({op:'status'});
          result.codex=!!await locate();
          result.geminiApi=api.status().gemini.ready;
          result.gemini=(await discover()).available.gemini;
          return result.codex&&(result.gemini||result.geminiApi)&&result.tools.engine&&result.tools.ubuntu&&result.tools.terminal;
        });
        return result;
      }
      if(!result.ok) return result;
    }
    const clean=async()=>!(await git('status','--porcelain','--untracked-files=normal'));
    if(gate&&!await stage('candidate',async()=>{
      if(await git('rev-parse','--abbrev-ref','HEAD')!=='HEAD'||!await clean()) return false;
      await git('merge-base','--is-ancestor',result.release,result.head);
      return true;
    })) return result;
    for(const [name,files] of Object.entries(suites)){
      await stage(name,async()=>{
        const report=await exec(process.execPath,['--test','--test-reporter=tap',...files.map(f=>'tests/'+f+'.test.mjs')],cwd);
        const count=Number(report.match(/^# pass (\d+)/m)?.[1]);
        if(!count||!/^# fail 0$/m.test(report)||!/^# skipped 0$/m.test(report)) return false;
        (result.passed??={})[name]=count;
        return true;
      });
    }
    await stage('stable',async()=>await head()===result.head&&(!gate||await clean()&&
      (await git('ls-remote','--exit-code',remote,ref)).split(/\s+/)[0]===result.release));
    if(!result.ok||!action.startsWith('review')) return result;
    if(!task.trim()||task.length>1200||/[\x00-\x08]|@|https?:|(?:secret|password|token|api.?key|비밀번호|인증코드)|[a-zA-Z0-9_-]{32,}/i.test(task))
      throw Error('민감정보 없는 짧은 작업 설명이 필요합니다.');
    const useApi=action==='review-api';
    const cli=await discover();
    const codex=cli.available.codex?null:await locate();
    const pipe=createPipeline({
      codexOnly:action==='review-codex',
      available:{codex:!!codex||cli.available.codex,gemini:useApi?api.status().gemini.ready:cli.available.gemini},
      ask:(provider,text,opts)=>{
        if(provider==='gemini'&&useApi) return api.ask(provider,text,opts);
        if(provider==='codex'&&codex) return chat(codex,text,{...opts,chatOnly:true});
        return cli.ask(provider,text,opts);
      }
    });
    await stage('review',async()=>{
      result.review=await pipe({project:'dusklet',task,confirm:true,signal,
        onStage:({provider})=>onStage(provider,'running')});
      return result.review.state==='completed';
    });
    return result;
  };
}
