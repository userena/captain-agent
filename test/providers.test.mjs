import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProviders } from '../server/providers.mjs';

// Never use process.env credentials or send a real HTTP request in these tests.
const gemini = 'fixture-gemini-key';
const claude = 'fixture-claude-key';
const env = { GEMINI_API_KEY: gemini, GOOGLE_API_KEY: 'fallback-google-key', ANTHROPIC_API_KEY: claude };
const modelText = text => ({ type: 'text', text });
const google = text => Response.json({
  status: 'completed', steps: [
    {type: 'thought', content: [modelText('private')]},
    {type: 'model_output', content: [modelText(text)]},
  ],
});
const anthropic = text => Response.json({
  stop_reason: 'end_turn', content: [{type: 'thinking', thinking: 'private'}, modelText(text)],
});

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pang-providers-'));
  t.after(async () => {
    for (const file of await readdir(dataDir)) await unlink(join(dataDir, file));
    await rmdir(dataDir);
  });
  const settings = join(dataDir, 'providers.json');
  const calls = [];
  function create({ fetchImpl = () => { throw new Error('Unexpected request'); }, ...options } = {}) {
    return createProviders({ dataDir, env: {}, ...options, fetchImpl: (url, request) => {
      calls.push({url, ...request});
      return fetchImpl(url, request);
    }});
  }
  return { create, settings, calls };
}

test('Text-only exchanges use fixed official origins, headers and no redirect or tool calls', async t => {
  const { create, calls } = await fixture(t);
  const p = create({ env, fetchImpl: url => url.includes('googleapis.') ? google(' 안녕하세요 ') : anthropic('좋아요') });
  assert.deepEqual(p.status(), {
    gemini: {ready: true, model: 'gemini-3.8-flash'}, claude: {ready: true, model: 'claude-haiku-5-5'},
  });
  assert.equal(await p.ask('gemini','토론 시작'), '안녕하세요');
  assert.equal(await p.ask('claude','답변 부탁해'), '좋아요');
  const [g, c] = calls;
  assert.equal(g.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(g.headers['x-goog-api-key'], gemini);
  assert.equal(g.headers['Api-Revision'], '2026-05-20');
  assert.equal(JSON.parse(g.body).input, '토론 시작');
  assert.equal(JSON.parse(g.body).store, false);
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.headers['x-api-key'], claude);
  assert.equal(c.headers['anthropic-version'], '2026-10-21');
  assert.deepEqual(JSON.parse(c.body).messages, [{role:'user',content:'답변 부탁해'}]);
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(call.headers['content-type'], 'application/json');
    assert.ok(call.signal instanceof AbortSignal);
    assert.doesNotMatch(call.url + call.body, /fixture|fallback|tools/);
  }
});

test('Linux only uses environment keys. Concurrent model choices persist without any API keys', async t => {
  const { create, settings, calls } = await fixture(t);
  const p = create({ platform:'linux', env:{ GOOGLE_API_KEY: env.GOOGLE_API_KEY }, fetchImpl: () => google('답') });
  await assert.rejects(p.configure({provider:'claude', key:claude}), /환경변수/);
  await assert.rejects(p.ask('claude','질문'), /API 키/);
  assert.equal(calls.length, 0);
  await Promise.all([
    p.configure({provider:'gemini', model:'gemini-3.6-flash'}),
    p.configure({provider:'claude', model:'claude-sonnet-5-5', key:''}),
  ]);
  await p.ask('gemini', '질문');
  assert.equal(calls[0].headers['x-goog-api-key'], env.GOOGLE_API_KEY);
  assert.equal(JSON.parse(calls[0].body).model, 'gemini-3.6-flash');
  assert.deepEqual(create().status(), {
    gemini:{ready:false, model:'gemini-3.6-flash'}, claude:{ready:false, model:'claude-sonnet-5-5'},
  });
  assert.doesNotMatch(await readFile(settings,'utf8'), /fixture|fallback|sealed/);
});

