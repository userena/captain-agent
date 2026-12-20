import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { createWake } from '../tools/wake.mjs';

const config = { bind: '172.30.1.30', broadcast: '172.30.1.255', mac: '02:13:24:35:46:57' };
const nic = { address: config.bind, netmask: '255.255.255.0', family: 'IPv4', internal: false };

// Every test uses simulated interfaces, requests, and a fake UDP socket.
function setup(options = {}, iface = nic, error = null) {
  let time = 10_000;
  const calls = [];
  const interfaces = { test: [{ ...iface }] };
  const socket = () => Object.assign(new EventEmitter(), {
    bind(port, address, ready) { calls.push(['bind', port, address]); ready(); },
    setBroadcast(flag) { calls.push(['broadcast', flag]); },
    send(buffer, port, address, done) { calls.push(['sent', buffer, port, address]); done(error); },
    close() { calls.push(['close']); },
  });
  const wake = createWake({ ...config, ...options }, { interfaces: () => interfaces, socket, now: () => time });
  async function request({ method = 'POST', path = '/wake', ip = '172.30.1.20', nonce, headers, data } = {}) {
    const host = new URL(wake.url).host;
    const req = {
      method, url: path, socket: { remoteAddress: ip, localAddress: config.bind, localPort: wake.port },
      headers: { host, origin: 'http://' + host, 'content-type': 'application/json', 'x-pang-wake': nonce, ...headers },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(data ?? { code: wake.code })); },
    };
    const response = {};
    await wake.handle(req, {
      writeHead(status, entries) { response.status = status; response.headers = new Headers(entries); },
      end(body) { response.body = method === 'GET' ? body : JSON.parse(body); },
    });
    return response;
  }
  async function open() {
    const page = await request({ method: 'GET', path: '/' });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.ok(!page.body.includes(config.mac));
    assert.ok(!page.body.includes(wake.code));
    assert.doesNotMatch(page.body,/<input|연결 코드/);
    assert.match(page.body, /깨우기/);
    return page.body.match(/data-ticket="([a-f\d]+)"/)[1];
  }
  return { wake, request, open, calls, interfaces, advance: ms => { time += ms; } };
}

test('only a unicast target and the actual private interface broadcast are accepted', () => {
  for (const invalid of [
    { mac: 'ff:ff:ff:ff:ff:ff' }, { mac: '00:00:00:00:00:00' }, { mac: '01:02:03:04:05:06' },
    { mac: 'not a mac' }, { broadcast: '255.255.255.255' }, { broadcast: '172.30.1.40' },
    { bind: '0.0.0.0' }, { bind: '127.0.0.1' }, { bind: '172.30.1.31' }, { port: 'no' },
  ]) assert.throws(() => setup(invalid));
  assert.throws(() => setup({ bind: '8.8.8.8', broadcast: '8.8.8.255' }, { ...nic, address: '8.8.8.8' }));
  assert.throws(() => setup({}, { ...nic, netmask: '255.255.1.0' }));
  assert.throws(() => setup({}, { ...nic, internal: true }));
  const { wake } = setup();
  assert.equal(wake.url, 'http://172.30.1.30:4378/');
  assert.match(wake.code, /^[a-f0-9]{48}$/);
  assert.equal(wake.launchUrl,wake.url+'#'+wake.code);
});

test('opening the private wake link clears the fragment and waits for a deliberate button press',async()=>{
  const {wake,request,calls}=setup();
  const page=await request({method:'GET',path:'/'});
  const script=page.body.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1];
  const form={dataset:{ticket:page.body.match(/data-ticket="([a-f\d]+)"/)[1]},querySelector:()=>({})};
  const reply={},location=new URL(wake.launchUrl);
  runInNewContext(script,{
    location,history:{replaceState(_state,_title,url){location.href=new URL(url,location).href}},
    document:{querySelector:s=>s==='form'?form:reply},
    fetch:async(path,options)=>{
      const r=await request({path,nonce:options.headers['X-Pang-Wake'],data:JSON.parse(options.body)});
      return {ok:r.status===200,json:async()=>r.body};
    },
  });
  assert.equal(location.href,wake.url);
  assert.deepEqual(calls,[]);
  await form.onsubmit({preventDefault(){}});
  assert.match(reply.textContent,/신호.*확인/);
  assert.equal(calls.length,4);
});

