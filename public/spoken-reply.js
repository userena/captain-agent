// The message in the transcript stays verbatim. Adapt only the spoken copy.
export function spokenReply(text){
  const value=text.trim();
  const team=/^([0-4])\/([34]) 응답\n/.exec(value);
  if(team){
    const lines=value.split('\n');
    const decision=lines.find(line=>line.startsWith('팡팡이 판단 · '));
    if(decision)return naturalKorean(decision.slice('팡팡이 판단 · '.length));
    const summary=lines.findLast(line=>line.startsWith('Codex · '))?.slice(8).trim();
    const checks=lines.find(line=>line.startsWith('캡틴 자동 검사 '));
    const warning=checks?.includes('실패')?'검사에서 문제가 나왔어요. ':checks?.includes('미확인')?'검사는 아직 확인이 안 됐어요. ':'';
    const progress=['아직 아무한테도 답을 못 받았어요.','한 명한테 답이 왔어요.','두 명한테 답이 왔어요.',team[2]==='3'?'셋 다 답했어요.':'세 명한테 답이 왔어요.','넷 다 답했어요.'][Number(team[1])];
    const direction=lines.includes('Dot 응답 미확인 · 캡틴 기본 분담')?'닷의 답이 늦어져서 기본 순서로 나눠 봤어요. ':'';
    const takeaway=summary&&summary!=='응답 미확인'?summary:'';
    return naturalKorean(direction+progress+' '+warning+takeaway);
  }
  if(value.startsWith('승인됐어요. 팀 검토'))return '응, 같이 살펴볼게요. 끝나면 바로 얘기해 줄게요.';
  if(value.startsWith('노트북에 Dot 전달')||value.startsWith('이미 열려 있는 Codex 대화에 요청'))
    return '잠깐만요. 답이 오면 바로 들려줄게요.';
  if(value.startsWith('Codex 대기열에 등록했지만')||value.startsWith('전달 확인이 늦어지고'))
    return '연결이 좀 늦네요. 다시 보내지 않아도 돼요.';
  return /[가-힣]/u.test(value)?naturalKorean(value):value;
}

function naturalKorean(text){
  return text.replace(/^\s*#{1,6}\s+/gm,'').replace(/\*\*|__|[*\x60]/g,'')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi,'$1')
    .replace(/https?:\/\/[^\s]+/gi,'화면에 있는 링크')
    .replace(/\b(Codex|Antigravity|Gemini|Dot|GPT|API|E2E|iPad|iPhone|Wi-Fi|PC)\b/gi,word=>({
      codex:'코덱스',antigravity:'안티그래비티',gemini:'제미나이',dot:'닷',gpt:'지피티',
      api:'에이피아이',e2e:'처음부터 끝까지',ipad:'아이패드',iphone:'아이폰','wi-fi':'와이파이',pc:'피씨'
    })[word.toLowerCase()])
    .replace(/\s*[·→]\s*/g,', ').replace(/\n+/g,' ').replace(/ +/g,' ').trim();
}
