import test from 'node:test';
import assert from 'node:assert/strict';
import {spokenReply} from '../public/spoken-reply.js';

test('keeps Dot wording and spoken Korean, separating receipt status from the conversation',()=>{
  assert.equal(spokenReply('따뜻한 차 한 잔 할까요?'),'따뜻한 차 한 잔 할까요?');
  assert.equal(spokenReply('**Dot**이 iPad에서 Codex와 얘기했어요.'),'닷이 아이패드에서 코덱스와 얘기했어요.');
  assert.equal(spokenReply('We could start with tea.'),'We could start with tea.');
  assert.doesNotMatch(spokenReply('노트북에 Dot 전달을 요청했어요. 전송 결과를 기다릴게요.'),/노트북|전송|Dot/);
});
test('team speech preserves failures and missing direction, skipping long technical notes',()=>{
  const report='2/3 응답\nDot 응답 미확인 · 캡틴 기본 분담\n캡틴 자동 검사 2개 실패\nGemini · 상세한 설명\nCodex · 한 번 누를 때 녹음이 두 번 켜지는지 볼게요.';
  const spoken=spokenReply(report);
  assert.match(spoken,/두 명/);
  assert.match(spoken,/기본 순서/);
  assert.match(spoken,/문제가/);
  assert.match(spoken,/녹음/);
  assert.doesNotMatch(spoken,/상세한|Codex|셋 다|통과/);
});
