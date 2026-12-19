import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createAccess } from '../server/access.mjs';
import { handler } from '../server/http.mjs';

const jsonHeaders = { 'content-type': 'application/json', 'x-captain-agent': '1' };
const command = { text: '거실 불 좀 켜 줘' };

// No OS, Wi-Fi or connected device actions are performed by these services.
function services(t) {
  const snapshot = t.mock.fn(async owner => owner ? { admin: { pcName: '작업실' } } : { devices: [] });
  const submit = t.mock.fn(async ({ text }) => ({ reply: text }));
  const organize = t.mock.fn(async body => ({ section: 'organize', body }));
  const work = t.mock.fn(async body => ({ section: 'work', body }));
  const storage = t.mock.fn(async body => ({ section: 'storage', body }));
  const team = t.mock.fn(async body=>({section:'agents',body}));
  const studio = Object.fromEntries(['lab','discuss','dev','remote','apple','reports','database']
    .map(section=>[section,t.mock.fn(async body=>({section,body}))]));
  const monitor={request:t.mock.fn(async body=>({section:'monitor',body})),failedPairing:t.mock.fn()};
  const access = createAccess();
  return {
    access, submit, snapshot, organize, work, storage,
    studio,monitor,
    getService: () => ({ team, snapshot, submit, organize, work, storage,studio }),
    verifyHome: t.mock.fn(async () => true),
    saveConfig: t.mock.fn(() => ({ saved: true })),
    openWifi: t.mock.fn(async () => access.issue()),
    stopWifi: t.mock.fn(() => { access.revoke(); return { stopped: true }; }),
    wifiStatus: t.mock.fn(() => ({ count: access.count() })),
    automatic: t.mock.fn(() => false),
    avatar: t.mock.fn(async () => Buffer.from('fake-avatar')),
  };
}

async function loopback(t) {
  const deps = services(t);
  const server = createServer(handler(deps));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  function post(path, data = {}, headers = {}) {
    return fetch(origin + '/api/' + path, {
      method: 'POST', headers: { ...jsonHeaders, origin, ...headers },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
  }
  return { deps, post, origin };
}

test('loopback serves only public assets and accepts the local settings workflow', async t => {
  const { deps, post, origin } = await loopback(t);
  const manifest = await fetch(origin + '/app.webmanifest');
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).display, 'standalone');
  assert.match(manifest.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(manifest.headers.get('x-content-type-options'), 'nosniff');
  for (const path of ['/server/main.mjs', '/api/state', '/package.json']) {
    const res = await fetch(origin + path);
    assert.equal(res.status, 404);
    await res.text();
  }
  const state = await post('state');
  assert.equal(state.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await state.json(), { owner: true, admin: { pcName: '작업실' }, wifi: { count: 0 } });
  const preferences = { type: 'assistant', pcName: '작업실' };
  assert.deepEqual(await (await post('config', preferences)).json(), { saved: true });
  assert.deepEqual(deps.saveConfig.mock.calls[0].arguments, [preferences]);
  assert.deepEqual(await (await post('command', command)).json(), { reply: command.text });
  for (const section of ['organize', 'work', 'storage']) {
    const body = { op: section === 'work' ? 'connect' : section === 'storage' ? 'settings' : 'preview' };
    assert.deepEqual(await (await post(section, body)).json(), { section, body });
  }
  const script = await (await fetch(origin + '/icons.js')).text();
  const icons = JSON.parse(script.replace(/^export default /, ''));
  for (const name of ['Maximize','Minimize','GitBranch','GitCommitHorizontal','Cloud','Files',
    'FolderSync','Undo2','CheckSquare2','Archive','CheckCheck','Download']) assert.ok(icons[name]);
  assert.match((await (await post('wifi')).json()).code, /^\d{8}$/);
  for (const options of [{ auto: true }, { code: true }, { auto: false }]) {
    assert.equal((await post('wifi',options)).status, 200);
    assert.deepEqual(deps.openWifi.mock.calls.at(-1).arguments, [options]);
  }
  assert.deepEqual(await (await post('revoke')).json(), { stopped: true });
  assert.equal(deps.verifyHome.mock.callCount(), 0);
});

test('owner rejects wrong browser origin, missing app headers, malformed or oversized input', async t => {
  const { deps, post } = await loopback(t);
  for (const headers of [
    { origin: 'https://example.invalid' }, { origin: 'null' }, { 'x-captain-agent': '' }, { 'content-type': 'text/plain' },
  ]) {
    const res = await post('config', {}, headers);
    assert.equal(res.status, 403);
    assert.equal(res.headers.has('access-control-allow-origin'), false);
    await res.text();
  }
  assert.equal(deps.saveConfig.mock.callCount(), 0);
  for (const data of ['not json', '[]', 'null', '42', { text: '가'.repeat(6000) }]) {
    const res = await post('command', data);
    assert.equal(res.status, 400);
    assert.ok((await res.json()).error);
  }
  assert.equal(deps.submit.mock.callCount(), 0);
  deps.submit.mock.mockImplementation(async () => { throw new Error('internal secret'); });
  const failure = await post('command', command);
  assert.equal(failure.status, 400);
  assert.doesNotMatch(await failure.text(), /internal secret/);
});

// LAN tests interact with the handler in memory only. Never bind a real interface.
function tablet(t) {
  const deps = services(t);
  const network = { address: '192.168.15.2', netmask: '255.255.255.0' };
  const handle = handler({ ...deps, network });
  const host = network.address + ':8443';
  const ip = '192.168.15.7';
  async function post(path, data = {}, { headers, peer = ip, cookie } = {}) {
    const req = {
      url: '/api/' + path, method: path === 'avatar' ? 'GET' : 'POST',
      socket: { encrypted: true, localPort: 8443, remoteAddress: peer },
      headers: { ...jsonHeaders, host, origin: 'https://' + host, cookie, ...headers },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(data)); },
    };
    const result = { headers: new Headers() };
    await handle(req, {
      setHeader(key, value) { result.headers.set(key, value); },
      writeHead(status, values) {
        result.status = status;
        for (const [key, value] of Object.entries(values)) result.headers.set(key, value);
      },
      end(body) { result.body = Buffer.isBuffer(body) ? body.toString() : JSON.parse(body); },
    });
    return result;
  }
  async function pair() {
    const { code } = deps.access.issue();
    const success = await post('pair', { code });
    assert.equal(success.status, 200);
    assert.deepEqual(success.body, { ok: true });
    const header = success.headers.get('set-cookie');
    assert.match(header, /; Secure/);
    assert.equal((await post('pair', { code })).status, 401);
    return header.split(';')[0];
  }
  return { deps, post, pair };
}

