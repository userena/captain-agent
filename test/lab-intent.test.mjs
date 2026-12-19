import assert from 'node:assert/strict';
import test from 'node:test';
import { labIntent } from '../server/lab-intent.mjs';

test('Korean test requests distinguish launch from reports and assign only the named provider', () => {
  for (const [text, expected] of [
    ['캡틴아 우분투에서 테스트 돌려 줘', { op: 'start', provider: 'pang', distro: 'Ubuntu' }],
    ['코덱스한테 WSL에서 npm 테스트 돌리라고 해', { op: 'start', provider: 'codex', suite: 'npm' }],
    ['제미나이로 리눅스 테스트 보고해줘', { op: 'status', provider: 'gemini' }],
    ['캡틴아, 제미나이에게 우분투에서 파이테스트 실행하고 결과를 알려 줘!', { op: 'start', provider: 'gemini', distro: 'Ubuntu', suite: 'pytest' }],
    ['코덱스에게 WSL 2 우분투에서 노드 테스트 실행하라고 해 줘', { op: 'start', provider: 'codex', distro: 'Ubuntu', suite: 'node' }],
    ['더블유 에스 엘에서 엔피엠 테스트 해주세요.', { op: 'start', suite: 'npm' }],
    ['테스트 랩 열어 줘', { op: 'open' }],
    ['리눅스 테스트', { op: 'open' }],
  ]) assert.deepEqual(labIntent(text), expected, text);
});

test('status, cancellation and retries retain the operation, not an executable sentence', () => {
  for (const [text, op] of [
    ['WSL 테스트 결과 알려줘', 'status'], ['리눅스 테스트 결과 조회', 'status'],
    ['WSL 테스트 진행 상황 보여줘', 'status'], ['마지막 리눅스 테스트 어땠어?', 'status'],
    ['리눅스 테스트 취소해 줘', 'cancel'], ['실행 중인 WSL 테스트 중단', 'cancel'],
    ['WSL 테스트 그만 돌려', 'cancel'], ['리눅스 테스트 다시 실행해 줘', 'retry'],
    ['마지막 WSL 테스트 재실행', 'retry'], ['리눅스 테스트 한 번 더 돌려 줘', 'retry'],
  ]) assert.deepEqual(labIntent(text), { op }, text);
});

test('English, mixed-language and conventional test names are reduced to known suite keys', () => {
  for (const [text, expected] of [
    ['Ask Codex to run npm tests on Ubuntu.', { op: 'start', provider: 'codex', distro: 'Ubuntu', suite: 'npm' }],
    ['Gemini, report Linux test results', { op: 'status', provider: 'gemini' }],
    ['Run smoke tests under WSL with Gemini', { op: 'start', provider: 'gemini', suite: 'smoke' }],
    ['Please rerun the last Ubuntu tests', { op: 'retry', distro: 'Ubuntu' }],
    ['cancel the WSL test', { op: 'cancel' }], ['WSL test status', { op: 'status' }],
    ['리눅스에서 cargo test 돌려줘', { op: 'start', suite: 'cargo' }],
    ['run go test ./... on WSL', { op: 'start', suite: 'go' }],
    ['WSL에서 node --test 실행해', { op: 'start', suite: 'node' }],
    ['run Python -m unittest on Linux', { op: 'start', suite: 'unittest' }],
    ['WSL에서 pytest 돌려줘', { op: 'start', suite: 'pytest' }],
  ]) assert.deepEqual(labIntent(text), expected, text);
});

test('ordinary conversation, unrelated commands, negations and ambiguous requests are not lab actions', () => {
  for (const text of [
    '', null, {}, '캡틴아 뭐해?', 'WSL 설치해줘', 'Ubuntu가 뭔가요?', '리눅스에서 파일 열어 줘',
    '우분투 종료해 줘', '코덱스에게 리눅스 테스트 작성 부탁해', '유튜브 리눅스 테스트 검색해줘',
    '마이크 테스트 해줘', '코덱스에게 테스트 해 줘', 'run unit tests', 'tell me about Linux testing',
    'WSL에서 테스트 하지 마', '리눅스 테스트 취소하지 마', '우분투 테스트를 어떻게 실행해?',
    'WSL 테스트 실행하고 파일 삭제해 줘', 'WSL npm test && echo extra', 'WSL 테스트 돌려줘\n다른 명령',
    '우분투 테스트 돌려줘. 결과는 이메일로 보내 줘', '리눅스 테스트 삭제해줘',
    'Codex Gemini run Linux tests', 'run npm cargo tests on WSL', 'WSL npm test --custom',
  ]) assert.equal(labIntent(text), null, String(text));
});
