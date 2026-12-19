import {randomBytes, X509Certificate, createPrivateKey} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import QRCode from 'qrcode';
import {loadOrIssue} from '../tools/voice-https.mjs';

const port=4378;
const rootName='Captain-Agent-Voice.cer';
const homeError='PC에서 등록한 집 Wi-Fi에 연결한 뒤 다시 시도해 주세요.';
const bundleError='모바일 음성 인증서의 주소, 유효 기간과 파일을 확인해 주세요. 기존 연결은 유지돼요.';
const qr=value=>QRCode.toDataURL(value,{width:288,margin:4,errorCorrectionLevel:'M'});

// The primary listener owns Wi-Fi authentication, cookies and request handling.
// The auxiliary listener only changes the transport and can fail independently.
export function createMobileVoice({directory,getBinding,verify,bind,now=Date.now}){
  const folder=join(directory,'mobile-voice');
  const identityFile=join(folder,'wifi.sha256');
  let live,download,busy=false,epoch=0;
  function shutdown(server){
    try{server?.close()}catch{/* The port may already have been released. */}
    try{server?.closeAllConnections?.()}catch{/* No active client sockets. */}
  }
  function close(){
    epoch++;
    const previous=live;
    live=download=null;
    shutdown(previous?.server);
  }
  function url(){
    const current=getBinding();
    if(!current)return '';
    if(current.url.startsWith('https://'))return current.url;
    return live?.binding===current && live.validUntil>now() ? live.url : '';
  }
  function certificate(path){
    if(!download||path!==download.path||now()>=download.expires||download.live!==live||
       !live||live.binding!==getBinding()||!url())return null;
    return Buffer.from(live.root.raw);
  }
  function read(name){
    const path=join(folder,name);
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>65536)throw new Error(bundleError);
    return readFileSync(path);
  }
  function credentials(binding,manual){
    if(manual){
      try{mkdirSync(folder,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
    }
    if(!lstatSync(folder).isDirectory())throw new Error(bundleError);
    let recorded;
    try{recorded=read('wifi.sha256').toString('ascii')}
    catch(error){if(error.code!=='ENOENT'||!manual)throw error}
    if(recorded!==undefined&&recorded!==binding.identity)throw new Error(homeError);
    // Restart is read-only. A partial or empty folder must never issue a CA.
    if(!manual)for(const file of [rootName,'tls.key','tls.crt'])read(file);
    const root=loadOrIssue(folder,binding.network.address);
    const key=read('tls.key'),cert=read('tls.crt');
    const leaf=new X509Certificate(cert),privateKey=createPrivateKey(key);
    const validUntil=Math.min(Date.parse(root.validTo),Date.parse(leaf.validTo));
    if(!root.raw.equals(read(rootName))||!leaf.verify(root.publicKey)||!leaf.checkPrivateKey(privateKey)||root.checkPrivateKey(privateKey)||
       leaf.subjectAltName!=='IP Address:'+binding.network.address||validUntil<=now()||
       Math.max(Date.parse(root.validFrom),Date.parse(leaf.validFrom))>now())throw new Error(bundleError);
    return {root,tls:{key,cert},validUntil,recorded};
  }
  async function activate(binding,manual){
    if(live?.binding===binding&&live.validUntil>now())return live;
    if(live)close();
    const start=epoch;
    let bundle;
    try{bundle=credentials(binding,manual)}
    catch(error){
      if(error.message?.includes('OpenSSL'))throw new Error('PC의 OpenSSL 3 설치와 실행 권한을 확인해 주세요. 기존 Wi-Fi 연결은 유지돼요.');
      throw new Error(error.message===homeError?homeError:bundleError);
    }
    let server;
    try{
      server=await bind({network:binding.network,port,tls:bundle.tls,handle:binding.handle});
    }catch{
      throw new Error('음성용 HTTPS 포트 4378을 열 수 없어요. 기존 Wi-Fi 주소로 계속 접속할 수 있어요.');
    }
    try{
      if(epoch!==start||binding!==getBinding())throw new Error(homeError);
      if(!bundle.recorded)writeFileSync(identityFile,binding.identity,{flag:'wx',mode:0o600});
      live={binding,server,root:bundle.root,validUntil:bundle.validUntil,url:'https://'+binding.network.address+':'+port+'/'};
      const retired=()=>{if(live?.server===server)close()};
      server.once?.('error',retired);
      server.once?.('close',retired);
      return live;
    }catch(error){
      shutdown(server);
      throw new Error(error.message===homeError?homeError:bundleError);
    }
  }
  async function setup(){
    const binding=getBinding();
    if(!binding)throw new Error(homeError);
    if(binding.url.startsWith('https://'))throw new Error('기존 Wi-Fi 주소에 이미 HTTPS가 적용돼 있어요. 해당 주소를 사용하세요.');
    if(busy)throw new Error('음성용 연결을 준비하고 있어요. 잠시 후 다시 시도해 주세요.');
    busy=true;
    const start=epoch;
    try{
      if(!await verify(binding)||epoch!==start||getBinding()!==binding)throw new Error(homeError);
      const active=await activate(binding,true);
      const path='/mobile-voice/'+randomBytes(24).toString('hex')+'/'+rootName;
      const certificateUrl=new URL(path,binding.url).href;
      const [appQr,certificateQr]=await Promise.all([qr(active.url),qr(certificateUrl)]);
      if(live!==active||getBinding()!==binding||!await verify(binding)||live!==active)throw new Error(homeError);
      const expires=now()+10*60000;
      download={live:active,path,expires};
      return {url:active.url,qr:appQr,certificateUrl,certificateQr,
        fingerprint:active.root.fingerprint256,name:active.root.subject.slice(3),expires};
    }finally{busy=false}
  }
  async function restore(){
    const binding=getBinding();
    if(!binding||busy||binding.url.startsWith('https://'))return;
    busy=true;
    try{await activate(binding,false)}
    catch{/* The main port and pairing remain available if the auxiliary port fails. */}
    finally{busy=false}
  }
  return {setup,restore,close,url,certificate};
}
