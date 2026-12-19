import {conversationalText,stripWakeWord,wakeAnswer} from './wake-word.mjs';

// Exact utterances share the same local actions and approval flow as Korean.
// Free-form instructions, negations and explicit handoffs never become device actions.
const commands=[
  [/^(?:(?:show|check|what is) )?(?:(?:the|my) )?(?:computer|pc|laptop|system) status$/, '컴퓨터 상태 알려 줘'],
  [/^(?:open|launch|start) (?:the )?calculator$/, '계산기 열어 줘'],
  [/^(?:open|launch|start) notepad$/, '메모장 열어 줘'],
  [/^(?:open|launch) (?:windows |file )?explorer$/, '파일 탐색기 열어 줘'],
  [/^(?:turn (?:the )?volume up|volume up|raise (?:the )?volume)$/, '볼륨 올려 줘'],
  [/^(?:turn (?:the )?volume down|volume down|lower (?:the )?volume)$/, '볼륨 내려 줘'],
  [/^(?:toggle mute|mute|unmute)(?: (?:the )?(?:pc|volume|sound))?$/, '음소거 전환'],
  [/^lock (?:the |my )?(?:screen|computer|pc|laptop)$/, '컴퓨터 잠가 줘'],
  [/^(?:shut ?down|turn off|power off) (?:the |my )?(?:pc|computer|laptop)$/, '컴퓨터 종료해 줘'],
  [/^(?:show |open |check |manage )?(?:my |the )?(?:storage|disk space|free space|drive space|storage settings)$/, '저장 공간 관리'],
  [/^(?:organize|sort|clean up) (?:my |the )?desktop(?: files| photos)?$/, '바탕화면 정리'],
  [/^(?:open|show|check) (?:my |the )?(?:agent team|agents|agent status|team)$/, '에이전트 목록'],
  [/^(?:show|open|check) (?:my |the )?(?:alarms|alerts|monitor|monitoring)$/, '서비스 감시'],
  [/^(?:show|open|check) (?:my |the )?(?:db|database|databases)(?: status)?$/, '데이터베이스'],
  [/^(?:show|open|check) (?:the )?git(?:hub| hub)?(?: changes| status)?$/, '깃허브 변경 사항'],
  [/^(?:show|open|check) (?:my )?aws(?: status)?$/, 'AWS 연결 확인'],
  [/^(?:show|open) (?:the )?test (?:lab|results)$/, '테스트 랩'],
  [/^(?:open|launch) (?:the )?terminal$/, '터미널 열어 줘'],
  [/^(?:open|launch) (?:vs code|visual studio code)$/, 'VS Code 열어 줘'],
  [/^(?:show|open) (?:my |the )?(?:routines|automations|recurring tasks)$/, '반복 작업'],
  [/^(?:pause youtube|pause the video|youtube pause)$/, '유튜브 일시정지'],
  [/^(?:resume youtube|play youtube|youtube play|resume the video)$/, '유튜브 재생'],
  [/^(?:open|launch) youtube$/, '유튜브 열어 줘'],
];
export function englishCommand(text){
  const raw=stripWakeWord(text);
  if(!/^[a-z]/i.test(raw))return raw;
  if(/[?？]/.test(raw)&&/^(?:please[ ,]+)?(?:shut ?down|turn off|power off)\b/i.test(raw))return raw;
  const clean=raw.replace(/\s+/g,' ').replace(/^please[ ,]+/i,'').replace(/(?:,? please)?[.!?]*$/i,'').trim();
  for(const [pattern,action] of commands)if(pattern.test(clean.toLowerCase()))return action;
  let m=/^search youtube for (.+)$/i.exec(clean);
  if(m)return '유튜브에서 '+m[1]+' 검색해 줘';
  m=/^play (.+) on youtube$/i.exec(clean);
  if(m)return '유튜브에서 '+m[1]+' 재생해 줘';
  m=/^(?:ask|tell) (codex|dot|agents|the team) (?:to )?(.+)$/i.exec(clean);
  if(m)return (/^(?:agents|the team)$/i.test(m[1])?'에이전트에게 ':m[1]+': ')+m[2];
  return raw;
}

export function englishReply(raw,devices=[]){
  const text=stripWakeWord(raw);
  if(!text && raw.trim())return wakeAnswer(raw);
  if(!/^[a-z]/i.test(text))return null;
  const clean=text.toLowerCase().replace(/^please[ ,]+/,'').replace(/(?:,? please)?[.!?]*$/,'').trim();
  const phrase=conversationalText(clean);
  if(/^(?:who are you|what(?: is|['’]s) your name)$/.test(phrase))return {motion:'nod',reply:'I’m PangPang!'};
  if(/^(?:hi|hello|hey|good morning|good evening)$/.test(phrase))return {motion:'wave',reply:'Hello! How can I help?'};
  if(/^(?:thank you|thanks|are you there)$/.test(phrase))return {motion:'nod',reply:'I’m here!'};
  if(/^(?:dance|do a dance)$/.test(phrase))return {motion:'dance',reply:'Let’s dance!'};
  const toggle=/^(?:turn|switch) (on|off) (?:the )?(.+)$/i.exec(clean);
  const reverse=/^turn (?:the )?(.+?) (on|off)$/i.exec(clean);
  const dim=/^(?:set|dim) (?:the )?(.+?)(?: brightness)? to (\d{1,3}) ?(?:%|percent)$/i.exec(clean);
  const name=toggle?.[2]??reverse?.[1]??dim?.[1];
  if(!name)return null;
  const found=devices.filter(item=>['light','switch'].includes(item.kind)&&item.name.trim().toLowerCase()===name);
  if(found.length!==1)return {reply:'Please use the exact name of one registered light or plug.'};
  const [device]=found;
  if(dim){
    const value=Number(dim[2]);
    if(device.kind!=='light'||value<1||value>100)return {reply:'Set a light to a value from 1 to 100 percent.'};
    return {id:device.id,action:'brightness',value};
  }
  return {id:device.id,action:toggle?.[1]??reverse[2]};
}
