import {createCaptainVerify} from './captain-verify.mjs';
import {checksFor,checkSummary} from './team-director.mjs';
import {codex,conversational,teamAssessment} from './pang-team.mjs';
import {captainChange} from './pang-decision.mjs';
import {crossReview,crossRequest,reviewers} from './cross-review.mjs';
import {createPhoneReview} from './phone-review.mjs';
import {privacyKinds} from './git-privacy.mjs';
import {locateCodex} from './assistant.mjs';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {mkdtemp,rmdir,readFile} from 'node:fs/promises';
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
  const cross=crossRequest(text);
  if(cross)return cross;
  const input=text.replace(/^(?:닷|dot|도트)(?:아|야)?[\s,:，]+/i,'').trim();
  const change=captainChange(input);
  if(change)return {op:'develop',task:change};
  if(/^(제미나이|안티그래비티)\s*로그인(?:\s*창)?\s*열어(?:\s*줘)?[.!]?$/u.test(input))return {op:input.startsWith('제미')?'loginGoogle':'loginAgy'};
  if(/^(안티\s*그[래레]비티|antigravity)\s*(잔여|남은|얼마나)?\s*(사용량|한도|남았|쿼터)/i.test(input))return {op:'quota'};
  const fixed=/^(?:더스크렛|더스클렛|dusklet|파이프라인)\s+(.+?)\s*(?:해\s*)?(?:줘|주세요)?[.!?]*$/i.exec(input);
  const op=fixed&&actions.get(fixed[1].replaceAll(/\s/g,''));
  if(op)return {op};
  const match=/^(제미나이|gemini|안티그래비티|antigravity|코덱스|codex|더스크렛)(?:에게|로|한테)?\s+(?:검토|리뷰|분석)(?:해\s*줘)?[\s,:：]+(.+)$/i.exec(input);
  if(!match)return conversational(input);
  const provider=match[1];
  const mode=/^(안티|anti)/i.test(provider)?'agy':/^(제미|gemini)/i.test(provider)?'gemini':provider==='더스크렛'?'review':'review-codex';
  return {op:mode,task:match[2].trim()};
}
async function login(){
  const cli=await discoverCli();
  const signed=await exec(agy,['login','--status'],opts).then(()=>true,()=>false);
  const google=existsSync(join(homedir(),'.gemini','oauth_creds.json'));
  return 'Codex '+((cli.available.codex||await locateCodex())?'설치됨':'설치 확인 필요')+' · Gemini '+(!cli.available.gemini?'설치 확인 필요':google?'인증 기록 있음':signed?'Antigravity 경유 가능':'로그인 확인 필요')+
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
export function quotaOf(report){
  const buckets=report?.command?.data?.groups?.find(g=>g.name==='Gemini Models')?.buckets;
  const values=['gemini-5h','gemini-weekly'].map(id=>buckets?.find(b=>b.id===id)?.remaining_fraction);
  if(!values.every(n=>Number.isFinite(n)&&n>=0&&n<=1))throw Error('quota unknown');
  return {short:values[0],week:values[1],ready:values.every(n=>n>0)};
}
const baseline=['--settings','{"useG1Credits":false}'];
export async function checkQuota(signal){
  const path=join(homedir(),'.gemini','antigravity-cli','settings.json');
  if(JSON.parse(await readFile(path,'utf8')).useG1Credits!==false)throw Error('overages');
  const {stdout}=await exec(agy,[...baseline,'usage','--json'],{...opts,signal,timeout:25000});
  return quotaOf(JSON.parse(stdout));
}
async function standalone(op,task,signal,quota=checkQuota){
  if(!['gemini','agy','gemini-usage'].includes(op))throw Error('지원하지 않는 검토 방식이에요.');
  const cli=await discoverCli();
  // Validate the same way as a full pipeline, including private data checks.
  await createPipeline(cli)({project:'dusklet',task});
  if(/@|https?:|[a-zA-Z0-9_-]{32,}/i.test(task))throw Error();
  const prompt='검토 의견만 한국어로 답하세요. 파일, 명령, 외부 요청 등 도구를 쓰지 마세요. 주제 '+JSON.stringify(task);
  if(op==='gemini')return cli.ask('gemini',prompt,{signal});
  const cwd=await mkdtemp(join(tmpdir(),'captain-agy-'));
  try{
    const env=Object.fromEntries(['LOCALAPPDATA','APPDATA','USERPROFILE','SystemRoot','TEMP','TMP','PATH','HOME'].map(k=>[k,process.env[k]]));
    try{if(!(await quota(signal)).ready)throw Error()}catch{throw Error('quota')}
    const job=exec(agy,[...baseline,'--model',op==='gemini-usage'?'gemini-4-neon-low':'gemini-helium-low','--no-server','--sandbox','--disable-slash-commands','--input-format','stream-json','--output-format','stream-json'],
      {...opts,timeout:85000,cwd,env,signal});
    job.child.stdin.on('error',()=>{});
    job.child.stdin.end(JSON.stringify({event:'user',message:{content:prompt}})+'\n');
    const {stdout}=await job.catch(error=>{throw Error(error.killed?'timeout':'model')});
    const results=stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(e=>e.event==='result');
    const reply=results[0]?.result;
    if(results.length!==1||reply?.status!=='SUCCESS'||typeof reply.response!=='string'||!reply.response.trim()||reply.response.length>8000)throw Error('result');
    return reply.response.trim();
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
export function createDotPipeline({pipeline=createDusklet(),single=standalone,accounts=login,verify=createCaptainVerify(),finish,phone=createPhoneReview(),geminiReview,
  revision=async()=> (await exec('git',['rev-parse','HEAD'],{...opts,cwd:root})).stdout.trim()}={}){
  const results=new Map();
  function remember(scope,topic){
    if(results.size>=32)results.delete(results.keys().next().value);
    results.set(scope,{topic,until:Date.now()+600000});
  }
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
  async function command(text,{allowed,caller,scope=caller,review,signal,secure,guest=false,conversation,direct,view,deferTeam,implement}){
    const parsed=recognize(text);
    if(parsed?.op!=='cross'&&/내\s*제미나이|폰\s*없이|노트북에서만|(?:제미나이|클로드)\s*(?:빼고|제외)/.test(text)&&/교차\s*(?:검토|검증)/.test(text))
      return answer('검토 주제를 확인해 주세요. 요청을 다른 대화로 보내지 않았어요.');
    if(!parsed||view!==undefined&&parsed.op!=='team')return;
    if(!secure||!await allowed())throw Error('PC 또는 연결된 HTTPS에서 실행하세요.');
    if(guest){
      const development=parsed.op==='develop'&&typeof direct==='function'&&typeof implement==='function'&&
        typeof deferTeam==='function'&&typeof review==='function'&&typeof caller==='string'&&caller.startsWith('guest:');
      if(!/^[a-f0-9]{32}$/.test(conversation)||(!development&&!['team','last'].includes(parsed.op)))
        throw Error('이 작업은 노트북에서 아이패드를 페어링한 뒤 요청해 주세요.');
      scope='preview:'+caller+':'+conversation;
    }
    const op=parsed.op==='review'&&single===standalone&&!existsSync(join(homedir(),'.gemini','oauth_creds.json'))?'team':parsed.op;
    let task=parsed.task;
    if(op==='quota'){
      try{const q=await checkQuota(signal);return answer('기본 한도 잔여량 · 5시간 '+Math.floor(q.short*100)+'% · 주간 '+Math.floor(q.week*100)+'% · 추가 크레딧 사용 안 함')}
      catch{return answer('한도를 확인할 수 없어 Antigravity 요청을 중지했어요.')}
    }
    if(op==='watch')return answer(watch);
    const prev=results.get(scope);
    if(op==='last')return answer(prev?.reply&&prev.until>Date.now()?prev.reply:'최근 10분 안에 실행한 작업이 없어요.');
    if(view!==undefined)task+=' · 카메라 관찰 자료 '+JSON.stringify(view);
    else if(parsed.follow||parsed.empty){
      if(!prev?.topic||prev.until<=Date.now())return answer('셋이 검토할 주제가 뭔가요? 예를 들어 “셋이 로그인 화면을 봐줘”라고 말해 주세요.');
      task=prev.topic;
    }
    if(running)return answer('처리 중인 작업이 있어요. 잠시 뒤 다시 요청해 주세요.');
    if(task&&(/@|https?:|[a-zA-Z0-9_-]{32,}/i.test(task)||privacyKinds(task).length))return answer('민감정보를 지운 뒤 요청해 주세요.');
    if(task)await createPipeline({ask:async()=>{}})({project:'dusklet',task});
    if((task||text).length>275)throw Error('요청을 275자 이내로 줄여 주세요.');
    if(running)return answer('다른 작업을 검토 중이에요. 결과를 기다려 주세요.');
    running=true;
    let queued=false;
    try{
      const viaAgy=single===standalone&&!existsSync(join(homedir(),'.gemini','oauth_creds.json'));
      const develop=op==='develop';
      const directed=(op==='team'||develop)&&typeof direct==='function';
      if(develop&&!implement)return answer('캡틴 앱의 개발용 Codex 연결을 확인해 주세요.');
      const cross=op==='cross';
      if(cross&&parsed.manual&&(caller!=='owner'||!geminiReview?.request))return answer('내 제미나이 대화로 검토하려면 노트북 팡팡이에서 시작해 주세요.');
      if(cross&&parsed.withPhone&&(!phone?.request||phone.ready&&!await phone.ready()))return answer('등록된 휴대폰을 찾지 못해 교차 검토를 시작하지 않았어요. 휴대폰을 등록하거나 “폰 없이”로 시작해 주세요.');
      const members=cross?reviewers(parsed,viaAgy):[];
      const autoCheck=develop||(op==='team'||cross)&&checksFor(task);
      const label=cross?'두 차례 교차 검토로 주제와 의견을 공유합니다. 참여자 '+members.map(m=>m.name).join(' · ')+' · ':
        develop?(directed?'Dot 지휘 → ':'')+'Gemini·Antigravity·Codex에 주제 전송 및 검토 후 Codex 구현, 검사 통과 시 이번 변경만 공개 GitHub captain-agent/main에 커밋·푸시 · ':
        (directed?'Dot 지휘 → ':'')+(autoCheck?'캡틴 자동 검사 · ':'')+(task?(op==='team'?(viaAgy?'Antigravity의 Neon·Helium과 Codex':'Gemini와 Antigravity, Codex'):op==='review'?'Google 및 OpenAI':op==='review-codex'?'OpenAI':op==='gemini'&&viaAgy?'Gemini (Antigravity 경유)':'Google')+'에 검토 요청 전송 · ':'');
      if((label+(task||text)).length>320)return answer('승인창에서 전체 요청을 볼 수 있도록 조금 짧게 말해 주세요.');
      if((!['login','status'].includes(op)&&!await review({text:label+(task||text),target:'operation',caller,signal}))||!await allowed())return answer('승인되지 않아 실행하지 않았어요.');
      async function execute(){
        const [plan,checks]=await Promise.all([
          directed?direct(task).catch(()=>undefined):undefined,
          autoCheck?verify({signal}).catch(()=>null):undefined
        ]);
        const verification=autoCheck?checkSummary(checks):undefined;
        if(!await allowed()||signal?.aborted)throw Error();
        if(develop&&directed&&!plan)return answer('닷의 검토 방향을 확인하지 못해서 구현은 시작하지 않았어요. 연결 상태를 확인해 주세요.');
        const direction=plan?'Dot 지휘 · '+plan.name:directed?'Dot 응답 미확인 · 캡틴 기본 분담':'';
        // Only coalesce quota checks within the same reviewed request.
        let checked;
        const worker=single===standalone?(id,t,abort)=>standalone(id,t,abort,signal=>checked??=checkQuota(signal)):single;
        const team=op==='team'||develop?await teamAssessment(task,{single:worker,allowed,signal,viaAgy,finish,plan,verification,checks:autoCheck?checks??null:undefined}):null;
        const reply=cross?await crossReview(task,{phone,geminiReview,members,allowed,signal,checks:autoCheck?checks??null:undefined,
          agent:(id,t,s)=>id==='codex'?(finish??codex)(t,s):worker(id,t,s)}):
          team?team.report:['loginGoogle','loginAgy'].includes(op)?await signIn(op):op==='login'?await accounts():['agy','gemini'].includes(op)?(op==='gemini'&&viaAgy?'Gemini (Antigravity 경유) · '+await single('gemini-usage',task,signal):await single(op,task,signal)):
          summarize(await pipeline(op,{task,signal,onStage:()=>{}}));
        if(!await allowed()||signal?.aborted)throw Error();
        if(develop&&team.decision.proceed){
          const job=await implement(task);
          const status='세 의견이 일치하고 사전 검사를 통과했어요. '+job.reply;
          const pending={reply:status,topic:task,until:Date.now()+600000};
          if(results.size>=32)results.delete(results.keys().next().value);
          results.set(scope,pending);
          if(!deferTeam)return {...job,reply:status};
          return {...job,reply:status,delivered(text){
            if(results.get(scope)===pending)results.set(scope,{reply:text,topic:task,until:Date.now()+600000});
          }};
        }
        const report=team||cross?[reply.split('\n')[0],direction,verification,...reply.split('\n').slice(1)].filter(Boolean).join('\n'):reply;
        const safe=report.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,'').slice(0,4000);
        if(results.size>=32)results.delete(results.keys().next().value);
        results.set(scope,{reply:safe,topic:task,until:Date.now()+600000});
        return answer(safe);
      }
      if((op==='team'||cross||develop)&&deferTeam){
        const receipt=deferTeam(async()=>{
          try{return await execute()}finally{running=false}
        });
        queued=true;
        if(develop)return {...receipt,development:true,reply:'먼저 팀이 살펴볼게요. 수정과 검사, 깃허브 반영이 어디까지 됐는지 알려 드릴게요.'};
        if(cross){
          const steps=[parsed.manual&&'노트북 설정의 제미나이 검토',parsed.withPhone&&'등록한 휴대폰의 클로드 검토'].filter(Boolean);
          return {...receipt,reply:steps.length?steps.join('와 ')+'에서 두 차례 답을 전달해 주세요. 각 차례는 2분 30초 동안 열려요.':'제미나이와 안티그래비티, 코덱스가 두 차례 교차 검토해요.'};
        }
        return receipt;
      }
      return await execute();
    }catch{return answer('처리를 완료하지 못했어요. 노트북의 로그인 상태와 연결을 확인해 주세요.')}
    finally{if(!queued)running=false}
  }
  return {command,tick,remember};
}
