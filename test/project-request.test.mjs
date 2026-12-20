import assert from 'node:assert/strict';
import test from 'node:test';
import {projectRequest,infrastructureRequest} from '../server/project-request.mjs';

test('infrastructure requests are scoped reviews and never interpolate commands',()=>{
  for(const text of ['팡팡아, 새봄 서버 재시작해 줘','새봄 DB 백업해줘','DB 스냅샷 만들어 줘','서버를 중지해 주세요','database backup']){
    const job=infrastructureRequest(text);
    assert.equal(job?.kind,'infrastructure',text);
    assert.match(job.task,/최종 승인/);
    assert.ok(job.task.length<=320);
  }
  for(const text of ['DB 백업하지 마','서버 재시작해?','서버 삭제','server shutdown','모든 서버 중지해','DB 재부팅하고 배포해','나중에 서버 중지','서버 재시작; pwd'])
    assert.equal(infrastructureRequest(text),null,text);
});

test('project requests select a fixed task and preserve only a single exact project label',()=>{
  for(const [text,kind,name] of [
    ['테스트 돌려 줘','test'],
    ['팡팡아, 테스트를 실행해 주세요.','test'],
    ['현재 프로젝트 테스트해 줘','test'],
    ['가을 테스트 돌려줘','test','가을'],
    ['지금 새봄 서버 점검해 줘','inspect','새봄'],
    ['서버 점검해 줘','inspect'],
    ['이 프로젝트를 검사해 줘','inspect'],
    ['코드 검토해 주세요','inspect'],
    ['지금 프로젝트 테스트하고 배포해 줘','deploy'],
    ['팡팡이, 배포해 줘!','deploy'],
    ['demo-app 프로젝트 테스트 돌리고 배포해줘','deploy','demo-app'],
    ['run tests','test'],
    ['Please run the project tests.','test'],
    ['PangPang, test the current project','test'],
    ['run tests for project Birch-2','test','Birch-2'],
    ['Inspect the server','inspect'],
    ['Check the Birch server','inspect','Birch'],
    ['Review the code please','inspect'],
    ['Deploy','deploy'],
    ['Test and deploy the project','deploy'],
    ['Run the tests and then deploy','deploy'],
    ['Test the current project and deploy it','deploy'],
    ['Deploy project Birch_API','deploy','Birch_API'],
    ['Deploy the '+ 'A'.repeat(40)+' software','deploy','A'.repeat(40)],
  ]){
    const match=projectRequest(text);
    assert.equal(match?.kind,kind,text);
    if(name)assert.ok(match.task.includes('“'+name+'”'),text);
    else assert.match(match.task,/등록된 프로젝트 작업 공간/,text);
    assert.ok(match.task.length<=320&&!/[\r\n]/.test(match.task),text);
    assert.match(match.task,/모호하면 중지/,text);
    assert.match(match.task,/파일 수정.*금지/,text);
    assert.match(match.task,/비밀 정보 없이.*결과.*링크.*롤백/,text);
  }
});

test('inspection is read-only, tests use documented suites, external deployment needs approval after checks',()=>{
  const inspect=projectRequest('점검해 줘').task;
  assert.match(inspect,/읽기 전용/);
  assert.match(inspect,/재시작, 배포는 하지 마세요/);
  const run=projectRequest('테스트 돌려줘').task;
  assert.match(run,/저장소 문서.*테스트 모음.*배포하지 마세요/);
  assert.equal(projectRequest('run the tests').task,run);
  const deploy=projectRequest('배포해 줘').task;
  assert.match(deploy,/테스트 모음과 빌드.*미커밋 변경.*검증 실패.*중지/);
  assert.match(deploy,/운영 또는 외부 배포 직전.*대상과 커밋.*복구 계획.*사람의 명시적인 최종 승인/);
  assert.equal(projectRequest('test and deploy').task,deploy);
});

test('questions, cancellations, quoted requests and extra actions never become project work',()=>{
  for(const text of [
    null,{},'','    ','테스트 돌려 줄래?','테스트 돌려 줘？','왜 배포해','배포하는 방법 알려줘','배포하지 마',
    '배포 말고 테스트 돌려 줘','테스트 취소해 줘','점검하지 말고 배포해 줘','테스트하고 배포하지 마',
    '팡팡아, “서버 점검해 줘”','"배포해 줘"','테스트 돌려줘라고 해','배포해줘 다음에','지금 서버 점검해줘 그리고 재시작해',
    '테스트 돌려줘\n배포해줘','배포해 줘; 삭제','프로젝트 /tmp 검사해 줘','foo && bar 프로젝트 배포해줘',
    '여러 프로젝트 배포해줘','a'.repeat(41)+' 프로젝트 배포해 줘','../demo 배포해줘','now run tests',
    'How do I deploy?','Can you test the project','do not deploy','deploy the project?','deploy and delete',
    'please cancel deploy','say "run tests"','run tests and push changes','deploy project x; stop',
    'run tests\nthen deploy','deploy https://example.invalid','test the project, then restart',
    'deploy '+String.fromCodePoint(0x202e)+'project app','run tests --debug','run tests for two projects',
  ])assert.equal(projectRequest(text),null,String(text));
});

test('specific lab commands, panel requests, providers and unrelated device tests remain available to other parsers',()=>{
  for(const text of [
    '테스트','테스트 랩 열어줘','테스트 결과 보여줘','서버 상태 알려줘','우분투 테스트 돌려줘',
    'WSL에서 테스트 실행해줘','리눅스 테스트해줘','우분투에서 npm 테스트 돌려줘','기본 점검해 줘',
    '마이크 테스트 해줘','카메라 테스트해줘','팡팡아, 닷에게 배포해 줘','코덱스에게 테스트 돌려 줘',
    'show test results','run Ubuntu tests','run tests on Linux','run npm tests on WSL','open test lab',
    'check the server status','please run unit tests','ask codex to deploy','test the microphone',
  ])assert.equal(projectRequest(text),null,text);
});
