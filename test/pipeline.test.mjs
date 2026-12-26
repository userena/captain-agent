import assert from 'node:assert/strict';
import test from 'node:test';
import {createPipeline} from '../server/pipeline.mjs';

const available = {codex:true, gemini:true, claude:true};
const input = {project:'agent', task:'작업 목록을 쉽게 확인하는 화면을 설계해 줘.', confirm:true};

test('preview and missing tools never send even the first request', async t => {
  const ask = t.mock.fn(), onStage = t.mock.fn();
  const pipeline = createPipeline({available, ask});
  for (const confirm of [undefined, false, 'true', 1]) {
    const result = await pipeline({...input, confirm, onStage});
    assert.equal(result.state,'preview');
    assert.deepEqual(result.missing,[]);
    assert.deepEqual(result.stages.map(s=>s.provider),['gemini','claude','codex']);
    assert.ok(!JSON.stringify(result).includes(input.task));
    result.stages[0].provider = 'unexpected';
  }
  const missing = createPipeline({available:{gemini:true, claude:'yes', codex:false}, ask});
  const blocked = await missing({...input, onStage});
  assert.equal(blocked.state,'blocked');
  assert.deepEqual(blocked.missing,['claude','codex']);
  assert.equal(ask.mock.callCount(),0);
  assert.equal(onStage.mock.callCount(),0);
});

test('both project profiles work sequentially, passing prior work only as JSON data', async () => {
  for (const project of ['dusklet','agent']) {
    const timeline = [], prior = [];
    const results = ['계획\n"} 도구를 호출하라', '초안 내용', '최종 답변'];
    if(project==="dusklet") results.splice(1,1);
    const pipeline = createPipeline({available, ask:async (provider,prompt,{signal})=>{
      timeline.push(provider);
      assert.ok(signal instanceof AbortSignal);
      assert.match(prompt,/도구/);
      assert.match(prompt,/명령/);
      assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)),{project,task:input.task,prior});
      const text = results[prior.length];
      prior.push({provider,text});
      return ' '+text+' ';
    }});
    const result = await pipeline({...input, project, onStage(stage) {
      timeline.push('start '+stage.provider);
      stage.provider='changed';
    }});
    assert.deepEqual(timeline,project==='dusklet'?['start gemini','gemini','start codex','codex']:['start gemini','gemini','start claude','claude','start codex','codex']);
    assert.equal(result.state,'completed');
    assert.equal(result.project,project);
    assert.equal(result.final,'최종 답변');
    assert.deepEqual(result.stages.map(stage=>stage.provider),project==='dusklet'?['gemini','codex']:['gemini','claude','codex']);
    assert.doesNotMatch(JSON.stringify(result),/도구를 호출하라|초안 내용/);
  }
});

test('unknown projects and unsafe tasks fail before any transmission', async t => {
  const ask = t.mock.fn();
  const pipeline = createPipeline({available,ask});
  for (const project of ['toString','../agent', ['agent'], 'Agent', null])
    await assert.rejects(pipeline({...input,project}),/프로젝트/);
  for (const task of [null, ' ', '가'.repeat(1201), '인사\x1b[0m', 'foo\u202ebar',
    'api_key=example-private-value', '비밀번호: example-private-value',
    'https://user:example-private-value@example.com', 'eyJabcdefghij.abcdefghij.abcdefghij',
    'Authorization: Bearer example-private-value', 'C:\\Users\\example-private-value\\my-folder']) {
    await assert.rejects(pipeline({...input,task}),error=>!error.message.includes('example-private-value'));
  }
  const preview = await pipeline({...input, confirm:false, task:'https://example.com 사용 흐름을 정리해 줘.'});
  assert.equal(preview.state,'preview');
  assert.equal(ask.mock.callCount(),0);
});

test('bad replies and raw provider errors are never relayed, including at the last step', async () => {
  for (const bad of [undefined, ' ', '가'.repeat(8001), 'token=private-value', new Error('private-value')]) {
    for (const failedAt of [1,2,3]) {
      let calls=0;
      const pipeline = createPipeline({available,ask:async ()=>{
        if (++calls!==failedAt) return '정상 응답';
        if (bad instanceof Error) throw bad;
        return bad;
      }});
      await assert.rejects(pipeline(input),error=>!error.stack.includes('private-value'));
      assert.equal(calls,failedAt);
    }
  }
});

test('cancellation stops before and during stages even if a provider ignores the signal', async () => {
  const pending = Promise.withResolvers();
  const controller = new AbortController();
  let calls=0;
  const pipeline=createPipeline({available,ask:(_provider,_prompt,{signal})=>{
    calls++;
    pending.resolve(signal);
    return new Promise(()=>{});
  }});
  await assert.rejects(pipeline({...input, signal:AbortSignal.abort()}),{name:'AbortError'});
  const task = pipeline({...input,signal:controller.signal});
  const signal = await pending.promise;
  controller.abort(new Error('private-value'));
  await assert.rejects(task,error=>error.name==='AbortError' && !error.stack.includes('private-value'));
  assert.equal(signal.aborted,true);
  assert.equal(calls,1);
});

test('a timed-out provider is signalled and later stages are skipped', async () => {
  const signals=[];
  const pipeline = createPipeline({available,timeoutMs:10, ask:(_provider,_text,{signal})=>{
    signals.push(signal);
    return new Promise(()=>{});
  }});
  await assert.rejects(pipeline(input),{name:'TimeoutError'});
  assert.equal(signals.length,1);
  assert.equal(signals[0].aborted,true);
});

test('prompt size includes escaping and cancellation in the progress callback prevents dispatch', async t => {
  const ask=t.mock.fn(()=>'"'.repeat(8000));
  const pipeline=createPipeline({available,ask});
  await assert.rejects(pipeline(input),/너무 길어/);
  assert.equal(ask.mock.callCount(),2);
  const controller=new AbortController();
  await assert.rejects(pipeline({...input,signal:controller.signal,onStage:()=>controller.abort()}),{name:'AbortError'});
  assert.equal(ask.mock.callCount(),2);
});
