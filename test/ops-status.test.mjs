import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpsStatus} from '../server/ops-status.mjs';
import {studioIntent} from '../server/studio.mjs';

const secret='private-db-host';
const id='private-id';
const instance={id,name:secret,aliases:['예제','test project'],state:'available',engine:'postgres'};
const safe=s=>assert.doesNotMatch(s,/private|secret|arn:|https?:/i);
function setup(){
  const f={time:Date.parse('2026-08-09T12:00:00Z'),calls:[],checks:0,tests:0,queries:0};
  f.snapshot={enabled:true,last:f.time,sources:[{ok:true,name:secret,detail:secret}],events:[]};
  f.data={instances:[instance],profile:secret,reply:secret};
  f.studio={
    intent:text=>studioIntent(text,{databases:[instance]}),
    async database(query){f.calls.push(query);return f.data},
  };
  f.monitor={
    async request(payload){assert.deepEqual(payload,{op:'status'});f.queries++;return f.snapshot},
    async check(){f.checks++},
  };
  f.status=createOpsStatus({studio:f.studio,monitor:f.monitor,now:()=>f.time,
    selfCheck:async(...args)=>{f.tests++;assert.deepEqual(args,[]);if(f.fail)throw new Error(secret);return secret}});
  return f;
}

test('only explicit status and fixed app test phrases are handled',async()=>{
  const f=setup();
  for(const phrase of [null,12,'팡팡아','서버','DB','서버 배포해 줘','서버 재시작해 줘',
    '서버 점검하지 마','서버 점검해 줘라고 말해 줘','“서버 점검해 줘”','서버 점검하면 어떻게 돼?',
    'DB 상태 확인 말고 연결해 줘','아무거나 DB 상태','예제 DB 지표 삭제','예제 DB 상태 && run',
    '앱 테스트 돌려 줘\n다른 명령','자가 점검해 줘라고 써줘','run app tests in /tmp/demo',
    'do not check the server','if you check server status','"show database metrics"','run npm test',
    '코덱스에게 서버 상태 알려 줘','유튜브에서 디비 상태 알려 줘']){
    assert.equal(await f.status(phrase),null,String(phrase));
  }
  assert.deepEqual(f.calls,[]);
  assert.equal(f.tests+f.checks+f.queries,0);
});

test('monitor counts available checks and unread alerts without disclosing labels, keys or endpoints',async()=>{
  const f=setup();
  f.snapshot.sources.push({ok:false,detail:'https://private'});
  f.snapshot.events=[{level:'critical',label:secret},{key:secret,ack:1},{detail:secret}];
  f.snapshot.storageIssue=true;
  const response=await f.status('팡팡아, 서버 상태 알려줘!');
  safe(response);
  assert.match(response,/2개 중 1개/);
  assert.match(response,/저장하지 못/);
  assert.match(response,/미확인 알림은 2건.*긴급 1건/);
  assert.match(response,/일부/);
  assert.equal(await f.status('check server status'),response);
  assert.equal(f.queries,1);
  assert.equal(f.checks,0);
});

test('stale snapshots share one refresh, throttle failed checks for five minutes and respect disabled monitoring',async()=>{
  const f=setup();
  f.snapshot.last=0;
  f.monitor.check=async()=>{f.checks++;throw new Error(secret)};
  const queries=await Promise.all([f.status('서버 점검해 줘'),f.status('server health')]);
  assert.equal(queries[0],queries[1]);
  assert.match(queries[0],/최신.*못했/);
  safe(queries[0]);
  assert.equal(f.checks,1);
  f.time+=294000;
  await f.status('서버 점검해줘');
  assert.equal(f.checks,1);
  f.time+=6000;
  f.monitor.check=async()=>{f.checks++;f.snapshot.last=f.time};
  assert.match(await f.status('Please check the server.'),/1개 중 1개/);
  assert.equal(f.checks,2);
  f.time+=301000;
  f.snapshot.enabled=false;
  assert.match(await f.status('서버 상태 알려주세요.'),/꺼져/);
  assert.equal(f.checks,2);
});

test('registered names resolve server-side, status and metrics are distinct and identical lookups coalesce for a minute',async()=>{
  const f=setup();
  f.data.metrics={at:new Date(f.time-60000).toISOString(),cpu:0,connections:0,freeGiB:0};
  const [a,b]=await Promise.all([f.status('예제의 데이터베이스 상태 확인해 주세요'),f.status('test project DB status')]);
  assert.equal(a,b);
  assert.match(a,/1개.*사용 가능/);
  assert.doesNotMatch(a,/CPU/);
  safe(a);
  assert.equal(await f.status('예제 DB 점검해 줘'),a);
  const metrics=await f.status('팡팡이, 예제 DB 지표 알려 줘');
  safe(metrics);
  assert.match(metrics,/CPU 0%.*연결 0개.*여유 공간 0 GiB/);
  assert.deepEqual(f.calls,[{op:'status',id},{op:'metrics',id}]);
  f.time+=60000;
  await f.status('show test project database metrics');
  assert.deepEqual(f.calls.at(2),{op:'metrics',id});
});

test('aggregate DB status shows gaps and never fans out across multiple targets',async()=>{
  const f=setup();
  f.data={instances:[instance,{state:'stopped',id:'private-secondary'}],incomplete:true,reply:secret};
  const response=await f.status('디비 상태 확인해 줘');
  safe(response);
  assert.match(response,/2개 중 1개.*일부/);
  assert.match(await f.status('database metrics'),/이름/);
  assert.deepEqual(f.calls,[{op:'status'}]);
});

test('single-target metrics report local Aurora storage and omit invalid or stale values',async()=>{
  const f=setup();
  f.data={instances:[{...instance,engine:'aurora-postgresql'}],
    metrics:{at:new Date(f.time-60000).toISOString(),cpu:105,connections:secret,freeGiB:3.52}};
  const answer=await f.status('DB 지표');
  safe(answer);
  assert.match(answer,/로컬 임시 여유 공간 3.52 GiB.*일부/);
  assert.doesNotMatch(answer,/CPU/);
  assert.deepEqual(f.calls,[{op:'status'},{op:'metrics',id}]);
  f.time+=17*60000;
  const stale=await f.status('예제 디비 지표');
  assert.doesNotMatch(stale,/3.52/);
  assert.match(stale,/확인하지 못/);
});

test('only the fixed self check can run, and errors stay local',async()=>{
  const f=setup();
  for(const text of ['앱 테스트 돌려 줘','자가 점검해줘','Run the self-check']){
    const answer=await f.status(text);
    safe(answer);
    assert.match(answer,/테스트.*통과/);
  }
  assert.equal(f.tests,1);
  f.time+=61000;f.fail=true;
  f.monitor.request=f.studio.database=async()=>{throw new Error('arn:private')};
  for(const text of ['앱 테스트 실행해 줘','DB 상태','서버 상태']){
    const reply=await f.status(text);
    safe(reply);
    assert.match(reply,/못했/);
  }
});
