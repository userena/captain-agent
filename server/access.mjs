import { randomBytes, randomInt, createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';

const digest = token => createHash('sha256').update(token).digest('hex');
const sessionSeconds = 30 * 24 * 3600;

export function createAccess({saved = [], clock = Date.now, save = ()=>{}} = {}) {
  const sessions = new Map();
  for (const item of Array.isArray(saved) ? saved.slice(-12) : []) {
    if (typeof item?.key !== 'string' || !/^[0-9a-f]{64}$/.test(item.key) ||
        typeof item.ip !== 'string' || !isIPv4(item.ip) || !Number.isSafeInteger(item.end) ||
        item.end <= clock() || (item.secure !== undefined && typeof item.secure !== 'boolean')) continue;
    sessions.set(item.key, {key:item.key,ip:item.ip,end:item.end,secure:item.secure===true});
  }
  let code, deadline, tries;
  function prune() {
    for (const [key,session] of sessions) if (session.end <= clock()) sessions.delete(key);
  }
  function client(cookie, ip, secure) {
    if (typeof cookie !== 'string') return null;
    // Preserve existing pairings until they expire. A new cookie always takes precedence.
    const token = /(?:^|; *)captain-agent=([0-9a-f]{64})(?:;|$)/.exec(cookie)?.[1] ??
      /(?:^|; *)pang=([0-9a-f]{64})(?:;|$)/.exec(cookie)?.[1];
    const session = token && sessions.get(digest(token));
    return session && session.end > clock() && session.ip === ip &&
      !(session.secure && secure === false) ? session.key : null;
  }
  return {
    count() { prune(); return sessions.size; },
    cancelCode() { code = null; },
    issue() {
      code = randomInt(1e8).toString().padStart(8,'0');
      deadline = clock()+300000;
      tries = 6;
      return { code, deadline };
    },
    pair(pin, ip, secure) {
      if (!code || clock() >= deadline || tries <= 0) return null;
      tries--;
      if (typeof pin !== 'string' || pin !== code || typeof ip !== 'string' || !isIPv4(ip)) return null;
      code = null;
      prune();
      const token = randomBytes(32).toString('hex');
      const key = digest(token);
      const session={key,ip,end:clock()+sessionSeconds*1000,secure:secure===true};
      save([...sessions.values()].slice(-11).concat(session));
      if (sessions.size >= 12) sessions.delete(sessions.keys().next().value);
      sessions.set(key,session);
      return 'captain-agent=' + token + '; Path=/; Max-Age=' + sessionSeconds + '; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '');
    },
    client,
    verify(cookie, ip, secure) { return !!client(cookie,ip,secure); },
    revoke() {
      code = null;
      sessions.clear();
      save([]);
    },
  };
}