test('LAN pairing requires the expected host, origin, subnet and home network', async t => {
  const { deps, post, pair } = tablet(t);
  const { code } = deps.access.issue();
  for (const opts of [
    { headers: { host: '127.0.0.1:8443' } },
    { headers: { origin: 'http://192.168.15.2:8443' } },
    { headers: { origin: undefined } },
    { peer: '192.168.16.7' },
  ]) assert.equal((await post('pair', { code }, opts)).status, 403);
  assert.equal(deps.verifyHome.mock.callCount(), 0);
  deps.verifyHome.mock.mockImplementationOnce(async () => false);
  assert.equal((await post('pair', { code })).status, 403);
  assert.equal(deps.access.count(), 0);
  assert.equal((await post('command', command)).status, 401);
  const cookie = await pair();
  assert.equal((await post('command', command, { cookie, peer: '192.168.15.8' })).status, 401);
  deps.verifyHome.mock.mockImplementationOnce(async () => false);
  assert.equal((await post('command', command, { cookie })).status, 403);
  assert.equal(deps.submit.mock.callCount(), 0);
});

test('paired clients can request state and commands, never owner configuration or pairing controls', async t => {
  const { deps, post, pair } = tablet(t);
  const cookie = await pair();
  const state = await post('state', { owner: true }, { cookie });
  assert.deepEqual(state.body, { owner: false, devices: [] });
  assert.equal(deps.wifiStatus.mock.callCount(), 0);
  for (const name of ['config', 'wifi', 'revoke']) {
    assert.equal((await post(name, { owner: true }, { cookie })).status, 403);
  }
  for (const fn of [deps.saveConfig, deps.openWifi, deps.stopWifi]) assert.equal(fn.mock.callCount(), 0);
  const response = await post('command', command, { cookie });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { reply: command.text });
  assert.deepEqual(deps.verifyHome.mock.calls.at(-1).arguments, [true]);
  deps.access.revoke();
  assert.equal((await post('command', command, { cookie })).status, 401);
  assert.equal(deps.submit.mock.callCount(), 1);
});

