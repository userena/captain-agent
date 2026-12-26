import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {isIP} from 'node:net';

const exec=promisify(execFile);
const sensitiveName=/(^|\/)(?:\.env[^/]*|\.local|\.ssh|\.aws|\.git|\.npmrc|\.pypirc|\.netrc|\.gnupg|\.kube|\.docker|id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*(?:credentials?|secrets?|passwords?|private[-_]?key|access[-_]?token)[^/]*|[^/]*\.(?:pem|pfx|p12|key|jks|kdbx|tfstate|keystore))($|\/)/i;
const localData=/(^|\/)(?:\.git-credentials|\.authinfo|\.pgpass|\.dockercfg|(?:preferences|away-devices|oauth_creds|access|push|monitor-targets|aws-targets)\.json|[^/]*\.(?:p8|sqlite3?|db|dump|mobileprovision|har|session|dmp|env)(?:[-.](?:wal|shm|journal|bak))?)$/i;
export const privateFile=name=>sensitiveName.test(name)||localData.test(name);

const patterns=[
  ['개인 키',/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/gi],
  ['서비스 키',/(?:AKIA|ASIA)[A-Z0-9]{16}|(?:gh[pousr]_|github_pat_|sk-|AIza|xox[baprs]-|tskey-|glpat-|sk_live_|rk_live_|ya29\.)[a-zA-Z0-9_-]{16,}/g],
  ['인증 정보',/\bbearer\s+[a-z0-9._~+/=-]{10,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gi],
  ['접속 주소',/\b[a-z][\w+.-]*:\/\/[^\s/:@]+:[^\s/@]+@|hooks\.slack\.com\/services\/[\w/-]+|discord(?:app)?\.com\/api\/webhooks\/[\w/-]+/gi],
  ['비밀 값',/(?:aws_secret_access_key|api[_-]?key|(?:access|refresh|auth|bot|id)[_-]?token|password|passwd|client[_-]?secret|private[_-]?key|비밀번호|인증\s*코드|토큰|API\s*키)["']?\s*[:=]\s*(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[a-z0-9_+/-]{10,}={0,2}(?![\w.(]))/gi],
  ['개인 경로',/(?:[a-z]:[\\/]+users|\/users|\/home)[\\/]+[\p{L}\p{N}_.-]+/giu],
  ['대화 주소',/chatgpt\.com\/dots\/[a-f0-9-]{30,}|\/(?:codex-remote-attachments|sessions)\/[0-9a-f-]{30,}/gi],
  ['이메일',/[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}\b/gi,v=>!/@(?:users\.noreply\.github\.com|noreply\.github\.com)$|\.(?:test|invalid|local)$/i.test(v)],
  ['접속 키',/(?:\btoken|[_-]token|\bsecret|[_-]secret|secret[_-]?key|authorization|x-api-key)["']?\s*[:=]\s*["'][a-z0-9_+./=-]{14,}['"]|[?&](?:token|key|access_token|sig|signature|x-amz-signature)=[a-z0-9_%+./=-]{12,}/gi],
  ['기기 등록',/\b(?:device[_-]?(?:key|secret|token)|pairing[_-]?(?:code|key)|wifi[_-]?password|ssid|mac[_-]?address)["']?\s*[:=]\s*["'][^'"\r\n]{3,}["']/gi],
  ['연락처',/\b01[016789][ -]\d{3,4}[ -]\d{4}\b/g],
  ['기기 이름',/\b(?:LAPTOP|DESKTOP)-[A-Z0-9]{5,}\b/g],
  ['기기 정보',/\b[\w-]+(?:\.[\w-]+)*\.ts\.net\b|\b(?:device[_-]?id|host[_-]?name|ssid|computer[_-]?name|serial[_-]?number|pcName|machine[_-]?id)["']?\s*[:=]\s*["'][^'"\r\n]{3,}['"]/gi],
  ['물리 주소',/\b(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}\b/gi],
  ['네트워크 주소',/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:f[cd][a-f\d]{2}|fe80|[23][a-f\d]{3}):[a-f\d:]+/gi,
    v=>isIP(v)&&!/^127\.|^0\.0\.0\.0$|^255\.|^224\.|^192\.0\.2\.|^198\.51\.100\.|^203\.0\.113\.|^2001:db8:/i.test(v)]
];

// Only a previously reviewed set of matching source lines in that same file
// can pass. Adding a match or changing a fixture requires fresh review.
const reviewed=new Map([
  // Font attribution, example UI fields, format sentinels and defaults.
  ['notices/racing-sans-one.txt',['72c070c8b2ae43f1adf217871910cbf4']],
  ['public/app.js',['5808c48d434345454fb029eaf386fb49']],
  ['public/developer.js',['5566a56a92ec00a7bd3a7c95724622a6']],
  ['server/apple.mjs',['a57841ccb12092d8ba7a40a8b87dae8a']],
  ['server/assistant.mjs',['8f1ec334635801c03721dab2323bf7ca']],
  ['server/providers.mjs',['7a911f7faee2ca78de8f7558b417c036']],
  ['server/push.mjs',['8184bef29a09c38229c7670536c60ea3']],
  // Synthetic fixtures in the test suite.
  ['test/access.test.mjs',['f9c4a56457f263d89a6ee206c07edd6b']],
  ['test/assistant.test.mjs',['c1bc195f7d6465b227428508580c1f25']],
  ['test/away-activity.test.mjs',['f06e6d4cecc55fb6620e5fb822ce8537']],
  ['test/away.test.mjs',['c9dcc74371192158595f459b9bbe6558']],
  ['test/browser.mjs',['a99ad9e3b30d7de0e47923f1ec93a9cf']],
  ['test/ci-ops.test.mjs',['94b5d8d56dc1735d5b8b2b49fa46e5c5']],
  ['test/companion.test.mjs',['9a6b7f509a95cda964c435f90478f18d']],
  ['test/concierge.test.mjs',['428c234a086b3c2348631a5255edeb0c']],
  ['test/control-status.test.mjs',['e52d69fd823bedd4be3f153fba10ed2d']],
  ['test/conversation.test.mjs',['758bf15f8d10996f876778b88a0dd8f8']],
  ['test/database.test.mjs',['ae6048af50784d213f2198b4ff28433e']],
  ['test/desktop-relay.test.mjs',['5709d0f8768a9d223b925e2130eb2306']],
  ['test/desktop-review.test.mjs',['09f3e025fa1e3f92e7ca03a20e1e3b3d']],
  ['test/dev-tools.test.mjs',['adb36558039ff94a4aa67aef1f6ec018']],
  ['test/device-senses.test.mjs',['76ca30306ca11a502c2766fbd01af230']],
  ['test/devices.test.mjs',['105a459865240bf9756b92ee27f78388']],
  ['test/discussion.test.mjs',['5f7b21c305a3359e73cd2019c4c0399c']],
  ['test/docker-ops.test.mjs',['d8250c98fbd934af8481edc59187d61c']],
  ['test/home-computer.test.mjs',['6c1e79906bcd760830787f4f00a9706b']],
  ['test/home-computers.test.mjs',['1d1dae6d761c4a40eb55f030a8161149']],
  ['test/home-conversation.test.mjs',['99bc9cde61a2951a2680f16c49552f92','f879fdcde3c229be7ef2c64cf9447790','2b84d3e07f409866d93f75008541f5de']],
  ['test/home-name.test.mjs',['83b14595c23a69e0e6583a8d9922ebfd']],
  ['test/http.test.mjs',['e1e81a45f2ed92284dbcfa8bfeabb016','89cc90b8ab9021dcd4d01938e87fae4e']],
  ['test/mobile-voice.test.mjs',['bc6863cd025a79882e20229f69775f9a','b009059413db1904bc57392bc4ba388a']],
  ['test/network.test.mjs',['f7140a290e8c55220b8ea87ec6ba9342']],
  ['test/operations.test.mjs',['64f9f9aa617c3561490c0dcefa19079f']],
  ['test/ops-status.test.mjs',['85cc1a3d4d592a1da3b1ac74ae7db383']],
  ['test/pang-team.test.mjs',['c373e74183a7616e49487f66bad99bba']],
  ['test/pipeline-cli.test.mjs',['d54beb05b46dd9a0e1c98823c3039355']],
  ['test/pipeline.test.mjs',['0de996627cad804db5b0e6677512e5dc']],
  ['test/providers.test.mjs',['3ab7f1b7527ff4ac06f8b5838a5eba5a']],
  ['test/push.test.mjs',['e56650cb21c0fcf8fdda8c1fdebe18cd']],
  ['test/relay-health.test.mjs',['f4a9030ab333c2777de21c63190ef6dc']],
  ['test/remote-dev.test.mjs',['a685e1b967ae79ef5f1f83c6e18bccdb']],
  ['test/retell.test.mjs',['db8fe99df8419515794a752fca8f513c']],
  ['test/runtime.test.mjs',['142f5204b5c35180ecaa69e97dc3f839','f9c6b53bc424da8a4a38f2629baf296f']],
  ['test/studio-browser.mjs',['32e1ee0f46da3ecf08ed5164bff9b7a9']],
  ['test/team-inbox.test.mjs',['86b7e8ea051a2d1c0975451dc99bf47b']],
  ['test/wake.test.mjs',['5b3b89ede8696b9f8da7a69bbeeafac2']],
  ['test/wifi-recovery.test.mjs',['032034e7e9ac31a03249ea2841039778']],
  ['test/work.test.mjs',['6fef4796c40a8a5c47be3205520f270b']],
  ['test/youtube.test.mjs',['d05b0c623a11ba8d065612db5d4316c8']],
  // Example paths and hardware addresses in help text and simulated devices.
  ['tools/apple.md',['f63b65e74f8000d69d3d7f502a337fef']],
  ['tools/ipad-team-smoke.mjs',['b92bd1839441f73aee71e41c029218ac']],
  ['tools/wake.mjs',['6a81d8f0420a451feff09ad81a7c3266']],
]);
function inspect(text,file,report){
  const lines=text.normalize('NFKC').split(/\r?\n/);
  const hits=[],digest=createHash('sha256');
  for(const [i,line] of lines.entries()){
    for(const [kind,pattern,accept] of patterns){
      pattern.lastIndex=0;
      if(!pattern.test(line))continue;
      pattern.lastIndex=0;
      if(accept&&![...line.matchAll(pattern)].some(m=>accept(m[0])))continue;
      digest.update(kind+'\0'+line+'\n');
      hits.push({kind,line:i+1});
    }
  }
  if(!hits.length)return;
  const fingerprint=digest.digest('hex').slice(0,32);
  if(!reviewed.get(file)?.includes(fingerprint))for(const hit of hits)report(hit.kind,hit.line);
}
export function privacyKinds(text,file=''){
  const kinds=new Set();
  inspect(text,file,kind=>kinds.add(kind));
  return [...kinds];
}

const ensure=ok=>{if(!ok)throw Error('검사할 Git 자료를 확인하지 못했어요.')};
const hash=/^(?:[a-f\d]{40}|[a-f\d]{64})$/;
async function readGit(root,args,input){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
  try{
    const child=exec('git',['-c','core.fsmonitor=false',...args],{cwd:root,encoding:'buffer',windowsHide:true,
      timeout:30000,maxBuffer:64*1024*1024,env:{...env,GIT_ALLOW_PROTOCOL:'',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}});
    child.child.stdin.on('error',()=>{});
    child.child.stdin.end(input);
    return (await child).stdout;
  }catch{throw Error('Git 자료를 읽지 못해 민감 정보 검사를 중지했어요.')}
}

export async function scanGit(root,rev,{history=false,message='',base}={}){
  ensure(rev==='HEAD'||hash.test(rev));
  const git=async(...args)=>(await readGit(root,args)).toString('utf8');
  const id=(await git('rev-parse','--verify',rev)).trim();
  ensure(hash.test(id));
  const type=(await git('cat-file','-t',id)).trim();
  ensure(type==='commit'||type==='tree'&&!history);
  const findings=[],objects=new Map(),files=new Map();
  function check(text,file){
    inspect(text,file,(kind,line)=>findings.push({kind,file,line}));
  }
  function track(mode,oid,file){
    ensure(hash.test(oid)&&file&&!file.includes('\ufffd'));
    if(!files.has(file)){
      const hidden=privateFile(file)||privacyKinds(file).length>0;
      if(hidden)findings.push({kind:'개인 파일명',file:'',line:0});
      files.set(file,hidden?'':file);
    }
    if(!/^100(?:644|755)$/.test(mode)){findings.push({kind:'일반 파일 아님',file:files.get(file),line:0});return}
    if(!objects.has(oid))objects.set(oid,new Set());
    objects.get(oid).add(files.get(file));
  }
  check(message,'');
  let commits=0;
  const range=[id];
  if(history){
    ensure((await git('rev-parse','--is-shallow-repository')).trim()==='false');
    if(base){ensure(hash.test(base));range.push('^'+base)}
    const raw=(await git('log','--format=','--no-renames','--no-abbrev','--root','-m','--raw','-z','--diff-filter=AMT',...range)).split('\0');
    ensure(raw.pop()===''&&raw.length%2===0);
    for(let i=0;i<raw.length;i+=2){
      const entry=/^:\d{6} (\d{6}) [a-f\d]+ ([a-f\d]+) [AMT]$/.exec(raw[i]);
      ensure(entry);
      track(entry[1],entry[2],raw[i+1]);
    }
  }else{
    const items=(await git('ls-tree','-rz',id)).split('\0');
    ensure(items.pop()==='');
    for(const item of items){
      const entry=/^(\d{6}) \w+ ([a-f\d]+)\t(.+)$/s.exec(item);
      ensure(entry);
      track(entry[1],entry[2],entry[3]);
    }
  }
  if(type==='commit'){
    const log=await git('log','--no-show-signature','--format=%H%x00%an <%ae>%n%cn <%ce>%n%B%x00',...(history?[]:['-1']),...range);
    const items=log.trim().split('\0');
    ensure(items.pop()===''&&items.length%2===0);
    for(let i=0;i<items.length;i+=2){
      ensure(hash.test(items[i].trim()));
      commits++;
      check(items[i+1],'');
    }
    ensure(commits>0);
  }
  const ids=[...objects.keys()];
  for(let i=0;i<ids.length;i+=64){
    const batch=ids.slice(i,i+64);
    const bytes=await readGit(root,['cat-file','--batch'],batch.join('\n')+'\n');
    let offset=0;
    for(const oid of batch){
      const end=bytes.indexOf(10,offset);
      ensure(end>offset);
      const [key,format,size]=bytes.toString('ascii',offset,end).split(' ');
      ensure(key===oid&&format==='blob'&&/^\d+$/.test(size));
      offset=end+1+Number(size);
      ensure(bytes[offset]===10);
      const data=bytes.subarray(end+1,offset++);
      const text=data.toString(data[0]===255&&data[1]===254?'utf16le':'utf8');
      for(const file of objects.get(oid))check(text,file);
    }
    ensure(offset===bytes.length);
  }
  return {files:files.size,commits,blobs:objects.size,findings};
}

export async function requirePrivateScan(root,rev,options){
  const result=await scanGit(root,rev,options);
  if(result.findings.length){
    const kinds=[...new Set(result.findings.map(x=>x.kind))];
    throw Error('민감 정보 의심 항목이 있어 중지했어요. '+kinds.join(', ')+' 항목을 확인하세요.');
  }
  return result;
}
