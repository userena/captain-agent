import assert from 'node:assert/strict';
import test from 'node:test';
import { devIntent } from '../server/dev-intent.mjs';

test('voice commands select fixed development actions with and without the wake word', () => {
  const examples = {
    check: ['개발 환경 점검해 줘', '테스트 환경 확인해 줘', 'CLI 상태 확인해 줘', '팡팡이야, 개발 환경을 확인해 주세요!', 'Check the development environment.', '팡 체크', '윈도우 터미널에서 pang check 실행해 줘'],
    privacy: ['터미널에서 민감 정보 검사해 줘', '팡 개인정보 검사', 'Run the privacy check in the terminal'],
    test: ['팡 테스트', '터미널에서 전체 테스트 돌려 줘', '팡팡아 전체 테스트 실행해 줘', 'CLI로 테스트 돌려줘', 'Please run all tests.'],
    windows: ['윈도우 테스트 돌려', '씨 엘 아이에서 윈도우 테스트를 실행해 주세요', 'Run Windows tests'],
    linux: ['터미널에서 우분투 테스트 돌려줘', '시엘아이로 리눅스 테스트 실행', 'CIL에서 WSL 2 테스트 해줘', 'Run Ubuntu tests in the terminal'],
    docker: ['CLI로 도커 테스트 실행해 줘', '도커 테스트 해줘', 'Run Docker tests'],
    status: ['테스트 진행 상황 알려줘', '팡 테스트 결과 보여줘', 'Show test progress'],
    terminal: ['터미널 열어 줘', '윈도우 터미널을 켜 줘', 'Open the terminal'],
    ubuntu: ['우분투 터미널 열어 줘', '리눅스 터미널 띄워줘', 'Open Ubuntu terminal'],
  };
  for (const [mode, phrases] of Object.entries(examples)) {
    for (const text of [...phrases, 'pang ' + mode]) assert.equal(devIntent(text), mode, text);
  }
});

test('unknown or unsafe terminal requests stay local and never become actions', () => {
  for (const text of [
    '터미널 열지 마', '우분투 터미널에서 파일 지워 줘', '터미널에서 테스트 돌리고 배포해줘',
    '터미널에서 테스트 돌리지 말고 환경만 확인해', '터미널 열어 줘?', 'CLI로 테스트할 수 있어?',
    'CLI로 도커 테스트 실행해 줘\n다른 명령', '터미널에서 테스트\u200b 실행', 'CLI로 리눅스와 윈도우 테스트',
    'pang test && echo', 'pang windows --dry-run', 'pang test; pang docker', '팡 테스트 하고 삭제해',
    'pang ' + 'x'.repeat(400), 'Open terminal and run npm', '터미널에서 pang setup',
    '우분투 터미널에서 테스트하지 마',
    ...['setup','connect','dusklet','shell','demo','constructor','__proto__'].map(name => 'pang ' + name),
  ]) assert.equal(devIntent(text), 'help', text);
});

test('a named terminal chooses the matching platform for an unqualified test',()=>{
  assert.equal(devIntent('우분투 터미널에서 테스트 돌려 줘'),'linux');
  assert.equal(devIntent('윈도우 터미널에서 테스트 실행해 줘'),'windows');
});

test('leave existing labs, named projects, devices, handoffs and unrelated speech to their handlers', () => {
  for (const text of [
    null, {}, '', '팡팡이야', 'pangpang hello', 'client status', '테스트 랩 열어 줘', '테스트 결과 보여줘',
    '팡팡아, 우분투에서 테스트 돌려 줘', 'WSL 테스트 진행 상황 알려 줘', '리눅스 테스트', 'Run Ubuntu tests',
    '도커 컨테이너 목록 알려줘', '도커 상태 확인해 줘', '도커 열어 줘', '더스크렛 테스트 해 줘',
    '코덱스에게 CLI에서 테스트 돌리라고 해', 'GPT 터미널 사용법 알려줘', 'GPT run tests in the terminal', 'Study PC open terminal',
    '프로젝트 테스트 돌려줘', '전체 테스트 실행하지 마', '윈도우 테스트 돌리고 파일 삭제해 줘',
  ]) assert.equal(devIntent(text), null, String(text));
});
