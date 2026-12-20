import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {generateVAPIDKeys} from 'web-push';
import {createPush} from '../server/push.mjs';
import {createAlerts} from '../public/monitor.js';

const paired='a'.repeat(64);
const subscription=(id='guest')=>({
  endpoint:'https://web.push.apple.com/'+id,expirationTime:null,
  keys:{p256dh:generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url')},
});
function fixture(t){
  const dataDir=mkdtempSync(join(tmpdir(),'captain-push-home-'));
  const file=join(dataDir,'push.json');
  const send=t.mock.fn(async()=>{});
  const open=()=>createPush({dataDir,send});
  t.after(()=>{unlinkSync(file);rmdirSync(dataDir)});
  return {open,push:open(),send,file};
}

test('automatic clients can manage only their subscription, without endpoint lookup or session access',async t=>{
  const {push,open,send}=fixture(t);
  const guest=subscription(),privateSub=subscription('private');
  push.subscribe(privateSub,paired);
  assert.deepEqual(push.subscribeHome(guest),{ok:true});
  const next=open();
  assert.deepEqual(next.subscribeHome(guest),{ok:true});
  assert.throws(()=>next.subscribeHome(subscription()),/기기/);
  assert.throws(()=>next.unsubscribeHome(subscription()),/기기/);
  assert.throws(()=>next.unsubscribeHome({endpoint:guest.endpoint}),/등록/);
  assert.throws(()=>next.unsubscribe(guest.endpoint,paired),/기기/);
  assert.throws(()=>next.unsubscribeHome(privateSub),/기기/);
  assert.throws(()=>next.subscribeHome(privateSub),/기기/);
  for(const endpoint of ['http://localhost/private','https://127.0.0.1/push','https://web.push.apple.com.evil.invalid/path'])
    assert.throws(()=>next.subscribeHome({...guest,endpoint}),/등록/);
  assert.deepEqual(await next.notify(),{sent:2,failed:0});
  assert.equal(send.mock.calls[0].arguments[1],send.mock.calls[1].arguments[1]);
  assert.doesNotMatch(send.mock.calls[0].arguments[1],/private|guest|address|endpoint|token|https?:|DB/);
  assert.deepEqual(next.unsubscribeHome(guest),{ok:true});
  assert.deepEqual(await open().notify(),{sent:1,failed:0});
});

test('turning off automatic Wi-Fi removes only home subscriptions and leaves paired slots',async t=>{
  const {push,open,file}=fixture(t);
  for(let i=0;i<8;i++)push.subscribeHome(subscription('guest'+i));
  assert.throws(()=>push.subscribeHome(subscription('guest-extra')),/한도/);
  push.subscribe(subscription('private'),paired);
  open().revokeHome();
  assert.doesNotMatch(readFileSync(file,'utf8'),/guest/);
  const next=open();
  assert.deepEqual(await next.notify(),{sent:1,failed:0});
  next.subscribeHome(subscription('new'));
  next.revoke();
  assert.deepEqual(await open().notify(),{sent:0,failed:0});
});

function browser(t,{secure=true}={}){
  const sub=subscription(),calls=[],events=[],prefs=new Map();
  let active=null,interval,canSpeak=true;
  const data={latest:'first',unread:2,enabled:true,database:true,server:true,publicKey:generateVAPIDKeys().publicKey};
  const nodes={'#alertShortcut':{dataset:{}},'#sheet':{open:false},'#stage':{dataset:{mood:'idle'}}};
  const document={hidden:false,querySelector:id=>nodes[id],addEventListener(){}};
  const Notification={permission:'default',requestPermission:async()=>{events.push('permission');return Notification.permission='granted'}};
  const window={addEventListener(){},Notification,PushManager:class{},speechSynthesis:{}};
  const serviceWorker={register:async()=>events.push('register'),ready:Promise.resolve({pushManager:{
    getSubscription:async()=>active,subscribe:async()=>{
      events.push('subscribe');
      return active={endpoint:sub.endpoint,toJSON:()=>sub,unsubscribe:async()=>{active=null;events.push('unsubscribe')}};
    }
  }})};
  const globals={document,window,isSecureContext:secure,Notification,navigator:{serviceWorker},location:{protocol:secure?'https:':'http:'}};
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]});
  }
  t.mock.method(globalThis,'setInterval',(fn,ms)=>{assert.equal(ms,15000);interval=fn});
  const notify=t.mock.fn(),respond=t.mock.fn();
  const alerts=createAlerts({
    api:async(name,request)=>{assert.equal(name,'monitor');calls.push(request);return request.op==='summary'?data:{ok:true}},
    getState:()=>({owner:false,paired:false,auto:true}),canSpeak:()=>canSpeak,notify,respond,svg:()=>'',
    modal(title,html){
      nodes['#sheet'].open=true;
      for(const id of ['watchLoad','monitorPanel','homeSummary','pushSwitch']){
        if(nodes['#'+id])nodes['#'+id].isConnected=false;
        nodes['#'+id]=html.includes('id="'+id+'"')?{isConnected:true,dataset:{on:html.includes('data-on="yes"')?'yes':'no'}}:null;
      }
    },
    pref:(key,fallback)=>prefs.get(key)??fallback,save:(key,value)=>prefs.set(key,value),
  });
  return {alerts,nodes,calls,events,interval,notify,respond,data,document,window,sub,mute:value=>{canSpeak=!value}};
}

test('foreground home polling defers speech during conversation and announces each new batch once',async t=>{
  const b=browser(t);
  b.mute(true);
  await b.alerts.load();await b.interval();
  assert.equal(b.notify.mock.callCount(),1);
  b.mute(false);b.window.speechSynthesis.speaking=true;
  await b.interval();
  assert.equal(b.respond.mock.callCount(),0);
  b.window.speechSynthesis.speaking=false;
  await b.interval();await b.interval();
  assert.equal(b.respond.mock.callCount(),1);
  assert.match(b.respond.mock.calls[0].arguments[1],/서버와 데이터베이스/);
  b.data.latest='second';
  b.document.hidden=true;await b.interval();
  assert.equal(b.calls.length,5);
  b.document.hidden=false;await b.interval();
  assert.equal(b.respond.mock.callCount(),2);
  assert.deepEqual(b.events,[]);
  assert.ok(b.calls.every(call=>call.op==='summary'));
});

test('unpaired alert panel opts in only on a button click and unsubscribes with the same keys',async t=>{
  const b=browser(t);
  await b.alerts.monitor();
  assert.deepEqual(b.events,[]);
  assert.deepEqual(b.calls,[{op:'summary'}]);
  await b.nodes['#pushSwitch'].onclick();
  assert.deepEqual(b.events,['permission','register','subscribe']);
  assert.deepEqual(b.calls[1],{op:'subscribe',subscription:b.sub});
  assert.equal(b.nodes['#pushSwitch'].dataset.on,'yes');
  await b.nodes['#pushSwitch'].onclick();
  assert.deepEqual(b.calls[3],{op:'unsubscribe',subscription:b.sub});
  assert.equal(b.events.at(-1),'unsubscribe');
  b.data.unread=0;b.data.covered=true;
  await b.interval();
  assert.match(b.nodes['#homeSummary'].textContent,/새 경보가 없어요/);
  assert.equal(b.respond.mock.callCount(),0);
});

test('ordinary HTTP home view can read alerts without being offered push registration',async t=>{
  const b=browser(t,{secure:false});
  await b.alerts.monitor();
  assert.equal(b.nodes['#pushSwitch'],null);
  assert.deepEqual(b.events,[]);
  assert.match(b.nodes['#homeSummary'].textContent,/서버와 데이터베이스/);
});
