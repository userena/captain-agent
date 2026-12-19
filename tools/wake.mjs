// Copy this single file onto an always-on machine on the same home network.
// node wake.mjs --mac 02:13:24:35:46:57 --broadcast 172.30.1.255 --bind 172.30.1.30
import { randomBytes, randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const secret = () => randomBytes(24).toString('hex');
function ipNumber(ip) {
  if (!isIPv4(ip)) throw new Error('IPv4 주소를 확인해 주세요.');
  return ip.split('.').reduce((n, octet) => 256 * n + Number(octet), 0);
}

function subnet(config, net) {
  const address = ipNumber(config.bind);
  const candidates = Object.entries(net).flatMap(([name, list]) => (list || [])
    .filter(i => !i.internal && i.family === 'IPv4' && i.address === config.bind)
    .map(i => ({ ...i, name })));
  if (candidates.length !== 1) throw new Error('릴레이를 실행하는 기기의 집 네트워크 IPv4 주소를 지정해 주세요.');
  const { netmask, name, mac } = candidates[0];
  const mask = ipNumber(netmask);
  const hosts = ~mask >>> 0;
  const bits = address >>> 24 === 10 ? 8 : address >>> 20 === 0xac1 ? 12 : address >>> 16 === 0xc0a8 ? 16 : 0;
  if (!bits || Math.clz32(hosts) < bits || hosts < 3 || (hosts & (hosts + 1)) ||
      (config.mask && config.mask !== netmask) || ((address | hosts) >>> 0) !== ipNumber(config.broadcast)) {
    throw new Error('내부 네트워크의 실제 서브넷과 브로드캐스트 주소를 확인해 주세요.');
  }
  function allows(ip) {
    const peer = ipNumber(ip);
    return (peer & mask) === (address & mask) && (peer & hosts) !== 0 && (peer & hosts) !== hosts;
  }
  if (!allows(config.bind)) throw new Error('유효한 내부 IP 주소를 지정해 주세요.');
  return { id: [name, mac, netmask].join('|'), allows };
}

function sendPacket(socket, packet, bind, broadcast) {
  return new Promise((resolve, reject) => {
    const udp = socket('udp4');
    const timer = setTimeout(() => finish(new Error('timeout')), 4000);
    function finish(error) {
      clearTimeout(timer);
      try { udp.close(); } catch { /* The bind may have failed. */ }
      if (error) reject(error);
      else resolve();
    }
    udp.once('error', finish);
    try {
      udp.bind(0, bind, () => {
        try {
          udp.setBroadcast(true);
          udp.send(packet, 9, broadcast, finish);
        } catch (err) { finish(err); }
      });
    } catch (err) { finish(err); }
  });
}

export function createWake(config, { interfaces = networkInterfaces, socket = createSocket, now = Date.now } = {}) {
  const { bind, broadcast, mac } = config;
  const port = Number(config.port ?? 4378);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('포트 번호를 확인해 주세요.');
  if (!/^([\da-f]{2}[:-]){5}[\da-f]{2}$/i.test(mac)) throw new Error('켜려는 PC의 MAC 주소를 확인해 주세요.');
  const bytes = Buffer.from(mac.replace(/[:-]/g, ''), 'hex');
  if (bytes[0] & 1 || !bytes.some(Boolean)) throw new Error('PC 한 대의 MAC 주소만 사용할 수 있어요.');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(bytes)]);
  const home = subnet(config, interfaces());
  const host = bind + ':' + port;
  const origin = 'http://' + host;
  const code = randomInt(100_000_000).toString().padStart(8, '0');
  const clients = new Map();
  let nextWake = 0;

  async function handle(req, res) {
    const ip = req.socket.remoteAddress;
    const headers = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const respond = (status, reply, extra = {}) => {
      res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ reply, ...extra }));
    };
    try {
      if (req.socket.localAddress !== bind || req.socket.localPort !== port || req.headers.host !== host ||
          !home.allows(ip) || subnet(config, interfaces()).id !== home.id) throw new Error();
    } catch { return respond(403, '등록한 집 네트워크에서만 사용할 수 있어요.'); }

    const time = now();
    const peer = clients.get(ip) ?? {};
    const paired = !!peer.key && peer.until > time && (req.headers.cookie || '').split(/;\s*/).includes('pangwake=' + peer.key);
    if (req.method === 'GET' && req.url === '/') {
      if (!clients.has(ip) && clients.size >= 128) clients.delete(clients.keys().next().value);
      clients.set(ip, peer);
      const nonce = secret();
      peer.ticket = secret();
      peer.expiry = time + 300_000;
      res.writeHead(200, {
        ...headers, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      });
      return res.end(page(nonce, peer.ticket, paired));
    }
    if (req.url !== '/wake' || req.method !== 'POST') return respond(404, '없는 기능이에요.');
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return respond(403, '앱에서 다시 요청해 주세요.');
    if (!peer.ticket) return respond(409, '화면을 새로고침한 뒤 다시 눌러 주세요.');
    const fresh = req.headers['x-pang-wake'] === peer.ticket && peer.expiry > time;
    // Consume the one-use ticket before awaiting the body, even on failure.
    const ticket = peer.ticket = secret();
    peer.expiry = time + 300_000;
    if (!fresh) return respond(409, '연결을 새로 확인했어요. PC 깨우기를 다시 눌러 주세요.', { ticket });
    let data;
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > 256) throw new Error();
        chunks.push(chunk);
      }
      data = JSON.parse(Buffer.concat(chunks).toString());
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => k !== 'code')) throw new Error();
    } catch { return respond(400, '입력값을 확인해 주세요.', { ticket }); }
    if (!paired) {
      if (!peer.retry || peer.retry <= now()) { peer.retry = now() + 300_000; peer.misses = 0; }
      if (peer.misses >= 6) return respond(429, '5분 뒤에 다시 시도해 주세요.', { ticket });
      if (data.code !== code) {
        peer.misses++;
        return respond(401, '릴레이 화면에 있는 연결 코드를 확인해 주세요.', { ticket });
      }
    }
    if (nextWake > now()) return respond(429, '너무 빠르게 요청했어요. 10초 뒤에 다시 시도해 주세요.', { ticket });
    try {
      if (subnet(config, interfaces()).id !== home.id) throw new Error();
      nextWake = now() + 10000;
      await sendPacket(socket, packet, bind, broadcast);
    } catch { return respond(503, '신호를 보내지 못했어요. 집 네트워크 연결을 확인해 주세요.', { ticket }); }
    if (!paired) {
      peer.key = secret();
      peer.until = now() + 30 * 86400_000;
      peer.misses = 0;
      headers['Set-Cookie'] = 'pangwake=' + peer.key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000';
    }
    return respond(200, '깨우기 신호를 보냈어요. PC가 켜졌는지는 아직 확인할 수 없어요.', { ticket });
  }
  return { handle, code, url: origin + '/', port };
}

