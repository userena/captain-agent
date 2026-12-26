import {stripWakeWord} from './wake-word.mjs';

function inspection(job){
  if(/^(?:봐|살펴봐|살펴보자|확인해|점검해|분석해|뭐가?(?:떠|열려)?있어|뭐가보여)$/.test(job))return true;
  const follow=job.replace(/^(?:(?:살펴)?보고|확인하고|점검하고)(?:네가|니가|너가|직접|스스로|알아서|좀){0,3}/,'');
  if(follow!==job&&/^(?:해|봐|판단해|점검해|분석해)$/.test(follow))return true;
  return /^(?:뭐가문제인지|어디가잘못됐는지|왜안되는지|어디서막혔는지|어떻게하면될지|문제(?:점은?|점을?|를)?)(?:판단해|알려|말해|찾아|확인해)$/.test(follow);
}

// Shared by camera routing and the laptop. Match whole requests only.
export function screenRequest(text){
  const s=stripWakeWord(text).replace(/[\s,，]+/g,'').replace(/[!?.~…。！？]+$/u,'')
    .replace(/^(?:(?:컴퓨터|컴터)유[즈스](?:로|를?써서|를?사용해서)?|지금|현재|네가|니가|너가|너|팡팡이가|코덱스가|직접|스스로|알아서|좀|한번){1,6}/,'')
    .replace(/(?:줘요?|주세요|주라|줄래요?|주겠어)$/,'');
  const local=s.replace(/^(?:내|이)?(?:노트북|컴퓨터|PC|윈도우)(?:에서|의)?/i,'');
  const area=/^(?:크롬|브라우저|엣지|메모장|계산기)?(?:현재|지금|열린|열려있는|활성)?(화면|창|탭)(?:을|를|에는?|만)?(?:좀|한번|직접|스스로|알아서){0,3}/.exec(local);
  if(area){
    const job=local.slice(area[0].length);
    if(inspection(job))return 'inspect';
    if(area[1]!=='화면'&&job==='닫아')return 'act';
    if(/^(?:맨)?(?:아래로|위로|끝까지)?스크롤(?:을)?(?:올려|내려|해)$/.test(job))return 'act';
  }
  if(local!==s&&/^돋보기(?:를)?켜$/.test(local))return 'act';
  if(/^메모장(?:을)?(?:열어서|열고|켜서|켜고)[가-힣a-zA-Z0-9]{1,40}(?:이?라고)적어$/.test(local))return 'write';
}
