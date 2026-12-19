import assert from 'node:assert/strict';
import test from 'node:test';
import { createDevices } from '../server/devices.mjs';

const hub = {
  url: 'http://192.168.1.23:8123/',
  token: 'private-ha-token',
  entities: [
    { id: 'light.living_room', name: '거실 조명' },
    { id: 'switch.desk', name: '책상 플러그' },
  ],
};
const shelly = [
  { ip: '10.0.0.2', type: 'switch', name: '커피 플러그' },
  { ip: '172.31.0.3', type: 'light', channel: 1, name: '침실 조명' },
];

function setup(config, ...responses) {
  const calls = [];
  const devices = createDevices(config, async (url, options) => {
    calls.push({ url, ...options, body: options.body && JSON.parse(options.body) });
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : Response.json(result);
  });
  return { devices, calls };
}

test('empty setup and catalog do not contact anything or expose credentials', async () => {
  const empty = createDevices();
  assert.deepEqual(await empty.list(), []);
  assert.deepEqual(createDevices({ homeAssistant: null }).catalog(), []);
  const { devices, calls } = setup({ homeAssistant: hub, shelly });
  const catalog = devices.catalog();
  assert.equal(calls.length, 0);
  assert.deepEqual(catalog.map(d => d.name), ['거실 조명', '책상 플러그', '커피 플러그', '침실 조명']);
  assert.ok(catalog.every(d => !d.online && d.on === null && d.brightness === null));
  assert.ok(!JSON.stringify(catalog).includes(hub.token));
  catalog[0].name = '변경';
  assert.equal(devices.catalog()[0].name, '거실 조명');
});

test('HA only queries registered entities, reports actual status and isolates failures', async () => {
  const { devices, calls } = setup({ homeAssistant: hub },
    { entity_id: 'light.living_room', state: 'on', attributes: { brightness: 128, supported_color_modes: ['rgb'] } },
    new Error(hub.token),
  );
  const [light, plug] = await devices.list();
  assert.deepEqual(light, {
    id: 'ha:light.living_room', name: '거실 조명', kind: 'light',
    online: true, on: true, brightness: 50, canDim: true,
  });
  assert.deepEqual(plug, {
    id: 'ha:switch.desk', name: '책상 플러그', kind: 'switch',
    online: false, on: null, brightness: null, canDim: false,
  });
  assert.deepEqual(calls.map(c => c.url), hub.entities.map(e => hub.url + 'api/states/' + e.id));
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers.Authorization, 'Bearer ' + hub.token);
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal instanceof AbortSignal);
  }
});

test('HA uses service calls, verifies dimmer support, and sends integer percentages', async () => {
  const { devices, calls } = setup({ homeAssistant: hub },
    { entity_id: 'light.living_room', state: 'off', attributes: { supported_color_modes: ['brightness'] } },
    [], [],
  );
  await devices.run('ha:light.living_room', 'brightness', 35);
  await devices.run('ha:switch.desk', 'off');
  const writes = calls.filter(x => x.method === 'POST');
  assert.deepEqual(writes.map(c => [c.url, c.body]), [
    [hub.url + 'api/services/light/turn_on', { entity_id: 'light.living_room', brightness_pct: 35 }],
    [hub.url + 'api/services/switch/turn_off', { entity_id: 'switch.desk' }],
  ]);
});

test('HA refuses to dim an unavailable, mismatched or on/off-only light', async () => {
  for (const state of [
    { entity_id: 'light.living_room', state: 'unavailable' },
    { entity_id: 'light.other', state: 'on', attributes: { brightness: 255 } },
    { entity_id: 'light.living_room', state: 'on', attributes: { supported_color_modes: ['onoff'] } },
  ]) {
    const { devices, calls } = setup({ homeAssistant: hub }, state);
    await assert.rejects(devices.run('ha:light.living_room', 'brightness', 50));
    assert.deepEqual(calls.map(c => c.method), ['GET']);
  }
});

