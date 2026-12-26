import { createHash, randomBytes, randomInt } from 'node:crypto';
import { isIP } from 'node:net';

export const devices = Object.freeze({
  windows:'Windows 노트북', macbook:'MacBook', ipad1:'iPad 1', ipad2:'iPad 2', phone:'휴대폰',
});
const digest = value => createHash('sha256').update(value).digest('hex');
const validHash = value => typeof value==='string' && /^[0-9a-f]{64}$/.test(value);
const lifetime = 30*24*3600;
export const localMachine = digest('windows-loopback');

export function tailnet(status) {
  const self = status?.Self;
  const host = self?.DNSName?.replace(/\.$/,'').toLowerCase();
  const login = status?.User?.[self?.UserID]?.LoginName;
  if (status?.BackendState!=='Running' || !self?.ID || self.Online!==true || self.Expired ||
      !self.UserID || self.Tags?.length || !login || !/^[\x21-\x7e]+$/.test(login) ||
      !host || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host)) throw new Error('사설망 상태를 확인해 주세요.');
  const peers=Object.values(status.Peer??{});
  function eligible(peer) {
    return peer?.Online===true && !!peer.ID && !peer.Expired && !peer.Tags?.length && !peer.ShareeNode &&
      peer.UserID===self.UserID && !peer.AltSharerUserID && peer.ID!==self.ID;
  }
  function identity(ip) {
    if (!isIP(ip)) return null;
    const matches = peers.filter(p=>Array.isArray(p?.TailscaleIPs)&&p.TailscaleIPs.includes(ip));
    if (matches.length!==1) return null;
    const [peer]=matches;
    if (!eligible(peer)) return null;
    return digest(JSON.stringify([host,self.ID,login,peer.ID]));
  }
  function pairingIdentity(slot,ip){
    if(!Object.hasOwn(devices,slot)||slot==='windows')return null;
    const os=slot==='macbook'?'macos':'ios';
    const candidates=peers.filter(p=>eligible(p)&&p.OS?.toLowerCase()===os&&
      Array.isArray(p.TailscaleIPs)&&p.TailscaleIPs.some(isIP)&&(ip===undefined||p.TailscaleIPs.includes(ip)));
    if(candidates.length!==1)return null;
    const addresses=candidates[0].TailscaleIPs;
    return identity(ip??addresses.find(isIP));
  }
  const https=Array.isArray(status.CertDomains)&&status.CertDomains.some(domain=>
    typeof domain==='string'&&domain.replace(/\.$/,'').toLowerCase()===host);
  return {host, identity, pairingIdentity, https, authenticate(headers) {
    if (headers.host!==host || headers['x-forwarded-host']!==host ||
        headers['x-forwarded-proto']!=='https' || headers['tailscale-user-login']!==login ||
        'tailscale-funnel-request' in headers) return null;
    return identity(headers['x-forwarded-for']);
  }};
}

// A device needs both the network identity and its own browser credential.
// Only the local console can issue a challenge or revoke another device.
export function createRegistry({saved=[],save=()=>{},now=Date.now}={}) {
  const sessions = new Map(), pending = new Map();
  const seen = new Map();
  for (const s of saved) {
    if (!s || !Object.hasOwn(devices,s.slot) || !validHash(s.id) || !validHash(s.key) ||
        (s.slot==='windows')!==(s.id===localMachine) || !Number.isSafeInteger(s.until) ||
        s.until<=now() || s.until>now()+lifetime*1000) continue;
    sessions.set(s.slot,s);
  }
  function revoke(slot) {
    if (!Object.hasOwn(devices,slot)) throw new Error('등록할 기기를 확인하세요.');
    pending.delete(slot);
    if (sessions.has(slot)) {
      save([...sessions.values()].filter(s=>s.slot!==slot));
      sessions.delete(slot);
      seen.delete(slot);
    }
  }
  function issue(slot,id) {
    if (!Object.hasOwn(devices,slot) || !validHash(id) || (slot==='windows')!==(id===localMachine))
      throw new Error('기기와 연결 주소를 확인하세요.');
    for (const s of sessions.values()) {
      if (s.until>now() && (s.slot===slot || s.id===id)) throw new Error('먼저 기존 등록을 해제하세요.');
    }
    for (const [name,p] of pending) {
      if(p.until<=now()||p.left<=0)pending.delete(name);
      else if((p.id===id)!==(name===slot))throw new Error('진행 중인 기기 등록을 먼저 해제하세요.');
    }
    const code = randomInt(1e8).toString().padStart(8,'0');
    pending.set(slot,{code,id,until:now()+300000,left:5});
    return code;
  }
  const flags = id => '; Path=/; HttpOnly; SameSite=Strict'+(id===localMachine?'':'; Secure');
  const name = id => id===localMachine?'captain-local-work':'__Host-captain-away';
  function pair(code,id) {
    for (const [slot,p] of pending) {
      if (p.id!==id || p.until<=now() || p.left<=0) continue;
      p.left--;
      if (typeof code!=='string' || code!==p.code) return null;
      pending.delete(slot);
      const token=randomBytes(32).toString('hex');
      const next={slot,id,key:digest(token),until:now()+lifetime*1000};
      save([...sessions.values()].filter(s=>s.slot!==slot && s.until>now()).concat(next));
      sessions.set(slot,next);
      seen.delete(slot);
      return name(id)+'='+token+'; Max-Age='+lifetime+flags(id);
    }
    return null;
  }
  function client(id,cookie='') {
    const values=cookie.split(/;\s*/).filter(v=>v.startsWith(name(id)+'='));
    if (values.length!==1) return null;
    const token=values[0].slice(name(id).length+1);
    if (!validHash(token)) return null;
    const key=digest(token);
    for (const s of sessions.values()) if (s.id===id && s.key===key && s.until>now()) return s.slot;
    return null;
  }
  function presence(slot) {
    const time=now();
    if(!(sessions.get(slot)?.until>time))throw new Error('기기 등록을 확인하세요.');
    seen.set(slot,time);
    return Object.entries(devices).map(([key,label])=>{
      const registered=sessions.get(key)?.until>time;
      const recent=registered&&seen.has(key)&&time-seen.get(key)<45000;
      return {label,registered,recent};
    });
  }
  return {issue,pair,client,revoke,presence,clear:id=>name(id)+'=; Max-Age=0'+flags(id),
    active:()=>[...sessions.values()].filter(s=>s.until>now()).map(s=>s.slot)};
}
