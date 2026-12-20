import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRuntime } from '../server/runtime.mjs';

const home = { name: 'Wi-Fi', address: '192.168.9.8', netmask: '255.255.255.0', mac: '02:00:00:00:00:01' };
const client = '192.168.9.9';

// Simulate binding, Wi-Fi and smart devices. Never listen on an actual Wi-Fi address.
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'captain-agent-runtime-'));
  const env = { network: home, profile: 'a'.repeat(64), bound: [], requests: [] };
  const instances = [];
  t.after(() => {
    for (const runtime of instances) runtime.close();
    for (const name of readdirSync(directory)) {
      const path=join(directory,name);
      if(name==='mobile-voice'){
        for(const file of readdirSync(path))unlinkSync(join(path,file));
        rmdirSync(path);
      }else unlinkSync(path);
    }
    rmdirSync(directory);
  });
  function start(options = {}) {
    const runtime = createRuntime({
      directory,
      current: () => env.network,
      identify: async () => env.profile,
      async bind({ network, port, tls, handle }) {
        env.bound.push({ network, port, tls, handle, closed: false });
        const entry = env.bound.at(-1);
        return { close() { entry.closed = true; } };
      },
      async fetchImpl(url) {
        env.requests.push(url);
        return Response.json({ id: 0, output: false, was_on: false });
      },
      ...options,
    });
    instances.push(runtime);
    return runtime;
  }
  return { directory, env, start };
}

test('first launch stays local, pins the selected profile and persists only session hashes', async t => {
  const { start, env, directory } = fixture(t);
  const runtime = start();
  await runtime.resumeWifi();
  assert.deepEqual(runtime.wifiStatus(), { url: '', count: 0, trusted: false });
  assert.equal(env.bound.length, 0);
  const { url, qr, code, deadline } = await runtime.openWifi();
  assert.equal(url, 'http://192.168.9.8:4377/');
  assert.match(qr, /^data:image\/png;base64,/);
  assert.ok(deadline > Date.now());
  assert.equal(env.bound[0].network.address, home.address);
  assert.equal(env.bound[0].port, 4377);
  const cookie = runtime.access.pair(code, client, false);
  assert.ok(cookie);
  assert.equal(runtime.access.pair(code, client, false), null);
  const saved = readFileSync(join(directory, 'access.json'), 'utf8');
  assert.ok(!saved.includes(cookie.split(';')[0].split('=')[1]));
  assert.equal(JSON.parse(saved).code, undefined);
  runtime.close();
  const restored = start();
  await restored.resumeWifi();
  assert.deepEqual(restored.wifiStatus(), { url, trusted: true, count: 1 });
  assert.equal(restored.access.verify(cookie, client), true);
  restored.stopWifi();
  assert.equal(restored.access.verify(cookie, client), false);
  assert.equal(env.bound.at(-1).closed, true);
  assert.deepEqual(start().wifiStatus(), { url: '', count: 0, trusted: false });
});

test('different Wi-Fi with the same subnet disables LAN and blocks device commands', async t => {
  const { start, env } = fixture(t);
  const runtime = start();
  runtime.saveConfig({ type: 'shelly', name: '책상 플러그', kind: 'switch', ip: '192.168.9.50', channel: 0 });
  const inactive = await runtime.getService().snapshot(true);
  assert.equal(inactive.devices[1].online, false);
  assert.equal(env.requests.length, 0);
  await runtime.openWifi();
  const active = await runtime.getService().snapshot(true);
  assert.equal(active.devices[1].online, true);
  assert.equal(env.requests.length, 1);
  env.profile = 'b'.repeat(64);
  await assert.rejects(runtime.getService().submit({
    route: 'device', text: '켜기', id: active.devices[1].id, action: 'on',
  }), /Wi-Fi/);
  assert.equal(env.bound[0].closed, true);
  assert.equal(env.requests.length, 1);
  assert.equal(runtime.wifiStatus().url, '');
  const next = start();
  await next.resumeWifi();
  assert.equal(env.bound.length, 1);
  await assert.rejects(next.openWifi());
  assert.equal((await next.getService().snapshot(true)).devices[1].name, '책상 플러그');
  assert.equal(env.requests.length, 1);
});

