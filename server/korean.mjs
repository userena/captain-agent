const compact = text => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const reply = message => ({ reply: message });
const kinds = {
  light: ['조명', '전등', '전구', '램프', '불', '등'],
  switch: ['플러그', '콘센트', '스위치'],
};
const families = [...kinds.light, ...kinds.switch];

// A room qualifier must match exactly. Never interpolate user-configured names
// into a regular expression or use a partial match to pick a device.
function matches(device, target) {
  const family = kinds[device.kind];
  if (!family) return false;
  const name = compact(device.name);
  const suffix = family.find(word => name.endsWith(word)) ?? '';
  const stem = name.slice(0, name.length - suffix.length);
  return target === name || family.some(word => target === word || target === stem + word);
}

function appliance(devices, label, action, value) {
  const target = label.replace(/(?:을|를|의)?(?:전원(?:을)?)?(?:좀|한번)?$/, '');
  if (!target) return reply('어떤 기기인지 이름도 말해 주세요. 예를 들어 “거실 불 켜 줘”처럼요.');
  const candidates = devices.filter(device => matches(device, target));
  if (!candidates.length) {
    // "유튜브 켜 줘" can still be offered to Dot or Codex.
    if (action !== 'brightness' && !families.some(word => target.endsWith(word))) return null;
    return reply('해당 기기를 찾을 수 없어요. 등록된 기기 이름을 확인해 주세요.');
  }
  if (candidates.length > 1) {
    const names = candidates.map(device => device.name).join(', ');
    return reply(`여러 기기가 있어요. 하나를 골라 주세요.\n${names}`);
  }
  const { id, kind } = candidates[0];
  if (action !== 'brightness') return { id, action };
  if (kind !== 'light') return reply('조명만 밝기를 조절할 수 있어요.');
  if (!(value >= 1 && value <= 100)) return reply('밝기는 1%부터 100%까지 정수로 말해 주세요.');
  return { id, action, value };
}

function percent(number) {
  if (/^\d{1,3}$/.test(number)) return Number(number);
  if (number === '백' || number === '일백') return 100;
  const digits = '영일이삼사오육칠팔구';
  const parts = /^(?:([일이삼사오육칠팔구]?)십)?([일이삼사오육칠팔구]?)$/.exec(number);
  if (!parts) return NaN;
  const tens = parts[1] === undefined ? 0 : digits.indexOf(parts[1] || '일');
  return 10 * tens + digits.indexOf(parts[2]);
}

const pcPrefix = /^(?:내|우리집|집)?(?:컴퓨터|pc|데스크탑|데스크톱|윈도우|노트북)/;
const apps = new Map([
  ['계산기', 'calculator'], ['메모장', 'notepad'], ['파일탐색기', 'explorer'], ['탐색기', 'explorer'],
]);

// Power requests use the original sentence, not the more permissive question
// and suffix removal used by the other PC commands.
function pcPower(input, prefix, computers, devices) {
  const raw = compact(input).replace(/피씨|피시/g, 'pc').replace(/[.!~。…]+$/u, '');
  const match = /^(?:(?:의)?전원(?:을)?|을|를)?(?:좀)?((?:꺼|켜|(?:시스템)?종료해)(?:주세요|줘요?|주라)?|끄기|켜기|(?:시스템)?종료)$/.exec(raw.slice(prefix.length));
  if (!match) return null;
  if (!computers.length) return reply('먼저 제어할 컴퓨터를 등록해 주세요.');
  if (computers.length !== 1 || devices.some(d => matches(d, prefix) || matches(d, prefix + '전원'))) {
    return reply('어떤 컴퓨터인지 확실하지 않아요. 내 기기에서 직접 선택해 주세요.');
  }
  const [pc] = computers;
  if (match[1].startsWith('켜')) {
    if (pc.id === 'pc') return reply('이 PC는 이미 켜져 있어요.');
    if (pc.actions?.includes('wake')) return { id: pc.id, action: 'wake' };
    return reply('이 컴퓨터에는 원격 켜기가 설정되지 않았어요.');
  }
  if (!/(?:컴퓨터|pc|데스크탑|데스크톱|윈도우|노트북)$/.test(prefix)) {
    return reply('종료하려면 “내 컴퓨터 종료”처럼 컴퓨터를 명시해 주세요.');
  }
  if (pc.id !== 'pc' || (pc.actions && !pc.actions.includes('shutdown'))) {
    return reply('이 컴퓨터에서는 Windows 종료를 지원하지 않아요.');
  }
  return { id: pc.id, action: 'shutdown' };
}

