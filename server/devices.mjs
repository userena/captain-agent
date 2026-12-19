import { isIPv4 } from 'node:net';

function privateIP(ip) {
  if (typeof ip !== 'string' || !isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

// Only the PC's configuration selects targets. No DNS lookups or redirects.
function homeAssistantOrigin(url) {
  const match = typeof url === 'string' && /^https?:\/\/([0-9.]+)(?::(\d{1,5}))?\/?$/.exec(url);
  if (!match || (!privateIP(match[1]) && match[1] !== '127.0.0.1') ||
      (match[2] && (+match[2] < 1 || +match[2] > 65535))) {
    throw new Error('Home Assistant 주소에 내부 IP와 포트만 지정해 주세요.');
  }
  return new URL(url).origin;
}

async function request(fetchImpl, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('기기 응답을 확인할 수 없어요.');
  }
  return response.json();
}

const dimmableModes = new Set(['brightness', 'color_temp', 'hs', 'xy', 'rgb', 'rgbw', 'rgbww']);

function homeAssistantDevice({ id, name }, api) {
  if (typeof id !== 'string' || !/^(light|switch)\.[a-z0-9_]+$/.test(id)) {
    throw new Error('Home Assistant의 light 또는 switch 엔티티 ID를 확인해 주세요.');
  }
  const kind = id.split('.')[0];
  return {
    id: `ha:${id}`, name, kind, canDim: false,
    async read() {
      const state = await api(`states/${id}`);
      if (state?.entity_id !== id || !['on', 'off'].includes(state.state)) return null;
      const { brightness, supported_color_modes: modes } = state.attributes ?? {};
      const valid = Number.isInteger(brightness) && brightness >= 1 && brightness <= 255;
      const canDim = kind === 'light' && (Array.isArray(modes)
        ? modes.some(mode => dimmableModes.has(mode)) : valid);
      return {
        on: state.state === 'on', canDim,
        brightness: canDim && valid ? Math.max(1, Math.round(brightness * 100 / 255)) : null,
      };
    },
    async write(action, value) {
      const body = { entity_id: id };
      if (action === 'brightness') body.brightness_pct = value;
      const result = await api(`services/${kind}/turn_${action === 'off' ? 'off' : 'on'}`, body);
      // Unchanged states can legitimately return an empty list.
      return Array.isArray(result);
    },
  };
}

function shellyDevice({ ip, name, type, channel = 0 }, fetchImpl) {
  if (!privateIP(ip) || !['light', 'switch'].includes(type) || !Number.isSafeInteger(channel) || channel < 0) {
    throw new Error('Shelly 내부 IP, 기기 종류, 채널 번호를 확인해 주세요.');
  }
  const canDim = type === 'light';
  const base = `http://${ip}/rpc/${canDim ? 'Light' : 'Switch'}.`;
  return {
    id: `shelly:${ip}:${type}:${channel}`, name, kind: type, canDim,
    async read() {
      const state = await request(fetchImpl, base + 'GetStatus', { id: channel });
      if (state?.id !== channel || typeof state.output !== 'boolean') return null;
      const level = state.brightness;
      return {
        on: state.output, canDim,
        brightness: canDim && Number.isFinite(level) && level >= 0 && level <= 100 ? Math.round(level) : null,
      };
    },
    async write(action, value) {
      const body = { id: channel, on: action !== 'off' };
      if (action === 'brightness') body.brightness = value;
      const result = await request(fetchImpl, base + 'Set', body);
      // Shelly Light.Set returns JSON null, Switch.Set reports the previous state.
      return canDim ? result === null : typeof result?.was_on === 'boolean';
    },
  };
}

export function createDevices({ homeAssistant, shelly = [] } = {}, fetchImpl = fetch, recheck = null) {
  const devices = new Map();
  const names = new Set();
  function add(device) {
    const key = typeof device.name === 'string' && device.name.normalize('NFKC').replace(/\s/g, '').toLowerCase();
    if (!key || names.has(key) || devices.has(device.id)) {
      throw new Error('각 기기의 이름과 등록 정보가 비어 있거나 중복되지 않았는지 확인해 주세요.');
    }
    names.add(key);
    devices.set(device.id, device);
  }

  const entities = homeAssistant?.entities ?? [];
  if (!Array.isArray(entities) || !Array.isArray(shelly)) throw new Error('기기 목록을 확인해 주세요.');
  if (entities.length) {
    const origin = homeAssistantOrigin(homeAssistant.url);
    const { token } = homeAssistant;
    if (typeof token !== 'string' || !/^[!-~]+$/.test(token)) {
      throw new Error('Home Assistant 토큰을 확인해 주세요.');
    }
    const api = (path, body) => request(fetchImpl, `${origin}/api/${path}`, body, token);
    for (const entity of entities) add(homeAssistantDevice(entity ?? {}, api));
  }
  for (const entry of shelly) add(shellyDevice(entry ?? {}, fetchImpl));

  const catalog = () => Array.from(devices.values(), ({ id, name, kind, canDim }) => ({
    id, name, kind, canDim, online: false, on: null, brightness: null,
  }));

  return {
    catalog,
    async list() {
      return Promise.all(catalog().map(async item => {
        const status = await devices.get(item.id).read().catch(() => null);
        return status ? { ...item, ...status, online: true } : item;
      }));
    },
    async run(id, action, value) {
      const device = devices.get(id);
      if (!device) throw new Error('등록되지 않은 기기예요.');
      if (!['on', 'off', 'brightness'].includes(action)) throw new Error('지원하지 않는 동작이에요.');
      if (action === 'brightness') {
        if (!Number.isInteger(value) || value < 1 || value > 100) {
          throw new Error('밝기는 1~100 사이의 정수로 입력해 주세요.');
        }
        if (device.kind !== 'light') throw new Error('조명만 밝기를 조절할 수 있어요.');
        if (!device.canDim) {
          const status = await device.read().catch(() => null);
          if (!status) throw new Error('조명 연결 상태를 확인해 주세요.');
          if (!status.canDim) throw new Error('밝기 조절을 지원하지 않는 조명이에요.');
          // The network may have changed while the hub reported its capabilities.
          if (recheck) await recheck();
        }
      }
      const accepted = await device.write(action, value).catch(() => false);
      if (!accepted) throw new Error('응답을 확인하지 못했어요. 기기 상태와 연결 설정을 확인해 주세요.');
      const label = action === 'brightness' ? `밝기 ${value}%` : action === 'on' ? '켜기' : '끄기';
      return `${device.name} ${label} 요청을 전달했어요.`;
    },
  };
}