test('Protected keys survive restart, environment takes priority, clearing affects only local storage', async t => {
  const { create, settings, calls } = await fixture(t);
  const ciphertext = Buffer.from('test-sealed-payload').toString('base64');
  const dpapi = async (name, encrypt, data) => {
    assert.equal(name,'gemini');
    assert.equal(data, encrypt ? gemini : ciphertext);
    return encrypt ? ciphertext : gemini;
  };
  const options = { platform:'win32', dpapi, fetchImpl:()=>google('답') };
  const status = await create(options).configure({provider:'gemini', key:gemini});
  assert.equal(status.gemini.ready, true);
  assert.doesNotMatch(JSON.stringify(status) + await readFile(settings,'utf8'), /fixture/);
  await create(options).ask('gemini','질문');
  assert.equal(calls[0].headers['x-goog-api-key'], gemini);
  const p = create({...options,env:{GOOGLE_API_KEY:env.GOOGLE_API_KEY}});
  await p.ask('gemini','질문');
  assert.equal(calls[1].headers['x-goog-api-key'], env.GOOGLE_API_KEY);
  assert.equal((await p.configure({provider:'gemini',clear:true})).gemini.ready,true);
  assert.equal(create(options).status().gemini.ready,false);
  assert.equal((await readFile(settings,'utf8')).includes(ciphertext),false);
});

test('Windows CurrentUser DPAPI round-trips a synthetic key and rejects a provider swap',
  {skip:process.platform !== 'win32'}, async t => {
    const { create, settings, calls } = await fixture(t);
    await create().configure({provider:'claude',key:claude});
    const raw = await readFile(settings, 'utf8');
    assert.ok(!raw.includes(claude) && !raw.includes(Buffer.from(claude).toString('base64')));
    await create({fetchImpl:()=>anthropic('확인')}).ask('claude','질문');
    assert.equal(calls[0].headers['x-api-key'],claude);
    const saved = JSON.parse(raw);
    saved.gemini.sealed = saved.claude.sealed;
    await writeFile(settings, JSON.stringify(saved));
    await assert.rejects(create().ask('gemini','질문'),/API 키/);
    assert.equal(calls.length,1);
  });

test('Reject unknown inputs, unsafe models, malformed credentials and oversize prompts before I/O', async t => {
  const { create, calls } = await fixture(t);
  const p = create({env});
  for (const provider of ['__proto__', 'constructor','http://example.org', ['claude']]) {
    await assert.rejects(p.configure({provider}));
    await assert.rejects(p.ask(provider,'질문'));
  }
  for (const model of ['claude-one','gemini-../x','gemini-x?q=1','gemini-x;y','gemini-'+ 'a'.repeat(81)])
    await assert.rejects(p.configure({provider:'gemini',model}), /모델/);
  for (const key of ['a\nmalicious','key', 'x'.repeat(513)])
    await assert.rejects(p.configure({provider:'gemini',key}), /키/);
  for (const text of [' ', null, '가'.repeat(32001), gemini])
    await assert.rejects(p.ask('gemini',text));
  assert.equal(calls.length,0);
});

test('Failures never leak provider diagnostics, malformed data, credentials or incomplete replies', async t => {
  const { create, calls } = await fixture(t);
  const fail = () => { throw new Error(gemini); };
  const p = create({platform:'win32',dpapi:fail});
  await assert.rejects(p.configure({provider:'gemini',key:gemini}), /안전하게/);
  await assert.rejects(p.configure({provider:'gemini',key:gemini,model:'gemini-'+gemini}), /모델 ID/);
  const unprotected = create({platform:'win32',dpapi:async (_,__,key)=>Buffer.from(key).toString('base64')});
  await assert.rejects(unprotected.configure({provider:'gemini',key:gemini}), /안전하게/);
  assert.equal(p.status().gemini.ready,false);
  for (const fetchImpl of [fail, () => google(gemini), () => google('가'.repeat(8001)),
    () => google('a'.repeat(270000)), () => new Response('malformed '+gemini),
    () => Response.json({status:'failed',steps:[{type:'model_output', content:[modelText('bad')]}]}),
    ...[400,401,403,404,429,500].map(status => () => new Response(gemini,{status})),
  ]) {
    await assert.rejects(create({env,fetchImpl}).ask('gemini','질문'), error =>
      /^[가-힣]/.test(error.message) && !error.stack.includes(gemini));
  }
  const truncated = () => Response.json({stop_reason:'max_tokens',content:[modelText('bad')]});
  await assert.rejects(create({env, fetchImpl:truncated}).ask('claude','질문'),/완전한/);
  assert.ok(calls.length > 0);
});

test('Cancel before sending and abort a pending request on deadline', async t => {
  const { create, calls } = await fixture(t);
  const p = create({env,timeoutMs:15,fetchImpl:(_, {signal}) => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 1000);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, {once:true});
  })});
  await assert.rejects(p.ask('claude','질문',{signal:AbortSignal.abort()}),/취소/);
  assert.equal(calls.length,0);
  await assert.rejects(p.ask('claude','질문'),/초과/);
  assert.equal(calls[0].signal.aborted,true);
});