function pcAction(body, addressed) {
  if (addressed && /^(?:시스템)?(?:상태|정보|메모리|저장공간|디스크(?:용량)?)(?:를|을)?(?:좀)?(?:알려|보여|확인해|확인|조회해|조회|어때)?$/.test(body)) return 'status';
  if ((addressed || body.startsWith('화면')) && /^(?:화면(?:을)?)?(?:좀)?(?:잠가|잠궈|잠금|잠금해|잠그기)$/.test(body)) return 'lock';
  const app = /^(계산기|메모장|파일탐색기|탐색기)(?:을|를)?(?:좀)?(?:열어|열기|띄워|실행해?|시작해|켜|켜기|켜봐)$/.exec(body);
  if (app) return apps.get(app[1]);
  const audio = body.replace(/^(?:볼륨|소리|음량|사운드)(?:를|을)?(?:좀)?(?:한단계)?/, '');
  if (/^음소거(?:를)?(?:전환|토글)?(?:해|해봐)?$/.test(audio)) return 'mute';
  if (audio === body) return null;
  if (/^(?:올려|높여|키워|크게해?|올리기)$/.test(audio)) return 'louder';
  if (/^(?:내려|낮춰|줄여|작게해?|내리기)$/.test(audio)) return 'quieter';
  return null;
}

// Match whole conversational turns only. Device names, quoted instructions
// and explicit handoffs must not turn into gestures.
const smallTalk = [
  [/^(?:안녕(?:하세요|하세용)?|반가워요?|하이|좋은아침|잘잤어(?:요)?)$/, 'wave', '안녕하세요! 만나서 반가워요.'],
  [/^(?:지금)?(?:뭐해요?|뭐하니|뭐하고있어(?:요)?|뭐하는중이야|뭐하냐)$/, 'wave', '방금 불러 주셔서 손 흔들고 있어요.'],
  [/^(?:이리|여기|이쪽으로)(?:좀)?와(?:봐|줘|주세요)?$/, 'wave', '저 여기 있어요! 반갑게 손 흔들고 있어요.'],
  [/^(?:나를?|여기|이쪽)(?:좀)?봐(?:봐|줘|주세요)?$/, 'nod', '네, 집중하고 있어요. 말씀해 주세요.'],
  [/^(?:(?:내말|내목소리|제말|제목소리)?(?:잘)?들려요?|듣고있어(?:요)?|거기있어(?:요)?|있니)$/, 'nod', '네, 방금 하신 말이 잘 전달됐어요.'],
  [/^(?:정말|진짜|너무)?(?:고마워요?|고맙다|고맙습니다|감사해요?|감사합니다|땡큐)$/, 'nod', '도움이 됐다니 기뻐요!'],
  [/^(?:정말|진짜|너무|참)?(?:잘했어(?:요)?|잘했다|잘하네|수고했어(?:요)?|멋져요?|기특해요?)$/, 'heart', '칭찬해 주셔서 고마워요. 힘이 나요!'],
  [/^(?:정말|진짜|너무|참)?(?:귀여워요?|귀엽다|예뻐요?|이뻐요?)$/, 'heart', '헤헤, 고마워요. 하트 하나 받아 주세요!'],
  [/^(?:정말|많이|너무)?(?:좋아해요?|사랑해요?)$/, 'heart', '다정한 말 고마워요. 하트를 보낼게요!'],
];

function friendlyReply(input) {
  const phrase = compact(input).replace(/[.!?~。…]+$/u, '').replace(/[,!~]?캡틴(?:아|이(?:야)?)?$/, '');
  const match = smallTalk.find(([pattern]) => pattern.test(phrase));
  if (match) return { reply: match[2], motion: match[1] };

  const request = phrase.replace(/^(?:한번|좀)/, '').replace(/(?:봐|주세요|줄래요?|줘요?)$/, '');
  if (/^(?:춤(?:을)?(?:한번|좀)?춰|댄스해)$/.test(request)) return { reply: '하나, 둘! 같이 춤춰요!', motion: 'dance' };
  if (/^움직여$/.test(request)) return { reply: '이렇게요? 왼쪽으로, 오른쪽으로!', motion: 'dance' };
  if (/^손(?:을)?흔들어$/.test(request)) return { reply: '여기서 손 흔들고 있어요!', motion: 'wave' };
  if (/^(?:고개(?:를)?)?끄덕여$/.test(request)) return { reply: '네, 끄덕끄덕!', motion: 'nod' };
  if (/^하트(?:를)?(?:보여|해|보내)$/.test(request)) return { reply: '하트 받아 주세요!', motion: 'heart' };
  return null;
}

function localAnswer(command, devices) {
  if (/^(?:도움말|사용법|명령어(?:목록)?|뭐할수있어|무엇을할수있어)(?:알려|보여|요)?$/.test(command)) {
    return reply('“컴퓨터 상태 알려 줘”, “계산기 열어 줘”, “거실 불 켜 줘”처럼 말해 보세요. “기기 목록”으로 등록된 이름을 확인할 수 있어요.');
  }
  if (/^(?:지금|현재)?(?:시간|시각|몇시)(?:을|이)?(?:야|니|예요|인가요|알려|보여)?$/.test(command)) {
    const time = new Date().toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    return reply(`현재 시각은 ${time}입니다.`);
  }
  if (/^(?:오늘(?:은|의)?)?(?:날짜|며칠|몇일|무슨요일)(?:를|이)?(?:야|니|예요|인가요|알려|보여)?$/.test(command)) {
    const date = new Date().toLocaleDateString('ko-KR', { dateStyle: 'full' });
    return reply(`오늘은 ${date}이에요.`);
  }
  if (/^(?:등록된|연결된|내)?(?:기기|장치|디바이스)(?:들)?(?:목록)?(?:을|를)?(?:알려|보여|확인|뭐있어)?$/.test(command)) {
    return reply(devices.length ? `등록된 기기\n${devices.map(item => item.name).join('\n')}` : '아직 등록된 기기가 없어요.');
  }
  return null;
}

