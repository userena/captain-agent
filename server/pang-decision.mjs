// Only a new, scoped user request can open the development path. An earlier
// topic, a reviewer response, or a camera description is never a work order.
export function captainChange(text){
  const task=text.normalize('NFKC').trim().replace(/[.!。]+$/,'');
  if(!/^(?:캡틴|팡팡이|captain)\s*(?:앱|프로젝트|코드)(?:에|에서|의|을|를)?\s+[가-힣a-z0-9 ]{2,150}(?:수정해|고쳐|개선해|구현해|추가해|만들어)\s*(?:줘요?|주세요|주라)$/i.test(task))return;
  if(/하지|말고|취소(?!\s*버튼)|그만|금지|보류|안\s*(?:해|돼)|말하면|라고|예시|사용법|삭제|지워|로그인|인증|권한|결제|배포|푸시|푸쉬|전송|비밀|비번|비밀번호|토큰|github|push|delete|deploy/i.test(task))return;
  return task;
}

export const reviewFormat='첫머리에 [진행], [보류], [질문] 중 하나를 붙이고 한 줄로 답하세요. 조건이나 의견이 충돌하거나 사람의 선택이 필요하면 [질문], 위험하면 [보류]를 쓰세요.';

export function recommendation(text){
  if(!text)return {note:null};
  const match=/^\[(진행|보류|질문)\]\s+([^\r\n[\]]{1,240})$/u.exec(text);
  // Keep unstructured advice visible, but never treat it as agreement.
  return match?{vote:match[1],note:match[2].trim()}:{note:text.replace(/[\r\n]+/g,' ')};
}

export function decideTeam(reviews,checks,expected=3){
  const ask=message=>({proceed:false,message});
  if(checks!==undefined&&!(checks?.ok===true&&Number.isSafeInteger(checks.passed)&&checks.passed>0&&checks.failed===0)){
    return ask(checks?.ok===false&&checks.failed>0?'자동 검사에서 문제가 나왔어요. 실패한 항목부터 고칠까요?':'검사 결과를 확인하지 못했어요. 점검부터 다시 할까요?');
  }
  if(![3,4].includes(expected)||reviews.length!==expected||reviews.some(item=>!item?.note))
    return ask('답이 오지 않은 팀원이 있어요. 받은 의견만으로 검토할까요?');
  const hold=reviews.find(item=>item.vote==='보류');
  if(hold)return ask(hold.name+'에서 위험을 짚었어요. 이 문제부터 확인할까요?');
  const question=reviews.find(item=>item.vote==='질문');
  if(question){
    const first=question.note.match(/^[^?？]{1,140}[?？]/u)?.[0];
    return ask(first||question.note.slice(0,140)+' 이 부분을 먼저 정할까요?');
  }
  if(!reviews.every(item=>item.vote==='진행'))
    return ask('모두 같은 판단인지 확인하지 못했어요. 의견 차이를 먼저 정리할까요?');
  return {proceed:true,message:(expected===4?'네':'세')+' 의견을 종합해 이 방법을 권해요. '+reviews.at(-1).note};
}
