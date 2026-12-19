import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmdirSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {generateRequestDetails,generateVAPIDKeys} from 'web-push';
import {createPush} from '../server/push.mjs';

const client='a'.repeat(64),other='b'.repeat(64);
const apple='https://web.push.apple.com/test-token';
const body='이상 징후가 감지됐어요. 자세한 내용을 확인하세요.';
function subscription(endpoint=apple){
  return {endpoint,expirationTime:null,keys:{
    p256dh:generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url'),
  }};
}
function fixture(t,send=async()=>{}){
  const dataDir=mkdtempSync(join(tmpdir(),'pang-push-'));
  const file=join(dataDir,'push.json');
  t.after(()=>{
    unlinkSync(file);
    rmdirSync(dataDir);
  });
  const open=()=>createPush({dataDir,send});
  return {file,dataDir,open,push:open()};
}

test('local keys survive restart and revoke, and web-push can encrypt the fixed message without network access',async t=>{
  const sent=[];
  const {push,open,dataDir,file}=fixture(t,async(sub,payload,options)=>{
    sent.push({sub,payload,options,request:generateRequestDetails(sub,payload,options)});
  });
  const key=push.publicKey;
  assert.match(key,/^[A-Za-z0-9_-]{87}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(push)),{publicKey:key});
  if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
  const sub=subscription();
  assert.deepEqual(push.subscribe(sub,client),{ok:true});
  sub.endpoint='https://example.invalid/';
  sub.keys.auth='tampered';
  const next=open();
  assert.equal(next.publicKey,key);
  assert.deepEqual(await next.notify('private'),{sent:1,failed:0});
  assert.equal(sent.length,1);
  const [{sub:stored,payload,request,options}]=sent;
  assert.equal(stored.endpoint,apple);
  assert.equal(stored.client,undefined);
  assert.deepEqual(JSON.parse(payload),{title:'Captain Agent',body});
  assert.equal(options.vapidDetails.publicKey,key);
  assert.equal(request.headers['Content-Encoding'],'aes128gcm');
  assert.match(request.headers.Authorization,/^vapid /);
  assert.ok(options.timeout>0&&options.timeout<=10000);
  assert.equal(request.body.includes(Buffer.from(body)),false);
  next.revoke();
  assert.equal(open().publicKey,key);
  assert.deepEqual(await open().notify(),{sent:0,failed:0});
  assert.doesNotMatch(readFileSync(file,'utf8'),/test-token/);
  assert.deepEqual(readdirSync(dataDir),['push.json']);
});

test('accept only known browser push endpoints and reject malformed or non-JSON subscriptions',async t=>{
  const {push}=fixture(t);
  for(const valid of [apple,'https://fcm.googleapis.com/fcm/send/test:key_123',
    'https://updates.push.services.mozilla.com/wpush/v2/test-token=',
    'https://wns2-test.notify.windows.com/w/?token=example%2Ftoken']){
    push.subscribe(subscription(valid),client);
  }
  const sub=subscription();
  for(const invalid of [
    'http://web.push.apple.com/test','https://web.push.apple.com:444/test','https://web.push.apple.com.evil.test/test',
    'https://web.push.apple.com@127.0.0.1/test','https://user@web.push.apple.com/test',
    'https://127.0.0.1/push','https://[::1]/push','https://fcm.googleapis.com/admin',
    'https://fcm.googleapis.com/fcm/send/bad/../token',apple+'#hash',apple+'?forward=true',apple+'\n',
    'https://wns2-foo.notify.windows.com.evil.test/w/?token=a',apple+'a'.repeat(4200),null,{},[apple],
  ])assert.throws(()=>push.subscribe({...sub,endpoint:invalid},client),/등록/);
  const badPoint=Buffer.alloc(65);
  badPoint[0]=4;
  for(const invalid of [
    null, [sub], {}, JSON.stringify(sub), {...sub,client}, {...sub,expirationTime:-1}, {...sub,expirationTime:Date.now()-1},
    {...sub,keys:{...sub.keys,auth:'invalid'}},{...sub,keys:{...sub.keys,auth:sub.keys.auth+'='}},
    {...sub,keys:{...sub.keys,p256dh:badPoint.toString('base64url')}},{...sub,keys:{...sub.keys,headers:{}}},
    {...sub,keys:null},Object.create(sub),
  ])assert.throws(()=>push.subscribe(invalid,client),/등록/);
  assert.deepEqual(await push.notify(),{sent:4,failed:0});
});