export function stripWakeWord(text) {
  return text.trim().replace(/^(?:캡\s*틴(?:\s*에이전트)?|(?:hey\s+)?captain(?:[ -]?agent)?)(?:아|이(?:야)?|\s+아(?=[\s,，:~!?.]|$)|(?=[\s,，:~!?.]|$))[\s,，:~!?.]*/iu, '');
}

export function parseKorean(text, devices = []) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const input = stripWakeWord(text);
  // An explicit handoff wins over local parsing. Preserve the original payload.
  const route = /^\/?(닷|도트|dot|코덱스|codex)(?:에게|한테|으로|로|아|야)?(?:\s*[:,：，]\s*|\s+|$)([\s\S]*)$/i.exec(input);
  if (route) {
    const name = /^(?:코덱스|codex)$/i.test(route[1]) ? 'codex' : 'dot';
    return route[2].trim() ? { route: name, text: route[2].trim() } : reply('전달할 내용도 말해 주세요.');
  }
  if (!input || /^(?:캡틴|captain)[.!?~。…]*$/u.test(compact(input))) {
    return { reply: '네, 듣고 있어요!', motion: 'nod' };
  }
  const command = compact(input)
    .replace(/[.!?~。…]+$/u, '')
    .replace(/(?:주세요|주실래요?|줄래요?|줄수있어(?:요)?|주겠어(?:요)?|주라|줘(?:요|봐)?)$/, '');
  // Only open a review screen. Text and speech never move files, commit or push.
  const task=command.replace(/^(?:내)?(?:컴퓨터|컴|pc|피씨|피시)(?:에서|의|에)?/,'');
  if (/^(?:내)?(?:바탕화면|데스크톱).*(?:정리|분류|모아|옮겨)/.test(task)) return {panel:'organize'};
  if (/^(?:c드라이브|저장공간|디스크|용량|임시파일|캐시).*(?:관리|정리|비우|비워|확인|얼마|남았|알려|보여|청소|확보)|^(?:용량|저장공간관리|디스크정리)$/.test(task)) return {panel:'storage'};
  if (/^(?:github|깃허브|깃헙|git|커밋|푸시|푸쉬|깃변경|깃상태|변경사항)/.test(task)) return {panel:'work'};
  if (/^(?:aws|에이더블유에스)/.test(task)) return {panel:'aws'};
  if (/^(?:전원관리|전원메뉴|깨우기설정|원격으로켜기설정)/.test(task)) return {panel:'power'};
  const answer = localAnswer(command, devices);
  if (answer) return answer;

  const computers = devices.filter(item => item.kind === 'pc');
  const spoken = command.replace(/피씨|피시/g, 'pc');
  const name = computers.length === 1 ? compact(computers[0].name).replace(/피씨|피시/g, 'pc') : '';
  const prefix = name && spoken.startsWith(name) ? name : pcPrefix.exec(spoken)?.[0];
  if (prefix) {
    const power = pcPower(input, prefix, computers, devices);
    if (power) return power;
  }
  const body = prefix ? spoken.slice(prefix.length).replace(/^(?:에서|으로|로|을|를|의|좀)/, '') : spoken;
  const action = pcAction(body, !!prefix);
  if (action) {
    if (!computers.length) return reply('먼저 제어할 컴퓨터를 등록해 주세요.');
    if (computers.length > 1) return reply('제어할 컴퓨터 한 대를 선택해 주세요.');
    return { id: computers[0].id, action };
  }

  const power = /^(.*?)(켜기|끄기|켜|꺼|켜봐|꺼봐)$/.exec(command);
  if (power) return appliance(devices, power[1], power[2].startsWith('켜') ? 'on' : 'off');

  const dim = /^(.*?)(밝기(?:를|는)?(?:좀)?)?(-?[\d.]+|[일이삼사오육칠팔구십백영공]{1,5})(%|퍼센트|프로|퍼)?(?:으?로(?:올려|낮춰|내려|높여)?|으?로?(?:해|맞춰|설정해|조절해|바꿔|변경해))?$/.exec(command);
  if (dim && (dim[2] || dim[4])) return appliance(devices, dim[1], 'brightness', percent(dim[3]));
  if (/(?:켜|끄|잠그|열|실행하)지(?:마|말|않)|(?:켜고|끄고|열고|잠그고)/.test(command)) {
    return reply('실행하지 않았어요. 기기 하나에 대한 명령을 한 번에 하나씩 말해 주세요.');
  }
  return friendlyReply(input);
}
