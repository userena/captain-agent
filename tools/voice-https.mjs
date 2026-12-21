import { spawnSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { isNeighbor, wifiIdentity, wifiNetwork } from '../server/network.mjs';

const local = fileURLToPath(new URL('../.local', import.meta.url));
const files = ['Captain-Agent-Voice.cer', 'tls.crt', 'tls.key'];
const legacyCA = 'Pangpang-Voice.cer';
const certificateName = directory => !existsSync(join(directory,files[0])) && existsSync(join(directory,legacyCA))
  ? legacyCA : files[0];

function opensslPath() {
  if (process.platform !== 'win32') return 'openssl';
  const base = process.env.ProgramFiles || 'C:\\Program Files';
  const path = [join(base, 'Git/usr/bin/openssl.exe'), join(base, 'OpenSSL-Win64/bin/openssl.exe')]
    .find(candidate => existsSync(candidate));
  if (!path) throw new Error('Git for Windows의 OpenSSL 3을 찾지 못했어요.');
  return path;
}

export const homeNamePattern = /^captain-[a-f0-9]{12}\.local$/;
function verify(bundle, address, name) {
  const root = new X509Certificate(bundle.root);
  const cert = new X509Certificate(bundle.cert);
  if (!root.ca || !/^CN=(?:Captain Agent|Pangpang) Voice Root [a-f0-9]{10}$/.test(root.subject) || !root.verify(root.publicKey) ||
      cert.ca || !cert.verify(root.publicKey) || cert.subjectAltName !== 'IP Address:' + address + (name?', DNS:'+name:'') ||
      !cert.checkPrivateKey(createPrivateKey(bundle.key)) || Date.parse(cert.validTo) <= Date.now()) {
    throw new Error('인증서의 주소 또는 유효 기간을 확인해 주세요. 기존 파일을 바꾸지 않았어요.');
  }
  return root;
}

// Only encrypted private keys are staged. The temporary password is supplied on
// stdin, never in process arguments. No issuer key is retained after signing.
export function issueBundle(address, name = '') {
  if (typeof name !== 'string' || (name && !homeNamePattern.test(name))) throw new Error('음성 연결 이름을 확인해 주세요.');
  if (!['255.0.0.0','255.240.0.0','255.255.0.0'].some(netmask => isNeighbor(address,{address,netmask}))) {
    throw new Error('집 Wi-Fi의 IPv4 주소를 확인해 주세요.');
  }
  const openssl = opensslPath();
  const pass = Buffer.from(randomBytes(32).toString('hex'));
  const cwd = mkdtempSync(join(tmpdir(), 'captain-voice-'));
  const key = () => generateKeyPairSync('ec', {
    namedCurve: 'prime256v1', privateKeyEncoding: {
      type: 'pkcs8', format: 'der', cipher: 'aes-256-cbc', passphrase: pass,
    },
  }).privateKey;
  function sign(args) {
    const result = spawnSync(openssl, ['req','-new','-x509','-batch','-sha256','-passin','stdin', ...args], {
      cwd, input: pass, windowsHide: true, timeout: 15000, maxBuffer: 65536,
    });
    if (result.status !== 0) throw new Error('OpenSSL 인증서 발급에 실패했어요. 설치와 버전을 확인해 주세요.');
    return result.stdout;
  }
  try {
    const encrypted = key();
    writeFileSync(join(cwd, 'issuer.enc'), key(), { flag: 'wx', mode: 0o600 });
    writeFileSync(join(cwd, 'server.enc'), encrypted, { flag: 'wx', mode: 0o600 });
    const ca = sign(['-key','issuer.enc','-subj','/CN=Captain Agent Voice Root ' + randomBytes(5).toString('hex'),
      '-days','366','-addext','basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext','keyUsage=critical,keyCertSign',
      '-addext','nameConstraints=critical,permitted;IP:' + address + '/255.255.255.255'+(name?',permitted;DNS:'+name:'')]);
    writeFileSync(join(cwd,'root.pem'), ca, { flag: 'wx' });
    const cert = sign(['-key','server.enc','-CA','root.pem','-CAkey','issuer.enc',
      '-subj','/CN=Captain Agent Voice','-days','365','-addext','basicConstraints=critical,CA:FALSE',
      '-addext','keyUsage=critical,digitalSignature','-addext','extendedKeyUsage=serverAuth',
      '-addext','subjectAltName=IP:' + address+(name?',DNS:'+name:'')]);
    const leaf = createPrivateKey({key:encrypted, type:'pkcs8', format:'der', passphrase:pass});
    const result = { root:new X509Certificate(ca).raw, cert, key:leaf.export({type:'pkcs8',format:'pem'}) };
    verify(result, address, name);
    return result;
  } finally {
    pass.fill(0);
    for (const name of ['issuer.enc','server.enc','root.pem']) {
      try { unlinkSync(join(cwd, name)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    rmdirSync(cwd);
  }
}

export function loadOrIssue(directory, address, name = '') {
  if (!lstatSync(directory).isDirectory()) throw new Error('설정 폴더를 확인해 주세요.');
  const paths = [certificateName(directory), ...files.slice(1)].map(file => join(directory, file));
  if (paths.some(path => existsSync(path))) {
    if (!paths.every(path => existsSync(path) && lstatSync(path).isFile())) {
      throw new Error('다른 인증서가 있거나 파일이 빠졌어요. 기존 파일은 그대로 두었어요.');
    }
    const [root, cert, key] = paths.map(path => readFileSync(path));
    return verify({root,cert,key}, address, name);
  }
  const { root, cert, key } = issueBundle(address, name);
  const written = [];
  try {
    [root, cert, key].forEach((data, index) => {
      writeFileSync(paths[index], data, { flag:'wx', mode:0o600 });
      written.push(paths[index]);
    });
  } catch (error) {
    for (const path of written) unlinkSync(path);
    throw error;
  }
  return new X509Certificate(root);
}

export function shareCertificate({ root, network, allowed }) {
  const bytes = root.raw;
  const path = '/' + randomBytes(16).toString('hex') + '/' + files[0];
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    const valid = req.method === 'GET' && req.url === path &&
      req.headers.host === network.address + ':' + req.socket.localPort &&
      isNeighbor(req.socket.remoteAddress, network);
    if (!valid || !await allowed().catch(() => false)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, {'Content-Type':'application/x-x509-ca-cert',
      'Content-Disposition':'inline; filename="Captain-Agent-Voice.cer"', 'Content-Length':bytes.length});
    res.end(bytes);
  });
  return { server, path };
}

async function main() {
  const network = wifiNetwork();
  const allowed = async () => {
    const { identity } = JSON.parse(readFileSync(join(local, 'access.json'),'utf8').replace(/^\uFEFF/, ''));
    return !!network && !!identity && identity === await wifiIdentity(network);
  };
  if (!await allowed().catch(() => false)) throw new Error('먼저 Captain Agent PC 설정에서 현재 집 Wi-Fi를 등록해 주세요.');
  const rl = createInterface({input:process.stdin, output:process.stdout});
  let server;
  let timer;
  try {
    console.log('Captain Agent 음성용 HTTPS 설정');
    console.log('현재 PC 주소 전용 인증서를 만들고 공개 인증서만 집 Wi-Fi에서 10분간 공유합니다.');
    console.log('다음 서버 시작부터 Wi-Fi 주소가 HTTPS로 바뀝니다. 기기의 신뢰 설정은 직접 변경해야 해요.');
    if ((await rl.question('계속하려면 1을 입력하세요. 취소하려면 Enter를 누르세요. ')).trim() !== '1') return;
    if (!await allowed()) throw new Error('집 Wi-Fi 연결이 변경됐어요. 다시 실행해 주세요.');
    const root = loadOrIssue(local, network.address);
    console.log('\n인증서 이름  ' + root.subject.slice(3));
    console.log('SHA-256  ' + root.fingerprint256);
    console.log('iPad에서 이 지문과 정확히 일치할 때만 신뢰하세요. 공개 파일은 .local\\' + certificateName(local) + ' 입니다.');
    const appUrl = 'https://' + network.address + ':4377/';
    console.log('앱 재시작 후 주소  ' + appUrl);
    const share = shareCertificate({root,network,allowed});
    server = share.server;
    server.listen(0, network.address);
    await once(server, 'listening');
    const url = 'http://' + network.address + ':' + server.address().port + share.path;
    console.log('\n공개 인증서 받기  ' + url);
    console.log(await QRCode.toString(url, {type:'terminal', small:true}));
    console.log('iPad에서 프로파일 설치 후 설정 → 일반 → 정보 → 인증서 신뢰 설정을 확인하세요.');
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 600000);
    await rl.question('전송을 마치려면 Enter를 누르세요. ', {signal:controller.signal})
      .catch(e => { if (e.name !== 'AbortError') throw e; });
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    server = undefined;
    console.log('\n인증서 전송이 종료됐어요. Captain Agent를 다시 시작한 뒤 아래 QR을 스캔하세요.');
    console.log(appUrl);
    console.log(await QRCode.toString(appUrl, {type:'terminal', small:true}));
    await rl.question('창을 닫으려면 Enter를 누르세요. ');
  } finally {
    clearTimeout(timer);
    server?.close();
    server?.closeAllConnections();
    rl.close();
  }
}

if (process.argv[1] && !relative(process.argv[1], fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.error(/^[가-힣]|^(?:OpenSSL|Git) /.test(error.message) ? error.message :
      '설정을 완료하지 못했어요. tools/voice-https.md에서 인증서와 연결 방법을 확인해 주세요.');
    process.exitCode = 1;
  });
}
