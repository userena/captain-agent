import assert from 'node:assert/strict';
import {X509Certificate,createPrivateKey} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {createMobileVoice} from '../server/mobile-voice.mjs';

const name='Captain-Agent-Voice.cer';
function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'captain-mobile-voice-'));
  const folder=join(directory,'mobile-voice');
  const home={network:{address:'192.168.8.20'},identity:'b'.repeat(64),url:'http://192.168.8.20:4377/',handle:()=>{}};
  const env={servers:[],binding:home,allowed:true,now:Date.now()+10000};
  const options={directory,getBinding:()=>env.binding,verify:async binding=>env.allowed&&binding===env.binding,
    now:()=>env.now,bind:async args=>{
      if(env.blocked)throw new Error('private bind error');
      const server=Object.assign(new EventEmitter(),args,{close(){this.closed=true}});
      env.servers.push(server);
      return server;
    }};
  const voice=createMobileVoice(options);
  t.after(()=>{
    voice.close();
    assert.equal(dirname(directory),tmpdir());
    rmSync(directory,{recursive:true,force:true,maxRetries:3});
  });
  return {env,directory,folder,voice,options,home};
}

test('HTTPS setup is explicit, scoped to the trusted HTTP home and independent of the main port',async t=>{
  const {env,directory,folder,voice,home}=fixture(t);
  await voice.restore();
  assert.equal(existsSync(folder),false);
  env.allowed=false;
  await assert.rejects(voice.setup(),/Wi-Fi/);
  env.binding=null;
  await assert.rejects(voice.setup(),/Wi-Fi/);
  assert.equal(voice.url(),'');
  assert.equal(existsSync(folder),false);
  env.binding={...home,url:'https://192.168.8.20:4377/'};
  env.allowed=true;
  await voice.restore();
  await assert.rejects(voice.setup(),/HTTPS/);
  assert.equal(voice.url(),env.binding.url);
  assert.deepEqual(readdirSync(directory),[]);
  assert.equal(env.servers.length,0);
});

test('the public DER certificate is the only downloadable file and its QR token rotates and expires',async t=>{
  const {env,directory,folder,voice,home}=fixture(t);
  const setup=await voice.setup();
  assert.equal(voice.url(),'https://192.168.8.20:4378/');
  assert.equal(setup.url,voice.url());
  assert.match(setup.qr,/^data:image\/png;base64,/);
  assert.match(setup.certificateQr,/^data:image\/png;base64,/);
  assert.equal(setup.expires,env.now+600000);
  assert.equal(env.servers[0].handle,home.handle);
  assert.equal(env.servers[0].port,4378);
  assert.equal(env.servers[0].network,home.network);
  const url=new URL(setup.certificateUrl);
  assert.equal(url.origin+'/',home.url);
  const path=url.pathname;
  assert.match(path,/^\/mobile-voice\/[a-f0-9]{48}\/Captain-Agent-Voice\.cer$/);
  const bytes=voice.certificate(path);
  const root=new X509Certificate(bytes);
  assert.equal(root.ca,true);
  assert.equal(root.fingerprint256,setup.fingerprint);
  assert.equal(root.subject,'CN='+setup.name);
  assert.deepEqual(bytes,readFileSync(join(folder,name)));
  const {cert,key}=env.servers[0].tls;
  const leaf=new X509Certificate(cert);
  assert.equal(leaf.ca,false);
  assert.equal(leaf.subjectAltName,'IP Address:'+home.network.address);
  assert.ok(leaf.verify(root.publicKey));
  assert.ok(leaf.checkPrivateKey(createPrivateKey(key)));
  assert.equal(root.checkPrivateKey(createPrivateKey(key)),false);
  assert.deepEqual(readdirSync(directory),['mobile-voice']);
  assert.deepEqual(readdirSync(folder).sort(),[name,'tls.crt','tls.key','wifi.sha256']);
  assert.doesNotMatch(JSON.stringify(setup),/PRIVATE KEY|tls.key|issuer.enc|wifi.sha256/);
  for(const wrong of [undefined,'/',path+'?token',path+'/',path.replace(name,'tls.key'),path.replace(name,'..')]){
    assert.equal(voice.certificate(wrong),null);
  }
  const next=await voice.setup();
  assert.equal(env.servers.length,1);
  assert.equal(setup.fingerprint,next.fingerprint);
  assert.equal(voice.certificate(path),null);
  const current=new URL(next.certificateUrl).pathname;
  assert.ok(voice.certificate(current));
  env.now=next.expires;
  assert.equal(voice.certificate(current),null);
  assert.equal(voice.url(),next.url);
  env.servers[0].emit('error',new Error('simulated shutdown'));
  assert.equal(voice.url(),'');
});