test('missing identity and incomplete TLS credentials fail closed', async t => {
  const { env, start, directory } = fixture(t);
  const instance = start();
  env.profile = null;
  await assert.rejects(instance.openWifi());
  env.profile = 'a'.repeat(64);
  writeFileSync(join(directory, 'tls.key'), 'mock-key');
  await assert.rejects(instance.openWifi());
  assert.equal(env.bound.length, 0);
  writeFileSync(join(directory, 'tls.crt'), 'mock-cert');
  assert.equal((await instance.openWifi()).url, 'https://192.168.9.8:4377/');
  await assert.rejects(instance.mobileVoice.setup(),/HTTPS/);
  assert.equal(instance.mobileVoice.url(),'https://192.168.9.8:4377/');
  assert.equal(env.bound.length,1);
  assert.equal(env.bound[0].tls.key.toString(), 'mock-key');
  env.network = { ...home, address: '192.168.9.11' };
  assert.equal(await instance.verifyHome(false), false);
  assert.equal(env.bound[0].closed, true);
});

test('a second HTTPS listener shares the trusted handler and restores without disclosing a stale certificate link',async t=>{
  const {start,env}=fixture(t);
  const runtime=start();
  await assert.rejects(runtime.mobileVoice.setup(),/Wi-Fi/);
  const primary=await runtime.openWifi();
  assert.equal(env.bound.length,1);
  const response=await runtime.mobileVoice.setup();
  const path=new URL(response.certificateUrl).pathname;
  assert.ok(Buffer.isBuffer(runtime.mobileVoice.certificate(path)));
  assert.equal(response.url,'https://192.168.9.8:4378/');
  assert.equal(runtime.wifiStatus().url,primary.url);
  assert.equal(runtime.wifiStatus().voiceUrl,response.url);
  assert.deepEqual(env.bound.map(b=>b.port),[4377,4378]);
  assert.equal(env.bound[0].tls,null);
  assert.equal(env.bound[0].handle,env.bound[1].handle);
  const cookie=runtime.access.pair(primary.code,client,false);
  assert.ok(cookie);
  runtime.close();
  assert.ok(env.bound.every(b=>b.closed));
  assert.equal(runtime.mobileVoice.url(),'');
  assert.equal(runtime.mobileVoice.certificate(path),null);
  const restored=start();
  assert.equal((await restored.resumeWifi()).voiceUrl,response.url);
  assert.deepEqual(env.bound.map(b=>b.port),[4377,4378,4377,4378]);
  assert.equal(restored.mobileVoice.certificate(path),null);
  assert.equal(restored.access.verify(cookie,client,false),true);
  const fresh=await restored.mobileVoice.setup();
  assert.equal(fresh.fingerprint,response.fingerprint);
  env.profile='c'.repeat(64);
  assert.equal(await restored.verifyHome(true),false);
  assert.ok(env.bound.every(b=>b.closed));
  assert.equal(restored.mobileVoice.certificate(new URL(fresh.certificateUrl).pathname),null);
});

test('a busy auxiliary port never disrupts the original pairing or its HTTP listener',async t=>{
  const {start}=fixture(t);
  let mainClosed=false;
  const runtime=start({bind:async({port})=>{
    if(port===4378)throw new Error('busy');
    return {close(){mainClosed=true}};
  }});
  const {url,code}=await runtime.openWifi();
  await assert.rejects(runtime.mobileVoice.setup(),/4378/);
  assert.equal(runtime.wifiStatus().url,url);
  assert.equal(runtime.mobileVoice.url(),'');
  assert.equal(mainClosed,false);
  assert.ok(runtime.access.pair(code,client,false));
});

test('a Wi-Fi or access mode change retires outstanding pairing codes',async t=>{
  const {start,env}=fixture(t);
  const runtime=start();
  const initial=await runtime.openWifi();
  await runtime.openWifi({auto:true});
  assert.equal(runtime.access.pair(initial.code,client,false),null);
  const {code}=await runtime.openWifi({code:true});
  env.profile='2'.repeat(64);
  assert.equal(await runtime.verifyHome(true),false);
  assert.equal(runtime.access.pair(code,client,false),null);
});

test('a dimmer command rechecks the home identity between reading capabilities and writing',async t=>{
  const {start,env}=fixture(t);
  const requests=[];
  const runtime=start({fetchImpl:async(_url,opts)=>{
    requests.push(opts.method);
    env.profile='b'.repeat(64);
    return Response.json({entity_id:'light.test',state:'on',attributes:{supported_color_modes:['brightness']}});
  }});
  runtime.saveConfig({type:'ha',url:'http://192.168.9.42:8123',entity:'light.test',name:'조명',token:'mock'});
  await runtime.openWifi();
  await assert.rejects(runtime.getService().submit({
    text:'조명 밝기',route:'device',id:'ha:light.test',action:'brightness',value:35,
  }),/Wi-Fi/);
  assert.deepEqual(requests,['GET']);
  assert.equal(runtime.wifiStatus().url,'');
});

