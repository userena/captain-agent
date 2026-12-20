import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {rootCertificates} from 'node:tls';
import {X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {win32} from 'node:path';
import {createHomeComputer} from '../tools/home-computer.mjs';

const ca=rootCertificates.find(pem=>new X509Certificate(pem).ca);
const config={url:'https://192.168.20.3:4378/',id:'a'.repeat(32),secret:'c'.repeat(64),ca};
const job=(action,n=1)=>({id:n.toString(16).padStart(32,'0'),action});

function fixture(platform='win32',options={}){
  const requests=[],commands=[],responses=[];
  function send(url,opts,respond){
    const req=new EventEmitter();
    req.end=raw=>{
      requests.push({url,opts,data:JSON.parse(raw)});
      const item=responses.shift();
      if(item instanceof Error){req.emit('error',item);return}
      const statusCode=typeof item==='number'?item:200;
      const body=typeof item==='string'?item:JSON.stringify({job:item??null});
      respond(Object.assign(Readable.from([Buffer.from(body)]),{statusCode}));
    };
    return req;
  }
  async function run(...args){commands.push(args)}
  const client=createHomeComputer(config,{platform,send,run,exists:()=>true,...options});
  return {requests,responses,commands,client,async next(action){
    responses.push(action);
    return client.poll();
  }};
}

test('single-file bundle accepts one explicit pinned private HTTPS origin and no overrides',()=>{
  const script=readFileSync(new URL('../tools/home-computer.mjs',import.meta.url),'utf8');
  assert.equal(script.split('const bundledConfig = null;').length,2);
  for(const parsed of script.matchAll(/from '([^']+)'/g))assert.ok(parsed[1].startsWith('node:'));
  for(const url of ['http://192.168.1.1:4378','https://172.32.1.1:4378','https://127.0.0.1:4378',
    'https://example.org:4378','https://192.168.1.1:443','https://login@10.1.1.1:4378',
    config.url+'other',config.url+'?next=another',config.url+'#fragment'])
    assert.throws(()=>createHomeComputer({...config,url},{platform:'darwin'}),/설정 파일/);
  for(const bad of [{ca:ca+'\n'+ca},{ca:''},{ca:'bad'},{secret:'a'},{id:'../'},{command:'ignored'}])
    assert.throws(()=>createHomeComputer({...config,...bad},{platform:'win32'}),/설정 파일/);
  assert.throws(()=>createHomeComputer(config,{platform:'linux'}),/macOS/);
});

test('poll sends capability and authorization on a pinned connection, returning only bounded results',async()=>{
  const f=fixture();
  const result=await f.next(job('status'));
  assert.equal(result.ok,true);
  assert.match(result.reply,/Windows.*GiB/);
  assert.equal(f.commands.length,0);
  const {url,opts,data}=f.requests[0];
  assert.equal(url,config.url+'api/home-poll');
  assert.equal(opts.method,'POST');
  assert.equal(opts.headers.Authorization,'Bearer '+config.secret);
  assert.equal(opts.headers.Origin,new URL(config.url).origin);
  assert.equal(opts.headers['X-Captain-Agent'],'1');
  assert.equal(opts.headers['Content-Type'],'application/json');
  assert.equal(opts.rejectUnauthorized,true);
  assert.equal(opts.ca.trim(),new X509Certificate(ca).toString().trim());
  assert.deepEqual(data,{id:config.id,platform:'win32',
    actions:['status','lock','louder','quieter','mute','playPause','browser','vscode','terminal']});
  assert.equal(await f.next(null),null);
  assert.deepEqual(f.requests[1].data.result,result);
  assert.ok(!JSON.stringify(f.requests[1].data).includes(config.secret));
  await f.next(null);
  assert.equal(f.requests[2].data.result,undefined);
});

for(const platform of ['win32','darwin'])test(platform+' actions execute only fixed commands with shell disabled',async()=>{
  const f=fixture(platform);
  const actions=['lock','louder','quieter','mute','playPause','browser','vscode','terminal'];
  if(platform==='darwin')actions.push('xcode');
  for(const [index,action] of actions.entries()){
    const response=await f.next(job(action,index+1));
    assert.equal(response.ok,true,action);
    assert.equal(f.commands.length,index+1);
    const [file,args,opts]=f.commands[index];
    assert.equal(opts.shell,false);
    if(platform==='darwin')assert.match(file,/^\/usr\/bin\/(?:open|osascript)$/);
    else assert.ok(win32.isAbsolute(file)&&/\.exe$/i.test(file));
    assert.ok(!JSON.stringify([file,args]).includes(config.secret));
    if(!opts.detached)assert.ok(opts.timeout&&opts.windowsHide);
  }
  if(platform==='darwin'){
    assert.ok(f.requests[0].data.actions.includes('xcode'));
    assert.deepEqual(f.commands.at(-1)[1],['-b','com.apple.dt.Xcode']);
  }else{
    assert.match(f.commands[4][1].at(-1),/Press\(0xB3\)/);
    assert.deepEqual(f.commands[5][1],['about:blank']);
    assert.equal((await f.next(job('xcode',99))).ok,false);
  }
  for(const [i,bad] of ['__proto__','constructor','vscode --help','cmd.exe','shutdown','file:///private'].entries())
    assert.equal((await f.next(job(bad,110+i))).ok,false);
  assert.equal((await f.next({...job('terminal',125),args:['injected']})).ok,false);
  assert.equal(f.commands.length,actions.length);
});

test('interruptions preserve the last result; retrying a job and simultaneous polls never repeat a key',async()=>{
  const f=fixture();
  const first=await f.next(job('mute'));
  await assert.rejects(f.next(new Error('network')));
  f.responses.push(job('mute'));
  assert.deepEqual(await Promise.all([f.client.poll(),f.client.poll()]),[first,first]);
  assert.equal(f.commands.length,1);
  assert.equal(f.requests.length,3);
  assert.deepEqual(f.requests[1].data.result,first);
  assert.deepEqual(f.requests[2].data.result,first);
});

test('revocation, redirects, invalid jobs, oversized responses and cancellation fail closed',async()=>{
  const f=fixture();
  for(const status of [401,403])await assert.rejects(f.next(status),e=>e.fatal&&/연결/.test(e.message));
  for(const bad of [302,500,'{','x'.repeat(8200),{id:'bad',action:'lock'}])await assert.rejects(f.next(bad));
  f.responses.push(job('lock'));
  const stop=new AbortController();
  const task=f.client.poll(stop.signal);
  stop.abort();
  await assert.rejects(task);
  assert.equal(f.commands.length,0);
});

test('no environment details or command stderr can leak to the hub',async()=>{
  const f=fixture('win32',{run:async()=>{throw new Error('private details')},exists:()=>false});
  for(const [i,action] of ['browser','vscode','lock'].entries()){
    const result=await f.next(job(action,i+1));
    assert.equal(result.ok,false);
    assert.doesNotMatch(result.reply,/private|C:\\/);
  }
});
