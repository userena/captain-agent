import {stripWakeWord} from './wake-word.mjs';
import {screenRequest} from './screen-request.mjs';

const installed=new WeakMap();
export function probeLocalSpeech(host,lang){
  const Driver=host.SpeechRecognition??host.webkitSpeechRecognition;
  if(!host.isSecureContext||typeof Driver?.available!=='function'||!['ko-KR','en-US'].includes(lang))return;
  if(!installed.has(Driver))installed.set(Driver,new Map());
  const states=installed.get(Driver);
  if(states.has(lang))return;
  states.set(lang,false);
  // No recording, download, or permission request. Never await a capability
  // query between a user's touch and the corresponding start().
  return Promise.resolve().then(()=>Driver.available({langs:[lang],processLocally:true}))
    .then(result=>states.set(lang,result==='available'),()=>states.set(lang,false));
}
export function preferLocalSpeech(mic,Driver){
  if(installed.get(Driver)?.get(mic.lang)&&'processLocally' in mic){
    try{mic.processLocally=true}catch{installed.get(Driver).delete(mic.lang)}
  }
}
export function refreshSpeech(Driver,lang){
  installed.get(Driver)?.delete(lang);
}

const colours=['빨간색','주황색','노란색','초록색','청록색','파란색','보라색','분홍색','흰색','회색','검은색'];
function colour(r,g,b){
  const max=Math.max(r,g,b),min=Math.min(r,g,b),range=max-min;
  if(max<38)return 10;
  if(range<Math.max(18,max*.15))return min>207?8:9;
  const hue=((max===r?(g-b)/range:max===g?2+(b-r)/range:4+(r-g)/range)*60+360)%360;
  return hue<14||hue>=348?0:hue<43?1:hue<68?2:hue<160?3:hue<197?4:hue<253?5:hue<300?6:7;
}
export function measureView(video,doc){
  if(doc.hidden||!video||video.readyState<2||!video.videoWidth||!video.videoHeight)
    throw Error('카메라가 준비되면 다시 물어봐 주세요.');
  const sample=doc.createElement('canvas');
  sample.width=32;sample.height=24;
  try{
    const ctx=sample.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(video,0,0,32,24);
    const data=ctx.getImageData(0,0,32,24).data;
    let sum=0;
    const votes=colours.map(()=>0);
    for(let i=0;i<data.length;i+=4){
      const r=data[i],g=data[i+1],b=data[i+2];
      sum+=.2126*r+.7152*g+.0722*b;
      const x=i/4%32,y=Math.floor(i/128);
      if(x>=12&&x<20&&y>=9&&y<15)votes[colour(r,g,b)]++;
    }
    const count=Math.max(...votes);
    return {brightness:Math.round(sum*100/(255*768)),centre:count>=25?colours[votes.indexOf(count)]:'여러 색'};
  }finally{sample.width=sample.height=0}
}

export function deviceIntent(text){
  if(screenRequest(text))return 'command';
  const s=stripWakeWord(text.normalize('NFKC')).replace(/[,.?!~…。\s]/gu,'');
  if(/^(?:캡틴|팡팡이|captain)(?:앱|프로젝트|코드)/i.test(s)||/교차(?:검증|검토)/.test(s))return 'command';
  if(/^(?:기기|아이패드)(?:안)?에서만(?:카메라로?)?(?:봐|보자|켜줘)$/.test(s))return 'preview';
  if(/^(?:기기|아이패드)(?:에서|로)?(?:만)?(?:현재|지금)?(?:몇시야|시간알려줘)$/.test(s))return 'clock';
  if(/^(?:지금|여기|이거|이건|이게|이화면|화면|카메라|가운데|중앙|앞에|좀|화면의|는|은|에|가)*(?:무슨색이야|어떤색이야|색깔이뭐야|색알려줘|색깔알려줘|얼마나밝아|밝기어때|밝기알려줘|너무어두워|어두워|밝아)$/.test(s))return 'measure';
  if(/지마|말고|취소|그만|않|보류|말아|싫|안해|금지|지말|했다|라고|말하면/.test(s))return '';
  const team=/셋이|팀으로|세명이|팀한테|팀에게|에이전트들|지휘해|나눠서|같이검토|분업|오케스트레이션/.test(s);
  if(team&&/카메라화면|지금보이는|눈앞의|카메라에보이는/.test(s)&&/검토|분석|점검|살펴/.test(s))return 'view-team';
  if(team||/^(?:방금|아까|최근|직전|이전)?(?:팀)?(?:작업)?결과/.test(s))return 'command';
  return '';
}
export function reading({brightness,centre}){
  return '화면 중앙은 '+(centre==='여러 색'?'여러 색이 섞여 보여요.':centre+'에 가까워요.')+
    ' 화면 전체 밝기는 100점 중 '+brightness+'점 정도예요.';
}
export function sceneBrief(value){
  if(typeof value!=='string'||!value.trim()||value.length>150||
    /[0-9]{4}|@|https?:|www\.|비밀|비번|인증|계좌|연락처|주소|여권|이메일|개인정보|전화번호|password|token|secret|(?:api|access)[ -]?key|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/i.test(value))return '';
  return value.trim();
}
