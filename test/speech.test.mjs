import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeech } from '../public/speech.js';

function setup(options = {}) {
  const sessions = [], notices = [], states = [], edits = [];
  class Recognition {
    start() { sessions.push(this); }
    stop() { this.stopped = true; }
    abort() { this.aborted = true; }
    result(text, isFinal = true) {
      const result = Object.assign([{ transcript: text }], { isFinal });
      this.onresult?.({ results: [result] });
    }
  }
  const input = Object.assign(new EventTarget(), {
    value: '내 PC에서', focus() { this.focused = true; },
  });
  input.addEventListener('input', e => edits.push([input.value, e.bubbles]));
  input.addEventListener('submit', () => assert.fail('Never submit a voice command'));
  const windowRef = { Event, isSecureContext: true, webkitSpeechRecognition: Recognition, ...options };
  const speech = createSpeech({
    input, windowRef, onListening: v => states.push(v), notify: v => notices.push(v),
  });
  return { input, speech, sessions, notices, states, edits };
}

test('Korean dictation adds only the final transcript to an editable draft', () => {
  const { input, speech, sessions, edits, states } = setup();
  speech.toggle();
  const [mic] = sessions;
  assert.equal(mic.lang, 'ko-KR');
  assert.equal(mic.continuous, false);
  mic.result('메모장', false);
  assert.deepEqual(edits, []);
  speech.toggle();
  assert.ok(mic.stopped);
  mic.result(' 메모장 열어 줘 ');
  mic.onend?.();
  assert.equal(input.value, '내 PC에서 메모장 열어 줘');
  assert.deepEqual(edits, [[input.value, true]]);
  assert.deepEqual(states, [true, false]);
});

test('the unprefixed API works on an empty draft', () => {
  let mic;
  class Native { start() { mic = this; } }
  const { input, speech } = setup({ SpeechRecognition: Native });
  input.value = '';
  speech.toggle();
  mic.onresult({ results: [{ isFinal: true, 0: { transcript: '내일 일정' } }] });
  mic.onend?.();
  assert.equal(input.value, '내일 일정');
});

test('typing or cancelling invalidates late events, even during the next session', () => {
  const { input, speech, sessions, states, notices } = setup();
  speech.toggle();
  input.value = '직접 쓴 명령';
  input.dispatchEvent(new Event('input'));
  assert.ok(sessions[0].aborted);
  speech.toggle();
  sessions[0].result('예전 명령');
  sessions[0].onerror?.({ error: 'aborted' });
  sessions[0].onend?.();
  assert.deepEqual(states, [true, false, true]);
  speech.cancel();
  speech.cancel();
  assert.ok(sessions[1].aborted);
  sessions[1].result('취소한 명령');
  assert.equal(input.value, '직접 쓴 명령');
  assert.deepEqual(notices, []);
  assert.deepEqual(states, [true, false, true, false]);
});

test('a programmatic change or excessive transcript never overwrites or truncates the draft', () => {
  const { input, speech, sessions, notices, edits } = setup();
  speech.toggle();
  input.value = '새 명령';
  sessions[0].result('이전 내용');
  input.maxLength = 6;
  speech.toggle();
  sessions[1].result('잘리면 안 되는 긴 문장');
  assert.equal(input.value, '새 명령');
  assert.deepEqual(edits, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /짧게/);
});

test('unsupported, insecure and failed startup focus the field with a Korean keyboard hint', () => {
  for (const options of [
    { webkitSpeechRecognition: undefined },
    { isSecureContext: false },
    { SpeechRecognition: class { start() { throw new Error('blocked'); } } },
  ]) {
    const { input, speech, sessions, notices, states } = setup(options);
    speech.toggle();
    assert.ok(input.focused);
    assert.match(notices[0], /키보드.*받아쓰기/);
    assert.equal(sessions.length, 0);
    assert.notEqual(states.at(-1), true);
  }
});

test('permission, network and empty results preserve drafts and suggest keyboard dictation once', () => {
  for (const error of ['not-allowed', 'service-not-allowed', 'network', 'no-speech', null]) {
    const { input, speech, sessions, notices, states, edits } = setup();
    speech.toggle();
    if (error) sessions[0].onerror({ error });
    sessions[0].onend?.();
    assert.deepEqual(states, [true, false]);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /키보드.*받아쓰기/);
    assert.ok(input.focused);
    assert.deepEqual(edits, []);
    assert.equal(input.value, '내 PC에서');
  }
});