test('a failed port or changed Wi-Fi never advertises a certificate or silently enables a new profile',async t=>{
  const {env,folder,voice,home}=fixture(t);
  env.blocked=true;
  await assert.rejects(voice.setup(),/4378/);
  assert.equal(voice.url(),'');
  assert.equal(existsSync(join(folder,'wifi.sha256')),false);
  env.blocked=false;
  await voice.restore();
  assert.equal(env.servers.length,0);
  const setup=await voice.setup();
  env.binding={...home,identity:'d'.repeat(64)};
  assert.equal(voice.certificate(new URL(setup.certificateUrl).pathname),null);
  assert.equal(voice.url(),'');
  voice.close();
  await voice.restore();
  assert.equal(env.servers.length,1);
  await assert.rejects(voice.setup(),/Wi-Fi/);
  assert.equal(env.servers.length,1);
  env.binding=home;
  writeFileSync(join(folder,'tls.key'),'not-a-private-key');
  await voice.restore();
  assert.equal(voice.url(),'');
  assert.equal(readFileSync(join(folder,'tls.key'),'utf8'),'not-a-private-key');
});

test('a partial installation is never regenerated during startup',async t=>{
  const {folder,voice}=fixture(t);
  mkdirSync(folder);
  writeFileSync(join(folder,'wifi.sha256'),'b'.repeat(64));
  await voice.restore();
  assert.deepEqual(readdirSync(folder),['wifi.sha256']);
  assert.equal(voice.url(),'');
});

test('changing a lease preserves the named HTTPS origin, key and trust anchor on the same home only',async t=>{
  const {env,home,folder,voice,options}=fixture(t);
  const old=await voice.setup();
  const legacy=readFileSync(join(folder,name));
  voice.close();
  const lease=last=>({...home,network:{...home.network,address:'192.168.8.'+last},url:'http://192.168.8.'+last+':4377/'});
  env.binding=lease(21);
  const ads=[];
  const portable=createMobileVoice({...options,advertise:async args=>{
    const ad={...args,closed:false,close(){this.closed=true}};
    ads.push(ad);
    return ad;
  }});
  t.after(()=>portable.close());
  await portable.restore();
  assert.equal(portable.url(),'');
  assert.equal(existsSync(join(folder,'named')),false);
  const next=await portable.setup({preferName:true});
  assert.notEqual(old.fingerprint,next.fingerprint);
  assert.deepEqual(readFileSync(join(folder,name)),legacy);
  assert.match(next.url,/^https:\/\/captain-[a-f0-9]{12}\.local:4378\/$/);
  assert.equal(portable.authority(),new URL(next.url).host);
  assert.equal(next.direct,'https://192.168.8.21:4378/');
  assert.equal(new X509Certificate(portable.connection().ca).fingerprint256,next.fingerprint);
  const key=env.servers.at(-1).tls.key;
  const leaf=new X509Certificate(env.servers.at(-1).tls.cert);
  assert.ok(leaf.checkHost(new URL(next.url).hostname));
  assert.ok(leaf.checkIP('192.168.8.21'));
  assert.equal(leaf.checkIP('192.168.8.22'),undefined);
  assert.equal(ads[0].active(),true);
  ads[0].close();
  assert.equal(portable.nameOffline(),true);
  assert.equal(portable.url(),next.direct);
  const count=env.servers.length;
  await portable.restore();
  assert.equal(env.servers.length,count);
  assert.equal(portable.url(),next.url);
  portable.close();
  assert.equal(ads[1].active(),false);
  assert.equal(ads[1].closed,true);
  env.binding=lease(22);
  await portable.restore();
  assert.equal(portable.url(),next.url);
  assert.equal(ads.at(-1).network.address,'192.168.8.22');
  assert.deepEqual(env.servers.at(-1).tls.key,key);
  const last=await portable.setup();
  assert.equal(last.direct,undefined);
  assert.equal(last.fingerprint,next.fingerprint);
  portable.close();
  env.binding={...lease(22),identity:'f'.repeat(64)};
  await portable.restore();
  assert.equal(portable.url(),'');
  await assert.rejects(portable.setup({preferName:true}),/Wi-Fi/);
  assert.equal(ads.length,3);
});

test('closing the home while authorization is pending cancels setup before issuance',async t=>{
  const {folder,options}=fixture(t);
  const gate=Promise.withResolvers();
  const pending=createMobileVoice({...options,verify:()=>gate.promise});
  const first=pending.setup();
  await assert.rejects(pending.setup(),/준비/);
  pending.close();
  gate.resolve(true);
  await assert.rejects(first,/Wi-Fi/);
  assert.equal(existsSync(folder),false);
  assert.equal(pending.url(),'');
});
