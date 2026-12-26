import { stripWakeWord } from './wake-word.mjs';

const cli = /^(?:(?:윈도우|windows)?(?:터미널|terminal)|cli|cil|[씨시](?:엘아이|아이엘))(?:에서|으로|로)?/;
const pang = /^(?:pang(?![a-z])|팡(?!팡))/;
const terminalSuffix = /(?:in|using)(?:the)?(?:terminal|cli)$/;
const openTerminal = /^(윈도우|windows|우분투|ubuntu|리눅스|linux|wsl2?)?(?:터미널|terminal)(?:을|를)?(?:열어|열기|띄워|켜|실행해|시작해)$/;
const runTests = /^(전체|모든|통합|윈도우|windows|도커|docker|우분투|ubuntu|리눅스|linux|wsl2?)?(?:에서|로)?(?:테스트|tests?)(?:를)?(?:실행해?|시작해?|진행해?|돌려|돌려봐|해)?$/;

// Only complete phrases select a fixed operation. Keep malformed CLI requests
// local instead of sending the rest of the utterance to a conversational agent.
export function devIntent(text) {
  if (typeof text !== 'string') return null;
  const request = stripWakeWord(text.normalize('NFKC')).toLowerCase().replace(/^please[ ,]+/, '');
  const named = pang.test(request);
  const short = request.replace(/[.!。]+$/, '').replace(/ /g, '');
  const agent = /^(코덱스|커덱스|codex|안티그래비티|안티그래피티|antigravity|agy|제미나이|제미니|gemini)(?:cli|cil|[씨시](?:엘아이|아이엘)|터미널)/.exec(short);
  const scoped = cli.test(short) && !/^(?:cli|cil|terminal)[a-z]/.test(request);
  const inTerminal = /^(?:run|check|inspect|show)\b/.test(request) && terminalSuffix.test(short);
  const terminalRequest = /^(?:open|launch|start)?(?:the)?(?:윈도우|windows|우분투|ubuntu|리눅스|linux|wsl2?)?(?:터미널|terminal)/.test(short);
  const fallback = agent || named || scoped || inTerminal || terminalRequest ? 'help' : null;
  if (text.length > 200 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text) || !/^[a-z가-힣0-9]+$/.test(short)) return fallback;

  const command = short.replace(/(?:주세요|줘요?|주라|줄래요?|please)$/, '');
  if(agent){
    if(!/^(?:을|를)?(?:열어|열기|띄워|켜|실행해|시작해)$/.test(command.slice(agent[0].length)))return 'help';
    if(/^(코덱스|커덱스|codex)$/.test(agent[1]))return 'codexCli';
    return /^(제미나이|제미니|gemini)$/.test(agent[1])?'geminiCli':'agyCli';
  }
  const opening = openTerminal.exec(command) ?? /^(?:open|launch|start)(?:the)?(windows|ubuntu|linux|wsl2?)?terminal$/.exec(command);
  if (opening) return !opening[1] || /^(윈도우|windows)$/.test(opening[1]) ? 'terminal' : 'ubuntu';
  const shell = /^(윈도우|windows|우분투|ubuntu|리눅스|linux|wsl2?)터미널에서(테스트.*)$/.exec(command);
  if (shell && runTests.test(shell[2])) return /^(윈도우|windows)$/.test(shell[1]) ? 'windows' : 'linux';

  const local = named || scoped || inTerminal;
  let body = scoped ? command.replace(cli, '') : inTerminal ? command.replace(terminalSuffix, '') : command;
  if (named || scoped) body = body.replace(/^(?:pang|팡)/, '');
  const mode = /^(check|privacy|test|windows|linux|docker|status|terminal|ubuntu)(?:실행해?|돌려)?$/.exec(body);
  if (local && mode) return mode[1];
  if (/^(?:개발|테스트)환경(?:을|이|상태를|상태)?(?:점검|확인|검사)(?:해)?$/.test(body) ||
      /^(?:check|inspect)(?:the)?(?:development|test)environment$/.test(body) ||
      local && /^(?:상태|환경|연결)?(?:를|을)?(?:점검|확인|체크)(?:해)?$/.test(body)) return 'check';
  if (/^(?:개인정보|민감정보|깃기록)(?:를|을)?(?:검사|점검)(?:해)?$/.test(body) ||
      /^(?:run)?(?:the)?privacycheck$/.test(body)) return 'privacy';
  if (/^테스트(?:진행상황|진행률|현황)(?:을|를)?(?:알려|보여|확인해)?$/.test(body) ||
      /^(?:show|check)?(?:the)?testprogress$/.test(body) ||
      local && /^(?:테스트)?(?:상태|결과|진행상황)(?:를|을)?(?:알려|보여|확인해)?$/.test(body)) return 'status';

  const tests = runTests.exec(body) ?? /^run(?:the)?(all|windows|docker|ubuntu|linux|wsl2?)?tests?$/.exec(body);
  if (tests) {
    const target = tests[1];
    if (target === '윈도우' || target === 'windows') return 'windows';
    if (target === '도커' || target === 'docker') return 'docker';
    if (/^(?:전체|모든|통합|all)$/.test(target)) return 'test';
    if (local) return target ? 'linux' : 'test';
  }
  return fallback;
}
