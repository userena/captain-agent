import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assistant,defaults} from '../server/assistant.mjs';
import {createDotPipeline,recognize} from '../server/dot-pipeline.mjs';
const auth={caller:'tablet',allowed:async()=>true,secure:true,review:async()=>true};
const good={head:'abcd123',ok:true,stages:{stable:true},passed:{owner:45,journal:16,world:57}};
test('tablet voice and text dispatch only known operations',async()=>{
  const calls=[];
  const service=createDotPipeline({pipeline:async op=>{calls.push(op);return good},single:async(op,task)=>op+' '+task});
  const app=assistant({prefs:defaults,orchestrate:t=>service.command(t,auth),relay:async(target,text)=>({target,text})});
  const speak=text=>app.submit({text});
  assert.match((await speak('팡팡아 더스크렛 테스트해 줘')).reply,/118/);
  assert.deepEqual(calls,['verify']);
  assert.equal((await speak('닷아 제미나이 검토 첫 화면')).reply,'gemini 첫 화면');
  assert.equal((await speak('안티그래비티 검토 일정')).reply,'agy 일정');
  assert.match((await speak('더스크렛 작업 결과')).reply,/일정/);
  assert.doesNotMatch((await service.command('더스크렛 작업 결과',{...auth,caller:'other'})).reply,/일정/);
  for(const name of ['지피티','안티그래비티']){
    const result=await speak(name+' 화면에서 컴퓨터 유즈로 현재 창을 확인해 줘');
    assert.equal(result.target,'computer');
  }
  assert.equal(recognize('더스크렛 테스트하지 마'),undefined);
  assert.equal(recognize('더스크렛 테스트 && echo bad'),undefined);
  assert.equal(recognize('제미나이 로그인 창 열어줘').op,'loginGoogle');
});
test('no access after denial, revocation, or insecure session',async()=>{
  const service=createDotPipeline({pipeline:assert.fail});
  for(const config of [{secure:false},{allowed:async()=>false}])
    await assert.rejects(service.command('더스크렛 테스트',{...auth,...config}));
  assert.match((await service.command('더스크렛 테스트',{...auth,review:async()=>false})).reply,/승인되지/);
  await assert.rejects(service.command('제미나이 검토 password=test',auth));
});
test('watch coalesces commits and exposes a verified summary',async()=>{
  let calls=0,sha=good.head;
  const service=createDotPipeline({revision:async()=>sha,pipeline:async()=>{calls++;return {...good,head:sha}}});
  await Promise.all([service.tick(),service.tick()]);
  await service.tick();
  assert.equal(calls,1);
  sha='next';
  await service.tick();
  assert.equal(calls,2);
  assert.match((await service.command('더스크렛 감시 상태',auth)).reply,/118/);
});
