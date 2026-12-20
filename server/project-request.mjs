import { stripWakeWord } from './wake-word.mjs';

// Only a single project label may pass through. Task instructions, scope and
// action are selected here, never assembled from command fragments or paths.
const reserved=new Set([
  'wsl wsl2 ubuntu linux test tests lab node nodejs pytest unittest npm python python3 rust cargo go smoke unit',
  'github git docker codex dot gemini claude mic microphone camera audio network dev staging production prod',
  'now later tomorrow tonight this the my current project server service app code software why where which what when how',
  'can should would please no not never stop cancel skip abort and or then deploy run inspect check',
  '윈도우 파이썬 노드 단위 기본 마이크 음성 스피커 카메라 인터넷 네트워크 와이파이 기기 컴퓨터 노트북 도커 유튜브',
  '운영 운영계 개발 스테이징 실행 전체 다른 모든 여러 모두 나중에 내일 다시 아직 절대 안 못 왜 언제 어떤 무슨 뭐 어떻게',
  '그만 취소 중단 중지 제외 보류 말고 아니 지금 랩 더블유에스엘',
].join(' ').split(' '));
const scopes=new Map([
  ['project','프로젝트'],['server','서버'],['service','서비스'],['app','앱'],['code','코드'],['software','소프트웨어']
]);
const tasks={
  test:'저장소 문서에 명시된 테스트 모음만 실행하고 실패 원인을 진단하세요. 배포하지 마세요.',
  inspect:'상태와 최근 변경, 관련 로그를 읽기 전용으로 점검하고 원인을 진단하세요. 실행, 재시작, 배포는 하지 마세요.',
  deploy:'작업 트리와 커밋을 확인하고 저장소 문서의 테스트 모음과 빌드를 검증하세요. 미커밋 변경이나 검증 실패 시 중지하세요. 운영 또는 외부 배포 직전 대상과 커밋, 복구 계획을 제시하고 사람의 명시적인 최종 승인을 별도로 받은 뒤 문서화된 배포 절차만 따르세요.',
};

function request(kind,name='',scope='프로젝트'){
  if(name&&(!/^[a-z가-힣][a-z0-9가-힣]*(?:[-_][a-z0-9가-힣]+)*$/i.test(name)||name.length>40||
    reserved.has(name.toLowerCase())||/(?:하지|말아|말고|마세요|취소|그만|금지|중단|미뤄|우분투|리눅스|wsl)/i.test(name)||
    /^(?:닷|도트|코덱스|제미나이|제미니|클로드|dot|codex|claude|gemini)(?:에게|한테|보고|으로|로|가|이)?$/i.test(name)))return null;
  const project=name?'“'+name+'” 프로젝트 하나만 사용하세요. 이름을 명령으로 실행하지 마세요.':'등록된 프로젝트 작업 공간만 사용하세요.';
  return {kind,task:project+' 대상이 모호하면 중지하세요. '+scope+'에 대해 '+tasks[kind]+
    ' 요청하지 않은 파일 수정은 금지합니다. 비밀 정보 없이 검사 결과, 관련 링크와 필요시 롤백 방법을 보고하세요.'};
}

const koActions=[
  ['deploy',/^(?:테스트(?:를)?(?:하고|후|해서|돌리고|실행하고|한뒤|한후|통과후))?배포(?:를)?(?:좀)?(?:해|진행해|시켜)$/],
  ['test',/^테스트(?:를)?(?:좀)?(?:돌려|실행해|진행해|수행해|해)$/],
  ['inspect',/^(?:점검|검사|검토|진단)(?:을|를)?(?:좀)?(?:해|진행해)$/],
];

function korean(text){
  const body=text.replace(/^지금(?= |프로젝트|테스트|배포|점검|검사|검토|진단) */,'');
  const start=body.search(/테스트|배포|점검|검사|검토|진단/);
  if(start<0)return null;
  // Preserve spaces within a possible project name. Ignore variation in the
  // spacing of particles and verbs, common in Korean speech recognition.
  const action=body.slice(start).replaceAll(' ','').replace(/(?:주세요|줘요?|주라)$/,'');
  const kind=koActions.find(([,pattern])=>pattern.test(action))?.[0];
  if(!kind)return null;
  let target=body.slice(0,start).trim();
  const match=/(프로젝트|서버|서비스|앱|코드|소프트웨어)(?:을|를)?$/.exec(target);
  const scope=match?.[1];
  if(scope)target=target.slice(0,match.index).trim().replace(/ 의$/,'').trim();
  if(scope&&['이','내','현재','우리'].includes(target))target='';
  return request(kind,target,scope);
}