test('revoking a tablet while its network check is pending prevents command dispatch', async t => {
  const { deps, post, pair } = tablet(t);
  const cookie = await pair();
  deps.verifyHome.mock.mockImplementationOnce(async () => {
    deps.access.revoke();
    return true;
  });
  const result = await post('command', command, { cookie });
  assert.equal(deps.submit.mock.callCount(), 0);
  assert.ok([401, 403].includes(result.status));
});

test('an overactive peer cannot consume the request budget of another tablet', async t => {
  const { post } = tablet(t);
  for (let i = 0; i < 120; i++) assert.equal((await post('state')).status, 401);
  assert.equal((await post('state')).status, 429);
  assert.equal((await post('state', {}, { peer: '192.168.15.8' })).status, 401);
});

test('automatic LAN clients see local controls and avatar without personal details or a new session', async t => {
  const { deps, post, pair } = tablet(t);
  assert.equal((await post('avatar')).status, 401);
  deps.automatic.mock.mockImplementation(() => true);
  const privateState = {
    devices: [{ id: 'pc', name: '내 PC' }], dot: 'private@dotmail.com',
    dotUrl: 'https://chatgpt.com/dots/private', codex: true,
  };
  deps.snapshot.mock.mockImplementation(async () => privateState);
  const state = await post('state', { owner: true, paired: true });
  assert.deepEqual(state.body, {
    devices: privateState.devices, owner: false, paired: false, auto: true,
    dot: '', dotUrl: 'https://chatgpt.com/dots', codex: false,
  });
  assert.equal(state.headers.has('set-cookie'), false);
  assert.equal((await post('avatar')).body, 'fake-avatar');
  assert.equal((await post('command', command)).status, 200);
  assert.equal((await post('command', { ...command, route: 'device' })).status, 200);
  assert.equal(deps.access.count(), 0);
  for (const name of ['config', 'wifi', 'revoke', 'draft', 'replies','agents','routines','calendar','companion']) {
    assert.equal((await post(name, { owner: true, auto: true, code: true })).status, 403);
  }
  const queue = { ...command, route: 'codex', receipt: 'a'.repeat(32) };
  assert.equal((await post('command', queue)).status, 403);
  assert.equal(deps.submit.mock.callCount(), 2);
  deps.submit.mock.mockImplementationOnce(async () => ({ type: 'delegate', target: 'codex' }));
  assert.equal((await post('command', { text: '코덱스에게 정리해 줘' })).status, 403);
  const cookie = await pair();
  const full = await post('state', {}, { cookie });
  assert.deepEqual(full.body, { ...privateState, owner: false, paired: true, auto: true });
  assert.equal((await post('command', queue, { cookie })).status, 200);
  assert.equal((await post('command', queue, { cookie, peer: '192.168.15.8' })).status, 403);
});

test('automatic access requires the correct network, origin, subnet and continued opt-in', async t => {
  const { deps, post } = tablet(t);
  deps.automatic.mock.mockImplementation(() => true);
  for (const opts of [
    { headers: { origin: 'https://example.com' } }, { headers: { host: '127.0.0.1:8443' } },
    { headers: { 'x-captain-agent': '' } }, { peer: '192.168.9.8' },
  ]) assert.equal((await post('command', command, opts)).status, 403);
  assert.equal(deps.verifyHome.mock.callCount(), 0);
  deps.verifyHome.mock.mockImplementationOnce(async () => false);
  assert.notEqual((await post('avatar')).status, 200);
  assert.equal(deps.avatar.mock.callCount(), 0);
  deps.verifyHome.mock.mockImplementationOnce(async () => {
    deps.automatic.mock.mockImplementation(() => false);
    return true;
  });
  assert.equal((await post('command', command)).status, 401);
  assert.equal(deps.submit.mock.callCount(), 0);
});

