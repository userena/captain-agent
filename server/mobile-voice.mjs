import {randomBytes, X509Certificate, createPrivateKey} from 'node:crypto';
import {existsSync,lstatSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import QRCode from 'qrcode';
import {homeNamePattern,loadOrIssue} from '../tools/voice-https.mjs';
import {advertiseHomeName} from './home-name.mjs';

const port=4378;
const rootName='Captain-Agent-Voice.cer';
const homeError='PC에서 등록한 집 Wi-Fi에 연결한 뒤 다시 시도해 주세요.';
const bundleError='모바일 음성 인증서의 주소, 유효 기간과 파일을 확인해 주세요. 기존 연결은 유지돼요.';
const qr=value=>QRCode.toDataURL(value,{width:288,margin:4,errorCorrectionLevel:'M'});

// The primary listener owns Wi-Fi authentication, cookies and request handling.
// The auxiliary listener only changes the transport and can fail independently.
export function createMobileVoice({directory,getBinding,verify,bind,now=Date.now,advertise=advertiseHomeName}){
  const folder=join(directory,'mobile-voice');
  const identityFile=join(folder,'wifi.sha256');
  const portableFolder=join(folder,'named');
  const portableMarker=join(portableFolder,'wifi.sha256');
  let live,download,busy=false,epoch=0;
  function shutdown(server){
    try{server?.close()}catch{/* The port may already have been released. */}
    try{server?.closeAllConnections?.()}catch{/* No active client sockets. */}
  }
  function close(){
    epoch++;
    const previous=live;
    live=download=null;
    previous?.ad?.close();
    shutdown(previous?.server);
  }
  function url(){
    const current=getBinding();
    if(!current)return '';
    if(current.url.startsWith('https://'))return current.url;
    if(live?.binding!==current||live.validUntil<=now())return '';
    return live.ad&&!live.ad.closed?live.url:live.direct;
  }
  function authority(){
    if(!url()||!live?.name)return '';
    return live.name+':'+port;
  }
  function connection(){
    const address=url();
    if(!address||!live||live.binding!==getBinding())return;
    return {url:address,ca:live.root.toString()};
  }
  function nameOffline(){
    return !!live?.name&&(!live.ad||live.ad.closed);
  }
  function certificate(path){
    if(!download||path!==download.path||now()>=download.expires||download.live!==live||
       !live||live.binding!==getBinding()||!url())return null;
    return Buffer.from(live.root.raw);
  }
  function read(name,dir=folder){
    const path=join(dir,name);
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>65536)throw new Error(bundleError);
    return readFileSync(path);
  }
  function credentials(binding,manual,preferName){
    if(manual){
      try{mkdirSync(folder,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
    }
    if(!lstatSync(folder).isDirectory())throw new Error(bundleError);
    let recorded;
    try{recorded=read('wifi.sha256').toString('ascii')}
    catch(error){if(error.code!=='ENOENT'||!manual)throw error}
    if(recorded!==undefined&&recorded!==binding.identity)throw new Error(homeError);
    // Retain working IP-only installs. A different address needs a new
    // certificate only once. Keep the old credentials intact for rollback.
    const ip=binding.network.address;
    const committed=existsSync(portableMarker);
    const useName=committed || (manual&&preferName&&(!existsSync(join(folder,'tls.crt'))||
      !new X509Certificate(read('tls.crt')).checkIP(ip)));
    const dir=useName?portableFolder:folder;
    if(useName){
      if(manual&&!existsSync(dir))mkdirSync(dir,{mode:0o700});
      if(!lstatSync(dir).isDirectory())throw new Error(bundleError);
      if(committed&&read('wifi.sha256',dir).toString('ascii')!==binding.identity)throw new Error(homeError);
    }
    // Restart is read-only. A partial or empty folder must never issue a CA.
    if(!manual||committed)for(const file of [rootName,'tls.key','tls.crt'])read(file,dir);
    let name='',issuedIp=ip;
    if(useName){
      if(existsSync(join(dir,'tls.crt'))){
        const san=new X509Certificate(read('tls.crt',dir)).subjectAltName;
        const parts=/^IP Address:([0-9.]+), DNS:(.+)$/.exec(san);
        if(!parts||!homeNamePattern.test(parts[2]))throw new Error(bundleError);
        [,issuedIp,name]=parts;
      }else name='captain-'+randomBytes(6).toString('hex')+'.local';
    }
    const root=loadOrIssue(dir,issuedIp,name);
    const key=read('tls.key',dir),cert=read('tls.crt',dir);
    const leaf=new X509Certificate(cert),privateKey=createPrivateKey(key);
    const validUntil=Math.min(Date.parse(root.validTo),Date.parse(leaf.validTo));
    if(!root.raw.equals(read(rootName,dir))||!leaf.verify(root.publicKey)||!leaf.checkPrivateKey(privateKey)||root.checkPrivateKey(privateKey)||
       !(name?leaf.checkHost(name,{wildcards:false}):leaf.checkIP(ip))||validUntil<=now()||
       Math.max(Date.parse(root.validFrom),Date.parse(leaf.validFrom))>now())throw new Error(bundleError);
    return {root,tls:{key,cert},validUntil,recorded,name,committed,direct:issuedIp===ip?'https://'+ip+':'+port+'/':''};
  }
  async function activate(binding,manual,preferName=false){
    if(live?.binding===binding&&live.validUntil>now()){
      // A failed multicast registration should not tear down a working
      // numeric HTTPS session or its outstanding command receipts.
      const previous=live;
      if(nameOffline()){
        const active=()=>live===previous&&binding===getBinding()&&previous.validUntil>now();
        const ad=await advertise({name:previous.name,network:binding.network,active}).catch(()=>null);
        if(!active()){ad?.close();throw new Error(homeError)}
        if(ad){
          previous.ad=ad;
          previous.url='https://'+previous.name+':'+port+'/';
        }
      }
      return previous;
    }
    if(live)close();
    const start=epoch;
    let bundle;
    try{bundle=credentials(binding,manual,preferName)}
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
    let ad;
    try{
      if(bundle.name){
        const active=()=>epoch===start&&binding===getBinding()&&bundle.validUntil>now();
        if(!active())throw new Error(homeError);
        try{ad=await advertise({name:bundle.name,network:binding.network,active})}
        catch{if(!bundle.direct)throw new Error('집 네트워크에서 고정 이름을 열 수 없어요.')}
      }
      if(epoch!==start||binding!==getBinding())throw new Error(homeError);
      if(!bundle.recorded)writeFileSync(identityFile,binding.identity,{flag:'wx',mode:0o600});
      if(bundle.name&&!bundle.committed)writeFileSync(portableMarker,binding.identity,{flag:'wx',mode:0o600});
      live={binding,server,root:bundle.root,validUntil:bundle.validUntil,name:bundle.name,ad,
        direct:bundle.direct,url:ad?'https://'+bundle.name+':'+port+'/':bundle.direct};
      const retired=()=>{if(live?.server===server)close()};
      server.once?.('error',retired);
      server.once?.('close',retired);
      return live;
    }catch(error){
      ad?.close();
      shutdown(server);
      throw new Error(error.message===homeError?homeError:bundleError);
    }
  }
  async function setup({preferName=false}={}){
    const binding=getBinding();
    if(!binding)throw new Error(homeError);
    if(binding.url.startsWith('https://'))throw new Error('기존 Wi-Fi 주소에 이미 HTTPS가 적용돼 있어요. 해당 주소를 사용하세요.');
    if(busy)throw new Error('음성용 연결을 준비하고 있어요. 잠시 후 다시 시도해 주세요.');
    busy=true;
    const start=epoch;
    try{
      if(!await verify(binding)||epoch!==start||getBinding()!==binding)throw new Error(homeError);
      const active=await activate(binding,true,preferName);
      const link=url();
      if(!link)throw new Error(bundleError);
      const path='/mobile-voice/'+randomBytes(24).toString('hex')+'/'+rootName;
      const certificateUrl=new URL(path,binding.url).href;
      const [appQr,certificateQr]=await Promise.all([qr(link),qr(certificateUrl)]);
      if(live!==active||getBinding()!==binding||!await verify(binding)||live!==active)throw new Error(homeError);
      const expires=now()+10*60000;
      download={live:active,path,expires};
      return {url:link,qr:appQr,certificateUrl,certificateQr,
        ...(active.direct&&active.direct!==link&&{direct:active.direct}),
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
  return {setup,restore,close,url,authority,connection,nameOffline,certificate};
}
