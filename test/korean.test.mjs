import assert from 'node:assert/strict';
import test from 'node:test';
import { parseKorean } from '../server/korean.mjs';

const pc = { id: 'pc', name: '내 컴퓨터', kind: 'pc' };
const lamp = { id: 'ha:light.living', name: '거실 조명', kind: 'light', canDim: false };
const plug = { id: 'plug-1', name: '책상 플러그', kind: 'switch' };
const devices = [pc, lamp, plug];
const parse = (text, list = devices) => parseKorean(text, list);

test('spoken Korean and typed PC commands share the same exact actions', () => {
  for (const [input, action] of [
    ['캡틴아, PC 상태 알려 줘!', 'status'], ['컴퓨터 상태', 'status'],
    ['내 피씨의 상태를 확인해 주세요.', 'status'], ['계산기 켜 줘', 'calculator'],
    ['내 컴퓨터에서 계산기를 좀 열어 줄래?', 'calculator'], ['메모장 열어 줘', 'notepad'],
    ['메모장 실행해줘', 'notepad'], ['파일 탐색기 띄워 주세요', 'explorer'],
    ['컴퓨터 볼륨 높여줘', 'louder'], ['소리 좀 키워 줘', 'louder'],
    ['음량을 한 단계 낮춰 줄래요?', 'quieter'], ['음소거 전환해 줘', 'mute'],
    ['내 컴퓨터 잠가', 'lock'], ['화면을 잠궈 주세요', 'lock'],
  ]) assert.deepEqual(parse(input), { id: pc.id, action }, input);
  const studio = { ...pc, name: '작업실 PC' };
  assert.deepEqual(parse('작업실 PC에서 메모장 실행해 줘', [studio]), { id: studio.id, action: 'notepad' });
  assert.deepEqual(parse('작업실 피시의 상태 알려줘', [studio]), { id: studio.id, action: 'status' });
});

test('only explicit single-PC requests produce a shutdown intent', () => {
  for (const input of [
    'PC 전원 꺼줘', '컴퓨터 꺼줘', '데스크탑 종료해줘', '내 컴퓨터 종료',
    '캡틴아, 내 피씨의 전원을 좀 꺼 주세요!', '컴퓨터를 종료해 줘.', '윈도우 시스템 종료',
  ]) assert.deepEqual(parse(input), { id: 'pc', action: 'shutdown' }, input);
  assert.deepEqual(parse('작업실 PC 꺼줘', [{ ...pc, name: '작업실 PC' }]), { id: 'pc', action: 'shutdown' });
  for (const input of ['컴퓨터 켜줘', 'PC 전원 켜 주세요', '내 컴퓨터 켜기']) {
    assert.match(parse(input).reply, /이미 켜져 있어요/, input);
  }
  const other = { ...pc, id: 'office', name: '작업실 PC', actions: ['wake'] };
  assert.deepEqual(parse('작업실 PC 켜 줘', [other]), { id: 'office', action: 'wake' });
  assert.ok(parse('작업실 PC 꺼 줘', [other])?.reply);
  assert.ok(parse('윈도우 종료', [{ ...pc, actions: ['status'] }])?.reply);
});

