import {locateCodex} from './assistant.mjs';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {mkdtemp,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createDusklet} from './dusklet-harness.mjs';
import {discoverCli} from './pipeline-cli.mjs';
import {createPipeline} from './pipeline.mjs';

const exec=promisify(execFile);
const root=fileURLToPath(new URL('../../루시드 드림 위치/',import.meta.url));
const agy=join(process.env.LOCALAPPDATA||homedir(),'agy','bin','agy.exe');
const opts={windowsHide:true,shell:false,timeout:10000,maxBuffer:131072};
const answer=reply=>({type:'answer',motion:'nod',reply});
const actions=new Map([
  ['테스트','verify'],['자동검증','verify'],['배포점검','gate'],['배포전점검','gate'],
  ['서버점검','status'],['연결상태','status'],['로그인상태','login'],['도커점검','dockerList'],
  ['우분투열어','ubuntu'],['터미널열어','terminal'],['작업결과','last'],['감시상태','watch']
]);
export function recognize(text){
  const input=text.replace(/^(?:닷|dot|도트)(?:아|야)?[\s,:，]+/i,'').trim();
  if(/^(제미나이|안티그래비티)\s*로그인(?:\s*창)?\s*열어(?:\s*줘)?[.!]?$/u.test(input))return {op:input.startsWith('제미')?'loginGoogle':'loginAgy'};
  const fixed=/^(?:더스크렛|더스클렛|dusklet|파이프라인)\s+(.+?)\s*(?:해\s*)?(?:줘|주세요)?[.!?]*$/i.exec(input);
  const op=fixed&&actions.get(fixed[1].replaceAll(/\s/g,''));
  if(op)return {op};
  const match=/^(제미나이|gemini|안티그래비티|antigravity|코덱스|codex|더스크렛)(?:에게|로|한테)?\s+(?:검토|리뷰|분석)(?:해\s*줘)?[\s,:：]+(.+)$/i.exec(input);
  if(!match)return;
  const provider=match[1];
  const mode=/^(안티|anti)/i.test(provider)?'agy':/^(제미|gemini)/i.test(provider)?'gemini':provider==='더스크렛'?'review':'review-codex';
  return {op:mode,task:match[2].trim()};
}
async function login(){
  const cli=await discoverCli();
  const signed=await exec(agy,['login','--status'],opts).then(()=>true,()=>false);
  const google=existsSync(join(homedir(),'.gemini','oauth_creds.json'));
  return 'Codex '+((cli.available.codex||await locateCodex())?'설치됨':'설치 확인 필요')+' · Gemini '+(!cli.available.gemini?'설치 확인 필요':google?'인증 기록 있음':'로그인 확인 필요')+
    ' · Antigravity '+(signed?'로그인됨':'로그인 필요')+'. 토큰 유효 여부는 실제 요청에서 확인해요.';
}
async function signIn(op){
  const google=op==='loginGoogle';
  const entry=join(process.env.APPDATA,'npm','node_modules','@google','gemini-cli','bundle','gemini.js');
  const cwd=await mkdtemp(join(tmpdir(),'captain-login-'));
  if(!existsSync(google?entry:agy))throw Error();
  const child=spawn(google?process.execPath:agy,google?[entry]:['login'],{cwd,detached:true,stdio:'ignore',shell:false,windowsHide:false});
  await new Promise((resolve,reject)=>child.once('spawn',resolve).once('error',reject));
  child.unref();
  return 'PC에 로그인 창을 요청했어요. 계정 선택과 동의는 직접 진행해 주세요.';
}
async function standalone(op,task,signal){
  const cli=await discoverCli();
  // Validate the same way as a full pipeline, including private data checks.
  await createPipeline(cli)({project:'dusklet',task});
  if(/@|https?:|[a-zA-Z0-9_-]{32,}/i.test(task))throw Error();
  const prompt='검토 의견만 한국어로 답하세요. 파일, 명령, 외부 요청 등 도구를 쓰지 마세요. 주제 '+JSON.stringify(task);
  if(op==='gemini')return cli.ask('gemini',prompt,{signal});
  const cwd=await mkdtemp(join(tmpdir(),'captain-agy-'));
  try{
    const env=Object.fromEntries(['LOCALAPPDATA','APPDATA','USERPROFILE','SystemRoot','TEMP','TMP','PATH','HOME'].map(k=>[k,process.env[k]]));
    await exec(agy,['login','--status'],{...opts,signal,cwd,env});
    const job=exec(agy,['--no-server','--mode','plan','--sandbox','--disable-slash-commands','--print','--output-format','text'],
      {...opts,timeout:85000,cwd,env,signal});
    job.child.stdin.on('error',()=>{});
    job.child.stdin.end(prompt);
    const {stdout}=await job;
    if(!stdout.trim()||stdout.length>8000)throw Error();
    return stdout.trim();
  }finally{await rmdir(cwd).catch(()=>{});}
}
function summarize(result){
  if(result.action==='status')return ['GitHub '+(result.stages.github?'연결됨':'확인 필요'),'AWS와 DB '+(result.stages['aws-db']?'정상':'확인 필요'),
    'Docker '+(result.tools?.engine?'연결됨':result.tools?.reply||'확인 필요')].join(' · ');
  if(result.reply)return result.reply;
  if(!result.ok)return '중단된 단계 '+Object.keys(result.stages).filter(k=>!result.stages[k]).join(', ')+' · 연결 상태와 로그인 상태를 확인하세요.';
  return result.review?.final||('커밋 '+result.head.slice(0,7)+' · 테스트 '+Object.values(result.passed).reduce((a,b)=>a+b,0)+'개 통과'+
    (result.action==='gate'?' · 배포 전 점검 완료. 푸시는 하지 않았어요.':''));
}
export function createDotPipeline({pipeline=createDusklet(),single=standalone,accounts=login,
  revision=async()=> (await exec('git',['rev-parse','HEAD'],{...opts,cwd:root})).stdout.trim()}={}){
  const results=new Map();
  let running=false,watch='자동 감시 꺼짐',last;
  async function tick(){
    if(running)return;
    running=true;
    try{
      const sha=await revision();
      if(last===sha)return;
      watch='자동 검증 중';
      const result=await pipeline('verify');
      watch=summarize(result);
      if(result.stages.stable)last=result.head;
    }catch{watch='자동 감시 오류. 저장소를 확인하세요.'}
    finally{running=false}
  }
  async function command(text,{allowed,caller,review,signal,secure}){
    const parsed=recognize(text);
    if(!parsed)return;
    if(!secure||!await allowed())throw Error('PC 또는 연결된 HTTPS에서 실행하세요.');
    const {op,task}=parsed;
    if(op==='watch')return answer(watch);
    const prev=results.get(caller);
    if(op==='last')return answer(prev?.until>Date.now()?prev.reply:'최근 10분 안에 실행한 작업이 없어요.');
    if(running)return answer('처리 중인 작업이 있어요. 잠시 뒤 다시 요청해 주세요.');
    if(task&&(/@|https?:|[a-zA-Z0-9_-]{32,}/i.test(task)))return answer('민감정보를 지운 뒤 요청해 주세요.');
    if(task)await createPipeline({ask:async()=>{}})({project:'dusklet',task});
    if(text.length>320)throw Error('요청을 320자 이내로 줄여 주세요.');
    running=true;
    try{
      const label=task?(op==='review'?'Google 및 OpenAI':op==='review-codex'?'OpenAI':'Google')+'에 검토 요청 전송 · ':'';
      if((!['login','status'].includes(op)&&!await review({text:label+text,target:'operation',caller,signal}))||!await allowed())return answer('승인되지 않아 실행하지 않았어요.');
      const reply=['loginGoogle','loginAgy'].includes(op)?await signIn(op):op==='login'?await accounts():['agy','gemini'].includes(op)?await single(op,task,signal):
        summarize(await pipeline(op,{task,signal,onStage:()=>{}}));
      if(!await allowed())throw Error();
      const safe=reply.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,'').slice(0,4000);
      if(results.size>=32)results.delete(results.keys().next().value);
      results.set(caller,{reply:safe,until:Date.now()+600000});
      return answer(safe);
    }catch{return answer('처리를 완료하지 못했어요. 더스크렛 로그인 상태 또는 연결 상태를 확인해 주세요.')}
    finally{running=false}
  }
  return {command,tick};
}
