import {stripWakeWord} from './wake-word.mjs';

// The parser can emit only fixed operation, provider, distribution and suite
// names. Never forward a fragment of a spoken request as a test command.
const suites = [
  ['smoke', /스모크|기본점검|smoke/],
  ['npm', /엔피엠|npm/],
  ['node', /노드(?:닷?제이에스|js)?|node(?:js)?/],
  ['pytest', /(?:python|파이썬)?(?:pytest|파이테스트)/],
  ['unittest', /(?:python|파이썬)?(?:unittest|유닛테스트|단위테스트)/],
  ['cargo', /카고|카르고|러스트|rust|cargo/],
  ['go', /골랭|고언어|golang|go(?=test|테스트)/],
];

function operation(body) {
  const cmd = body
    .replace(/^(?:지금|방금|이전|마지막|최근|현재|실행중인|진행중인|한번(?!더)|좀)/, '')
    .replace(/(?:주세요|주실래요?|줄래요?|줘요?|주라)$/, '')
    .replace(/(?:라고|도록)(?:말해|전해|부탁해|시켜|해)$/, '')
    .replace(/(?:해|하|해봐)$/, '')
    .replace(/^(?:please)/, '').replace(/please$/, '')
    .replace(/(?:the)?(?:last|latest|current|running|previous)?(?=results?|status|report|$)/, '');
  if (/^(?:열어|열기|띄워|보여|목록|메뉴|설정|(?:창|화면|패널)(?:열어|보여)?|open|show|dashboard|panel|openpanel)?$/.test(cmd) && !/해(?:줘|주세요)?$/.test(body)) return 'open';
  if (/^(?:실행)?(?:취소|중단|중지|멈춰|멈추기|그만(?:돌려|해)?|종료|정지|cancel|stop|abort|interrupt)$/.test(cmd)) return 'cancel';
  if (/^(?:재실행|재시도|재시작|(?:다시|한번더)(?:한번)?(?:실행|시작|진행|돌려|돌리)?|retry|rerun|runagain)$/.test(cmd)) return 'retry';
  if (/^(?:(?:진행)?(?:결과|상황|현황|상태|기록|로그|보고서|리포트)(?:를|을)?(?:알려|보여|조회|보고|요약|확인|어때|어땠어)?|보고|조회|어땠어|어때|끝났어|(?:showme|show|check|get|report|summarize)?(?:results?|report|status|progress|log|logs)|report)$/.test(cmd)) return 'status';
  if (/^(?:실행|시작|진행|수행|돌려|돌리|돌려봐|시켜|해|run|start|execute)(?:하고(?:결과(?:를)?)?(?:보고|보여|알려|요약)|andreport(?:results)?)?$/.test(cmd)) return 'start';
  if (/^(?:좀)?해(?:줘요?|주세요|줄래요?)?$/.test(body)) return 'start';
  return null;
}

export function labIntent(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 300 || /[\r\n]/.test(text)) return null;
  const input = text.normalize('NFKC').trim();
  const request = stripWakeWord(input);
  const called = request !== input;
  let body = request.toLowerCase()
    .replace(/node\.js/g, 'nodejs').replace(/node\s+--test/g, 'nodetest')
    .replace(/python3?\s+-m\s+(pytest|unittest)/g, '$1')
    .replace(/go\s+test\s+\.\/\.{3}/g, 'gotest')
    .replace(/tests\b/g, 'test')
    .replace(/[.!?~。…]+$/, '').replace(/[\s,:]/gu, '');
  if (!/^[가-힣a-z0-9]+$/.test(body)) return null;
  const intent = {};
  const providers = [];
  body = body.replace(/(?:ask|tell|using|with|use)?(코덱스|codex|제미나이|제미니|gemini|클로드|claude|팡팡이?|pangpang|캡틴|captain(?:agent)?)(?:에게|한테|보고|으로|로|가|이|to)?/g, (_, name) => {
    providers.push(/코덱스|codex/.test(name) ? 'codex' : /클로드|claude/.test(name) ? 'claude' :
      /팡팡|pangpang|캡틴|captain/.test(name) ? 'pang' : 'gemini');
    return '';
  });
  if (providers.length > 1) return null;
  if (providers.length || called) intent.provider = providers[0] || 'pang';
  let scoped = false;
  body = body.replace(/(?:under|in|on|for)?(wsl2?|더블유에스엘|리눅스|linux|우분투|ubuntu|테스트랩|testlab)(?:환경)?(?:에서|으로|로|의|에|용)?/g, (_, env) => {
    scoped = true;
    if (env === '우분투' || env === 'ubuntu') intent.distro = 'Ubuntu';
    return /랩|lab/.test(env) ? '테스트' : '';
  });
  if (!scoped || !/테스트|test/.test(body)) return null;
  for (const [key, pattern] of suites) {
    if (!pattern.test(body)) continue;
    if (intent.suite) return null;
    intent.suite = key;
    body = body.replace(pattern, '');
  }
  body = body.replace(/(?:테스트|test)(?:를?좀|를|의)?/, '');
  const op = operation(body);
  return op ? { op, ...intent } : null;
}