test('only a fresh same-origin authenticated POST can send one 102-byte packet to fixed UDP 9', async () => {
  const { request, open, calls, advance } = setup();
  const nonce = await open();
  assert.deepEqual(calls, []);
  const ok = await request({ nonce });
  assert.equal(ok.status, 200);
  assert.match(ok.body.reply, /신호.*확인/);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(calls[0], ['bind', 0, config.bind]);
  assert.deepEqual(calls[1], ['broadcast', true]);
  assert.deepEqual(calls[2].slice(2), [9, config.broadcast]);
  assert.equal(calls[2][1].toString('hex'), 'ff'.repeat(6) + '021324354657'.repeat(16));
  assert.deepEqual(calls[3], ['close']);
  advance(15000);
  assert.notEqual((await request({ nonce })).status, 200);
  assert.equal((await request({ nonce: await open(), headers: { cookie }, data: {} })).status, 200);
  assert.equal((await request({ nonce: await open() })).status, 429);
  assert.equal(calls.filter(c => c[0] === 'sent').length, 2);
});

test('changed networks, stale requests, foreign hosts, wrong codes, and client targets are rejected', async () => {
  const { request, open, calls, advance, interfaces, wake } = setup();
  for (const options of [
    { headers: { origin: undefined } }, { headers: { origin: 'http://10.0.0.2' } },
    { headers: { host: 'example.invalid' } }, { ip: '172.30.2.1' }, { ip: '172.30.1.255' },
    { headers: { 'content-type': 'text/plain' } }, { data: { code: 'bad' } },
    { data: { code: wake.code, mac: '00:11:22:33:44:55' } }, { data: { code: 'x'.repeat(3000) } },
  ]) assert.notEqual((await request({ nonce: await open(), ...options })).status, 200);
  const nonce = await open();
  advance(10 * 60_000);
  assert.notEqual((await request({ nonce })).status, 200);
  const current = await open();
  interfaces.test[0].netmask = '255.255.0.0';
  assert.notEqual((await request({ nonce: current })).status, 200);
  assert.deepEqual(calls, []);
});

test('only the original peer can reuse a pairing, and a bad code budget survives reloads', async () => {
  const { request, open, calls, advance } = setup();
  for (let i = 0; i < 6; i++) {
    assert.equal((await request({ nonce: await open(), data: { code: 'incorrect' } })).status, 401);
  }
  assert.equal((await request({ nonce: await open() })).status, 429);
  assert.deepEqual(calls, []);
  advance(300_001);
  const ok = await request({ nonce: await open() });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const ip = '172.30.1.8';
  const page = await request({ method: 'GET', path: '/', ip, headers: { cookie } });
  const nonce = page.body.match(/data-ticket="([a-f\d]+)"/)[1];
  assert.equal((await request({ ip, nonce, data: {}, headers: { cookie } })).status, 401);
  advance(30 * 86400_000);
  assert.equal((await request({ nonce: await open(), data: {}, headers: { cookie } })).status, 401);
  assert.equal(calls.filter(c => c[0] === 'sent').length, 1);
});

test('a local UDP failure closes the sender and never reports delivery', async () => {
  const { request, open, calls } = setup({}, nic, new Error('private socket detail'));
  const response = await request({ nonce: await open() });
  assert.equal(response.status, 503);
  assert.match(response.body.reply, /보내지 못했어요/);
  assert.doesNotMatch(response.body.reply, /private/);
  assert.deepEqual(calls.at(-1), ['close']);
});