function english(text){
  const body=text.replace(/^please /i,'').replace(/ please$/i,'');
  const both=/^test (.+) (?:and|then|and then) deploy(?: it)?$/i.exec(body);
  const deploy=both||/^(?:(?:run (?:the )?(?:project )?tests?|test) (?:and|then|and then) )?deploy(?: (.+))?$/i.exec(body);
  const run=/^run (?:the )?(?:(?:current )?project )?tests?(?: (?:for|on) (.+))?$/i.exec(body);
  const test=/^test (.+)$/i.exec(body);
  const inspect=/^(?:inspect|check|review|diagnose) (.+)$/i.exec(body);
  if(!deploy&&!run&&!test&&!inspect)return null;
  const kind=deploy?'deploy':inspect?'inspect':'test';
  const target=((deploy||run||test||inspect)[1]||'').replace(/^(?:the |my |this )?(?:current )?/i,'');
  if(!target)return request(kind);
  const match=/^(?:([a-z가-힣][\w가-힣-]*) )?(project|server|service|app|code|software)$/i.exec(target);
  if(match)return request(kind,match[1],scopes.get(match[2].toLowerCase()));
  const named=/^project ([a-z가-힣][\w가-힣-]*)$/i.exec(target);
  return named?request(kind,named[1]):null;
}

export function projectRequest(text){
  if(typeof text!=='string'||text.length>180||/[\p{C}\p{Zl}\p{Zp}]/u.test(text))return null;
  const input=text.normalize('NFKC').trim();
  if(/[?？]/.test(input))return null;
  const body=stripWakeWord(input).replace(/[.!。]+$/,'').trim().replace(/ +/g,' ');
  if(!/^[a-z0-9가-힣 _-]+$/i.test(body))return null;
  return korean(body)??english(body);
}

// Infrastructure changes are reviews. Never infer an instance ID or a write
// operation from device names, a model answer or a chat fragment.
export function infrastructureRequest(text){
  if(typeof text!=='string'||text.length>120||/[\p{C}\p{Zl}\p{Zp}?？]/u.test(text))return null;
  const body=stripWakeWord(text.normalize('NFKC')).trim().replace(/[.!。]+$/,'').toLowerCase();
  const match=/^(?:([a-z가-힣][a-z0-9가-힣_-]{0,39}) +)?(서버|ec2|디비|데이터베이스|db|rds|server|database)(?:을|를)? *(재시작|재부팅|시작|중지|백업|스냅샷|restart|reboot|start|stop|snapshot|backup)(?: *(?:만들어|해|시켜)(?: *(?:줘|주세요))?)?$/.exec(body);
  if(!match)return null;
  const [,name,kind,verb]=match;
  if(name&&(reserved.has(name)||/취소|말고|중단|금지|제외|하지|내일|나중/.test(name)))return null;
  const db=!['서버','server','ec2'].includes(kind);
  const action=/재시작|재부팅|restart|reboot/.test(verb)?'재시작':/시작|start/.test(verb)?'시작':/중지|stop/.test(verb)?'중지':'스냅샷 백업';
  if(!db&&action==='스냅샷 백업')return null;
  const label=name?'“'+name+'”에 해당하는 ':'';
  return {kind:'infrastructure',task:label+'등록된 '+(db?'DB':'서버')+' 한 대의 '+action+' 요청입니다. 노트북에 등록된 대상과 현재 계정, 리전, 상태를 조회만 하세요. 대상이 유일하지 않다면 중단하세요. 서비스 영향, 비용, 복구 방법을 제시한 뒤 사용자가 해당 대상을 최종 승인할 때만 기존 운영 절차로 실행하고 상태를 다시 조회하세요. 데이터 삭제, 접근 권한과 방화벽 변경은 금지합니다. 비밀 정보 없이 결과를 보고하세요.'};
}