test('ambiguous, negative, scheduled or indirect language never shuts down the machine', () => {
  for (const input of [
    '꺼줘', '종료', '전원 꺼 줘', '컴퓨터 화면 꺼줘', '컴퓨터에서 꺼줘', '메모장 종료해줘',
    '컴퓨터 끄지마', 'PC 전원은 끄지 말아줘', '컴퓨터 꺼 주지 마', '컴퓨터 종료하지마',
    '컴퓨터 안 꺼 줘', 'PC 종료?', '컴퓨터 꺼 줄 수 있어?', '컴퓨터 종료하는 법 알려줘',
    '컴퓨터 꺼줘라고 써 줘', '컴퓨터 껐다 켜 줘', '15분 뒤에 컴퓨터 꺼줘',
    '컴퓨터 끄고 켜 줘', '거실 불 끄고 컴퓨터 꺼 줘', 'PC 꺼 줘. 플러그도 꺼 줘.',
    'Dot에게 컴퓨터 꺼줘', '컴퓨터 전원 종료 취소', '컴퓨터 종료해줘 /f',
  ]) assert.notEqual(parse(input)?.action, 'shutdown', input);
  assert.ok(parse('컴퓨터 꺼줘', [pc, { ...plug, name: '컴퓨터' }])?.reply);
  assert.ok(parse('컴퓨터 꺼줘', [pc, { ...pc, name: '다른 PC', id: 'other' }])?.reply);
  assert.ok(parse('컴퓨터 꺼줘', [lamp])?.reply);
});

test('device names retain room information, accept particles and match speech aliases', () => {
  for (const [input, id, action] of [
    ['캡틴아, 거실 불 좀 켜 줘.', lamp.id, 'on'], ['거실 조명을 켜 주세요', lamp.id, 'on'],
    ['거실전등끄기', lamp.id, 'off'], ['불 꺼 줄래?', lamp.id, 'off'],
    ['책상 플러그 꺼줘', plug.id, 'off'], ['책상 콘센트를 켜줘요', plug.id, 'on'],
    ['플러그 전원 꺼 줘', plug.id, 'off'],
  ]) assert.deepEqual(parse(input), { id, action }, input);
  const room = { ...lamp, id: 'room', name: '안방 전등' };
  assert.deepEqual(parse('안방 불 켜줘', [...devices, room]), { id: room.id, action: 'on' });
  const named = { ...plug, name: 'USB-2 (왼쪽)' };
  assert.deepEqual(parse('usb-2 (왼쪽) 꺼 줘', [named]), { id: named.id, action: 'off' });
});

test('brightness understands Korean numbers and fullwidth digits without assuming capabilities', () => {
  for (const [input, value] of [
    ['조명 밝기 오십 퍼센트로 해줘', 50], ['거실 불 밝기를 ３０％로 맞춰 주세요.', 30],
    ['거실 조명 백 프로로 설정해줘', 100], ['조명 밝기 1', 1],
    ['거실 전등 밝기 구십구 퍼센트로 바꿔줘', 99],
  ]) assert.deepEqual(parse(input), { id: lamp.id, action: 'brightness', value }, input);
  for (const input of ['조명 밝기 0%', '조명 밝기 101%', '조명 밝기 -5%', '조명 밝기 4.5%', '플러그 밝기 10%']) {
    assert.ok(parse(input)?.reply, input);
  }
});

test('no accidental actions on missing, ambiguous or inconsistent targets', () => {
  const list = [...devices, { ...lamp, name: '안방 조명', id: 'other' }];
  for (const input of ['조명 켜줘', '불 꺼', '조명 밝기 50%', '주방 조명 켜줘', '꺼줘', '밝기 30%']) {
    assert.ok(parse(input, list)?.reply, input);
  }
  assert.ok(parse('계산기 켜줘', [])?.reply);
  assert.ok(parse('플러그 꺼줘', [pc])?.reply);
  assert.ok(parse('거실 불 켜줘', [...list, { ...lamp, name: '거실 불', id: 'another' }])?.reply);
});

test('no negation, multiple actions, descriptions or arbitrary substrings trigger a device', () => {
  for (const input of [
    '거실 불 켜지 마', '불 끄지 말고 조명 켜줘', '컴퓨터 잠그지 말아 줘', '불 안 켜 줘',
    '거실 불 켜고 책상 플러그 꺼줘', '거실 조명과 책상 플러그 켜줘', '계산기 열고 메모장 열어줘',
    '내일 5시에 거실 불 켜 줘', '거실 불을 켜는 방법 알려줘', '거실 불 켜줘라고 입력해 줘',
    '계산기 열어줘. 내 컴퓨터 잠가', 'PC 상태 알려줘; lock', '화면 잠금 해제해줘',
    '조명 30% 올려줘', '거실 불 꺼 봤어?', '컴퓨터에서 음악을 켜줘', '설명해 줘',
  ]) {
    const result = parse(input);
    assert.ok(result === null || !!result.reply, input);
  }
});