function page(nonce, ticket, paired) {
  return `<!doctype html>
<html lang="ko"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#fff1f7"><meta name="apple-mobile-web-app-capable" content="yes">
<title>Captain Agent · PC 깨우기</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;display:grid;place-items:center;min-height:100vh;min-height:100svh;padding:20px;
font:16px/1.55 -apple-system,BlinkMacSystemFont,"Malgun Gothic",sans-serif;color:#46213f;text-align:center;word-break:keep-all;
background:radial-gradient(#fff9 1.6px,transparent 1.8px) 0 0/14px 14px,linear-gradient(140deg,#fff3fa,#ffaed5 51%,#e5ceff)}
main{width:min(100%,402px);padding:24px clamp(15px,6vw,32px);border:3px solid white;border-radius:36px;
background:linear-gradient(160deg,#fff,#fff1fa);box-shadow:0 0 0 1px #cb6fa5,0 6px #e894bc,0 17px 36px #91236833}
b{font:bold italic 25px/1.2 "Arial Black",sans-serif;color:#cd0e72;letter-spacing:-1px;text-shadow:2px 2px #ffc4e3}
svg{display:block;margin:12px auto 0;width:175px;max-height:21vh;filter:drop-shadow(0 4px 0 #e596c544)}
h1{font-size:26px;letter-spacing:-1.3px;margin:10px 0 6px}p{font-size:15px;color:#704966;margin:0 0 17px}
label{display:block;font-size:14px;font-weight:bold}label[hidden]{display:none}
input,button{display:block;width:100%;font:inherit;border-radius:17px;padding:15px;text-align:center;min-height:58px}
input{border:1px solid #e8b4d1;font-size:20px;letter-spacing:6px;margin:7px 0 12px;color:#652052}
button{background:linear-gradient(#ff85c6 0%,#f54ba6 46%,#dc137e 47%,#eb3896 100%);border:2px solid white;color:white;cursor:pointer;
box-shadow:0 0 0 1px #cd0e72,0 4px #b40962;font-weight:800;font-size:19px;text-shadow:0 1px 3px #941450}
button:active{translate:0 2px}button:disabled{opacity:.6}button:focus-visible,input:focus-visible{outline:3px solid #6035ce;outline-offset:4px}
#reply{display:block;font-size:14px;min-height:3em;margin-top:20px;color:#802c5d}
</style></head><body><main>
<b>Captain Agent ✧</b>
<svg aria-hidden="true" viewBox="0 0 190 128" fill="none">
<path d="M83 92h24l4 19h16q6 0 6 8H57q0-8 6-8h16z" fill="#e1cbff" stroke="#96538d" stroke-width="3"/>
<rect x="30" y="10" width="130" height="88" rx="15" fill="#ffdced" stroke="#96538d" stroke-width="3"/>
<rect x="38" y="18" width="114" height="64" rx="9" fill="#673466"/>
<path fill="#ff83bd" d="M70 39h7v-7h12v7h12v-7h12v7h7v12h-7v7h-7v7H84v-7h-7v-7h-7z"/>
<path d="M77 42h7v6h-7z" fill="white"/><circle cx="142" cy="90" r="3" fill="#951353"/>
<path fill="#ffba23" d="M18 48l5 15 12 5-12 5-5 15-5-15-12-5 12-5zM170 4l4 12 12 4-12 4-4 12-4-12-12-4 12-4z"/>
</svg>
<h1>우리 집 PC 깨우기</h1>
<p>같은 집 네트워크에 있는 내 컴퓨터에<br>전원 켜기 신호를 보내요.</p>
<form data-ticket="${ticket}">
<label ${paired ? 'hidden' : ''}>릴레이에 표시된 연결 코드 8자리
<input type="password" inputmode="numeric" autocomplete="off" maxlength="8" pattern="[0-9]{8}" ${paired ? 'disabled' : 'required'}></label>
<button>PC 깨우기</button></form>
<output id="reply" aria-live="polite">PC가 원격 켜기를 지원하고<br>유선 네트워크에 연결돼 있어야 해요.</output></main>
<script nonce="${nonce}">
const form=document.querySelector('form'),button=form.querySelector('button'),field=form.querySelector('input'),reply=document.querySelector('#reply');
form.onsubmit=async event=>{
  event.preventDefault();
  button.disabled=true;
  reply.textContent='신호를 보내고 있어요…';
  try{
    const res=await fetch('/wake',{method:'POST',headers:{'Content-Type':'application/json','X-Pang-Wake':form.dataset.ticket},
      body:JSON.stringify(field.disabled?{}:{code:field.value})});
    const response=await res.json();
    if(response.ticket)form.dataset.ticket=response.ticket;
    if(res.ok){field.value='';field.disabled=true;field.parentNode.hidden=true}
    if(res.status===401){field.disabled=false;field.required=true;field.parentNode.hidden=false;field.focus()}
    reply.textContent=response.reply;
  }catch{reply.textContent='릴레이에 연결할 수 없어요. 집 네트워크를 확인해 주세요.'}
  finally{button.disabled=false}
};
</script></body></html>`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = Object.fromEntries(['mac', 'broadcast', 'bind', 'port', 'mask'].map(k => [k, { type: 'string' }]));
    const { values } = parseArgs({ options });
    const relay = createWake(values);
    const server = createServer({ requestTimeout: 8000, headersTimeout: 5000 }, relay.handle);
    server.on('error', () => { console.error('주소나 포트를 사용할 수 없어요.'); process.exitCode = 1; });
    server.listen(relay.port, values.bind, () => {
      console.log('Captain Agent PC 깨우기  ' + relay.url + '\n연결 코드  ' + relay.code);
      console.log('신뢰하는 집 네트워크에서만 사용하세요. 공유기 포트 포워딩은 열지 마세요.');
    });
  } catch (err) {
    console.error(err.message);
    console.error('node wake.mjs --mac 02:13:24:35:46:57 --broadcast 172.30.1.255 --bind 172.30.1.30');
    process.exitCode = 1;
  }
}
