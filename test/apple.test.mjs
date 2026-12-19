import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createApple } from '../server/apple.mjs';

const issuer = '11111111-2222-3333-a444-555555555555';
const keyId = 'TESTKEY123';
const app = { type:'apps',id:'1234567890',attributes:{name:'테스트',bundleId:'example.app',sku:'ignored'} };

// All files and signing keys are disposable fixtures. No real Apple request is made.
async function setup(t) {
  const parent = await realpath(tmpdir());
  const home = await mkdtemp(join(parent,'pang-apple-'));
  t.after(async () => {
    const dir = await realpath(home);
    assert.equal(dirname(dir),parent);
    assert.equal(basename(dir),basename(home));
    await rm(dir,{recursive:true});
  });
  const dataDir = join(home,'project','.local');
  const vault = join(home,'.appstoreconnect','private_keys');
  await mkdir(dataDir,{recursive:true});
  await mkdir(vault,{recursive:true});
  const keyPath = join(vault,'AuthKey_TESTKEY123.p8');
  const {privateKey,publicKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const pem = privateKey.export({format:'pem',type:'pkcs8'});
  await writeFile(keyPath,pem);
  const fetchImpl = t.mock.fn(async () => Response.json({data:[app]}));
  const connect = () => createApple({dataDir,home,fetchImpl});
  const apple=connect();
  const config={op:'configure',issuer,keyId,keyPath};
  return {home,vault,config,keyPath,pem,publicKey,apple,fetchImpl,connect,dataDir};
}

test('configure, status and clear stay offline, persist identifiers and path only, and leave the key intact',async t=>{
  const {apple,config,keyPath,pem,fetchImpl,connect,dataDir}=await setup(t);
  assert.equal((await apple({op:'status'})).ready,false);
  const result=await apple(config);
  assert.equal(result.ready,true);
  assert.doesNotMatch(JSON.stringify(result),/TESTKEY123|AuthKey|BEGIN PRIVATE KEY/);
  assert.deepEqual(await readdir(dataDir),['apple.json']);
  assert.deepEqual(JSON.parse(await readFile(join(dataDir,'apple.json'),'utf8')),{issuer,keyId,keyPath});
  const next=connect();
  assert.equal((await next({op:'status'})).ready,true);
  assert.equal((await next({op:'clear'})).ready,false);
  assert.equal((await connect()({op:'status'})).ready,false);
  assert.deepEqual(await readdir(dataDir),[]);
  assert.equal(await readFile(keyPath,'utf8'),pem);
  assert.equal(fetchImpl.mock.callCount(),0);
});

test('ES256 token is short-lived and scoped to each fixed Apple GET resource, with a valid signature',async t=>{
  const {apple,config,fetchImpl,publicKey}=await setup(t);
  await apple(config);
  const list=await apple({op:'apps',url:'https://example.invalid/'});
  assert.deepEqual(list.apps,[{id:app.id,name:'테스트',bundleId:'example.app'}]);
  const uploaded='2026-02-01T10:00:00Z';
  fetchImpl.mock.mockImplementationOnce(async()=>Response.json({data:[
    {type:'builds',id:'b-1',attributes:{version:'1',processingState:'VALID',uploadedDate:uploaded}},
    {type:'builds',id:'b-2',attributes:{version:'2',processingState:'VALID',expired:true,uploadedDate:uploaded}},
  ]}));
  assert.deepEqual((await apple({op:'builds',appId:app.id})).builds,[
    {id:'b-1',version:'1',state:'VALID',uploaded},{id:'b-2',version:'2',state:'EXPIRED',uploaded},
  ]);
  assert.equal(fetchImpl.mock.callCount(),2);
  for (const [i,call] of fetchImpl.mock.calls.entries()) {
    const [value,opts]=call.arguments;
    const url=new URL(value);
    assert.equal(url.origin,'https://api.appstoreconnect.apple.com');
    assert.equal(url.pathname,i ? '/v1/apps/1234567890/builds':'/v1/apps');
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    assert.ok(opts.signal instanceof AbortSignal);
    const [head,body,sig]=opts.headers.Authorization.slice('Bearer '.length).split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head,'base64url')),{alg:'ES256',kid:keyId,typ:'JWT'});
    const claims=JSON.parse(Buffer.from(body,'base64url'));
    assert.equal(claims.iss,issuer);
    assert.equal(claims.aud,'appstoreconnect-v1');
    assert.equal(claims.exp-claims.iat,120);
    assert.equal(claims.scope.length,1);
    assert.equal(claims.scope[0].split('?')[0],'GET ' + url.pathname);
    assert.ok(verify('sha256',Buffer.from(head+'.'+body),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
  }
});

