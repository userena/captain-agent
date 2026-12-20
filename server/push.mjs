import {createECDH,createHash,ECDH,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {generateVAPIDKeys,sendNotification} from 'web-push';

const maxSubscriptions=12;
const maxHome=8; // Leave slots for the laptop and paired clients.
const maxAge=30*24*60*60*1000;
const payload=JSON.stringify({title:'Captain Agent',body:'이상 징후가 감지됐어요. 자세한 내용을 확인하세요.'});
const invalid=()=>new Error('브라우저 알림 등록 정보를 다시 확인해 주세요.');
const ownerError=()=>new Error('알림을 등록한 기기에서 다시 시도해 주세요.');
const validClient=client=>typeof client==='string' && /^[a-f0-9]{64}$/.test(client);
// Automatic Wi-Fi clients have no session. Require the exact browser
// subscription (including both keys) to renew or remove a registration.
const homeClient=({endpoint,keys})=>'home:'+createHash('sha256')
  .update(JSON.stringify([endpoint,keys.p256dh,keys.auth])).digest('hex');
const isHome=entry=>entry.client.startsWith('home:');
const record=(obj,fields)=>obj!==null && typeof obj==='object' && Object.getPrototypeOf(obj)===Object.prototype &&
  Object.keys(obj).every(key=>fields.includes(key));

// The endpoint is a capability URL supplied by the browser. Never treat it as an arbitrary HTTPS target.
function endpoint(value){
  if(typeof value!=='string' || value.length>4096 || !/^https:\/\/[!-~]+$/.test(value))throw invalid();
  let url;
  try{url=new URL(value)}catch{throw invalid()}
  if(url.href!==value || url.username || url.password || url.port || url.hash || value.includes('#'))throw invalid();
  const {hostname,pathname,search}=url;
  if(!search && !value.includes('?')){
    if(hostname==='web.push.apple.com' && /^\/[A-Za-z0-9_=-]+$/.test(pathname))return value;
    if(hostname==='fcm.googleapis.com' && /^\/fcm\/send\/[A-Za-z0-9_:=.-]+$/.test(pathname))return value;
    if(hostname==='updates.push.services.mozilla.com' && /^\/wpush\/v[12]\/[A-Za-z0-9_=-]+$/.test(pathname))return value;
  }
  if(/^wns2-[a-z0-9-]{1,48}\.notify\.windows\.com$/.test(hostname) &&
    pathname==='/w/' && /^\?token=[A-Za-z0-9%_+=./-]+$/.test(search))return value;
  throw invalid();
}

function bytes(value,length){
  if(typeof value!=='string' || value.length!==Math.ceil(length*4/3))throw invalid();
  const raw=Buffer.from(value,'base64url');
  if(raw.length!==length || raw.toString('base64url')!==value)throw invalid();
  return raw;
}
function validate(sub){
  if(!record(sub,['endpoint','keys','expirationTime']) || !record(sub.keys,['p256dh','auth']))throw invalid();
  const {p256dh,auth}=sub.keys;
  const expirationTime=sub.expirationTime??null;
  if(expirationTime!==null && (!Number.isSafeInteger(expirationTime)||expirationTime<=0))throw invalid();
  bytes(auth,16);
  const point=bytes(p256dh,65);
  if(point[0]!==4)throw invalid();
  try{ECDH.convertKey(point,'prime256v1')}catch{throw invalid()}
  return {endpoint:endpoint(sub.endpoint),expirationTime,keys:{p256dh,auth}};
}
const expired=sub=>sub.expirationTime!==null&&sub.expirationTime<=Date.now();

function read(file){
  let stat;
  try{stat=lstatSync(file)}catch(error){
    if(error.code==='ENOENT')return null;
    throw invalid();
  }
  try{
    if(!stat.isFile() || stat.nlink!==1 || stat.size>65536)throw invalid();
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(!record(data,['vapid','entries']) || !record(data.vapid,['publicKey','privateKey']) ||
      !Array.isArray(data.entries) || data.entries.length>maxSubscriptions)throw invalid();
    const pair=createECDH('prime256v1');
    pair.setPrivateKey(bytes(data.vapid.privateKey,32));
    if(!pair.getPublicKey().equals(bytes(data.vapid.publicKey,65)))throw invalid();
    const seen=new Set();
    const entries=data.entries.map(entry=>{
      if(!record(entry,['client','subscription']))throw invalid();
      const subscription=validate(entry.subscription);
      if(!validClient(entry.client) && entry.client!==homeClient(subscription))throw invalid();
      if(subscription.expirationTime===null || seen.has(subscription.endpoint))throw invalid();
      seen.add(subscription.endpoint);
      return {client:entry.client,subscription};
    });
    return {vapid:data.vapid,entries};
  }catch{throw new Error('PC에 저장한 알림 설정을 확인해 주세요.')}
}

export function createPush({dataDir,send=sendNotification}){
  const file=join(dataDir,'push.json');
  let state=read(file);
  function save(entries,vapid=state.vapid){
    const next={vapid,entries};
    const temp=file+'.'+randomUUID()+'.tmp';
    try{
      mkdirSync(dataDir,{recursive:true,mode:0o700});
      writeFileSync(temp,JSON.stringify(next),{flag:'wx',mode:0o600});
      renameSync(temp,file);
      state=next;
    }catch{
      try{unlinkSync(temp)}catch{}
      throw new Error('PC에 알림 설정을 저장하지 못했어요.');
    }
    return {ok:true};
  }
  if(!state)save([],generateVAPIDKeys());

  function add(subscription,client){
    subscription.expirationTime=Math.min(subscription.expirationTime??Infinity,Date.now()+maxAge);
    if(expired(subscription))throw invalid();
    const entries=state.entries.filter(e=>!expired(e.subscription));
    const index=entries.findIndex(e=>e.subscription.endpoint===subscription.endpoint);
    if(index!==-1 && entries[index].client!==client)throw ownerError();
    if(index===-1 && entries.length>=maxSubscriptions)throw new Error('알림은 최대 12개까지 등록할 수 있어요.');
    if(index===-1 && client.startsWith('home:') && entries.filter(isHome).length>=maxHome)
      throw new Error('자동 연결 기기의 알림 등록 한도에 도달했어요.');
    entries[index===-1?entries.length:index]={client,subscription};
    return save(entries);
  }

  function remove(address,client){
    const entry=state.entries.find(e=>e.subscription.endpoint===address);
    if(entry && entry.client!==client)throw ownerError();
    return entry?save(state.entries.filter(e=>e!==entry)):{ok:true};
  }

  async function notify(){
    const {entries,vapid}=state;
    const remove=new Set();
    let sent=0,failed=0;
    await Promise.all(entries.map(async entry=>{
      if(expired(entry.subscription)){remove.add(entry);return}
      try{
        await send(entry.subscription,payload,{
          vapidDetails:{...vapid,subject:'mailto:captain-agent@home.arpa'},
          contentEncoding:'aes128gcm',timeout:8000,TTL:900,urgency:'high',topic:'captain-agent-alerts',
        });
        sent++;
      }catch(error){
        failed++;
        if([404,410].includes(error?.statusCode))remove.add(entry);
      }
    }));
    // A replacement subscription may have arrived while an earlier push was in flight.
    if(state.entries.some(e=>remove.has(e)))save(state.entries.filter(e=>!remove.has(e)));
    return {sent,failed};
  }
  return {
    get publicKey(){return state.vapid.publicKey},
    subscribe(input,client){
      if(!validClient(client))throw ownerError();
      return add(validate(input),client);
    },
    unsubscribe(input,client){
      if(!validClient(client))throw ownerError();
      return remove(endpoint(input),client);
    },
    subscribeHome(input){
      const sub=validate(input);
      return add(sub,homeClient(sub));
    },
    unsubscribeHome(input){
      const sub=validate(input);
      return remove(sub.endpoint,homeClient(sub));
    },
    revokeHome(){
      if(state.entries.some(isHome))save(state.entries.filter(entry=>!isHome(entry)));
    },
    notify,
    revoke:()=>save([]),
  };
}
