import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { constants, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://api.appstoreconnect.apple.com';
const teamId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const appId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const keyError = '사용자 홈의 안전한 폴더에 저장한 App Store Connect 팀 키(.p8)를 확인해 주세요.';
const string = value => typeof value === 'string' ? value.trim() : '';
const within = (dir,path) => {
  const rel = relative(dir,path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};

function settings(input) {
  const issuer = string(input.issuer);
  const keyId = string(input.keyId);
  const keyPath = string(input.keyPath);
  if (!teamId.test(issuer) || !/^[A-Z0-9]{10}$/.test(keyId)) {
    throw new Error('팀 키의 Issuer ID와 10자리 Key ID를 확인해 주세요.');
  }
  if (!isAbsolute(keyPath) || extname(keyPath).toLowerCase() !== '.p8' ||
      /[\x00-\x1f]|-----BEGIN|^[\\/]{2}/i.test(keyPath) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/][^:]+$/i.test(keyPath))) throw new Error(keyError);
  return {issuer,keyId,keyPath:resolve(keyPath)};
}

async function readSigningKey({keyPath},home,workspace) {
  let file, bytes;
  try {
    if (!within(home,keyPath) || within(workspace,keyPath) || within(project,keyPath)) throw new Error();
    const parts = relative(home,keyPath).split(sep);
    if (parts.some(s => /^(?:Downloads|OneDrive(?: - .*)?|Dropbox|iCloudDrive|Google Drive|AppData|\.git|\.aws|\.ssh)$/i.test(s))) throw new Error();
    for (let dir = dirname(keyPath); relative(home,dir); dir = dirname(dir)) {
      if (!within(home,dir) || dirname(dir) === dir || !(await lstat(dir)).isDirectory()) throw new Error();
      try {
        await lstat(join(dir,'.git'));
        throw new Error();
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const before = await lstat(keyPath,{bigint:true});
    if (!before.isFile() || before.nlink !== 1n || before.size < 80n || before.size > 8192n ||
        relative(keyPath,await realpath(keyPath))) throw new Error();
    file = await open(keyPath,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const current = await file.stat({bigint:true});
    if (!current.isFile() || current.nlink !== 1n || current.size !== before.size ||
        current.dev !== before.dev || current.ino !== before.ino) throw new Error();
    bytes = Buffer.alloc(Number(current.size));
    const {bytesRead} = await file.read(bytes);
    if (bytesRead !== bytes.length || !bytes.subarray(0,27).equals(Buffer.from('-----BEGIN PRIVATE KEY-----'))) throw new Error();
    const key = createPrivateKey({key:bytes,format:'pem',type:'pkcs8'});
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error();
    return key;
  } catch { throw new Error(keyError); }
  finally {
    bytes?.fill(0);
    await file?.close();
  }
}

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function token({issuer,keyId}, key, resource) {
  const iat = Math.floor(Date.now()/1000);
  const header = encode({alg:'ES256',kid:keyId,typ:'JWT'});
  const payload = encode({iss:issuer,iat,exp:iat+120,aud:'appstoreconnect-v1',scope:['GET ' + resource]});
  const message = header + '.' + payload;
  return message + '.' + sign('sha256',Buffer.from(message),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
}

function appleError(status) {
  if (status === 401) return 'Apple 인증에 실패했어요. 팀 키와 PC 시계를 확인해 주세요.';
  if (status === 403) return '이 팀 키의 App Store Connect 조회 권한을 확인해 주세요.';
  if (status === 404) return '앱을 찾을 수 없어요. 목록을 다시 불러와 주세요.';
  if (status === 429) return 'Apple 조회 한도에 도달했어요. 잠시 후 다시 시도해 주세요.';
  return 'Apple에서 목록을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.';
}

async function list(fetchImpl,config,key,resource,signal) {
  const authorization = 'Bearer ' + token(config,key,resource);
  const rows = [];
  const seen = new Set();
  let cursor = '';
  for (let page=0;page<5;page++) {
    const url = origin + resource + '&limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    let response;
    try {
      response = await fetchImpl(url,{method:'GET',redirect:'error',signal,
        headers:{Authorization:authorization,Accept:'application/json'}});
    } catch { throw new Error(appleError()); }
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      throw new Error(appleError(response.status));
    }
    let body;
    try { body = await response.json(); } catch { throw new Error(appleError()); }
    if (!Array.isArray(body?.data) || body.data.length>200) throw new Error(appleError());
    rows.push(...body.data);
    if (!body.links?.next) return {rows,partial:false};
    // Only the cursor can vary. Don't forward a signed token to a returned URL.
    let next;
    try { next = new URL(body.links.next); } catch { break; }
    cursor = next.searchParams.get('cursor');
    if (next.origin !== origin || next.pathname !== resource.split('?')[0] || !cursor ||
        cursor.length > 2048 || seen.has(cursor)) break;
    seen.add(cursor);
  }
  return {rows,partial:true};
}

export function createApple({dataDir,fetchImpl=fetch,home=homedir()}) {
  const path = join(dataDir,'apple.json');
  const readKey = config => readSigningKey(config,resolve(home),dirname(resolve(dataDir)));
  let config, cancellation = new AbortController();
  try {
    const info = lstatSync(path);
    if (info.isFile() && info.nlink === 1 && info.size <= 8192) config = settings(JSON.parse(readFileSync(path,'utf8')));
  } catch { /* Missing or invalid configuration stays disconnected. */ }

  function reset(next) {
    cancellation.abort();
    cancellation = new AbortController();
    config = next;
  }

  return async function apple(request = {}) {
    const {op} = request;
    if (op === 'status') {
      return {ready:!!config,reply:config ? '팀 키가 설정돼 있어요. 앱 목록으로 연결을 확인하세요.' : 'PC에서 App Store Connect 팀 키를 설정해 주세요.'};
    }
    if (op === 'configure') {
      if (Object.keys(request).some(k=>!['op','issuer','keyId','keyPath'].includes(k))) {
        throw new Error('개인 키 내용은 보내지 마세요. PC에 저장한 파일 경로만 입력하세요.');
      }
      const next = settings(request);
      const signal = cancellation.signal;
      await readKey(next);
      if (signal.aborted) throw new Error('설정이 변경됐어요. 다시 시도해 주세요.');
      const tmp = path + '.' + randomBytes(10).toString('hex') + '.tmp';
      try {
        writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true});
        renameSync(tmp,path);
      } catch {
        try { unlinkSync(tmp); } catch { /* Already absent. */ }
        throw new Error('PC에 Apple 연결 설정을 저장할 수 없어요.');
      }
      reset(next);
      return {ready:true,reply:'팀 키의 파일 형식을 확인했어요. 앱 목록을 눌러 Apple 인증을 확인하세요.'};
    }
    if (op === 'clear') {
      try { unlinkSync(path); }
      catch (error) { if (error.code !== 'ENOENT') throw new Error('Apple 연결 설정을 지우지 못했어요.'); }
      reset();
      return {ready:false,reply:'PC 저장 설정을 지웠어요. 원본 키 파일과 Apple의 키 등록은 그대로예요.'};
    }
    if (!['apps','builds'].includes(op)) throw new Error('지원하지 않는 Apple 요청이에요.');
    if (!config) throw new Error('PC에서 먼저 App Store Connect 팀 키를 설정해 주세요.');
    if (op === 'builds' && !appId(request.appId)) throw new Error('앱 목록에서 앱을 선택해 주세요.');
    const current = config;
    const signal = AbortSignal.any([cancellation.signal, AbortSignal.timeout(20000)]);
    const key = await readKey(current);
    if (signal.aborted) throw new Error('연결 설정을 다시 확인해 주세요.');
    const resource = op === 'apps' ? '/v1/apps?fields[apps]=name,bundleId' :
      '/v1/apps/' + request.appId + '/builds?fields[builds]=version,processingState,uploadedDate,expired';
    const {rows,partial} = await list(fetchImpl,current,key,resource,signal);
    if (signal.aborted) throw new Error('연결 설정을 다시 확인해 주세요.');
    const suffix = partial ? ' 일부 항목만 표시합니다.' : '';
    if (op === 'apps') {
      const apps = rows.filter(row=>row?.type === 'apps' && appId(row.id)).map(({id,attributes})=>({
        id,name:string(attributes?.name),bundleId:string(attributes?.bundleId),
      }));
      return {ready:true,apps,reply:`앱 ${apps.length}개를 확인했어요.` + suffix};
    }
    const builds = rows.filter(row=>row?.type === 'builds' && typeof row.id === 'string')
      .map(({id,attributes:a})=>({id,version:string(a?.version),uploaded:string(a?.uploadedDate),
        state:a?.expired === true ? 'EXPIRED' : string(a?.processingState) || 'UNKNOWN'}))
      .sort((a,b)=>Date.parse(b.uploaded)-Date.parse(a.uploaded));
    return {ready:true,builds,reply:`빌드 ${builds.length}개의 처리 상태를 확인했어요.` + suffix};
  };
}