test('only explicitly addressed Dot and Codex requests are routed, preserving original text', () => {
  for (const prefix of ['닷에게 ', 'dot: ', '캡틴아, Dot, ', '도트한테 ']) {
    assert.deepEqual(parse(prefix + 'PC에서 ABC 찾아 줘!'), { route: 'dot', text: 'PC에서 ABC 찾아 줘!' });
  }
  for (const prefix of ['코덱스에게 ', 'Codex: ', '코덱스로 ']) {
    assert.deepEqual(parse(prefix + '거실 불 꺼줘'), { route: 'codex', text: '거실 불 꺼줘' });
  }
  for (const other of ['닷컴 사이트 알려줘', 'CodexReview', '점심 메뉴 추천해줘', '유튜브 켜 줘', '']) {
    assert.equal(parse(other), null);
  }
});

test('answer simple local questions, date and time, greetings and device list', () => {
  assert.match(parse('지금 몇 시야?').reply, /\d+:\d+/);
  assert.match(parse('오늘 날짜 알려줘').reply, /\d+월/);
  assert.match(parse('등록된 기기 보여줘').reply, /거실 조명/);
  assert.ok(parse('캡틴아 안녕!').reply);
  assert.ok(parse('뭐 할 수 있어?').reply);
});

test('calling the assistant by name and talking to it gives a short reply with an appropriate gesture', () => {
  for (const name of ['캡틴아', '캡틴아!', '캡 틴 아~', '캡틴?', '캡틴…']) {
    assert.match(parse(name).reply, /네, 듣고 있어요/, name);
    assert.equal(parse(name).motion, 'nod');
  }
  for (const [motion, phrases] of Object.entries({
    nod: ['고마워', '나 봐', '여기 봐!', '들려?', '내 말 잘 들려요?', '캡틴아, 듣고 있어?'],
    wave: ['캡틴아 뭐해?', '뭐 하고 있어?', '이리 와', '안녕', '안녕, 캡틴아!', '반가워요'],
    heart: ['캡틴아 잘했어', '귀여워!', '좋아해', '정말 귀엽다', '너무 잘했어요'],
    dance: ['움직여 봐', '춤춰줘', '캡틴아 춤 좀 춰 줄래?', '한번 움직여 주세요!'],
  })) {
    for (const phrase of phrases) {
      const result = parse(phrase);
      assert.equal(result?.motion, motion, phrase);
      assert.deepEqual(Object.keys(result).sort(), ['motion', 'reply']);
      assert.ok(result.reply.length > 3 && result.reply.length < 65);
    }
  }
});

test('small talk cannot intercept device commands, quoted speech or delegated tasks', () => {
  const named = { ...plug, name: '안녕' };
  assert.deepEqual(parse('캡틴아, 안녕 꺼 줘', [named]), { id: plug.id, action: 'off' });
  assert.deepEqual(parse('캡틴아 고마워 조명 켜 줘', [{ ...lamp, name: '고마워 조명' }]), { id: lamp.id, action: 'on' });
  assert.deepEqual(parse('캡틴아, Dot에게 춤춰 줘'), { route: 'dot', text: '춤춰 줘' });
  assert.deepEqual(parse('코덱스에게 여기 봐'), { route: 'codex', text: '여기 봐' });
  for (const text of ['춤추지 마', '움직이지 마', '귀여워라고 적어 줘', '들려? 조명 좀 꺼', '여기 봐, 메모장 열어', '유튜브 음악 들려줘']) {
    assert.equal(parse(text)?.motion, undefined, text);
  }
});