test('organize, work and storage require a paired session and a fresh home check even during automatic access', async t => {
  const { deps, post, pair } = tablet(t);
  const body = { action: 'preview', owner: true, paired: true };
  for (const section of ['organize', 'work', 'storage']) {
    assert.equal((await post(section, body)).status, 401);
  }
  deps.automatic.mock.mockImplementation(() => true);
  const cookie = await pair();
  for (const section of ['organize', 'work', 'storage']) {
    assert.equal((await post(section, body)).status, 403);
    assert.equal((await post(section, body, { cookie, peer: '192.168.15.88' })).status, 403);
    deps.verifyHome.mock.mockImplementationOnce(async () => false);
    assert.equal((await post(section, body, { cookie })).status, 403);
    assert.equal(deps[section].mock.callCount(), 0);
    const response = await post(section, body, { cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { section, body });
    assert.deepEqual(deps.verifyHome.mock.calls.at(-1).arguments, [true]);
    assert.equal(deps[section].mock.callCount(), 1);
  }
  assert.equal((await post('work', { op: 'connect' }, { cookie })).status, 403);
  assert.equal((await post('storage', { op: 'settings', auto: true }, { cookie })).status, 403);
  assert.equal(deps.work.mock.callCount(), 1);
  assert.equal(deps.storage.mock.callCount(), 1);
  deps.verifyHome.mock.mockImplementationOnce(async () => { deps.access.revoke(); return true; });
  assert.equal((await post('work', body, { cookie })).status, 403);
  assert.equal(deps.work.mock.callCount(), 1);
});

test('developer, account and monitor operations are unavailable to LAN guests, settings stay on laptop', async t=>{
  const {deps,post,pair}=tablet(t);
  deps.automatic.mock.mockImplementation(()=>true);
  const cookie=await pair();
  for (const section of [...Object.keys(deps.studio),'monitor']) {
    assert.equal((await post(section,{op:'status'})).status,403);
    assert.equal((await post(section,{op:'status'},{cookie})).status,200);
    assert.equal((await post(section,{op:'status'},{cookie,peer:'192.168.15.15'})).status,403);
  }
  for(const section of ['discuss','apple','remote']){
    for(const op of ['clear','configure'])assert.equal((await post(section,{op},{cookie})).status,403);
    assert.equal(deps.studio[section].mock.callCount(),1);
  }
  assert.equal((await post('monitor',{op:'settings',enable:false},{cookie})).status,403);
  assert.equal((await post('seat',{op:'status'})).status,404);
});

test('paired data cannot be returned after a tablet disconnects during a slow operation',async t=>{
  const {deps,post,pair}=tablet(t);
  deps.automatic.mock.mockImplementation(()=>true);
  const cookie=await pair();
  deps.work.mock.mockImplementationOnce(async()=>{
    deps.access.revoke();
    return {files:['private.txt']};
  });
  const result=await post('work',{op:'status'},{cookie});
  assert.equal(result.status,401);
  assert.equal(result.body.files,undefined);
  assert.equal((await post('state')).body.paired,false);
});

test('the previous app header still works for a paired client after an upgrade',async t=>{
  const {post,pair}=tablet(t);
  const cookie=(await pair()).replace('captain-agent=','pang=');
  const result=await post('state',{},{cookie,headers:{'x-captain-agent':undefined,'x-pang':'1'}});
  assert.equal(result.status,200);
});

test('certificate link is temporary, restricted to the home Wi-Fi and only serves the public certificate',async t=>{
  const deps=services(t), network={address:'192.168.12.8',netmask:'255.255.255.0'};
  const path='/mobile-voice/'+'c'.repeat(48)+'/Captain-Agent-Voice.cer';
  let available=true;
  const voice={certificate:name=>name===path&&available?Buffer.from('public-only'):null};
  const serve=handler({...deps,network,mobileVoice:voice});
  async function get(url,port=4377){
    const req={method:'GET',url,headers:{host:network.address+':'+port},socket:{remoteAddress:'192.168.12.4',localPort:port}};
    const response={};
    await serve(req,{setHeader(){},writeHead(code){response.code=code},end(body){response.text=String(body)}});
    return response;
  }
  assert.deepEqual(await get(path),{code:200,text:'public-only'});
  assert.equal((await get(path,4378)).code,404);
  assert.equal((await get('/mobile-voice/tls.key')).code,404);
  deps.verifyHome.mock.mockImplementation(async()=>false);
  assert.equal((await get(path)).code,404);
  available=false;
  assert.equal((await get(path)).code,404);
  const {post}=tablet(t);
  assert.notEqual((await post('mobile-voice',{op:'setup'})).status,200);
});
