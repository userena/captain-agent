import assert from 'node:assert/strict';
import test from 'node:test';
import { wifiNetwork, isNeighbor, wifiIdentity } from '../server/network.mjs';

const address = '192.168.22.44';
const netmask = '255.255.255.0';
const mac = '02:00:00:00:00:01';
const iface = { address, netmask, mac, family: 'IPv4', internal: false };
const wifi = { name: 'Wi-Fi', address, netmask, mac };

test('selects a private Wi-Fi IPv4, never Ethernet, virtual interfaces or tunnels', () => {
  const skipped = {
    Ethernet: [iface], 'vEthernet (Wi-Fi)': [iface], 'Wi-Fi Direct': [iface],
    '로컬 영역 연결* 2': [iface], '무선 LAN 어댑터 VPN': [iface], 'Wi-Fi VPN': [iface],
    'Wi-Fi': [
      { ...iface, internal: true }, { ...iface, family: 'IPv6' },
      { ...iface, address: '169.254.11.15' }, { ...iface, address: '8.8.8.8' },
      { ...iface, address: '127.0.0.1' }, { ...iface, netmask: '255.0.255.0' },
    ],
  };
  assert.equal(wifiNetwork(skipped), null);
  for (const name of ['Wi-Fi', 'Wi-Fi 2', 'WLAN', 'Wireless Network Connection', '무선 네트워크 연결 2', '무선 LAN', '와이파이']) {
    assert.deepEqual(wifiNetwork({ ...skipped, [name]: [iface] }), { ...wifi, name });
  }
  assert.equal(wifiNetwork({ WiFi: [iface], WLAN: [{ ...iface, address: '192.168.1.33' }] }), null);
  assert.equal(wifiNetwork({}), null);
});

test('checks each RFC1918 range and non-octet netmasks', () => {
  assert.equal(isNeighbor('192.168.22.1', wifi), true);
  assert.equal(isNeighbor('192.168.22.254', wifi), true);
  assert.equal(isNeighbor('192.168.23.1', wifi), false);
  const larger = { address: '10.1.22.5', netmask: '255.255.254.0' };
  assert.equal(isNeighbor('10.1.23.0', larger), true);
  assert.equal(isNeighbor('10.1.22.255', larger), true);
  assert.equal(isNeighbor('10.1.23.255', larger), false);
  assert.equal(isNeighbor('10.1.24.1', larger), false);
  const smaller = { address: '172.31.20.74', netmask: '255.255.255.192' };
  assert.equal(isNeighbor('172.31.20.65', smaller), true);
  assert.equal(isNeighbor('172.31.20.63', smaller), false);
  assert.equal(isNeighbor('172.31.20.64', smaller), false);
  assert.equal(isNeighbor('172.31.20.127', smaller), false);
});

test('rejects invalid, non-LAN, network and broadcast addresses and unsafe masks', () => {
  for (const ip of [
    '192.168.22.0', '192.168.22.255', '255.255.255.255', '192.168.22.256',
    '192.168.22.01', '192.168.22.2\n', '::ffff:192.168.22.1', '::1', '127.0.0.1',
    '172.15.11.1', '172.32.1.1', '8.8.8.8', '192.169.1.1', undefined, null, {}, 1,
  ]) {
    assert.equal(isNeighbor(ip, wifi), false);
    assert.equal(isNeighbor(ip, { address: ip, netmask }), false);
  }
  for (const invalid of ['255.255.255.254', '0.0.0.0', '255.0.0.0', '255.0.255.0', '255.255.255.255', '24', null]) {
    assert.equal(isNeighbor('192.168.22.4', { address, netmask: invalid }), false);
  }
  assert.equal(isNeighbor(address, null), false);
  assert.equal(isNeighbor(address, { address: '192.168.22.0', netmask }), false);
});

test('untrusted interface metadata never requests a network identity', async () => {
  for (const network of [null, {}, { ...wifi, name: 'Wi-Fi; echo x' }, { ...wifi, address: '172.32.0.4' }]) {
    assert.equal(await wifiIdentity(network), null);
  }
});
