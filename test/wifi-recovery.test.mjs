import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {createRuntime} from '../server/runtime.mjs';

const home = {name:'Wi-Fi',address:'192.168.9.8',netmask:'255.255.255.0',mac:'02:00:00:00:00:01'};
const identity = 'a'.repeat(64);

// Only synthetic adapters and listeners. Exercise the real runtime timers
// without running Windows queries, opening ports or using the user's files.
function fixture(t, {saved = true, realClock = false} = {}) {
  // Certificate generation uses the OS clock, which may advance to the next second.
  t.mock.timers.enable({apis:realClock ? ['setInterval'] : ['setInterval','Date'],now:Date.now()});
  const directory = mkdtempSync(join(tmpdir(), 'captain-recovery-'));
  const config = join(directory,'access.json');
  if (saved) writeFileSync(config, JSON.stringify({identity,auto:true,sessions:[]}));
  const env = {network:home, profile:identity, probes:0, ports:[], failVoice:false};
  const runtime = createRuntime({
    directory, current:() => env.network,
    identify:async () => { env.probes++; return env.profile; },
    async bind({network,port}) {
      if (port === 4378 && env.failVoice) throw new Error('busy');
      const server = Object.assign(new EventEmitter(), {
        network, port, closed:false,
        close() { this.closed = true; this.emit('close'); },
      });
      env.ports.push(server);
      return server;
    },
  });
  t.after(() => {
    runtime.close();
    const folder = join(directory,'mobile-voice');
    if (existsSync(folder)) {
      for (const file of readdirSync(folder)) unlinkSync(join(folder,file));
      rmdirSync(folder);
    }
    for (const file of readdirSync(directory)) unlinkSync(join(directory,file));
    rmdirSync(directory);
  });
  async function tick(ms = 7000) {
    t.mock.timers.tick(ms);
    await settle();
  }
  return {runtime,env,tick,directory};
}

test('recovery never registers a home or issues a certificate',async t => {
  const {runtime,env,tick,directory} = fixture(t,{saved:false});
  await runtime.resumeWifi();
  await tick(60000);
  assert.equal(env.probes,0);
  assert.deepEqual(env.ports,[]);
  await runtime.openWifi({auto:true});
  env.network = null;
  await tick();
  assert.equal(env.ports[0].closed,true);
  env.network = home;
  await tick();
  assert.equal(env.ports.length,2);
  assert.equal(existsSync(join(directory,'mobile-voice')),false);
});

test('boot before Wi-Fi and a transient profile failure both recover only on the saved home',async t => {
  const {runtime,env,tick} = fixture(t);
  env.network = null;
  await runtime.resumeWifi();
  env.network = home;
  env.profile = 'b'.repeat(64);
  await tick();
  assert.equal(env.ports.length,0);
  env.profile = identity;
  await tick();
  assert.equal(runtime.wifiStatus().url,'http://192.168.9.8:4377/');
  assert.equal(runtime.wifiStatus().auto,true);
  const before = env.probes;
  await tick();
  assert.equal(env.probes,before);
  env.profile = null;
  await tick();
  assert.equal(env.ports[0].closed,true);
  assert.equal(runtime.wifiStatus().url,'');
  env.profile = identity;
  await tick();
  assert.equal(env.ports.length,2);
  env.network = {...home,address:'192.168.9.25'};
  assert.equal(await runtime.verifyHome(false),false);
  assert.equal(env.ports[1].closed,true);
  await tick();
  assert.equal(runtime.wifiStatus().url,'http://192.168.9.25:4377/');
});

test('a DHCP move needs a new profile check before rebinding within one tick',async t => {
  const {runtime,env,tick} = fixture(t);
  await runtime.resumeWifi();
  env.network = {...home,address:'192.168.9.25'};
  await tick();
  assert.equal(env.ports[0].closed,true);
  assert.equal(runtime.wifiStatus().url,'http://192.168.9.25:4377/');
  assert.equal(env.probes,2);
  env.network = home;
  env.profile = 'b'.repeat(64);
  await tick();
  assert.equal(env.ports[1].closed,true);
  assert.equal(runtime.wifiStatus().url,'');
  assert.equal(env.probes,3);
  assert.equal(env.ports.length,2);
});

for (const stop of ['close','stopWifi']) {
  test(stop+' cancels an in-flight recovery and subsequent probes',async t => {
    const {runtime,env,tick} = fixture(t);
    env.network = null;
    await runtime.resumeWifi();
    const delayed = Promise.withResolvers();
    env.network = home;
    env.profile = delayed.promise;
    await tick();
    await tick(35000);
    assert.equal(env.probes,1);
    runtime[stop]();
    delayed.resolve(identity);
    await settle();
    await tick(60000);
    assert.equal(env.probes,1);
    assert.deepEqual(env.ports,[]);
    assert.equal(runtime.wifiStatus().trusted,stop === 'close');
  });
}

test('a lost HTTPS port restores only after fresh home verification, keeping the HTTP server and certificate',async t => {
  const {runtime,env,tick,directory} = fixture(t,{realClock:true});
  await runtime.resumeWifi();
  const first = await runtime.mobileVoice.setup();
  const certificate = join(directory,'mobile-voice','tls.crt');
  const original = readFileSync(certificate);
  env.ports[1].close();
  assert.equal(runtime.mobileVoice.url(),'');
  env.failVoice = true;
  await tick();
  assert.equal(env.ports[0].closed,false);
  env.failVoice = false;
  await tick();
  assert.equal(runtime.mobileVoice.url(),first.url);
  assert.deepEqual(env.ports.map(s=>s.port),[4377,4378,4378]);
  assert.deepEqual(readFileSync(certificate),original);
  env.ports[2].close();
  env.profile = 'b'.repeat(64);
  await tick();
  assert.equal(runtime.wifiStatus().url,'');
  assert.ok(env.ports.every(s=>s.closed));
  assert.equal(env.ports.length,3);
});
