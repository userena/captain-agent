import {readAwsTargets,voiceKey} from './aws-targets.mjs';
import { join } from 'node:path';
import { createProviders } from './providers.mjs';
import { createDiscussion, codexText } from './discussion.mjs';
import { createDevTools } from './dev-tools.mjs';
import { createRemoteDev } from './remote-dev.mjs';
import { createApple } from './apple.mjs';
import { createDatabase } from './database.mjs';
import { createLab } from './lab.mjs';
import { labIntent } from './lab-intent.mjs';
import { createAccountTurn } from './account.mjs';
import { stripWakeWord } from './wake-word.mjs';

export function studioIntent(text,aws) {
  const request=stripWakeWord(text);
  const short=voiceKey(request);
  if (/^(?:서버(?:이상|감시|경보|상태)|이상징후|디도스|ddos|해킹시도|요금폭증|보안알림|보안상태|서비스감시|경보)(?:를|을|내역|기록|상태)?(?:알려|열어|확인해|보여)?(?:줘|주세요)?$/.test(short))return {panel:'monitor'};
  if (/(?:토론|회의)(?:방|장)?(?:을|해|하자|시작|열|들어|만들|보여|$)/.test(short) && !/유튜브/.test(short)) {
    const topic=request.replace(/^(?:제미나이|팡\s*팡(?:\s*이)?|pang[ -]?pang|캡틴|captain(?:[ -]?agent)?|클로드|gemini|claude|ai)(?:(?:랑|와|과|이랑|하고)?[\s,]*(?:제미나이|팡\s*팡(?:\s*이)?|pang[ -]?pang|캡틴|captain(?:[ -]?agent)?|클로드|gemini|claude))*(?:랑|와|과|이랑|하고)?\s*(?:같이|함께)?\s*/i,'')
      .replace(/(?:에\s*대해(?:서)?|으로|로|을|를)?\s*(?:토론|회의)(?:방|장)?.*$/,'').trim();
    return {panel:'debate',task:{topic:topic.slice(0,1000)}};
  }
  const test=labIntent(text);
  if(test)return {panel:'lab',task:test};
  const database=/^(.*?)(?:의)?(?:데이터베이스|디비|db|rds)(?:연결|조회|상태|상태를|확인|목록|현황|사용량)?(?:보여|열어|알려|확인해|해)?(?:줘|주세요)?$/.exec(short);
  if(database){
    const alias=database[1];
    const selected=alias && aws?.databases.find(item=>[item.id,item.name,...item.aliases].some(value=>voiceKey(value)===alias));
    if(!alias || selected)return {panel:'database',task:{id:selected?.id||''}};
  }
  if (/^(?:노트북|작업|테스트와토론)(?:결과|보고서)(?:보여|열어|알려)?(?:줘|주세요)?$/.test(short))return {panel:'reports'};
  if(/^(?:테스트(?:랩|실|상태|결과|보고서|로그)?|wsl테스트)(?:를|을)?(?:알려|열어|보여|확인해)?(?:줘|주세요)?$/.test(short))return {panel:'lab'};
  const target=short.replace(/(?:을|를)?(?:열어|보여|실행해|켜|띄워|시작해|확인해|알려|조회해|연결해|열기|상태|목록)(?:줘|주세요|줄래)?$/,'');
  const tools={
    '터미널':'terminal','윈도우터미널':'terminal',terminal:'terminal','파워셸':'terminal','파워쉘':'terminal',
    '비주얼스튜디오코드':'vscode',vscode:'vscode','브이에스코드':'vscode','vs코드':'vscode',
    '우분투':'ubuntu','우분투터미널':'ubuntu',ubuntu:'ubuntu',wsl:'ubuntu','리눅스터미널':'ubuntu',
    '도커':'dockerList',docker:'dockerList','도커컨테이너':'dockerList','도커데스크톱':'dockerOpen',dockerdesktop:'dockerOpen'
  };
  if (Object.hasOwn(tools,target)) return {panel:'dev',task:{op:tools[target]}};
  if (/^(?:개발실|개발도구|개발메뉴|노트북제어)$/.test(target)) return {panel:'studio'};
  if (/^(?:ai연결|모델설정|제미나이|클로드|gemini|claude)$/.test(target)) return {panel:'models'};
  if (/^(?:애플개발자(?:계정)?|앱스토어커넥트|테스트플라이트|appledeveloper|appstoreconnect|testflight)$/.test(target)) return {panel:'apple'};
  if (/^(?:엑스코드|xcode|맥|mac|원격리눅스)(?:빌드|테스트)?(?:해(?:줘|주세요)?)?$/.test(target))
    return {panel:'remote',task:{op:target.includes('빌드')?'build':target.includes('테스트')?'test':/코드|code/.test(target)?'open':'status'}};
  return null;
}

// These are shared by every trusted client. Closing a Safari tab never owns or stops a task.
export function createStudio({dataDir,getRepo,getProfile,cli,fetchImpl,readJSON,writeJSON,canQueue,queue}) {
  const aws=readAwsTargets(dataDir,readJSON);
  const api=createProviders({dataDir,fetchImpl});
  const models=()=>({pang:{ready:true,model:'노트북'},codex:{ready:!!cli,model:'Codex CLI'},...api.status()});
  const discussionModels=()=>({...models(),account:{ready:!!cli&&canQueue()}});
  const ask=(provider,text,options)=>provider==='codex'?codexText(cli,text,options):api.ask(provider,text,options);
  const file=join(dataDir,'recent-results.json');
  let reports=[];
  try {
    const data=readJSON(file,[]);
    if (Array.isArray(data)) reports=data.slice(0,20);
  } catch { /* A damaged recent history should not block the assistant. */ }
  function saveReport(kind) {
    return ({id,state,started,ended,reply,provider,suite,distro})=>{
      // Never persist terminal output, discussion transcripts, configuration or provider keys.
      const item={kind,id,state,started,ended,reply,provider,suite,distro};
      reports=[item,...reports].slice(0,20);
      writeJSON(file,reports);
    };
  }
  return {
    lab:createLab({getRepo,models,ask,saveReport:saveReport('lab')}),
    discuss:createDiscussion({models:discussionModels,ask,account:createAccountTurn({dataDir,queue}),
      configure:api.configure,saveReport:saveReport('discuss')}),
    dev:createDevTools({getRepo}),
    remote:createRemoteDev({dataDir}),
    apple:createApple({dataDir,fetchImpl}),
    intent:text=>studioIntent(text,aws),
    database:createDatabase({getProfile,aws}),
    reports:()=>({reports:structuredClone(reports)}),
  };
}
