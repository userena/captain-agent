import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import test from 'node:test';
import {createControlStatus} from '../server/control-status.mjs';
import {handler} from '../server/http.mjs';

const cli=resolve('fixture','packaged codex.exe');
const ready={configured:true,computerUse:'enabled'};
const missing={configured:false,computerUse:'unknown'};

test('the only subprocess lists CLI features, with a timeout and bounded output',async t=>{
  let connected=false;
  const run=t.mock.fn(async()=>({stdout:'private\r\ncomputer_use_beta stable false\r\n  computer_use\tstable   true\r\n',stderr:'private'}));
  const status=createControlStatus({cli,run,hasThread:()=>connected});
  assert.deepEqual(await status(),{...ready,configured:false});
  connected=true;
  assert.deepEqual(await status(),ready);
  connected=false;
  assert.deepEqual(await status(),{...ready,configured:false});
  assert.equal(run.mock.callCount(),1);
  const [file,args,options]=run.mock.calls[0].arguments;
  assert.equal(file,cli);
  assert.deepEqual(args,['features','list']);
  assert.equal(options.shell,false);
  assert.equal(options.windowsHide,true);
  assert.ok(options.timeout>0&&options.timeout<=5000);
  assert.ok(options.maxBuffer>0&&options.maxBuffer<=65536);
});

test('unavailable binaries and ambiguous or unrelated output do not imply support',async t=>{
  const run=t.mock.fn();
  const hasThread=()=>true;
  assert.deepEqual(await createControlStatus({cli:null,run,hasThread})(),missing);
  assert.equal((await createControlStatus({cli:'codex',run,hasThread})()).computerUse,'unknown');
  assert.equal(run.mock.callCount(),0);
  for(const stdout of [undefined,'', 'computer_use stable yes','other stable true','computer_use stable false true',
    'computer_use stable true\ncomputer_use stable false','private computer_use stable true']){
    const status=createControlStatus({cli,hasThread,run:async()=>({stdout})});
    assert.deepEqual(await status(),{configured:true,computerUse:'unknown'});
  }
});

test('overlapping readers share one probe and even a failed probe is cached for one minute',async t=>{
  let clock=0;
  const run=t.mock.fn(async()=>{
    if(clock<60000)throw new Error('private CLI diagnostic');
    return {stdout:'computer_use   stable   false'};
  });
  const status=createControlStatus({cli,hasThread:()=>true,now:()=>clock,run});
  const initial=await Promise.all(Array.from({length:12},()=>status()));
  for(const value of initial)assert.deepEqual(value,{configured:true,computerUse:'unknown'});
  clock=59999;
  await status();
  assert.equal(run.mock.callCount(),1);
  clock++;
  assert.deepEqual(await status(),{configured:true,computerUse:'disabled'});
  assert.equal(run.mock.callCount(),2);
});

// Synthetic HTTP request objects only. No sockets or actual task runners.
async function request(controlStatus,{owner=false,secure=true,auto=true,verified=true,paired=false,origin,method='POST'}={}){
  const network=owner?undefined:{address:'192.168.1.5',netmask:'255.255.255.0'};
  const host=(network?.address??'127.0.0.1')+':4377';
  const handle=handler({network,controlStatus,access:{verify:()=>paired,client:()=>paired?'legacy':null},
    automatic:()=>typeof auto==='function'?auto():auto,verifyHome:async()=>verified});
  const req={method,url:'/api/control-status',socket:{remoteAddress:owner?'127.0.0.1':'192.168.1.7',localPort:4377,encrypted:secure},
    headers:{host,origin:origin??(secure?'https://':'http://')+host,'content-type':'application/json','x-captain-agent':'1'},
    async *[Symbol.asyncIterator](){yield Buffer.from('{"owner":true,"cli":"other","thread":"private","args":["queue"]}')}
  };
  const result={};
  await handle(req,{setHeader(name){assert.notEqual(name.toLowerCase(),'set-cookie')},
    writeHead(code){result.code=code},end(raw){result.body=JSON.parse(raw)}});
  return result;
}

test('owner and authorized home clients receive only the status fields; payload cannot affect the probe',async t=>{
  const read=t.mock.fn(async()=>({...ready,stdout:'private',thread:'private',token:'private'}));
  for(const options of [{owner:true},{secure:false},{secure:true},{paired:true,auto:false}]){
    assert.deepEqual(await request(read,options),{code:200,body:ready});
  }
  for(const call of read.mock.calls)assert.deepEqual(call.arguments,[]);
  assert.deepEqual((await request(async()=>({configured:'true',computerUse:'private'}))).body,missing);
});

test('network and origin checks precede the probe and revocation suppresses an in-flight result',async t=>{
  const read=t.mock.fn(async()=>ready);
  for(const [options,code] of [[{auto:false},401],[{verified:false},403],[{origin:'https://example.invalid'},403],[{method:'GET'},404]]){
    assert.equal((await request(read,options)).code,code);
  }
  assert.equal(read.mock.callCount(),0);
  let allowed=true;
  const result=await request(async()=>{allowed=false;return ready},{auto:()=>allowed});
  assert.equal(result.code,401);
  assert.equal(result.body.computerUse,undefined);
});