test('revocation cancels pending activation and delayed authorization checks', async t => {
  const { start, env } = fixture(t);
  const check = Promise.withResolvers();
  const runtime = start({ identify: () => check.promise });
  const opening = runtime.openWifi();
  runtime.stopWifi();
  check.resolve(env.profile);
  await assert.rejects(opening);
  assert.equal(runtime.wifiStatus().trusted, false);
  assert.ok(env.bound.every(item => item.closed));
  await runtime.openWifi();
  const pending = runtime.verifyHome(true);
  runtime.stopWifi();
  assert.equal(await pending, false);
});

test('concurrent requests share only in-flight Windows profile checks', async t => {
  const { start, env } = fixture(t);
  let probes = 0;
  const runtime = start({ identify: async () => { probes++; return env.profile; } });
  await runtime.openWifi();
  const results = await Promise.all(Array.from({ length: 12 }, () => runtime.verifyHome(true)));
  assert.ok(results.every(Boolean));
  assert.equal(probes, 2);
  assert.equal(await runtime.verifyHome(true), true);
  assert.equal(probes, 3);
});

test('home controls return only an address and QR, including when switching automatic access off',async t=>{
  const runtime=fixture(t).start();
  for(const auto of [true,false,true]){
    const result=await runtime.openWifi({auto,code:false});
    assert.deepEqual(Object.keys(result).sort(),['auto','qr','url']);
    assert.equal(result.auto,auto);
    assert.equal(runtime.access.count(),0);
  }
});

test('automatic access is opt-in, survives pairing and restart, and revocation clears it', async t => {
  const { start, env, directory } = fixture(t);
  const runtime = start();
  const plain = await runtime.openWifi();
  const first = runtime.access.pair(plain.code, client, false);
  assert.ok(first);
  const automatic = await runtime.openWifi({ auto: true });
  assert.deepEqual(automatic, { url: plain.url, qr: plain.qr, auto: true });
  assert.deepEqual(await runtime.openWifi(), automatic);
  const optional = await runtime.openWifi({ code: true });
  assert.match(optional.code, /^\d{8}$/);
  assert.ok(optional.deadline > Date.now());
  const extra = runtime.access.pair(optional.code, '192.168.9.17', false);
  assert.ok(extra);
  assert.equal(runtime.wifiStatus().auto, true);
  runtime.close();
  const next = start();
  assert.deepEqual(await next.resumeWifi(), { url: plain.url, auto: true, trusted: true, count: 2 });
  assert.ok(next.access.verify(first, client));
  assert.ok(next.access.verify(extra, '192.168.9.17'));
  assert.match((await next.openWifi({ auto: false })).code, /^\d{8}$/);
  assert.ok(!next.wifiStatus().auto);
  assert.ok(next.access.verify(first, client));
  await next.openWifi({ auto: true });
  next.stopWifi();
  assert.ok(!next.wifiStatus().auto);
  assert.ok(!next.access.verify(first, client));
  const saved = JSON.parse(readFileSync(join(directory, 'access.json'), 'utf8'));
  assert.ok(!saved.auto && !saved.identity && !saved.sessions.length);
  env.profile = 'b'.repeat(64);
  assert.match((await start().openWifi()).code, /^\d{8}$/);
});

test('automatic mode rejects a same-address network change before serving guests', async t => {
  const { start, env } = fixture(t);
  const runtime = start();
  await runtime.openWifi({ auto: true });
  const request = {
    method: 'POST', url: '/api/state', socket: { localPort: 4377, remoteAddress: client },
    headers: { host: home.address + ':4377', origin: 'http://' + home.address + ':4377',
      'content-type': 'application/json', 'x-captain-agent': '1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{}'); },
  };
  let result;
  const response = { setHeader() {}, writeHead(status) { result = status; }, end() {} };
  await env.bound[0].handle(request, response);
  assert.equal(result, 200);
  env.profile = 'b'.repeat(64);
  await env.bound[0].handle(request, response);
  assert.equal(result, 403);
  assert.equal(env.bound[0].closed, true);
  assert.equal(runtime.wifiStatus().url, '');
  await assert.rejects(runtime.openWifi({ auto: true }));
  assert.equal(env.bound.length, 1);
});