test('rejects raw credentials, invalid IDs, in-project keys, aliases, hard links and malformed keys',async t=>{
  const {apple,config,keyPath,pem,home,dataDir,vault,fetchImpl}=await setup(t);
  const inside=join(dirname(dataDir),'within.p8');
  const bad=join(vault,'broken.p8');
  const checkout=join(home,'checkout');
  await mkdir(join(checkout,'.git'),{recursive:true});
  await writeFile(join(checkout,'key.p8'),pem);
  await writeFile(inside,pem);
  await writeFile(bad,'bad key');
  for (const invalid of [
    {issuer:'x'},{keyId:'short'},{keyPath:inside},{keyPath:pem},{privateKey:pem},
    {keyPath:'../../secret.p8'},{keyPath:bad},{keyPath:join(checkout,'key.p8')},
    {keyPath:'\\\\server\\share\\key.p8'},
  ]) await assert.rejects(apple({...config,...invalid}));
  await link(keyPath,join(vault,'alias.p8'));
  await assert.rejects(apple(config));
  assert.equal(fetchImpl.mock.callCount(),0);
});

test('no redirects, server-provided alternate URLs, tokens or private errors reach clients',async t=>{
  const {apple,config,fetchImpl}=await setup(t);
  await apple(config);
  for(const appId of ['../accounts','1?extra=true',null,0]) await assert.rejects(apple({op:'builds',appId}));
  assert.equal(fetchImpl.mock.callCount(),0);
  fetchImpl.mock.mockImplementationOnce(async()=>Response.json({data:[app],links:{next:'https://example.invalid/hidden?cursor=1'}}));
  assert.equal((await apple({op:'apps'})).apps.length,1);
  assert.equal(fetchImpl.mock.callCount(),1);
  for (const status of [302,401,403,404,429,503]) {
    fetchImpl.mock.mockImplementationOnce(async()=>new Response('private details',{status}));
    await assert.rejects(apple({op:'apps'}),e=>/[가-힣]/.test(e.message)&&!/private/.test(e.message));
  }
  fetchImpl.mock.mockImplementationOnce(async(url,opts)=>{throw Error(opts.headers.Authorization);});
  await assert.rejects(apple({op:'apps'}),e=>!e.message.includes('Bearer'));
});

test('pagination reuses only the Apple cursor, and clearing settings cancels pending requests',async t=>{
  const {apple,config,fetchImpl}=await setup(t);
  await apple(config);
  fetchImpl.mock.mockImplementationOnce(async()=>Response.json({
    data:[{...app,id:'9876543210'}],
    links:{next:'https://api.appstoreconnect.apple.com/v1/apps?cursor=next%2Bpage&extra=untrusted'},
  }));
  assert.equal((await apple({op:'apps'})).apps.length,2);
  const url = new URL(fetchImpl.mock.calls[1].arguments[0]);
  assert.equal(url.searchParams.get('cursor'),'next+page');
  assert.equal(url.searchParams.get('extra'),null);
  const started = Promise.withResolvers();
  fetchImpl.mock.mockImplementationOnce((_,{signal})=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(new Error('fixture aborted')),{once:true});
    started.resolve();
  }));
  const request=apple({op:'apps'});
  await started.promise;
  await apple({op:'clear'});
  await assert.rejects(request);
});