test('ownership, bounded registrations, replacement and opt out survive restart',async t=>{
  const {push,open}=fixture(t);
  assert.throws(()=>push.subscribe(subscription(),'invalid'),/기기/);
  push.subscribe(subscription(),client);
  const next=open();
  assert.throws(()=>next.subscribe(subscription(),other),/기기/);
  assert.throws(()=>next.unsubscribe(apple,other),/기기/);
  assert.throws(()=>next.unsubscribe(apple,null),/기기/);
  for(let i=1;i<12;i++)next.subscribe(subscription(apple+i),client);
  next.subscribe(subscription(),client);
  assert.throws(()=>next.subscribe(subscription(apple+'extra'),other),/12/);
  assert.deepEqual(next.unsubscribe(apple,client),{ok:true});
  next.subscribe(subscription(apple+'extra'),other);
  assert.deepEqual(await open().notify(),{sent:12,failed:0});
});

test('provider expiration and 30-day cap both remove stale registrations',async t=>{
  const {push,open,file}=fixture(t);
  const before=Date.now();
  const provider=before+60000;
  push.subscribe({...subscription(),expirationTime:provider},client);
  push.subscribe(subscription(apple+'2'),other);
  const saved=JSON.parse(readFileSync(file,'utf8'));
  assert.equal(saved.entries[0].subscription.expirationTime,provider);
  const deadline=saved.entries[1].subscription.expirationTime;
  const ttl=30*24*3600*1000;
  assert.ok(deadline>=before+ttl&&deadline<=Date.now()+ttl);
  saved.entries[0].subscription.expirationTime=before-1;
  writeFileSync(file,JSON.stringify(saved));
  assert.deepEqual(await open().notify(),{sent:1,failed:0});
  assert.equal(JSON.parse(readFileSync(file,'utf8')).entries.length,1);
});

test('remove only terminal failures, preserve registrations replaced while a push was pending',async t=>{
  const {push,open}=fixture(t,async sub=>{
    const statusCode=Number(sub.endpoint.split('-').at(-1));
    if(statusCode===410)push.subscribe(subscription(sub.endpoint),client);
    throw Object.assign(new Error('private provider reply'),{statusCode});
  });
  for(const status of [404,410,503])push.subscribe(subscription(apple+'-'+status),client);
  assert.deepEqual(await push.notify(),{sent:0,failed:3});
  assert.deepEqual(await open().notify(),{sent:0,failed:2});
});

test('revalidate saved settings and do not expose raw errors or broken keys',t=>{
  const {push,file,open}=fixture(t);
  push.subscribe(subscription(),client);
  const saved=JSON.parse(readFileSync(file,'utf8'));
  for(const bad of ['{secret',JSON.stringify({...saved,vapid:generateVAPIDKeys(),entries:[{}]}),
    JSON.stringify({...saved,vapid:{...saved.vapid,privateKey:generateVAPIDKeys().privateKey}}),
    JSON.stringify(saved).replace(apple,'https://example.invalid/')]){
    writeFileSync(file,bad);
    assert.throws(open,/저장한 알림 설정/);
  }
});

test('service worker immediately shows only the known alert and ignores supplied click URLs',async()=>{
  const events={},notifications=[],opened=[];
  const self={addEventListener:(name,handler)=>{events[name]=handler},
    registration:{showNotification:async(title,opts)=>notifications.push({title,...opts})},
    clients:{openWindow:async url=>opened.push(url)}};
  runInNewContext(readFileSync(new URL('../public/push-sw.js',import.meta.url),'utf8'),{self});
  let pending,closed=false;
  const waitUntil=p=>{pending=p};
  events.push({waitUntil,data:{json:()=>({body:'private'})}});
  assert.equal(notifications.length,1);
  await pending;
  assert.equal(notifications[0].title,'Captain Agent');
  assert.equal(notifications[0].body,body);
  events.notificationclick({waitUntil,notification:{close:()=>{closed=true},data:{url:'https://example.invalid'}}});
  await pending;
  assert.equal(closed,true);
  assert.deepEqual(opened,['/#alerts']);
});
