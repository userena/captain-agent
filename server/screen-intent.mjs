import {screenRequest} from '../public/screen-request.mjs';

// Recognize a request from the user's current utterance only. Neither chat
// history nor generated text can become input to Computer Use.
const feature=/(?:컴퓨터|컴터)\s*유[즈스]|computer[\s-]*use(?![a-z])/i;
const host=/(?:컴퓨터|컴터|노트북|데스크톱|데스크탑|피씨|피시|윈도우|맥북|\b(?:pc|computer|desktop|laptop|windows|macbook)\b)/i;
const control=/제어|조작|조종|컨트롤|원격|다룰|쓸|사용|마우스|키보드|화면|접근|control|operate|access|screen|mouse|keyboard|use my/i;
const help=/사용법|어떻게\s*(?:해|하|쓰|써|사용|작동)|뭐야|무엇|설명해|원리|예시|예를\s*들|방법|뜻이|알려\s*달라|what is|how (?:do|does|can|to)|explain|example/i;
const refusal=/(?:하|쓰|열|실행하|보|누르|켜|키|만지|보내|시키|클릭하|작동하)지\s*(?:는\s*)?(?:마|말|않)|지\s*마|취소(?:해|할|하|$)|그만(?:해|하|$)|하지\s*말|안\s*(?:해\s*도|써\s*도)|\b(?:cancel|stop|never mind|do not|don['’]t|never)\b/i;
const quoted=/^["'‘“«「『\x60]|(?:라고|라는|이란)\s*(?:말|하면|했|적|문장|뜻|전해|해\s*줘)|(?:명령|문장)(?:을|의)?\s*(?:예로|예시|번역|설명)|\b(?:quote|translate|say the words)\b/i;
const capability=/가능|되니|된다|되나|돼|되냐|될까|됐|안\s*되|못\s*(?:해|하|쓰|써|쓴|사용|보|봐)|[할쓸볼열]\s*(?:수|줄)|있[어니나냐]|없[어니나냐다]|지원|연결\s*(?:되|상태)|권한|켰어|켜져|보이니|보여$|왜\s*안|(?:can|could|do|are) you|able to|available|enabled|support|permission|access to|can['’]t|cannot/i;

// These match a UI action, not merely the name of an app in conversation.
// Native device, power and media intents take precedence over this fallback.
const surface=/(?:계산기|메모장|파일\s*탐색기|브라우저|크롬|엣지|사파리|파이어폭스|바탕\s*화면|모니터|(?:현재|지금|열린|열려\s*있는|활성)\s*(?:창|탭|화면)|화면|버튼|마우스|키보드|주소창|작업\s*표시줄|비주얼\s*스튜디오|브이\s*에스\s*코드|엑셀|터미널|\b(?:calculator|notepad|file explorer|browser|chrome|edge|safari|firefox|excel|terminal|mouse|keyboard|button|screen|active window|current tab|address bar|vs\s*code)\b)/i;
const koVerb=/(?:열어|켜|띄워|실행해|클릭해|눌러|입력해|선택해|스크롤해|이동해|전환해|확인해|보여|봐|읽어|알려|찾아|검색해|계산해|적어|써|가져와|조작해|최소화해|최대화해|캡처해|캡쳐해)\s*(?:봐|줘(?:봐|요)?|주라|주세요|줄래요?|주겠어|주실래요?|줄\s*수\s*있어(?:요)?)?$/;
const enVerb=/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:open|launch|start|show|switch to|select|click|press|type|read|check|scroll|find|search|look at|tell me|inspect|minimi[sz]e|maximi[sz]e|close)\b/i;
const cue=/^(?:컴퓨터|컴터)\s*유[즈스](?:\s*(?:기능|모드))?(?:\s*(?:으로|로|를|을|해서))?(?:\s*(?:써서|사용해(?:서)?|이용해(?:서)?|활용해(?:서)?|통해(?:서)?))?[\s,:，：]*(.*)$/is;
const enCue=/^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?(?:(?:use|using)\s+)?computer[ -]*use\b(?:\s+to\b)?[\s,:，：]*(.*)$/is;
const filler=/^(?:(?:너(?:는|도|가)?|네가|니가|그럼|지금|혹시|직접|좀|한번|please)\s+){1,4}/i;
const clean=s=>s.trim().replace(/[!?.~…。！？\s]+$/u,'');
const isBare=s=>/^(?:해|써|켜|써\s*봐|시작해|실행해|이용해|사용해|활성화해|해\s*봐|사용|시작|실행|기능|연결해)?\s*(?:좀\s*)?(?:줘(?:요)?|주세요|봐|줘봐|줄래|please)?$/i.test(clean(s));
const calculation=/(?:계산기|calculator).*(?:곱하기|더하기|나누기|빼기|[+×÷]|[0-9]\s*[-*x]).*(?:해\s*(?:줘|주세요)|해\s*봐|구해\s*줘|계산해\s*줘)$/i;
const action=s=>koVerb.test(clean(s))||enVerb.test(s)||calculation.test(clean(s));

export function screenIntent(spoken,{explicit=false}={}){
  const addressed=spoken.replace(/^(?:(?:닷|도트|dot)(?:아|야|에게|한테|(?:을)?\s*통해(?:서)?)?|via dot)[\s,:，：]+/i,'');
  const task=addressed.replace(/^(?:(?:ask|tell)\s+)?(?:코덱스|커덱스|codex)(?:아|야|에게|한테|으로|로|를)?[\s,:，：]+(?:to\s+)?/i,'');
  const body=(task===addressed?task:task.replace(/^(?:시켜서|시켜|통해서|통해)[\s,:，：]+/,'')).replace(filler,'');
  const recipient=/^(?:닷|도트|dot|코덱스|커덱스|codex)(?:에게|한테)\s/i.test(spoken);
  const named=feature.test(body);
  const use=cue.exec(body)??enCue.exec(body);
  const ui=surface.test(task);
  const device=host.test(body);
  const subject=named||device&&control.test(body);
  // Preserve a message explicitly addressed to someone else, including
  // "Dot, ask Codex to explain …". Only an actual UI task takes precedence.
  if(!explicit&&(recipient||addressed!==spoken&&task!==addressed)&&
    (!use||help.test(body)||capability.test(clean(body))&&!action(use[1])))return;
  if(!explicit&&(!named&&!device&&!ui||/^(?:유튜브|youtube\b)/i.test(body)))return;
  if(explicit&&!clean(body))return {kind:'clarify'};
  const work=use?use[1].trim():body;
  const request=screenRequest(work);
  if(quoted.test(body)&&request!=='write')return explicit?{kind:'clarify'}:undefined;
  if(refusal.test(body)||use&&/^(?:대신|말고|빼고)/.test(work))return {kind:'cancel'};
  if(!explicit&&/에\s*대해\s*(?:얘기|이야기)|\btalk about\b/i.test(body))return;
  if(request)return {kind:'task',text:explicit||(!use&&task===spoken)?spoken:work};
  if(subject&&help.test(body))return {kind:'help'};
  if(/^(?:can you see my (?:computer |laptop )?screen)$/i.test(clean(body))||
    device&&/(?:화면|모니터)(?:이|을)?\s*(?:보여|보이니|보여요|보이나요)$/.test(clean(body)))return {kind:'visibility'};
  const concrete=action(work)&&(ui||enVerb.test(work))&&!isBare(work);
  if(subject&&capability.test(clean(body))&&!concrete)return {kind:'status'};
  if(use){
    if(!concrete&&(isBare(work)||/^(?:야|가|는|은|이|도|에|의|랑|하고|관련|얘기|아무거나|뭐|어때|알려|테스트|어떤|써|사용할|쓸|할|해\s*봐)/.test(clean(work))))return {kind:'clarify'};
    return {kind:'task',text:explicit?spoken:work};
  }
  if(explicit)return {kind:'task',text:spoken};
  if(named){
    return action(body)&&ui?{kind:'task',text:spoken}:{kind:'clarify'};
  }
  if(!action(body)||help.test(body)||/였|했는데|라면|라고(?!\s*입력)|한다면|(?:않|안)\s*열|would happen|if i/i.test(body))return;
  if(/알려\s*(?:줘|주세요)?$|^tell me/i.test(clean(body))&&!/(?:제목|화면|표시|버튼|열려|클릭|결과|창|탭|screen|current|active|result)/i.test(body))return;
  const local=/(?:내\s*)?(?:노트북|컴퓨터|윈도우|pc|피시|피씨|데스크톱|데스크탑)\s*에서/i.test(body);
  if(!ui&&!local)return;
  if(!ui&&!/(?:열어|띄워|실행해|클릭해|눌러|입력해|검색해)/.test(body))return;
  if(/^(?:맥북|맥|다른\s*(?:pc|컴퓨터)|아이패드|휴대폰|스마트폰|폰)(?:에서|의|으로)/i.test(body))return;
  // An app launch followed by typing or clicking is one screen workflow.
  // Leave compound power and home-device commands to the device parser.
  const sequence=/(?:계산기|메모장|크롬|브라우저|엣지|탐색기|엑셀|터미널)(?:을|를)?\s*(?:열고|켜고|실행하고).+(?:입력|적어|써|검색|클릭|눌러|계산|확인|알려)/.test(body)
    && !/(?:종료|전원|재시작|꺼|끄고|플러그|조명|불\s*켜)/.test(body);
  const direct=addressed!==spoken||task!==addressed;
  if(sequence&&!direct)return {kind:'task',text:spoken};
  return {kind:direct?'task':'fallback',text:direct?body:spoken};
}

export async function screenAnswer(kind,spoken,controlStatus,guest){
  const en=!/[가-힣]/.test(spoken);
  const answer=(ko,english)=>({type:'answer',reply:en?english:ko,motion:'nod'});
  if(kind==='cancel')return answer('화면 작업을 보내지 않았어요.','I did not send a screen task.');
  let status;
  try{status=await controlStatus?.()}catch{/* A failed feature check is not proof that it is disabled. */}
  if(status?.configured===false)return answer('노트북의 Captain Agent 설정에서 작업용 Codex 대화를 먼저 연결해 주세요.',
    'Connect a Codex conversation in Captain Agent on your laptop first.');
  if(status?.computerUse==='disabled')return answer('노트북의 Codex에서 컴퓨터 유즈가 꺼져 있어요. 기능을 켜고 다시 말씀해 주세요.',
    'Computer Use is turned off in Codex on your laptop. Please turn it on first.');
  const ready=status?.configured===true&&status.computerUse==='enabled';
  const ko=ready?'노트북의 Codex에 컴퓨터 유즈가 켜져 있어요. 실제 연결은 노트북에서 연결 점검으로 확인할 수 있어요.':'지금은 노트북의 컴퓨터 유즈 설정을 확인하지 못했어요.';
  const english=ready?'Computer Use is enabled in Codex on your laptop. Use the connection check on the laptop to test the session.':'I could not verify the Computer Use setting on your laptop.';
  if(kind==='visibility')return answer(ko+' 지금 화면을 보고 있지는 않아요. 확인할 창을 말씀해 주세요.',
    english+' I am not viewing your screen now. Tell me which window to check.');
  return answer(ko+' “계산기 열어서 9 곱하기 6 눌러 줘”처럼 말씀해 주세요.'+(guest?' 노트북에 승인 요청이 뜨면 확인해 주세요.':''),
    english+' Try saying “Open Calculator and multiply nine by six.”'+(guest?' Check your laptop for an approval prompt.':''));
}