test('direct Shelly RPCs use fixed private addresses and configured channel only', async () => {
  const { devices, calls } = setup({ shelly },
    { id: 0, output: true }, { id: 1, output: false, brightness: 40 }, { was_on: true }, null,
  );
  const [plug, light] = await devices.list();
  assert.equal(plug.on, true);
  assert.equal(plug.canDim, false);
  assert.equal(light.on, false);
  assert.equal(light.canDim, true);
  assert.equal(light.brightness, 40);
  await devices.run(plug.id, 'off');
  await devices.run(light.id, 'brightness', 80);
  assert.deepEqual(calls.map(c => [c.url, c.body]), [
    ['http://10.0.0.2/rpc/Switch.GetStatus', { id: 0 }],
    ['http://172.31.0.3/rpc/Light.GetStatus', { id: 1 }],
    ['http://10.0.0.2/rpc/Switch.Set', { id: 0, on: false }],
    ['http://172.31.0.3/rpc/Light.Set', { id: 1, on: true, brightness: 80 }],
  ]);
  assert.ok(calls.every(c => c.method === 'POST' && c.redirect === 'error' && !c.headers.Authorization));
});

test('on and off commands stay bound to the original configuration', async () => {
  const local = { ...hub, url: 'http://127.0.0.1:8123', entities: [{ ...hub.entities[0] }] };
  const direct = [{ ...shelly[1] }];
  const { devices, calls } = setup({ homeAssistant: local, shelly: direct }, [], null);
  local.url = 'https://example.com';
  local.entities[0].id = 'light.elsewhere';
  direct[0].ip = '8.8.8.8';
  const [light, dimmer] = devices.catalog();
  assert.match(await devices.run(light.id, 'on'), /거실 조명 켜기/);
  assert.match(await devices.run(dimmer.id, 'off'), /침실 조명 끄기/);
  assert.deepEqual(calls.map(c => [c.url, c.body]), [
    ['http://127.0.0.1:8123/api/services/light/turn_on', { entity_id: 'light.living_room' }],
    ['http://172.31.0.3/rpc/Light.Set', { id: 1, on: false }],
  ]);
});

test('failed status refresh never reuses a stale state or reports off', async () => {
  const { devices } = setup({ shelly },
    { id: 0, output: true }, { id: 1, output: true, brightness: 28 },
    { id: 1, output: false }, new DOMException('timeout', 'TimeoutError'),
  );
  assert.ok((await devices.list()).every(d => d.online && d.on));
  assert.deepEqual(await devices.list(), devices.catalog());
});

test('HTTP, RPC and network errors do not leak secrets or report success', async () => {
  const { devices } = setup({ homeAssistant: hub, shelly },
    new Response(hub.token, { status: 401 }), new Error(hub.token),
    { code: -103, message: hub.token }, { error: { message: hub.token } },
  );
  for (const d of devices.catalog()) {
    await assert.rejects(devices.run(d.id, 'on'), error =>
      /[가-힣]/.test(error.message) && !error.message.includes(hub.token));
  }
});

test('unknown devices, invalid actions and invalid dimming cause no network writes', async () => {
  const { devices, calls } = setup({ homeAssistant: hub });
  for (const args of [
    ['ha:light.other', 'on'], ['http://192.168.1.8/rpc', 'on'], ['__proto__', 'off'],
    ['ha:light.living_room', 'toggle'], ['ha:switch.desk', 'brightness', 30],
    ...[undefined, null, 0, 101, 25.1, '30', NaN].map(v => ['ha:light.living_room', 'brightness', v]),
  ]) {
    await assert.rejects(devices.run(...args));
  }
  assert.equal(calls.length, 0);
});

test('invalid hosts, paths, duplicate targets and unsupported device types fail at startup', () => {
  for (const url of [
    'https://example.com', 'http://169.254.169.254', 'http://172.32.0.2', 'http://192.168.1.2@evil.com',
    'http://name:password@192.168.1.3', 'http://192.168.1.2/api', 'file:///etc/passwd',
  ]) {
    assert.throws(() => createDevices({ homeAssistant: { ...hub, url } }));
  }
  for (const id of ['light.all/../../config', 'lock.door', 'light.*', 'switch.name?x=y']) {
    assert.throws(() => createDevices({ homeAssistant: { ...hub, entities: [{ name: '불', id }] } }));
  }
  for (const change of [{ ip: '10.2.3.4:80' }, { ip: '8.8.8.8' }, { type: 'lock' }, { channel: -1 }, { name: '' }]) {
    assert.throws(() => createDevices({ shelly: [{ ...shelly[0], ...change }] }));
  }
  assert.throws(() => createDevices({ shelly: [shelly[0], { ...shelly[0], name: '중복' }] }));
});
