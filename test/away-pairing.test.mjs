import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRegistry,tailnet} from '../server/away-devices.mjs';
import {checkConnect,foreground} from '../tools/captain-pipeline.mjs';

const address=n=>[100,90,1,n].join('.');
const host=['sample','example','ts','net'].join('.');
const peer=(n,OS='iOS')=>({ID:'peer'+n,UserID:7,Online:true,OS,TailscaleIPs:[address(n)]});
function network(peers,CertDomains=[host]){
  return tailnet({Self:{ID:'local',UserID:7,DNSName:host+'.',Online:true},User:{7:{LoginName:'owner@example.invalid'}},
    BackendState:'Running',CertDomains,Peer:{...peers}});
}

test('pairing without an address needs exactly one eligible peer of the requested OS',()=>{
  const net=network([peer(1),peer(2,'macOS'),{...peer(3),UserID:8},{...peer(4),Online:false}]);
  for(const slot of ['ipad1','ipad2','phone']){
    assert.ok(net.pairingIdentity(slot));
    assert.equal(net.pairingIdentity(slot),net.identity(address(1)));
    assert.equal(net.pairingIdentity(slot,address(2)),null);
  }
  assert.equal(net.pairingIdentity('macbook'),net.identity(address(2)));
  assert.equal(net.pairingIdentity('macbook',address(1)),null);
  for(const slot of ['windows','unknown','constructor'])assert.equal(net.pairingIdentity(slot),null);
  const multiple=network([peer(1),peer(2),peer(3,'macOS'),peer(4,'macOS')]);
  for(const slot of ['ipad1','ipad2','phone','macbook'])assert.equal(multiple.pairingIdentity(slot),null);
  assert.equal(multiple.pairingIdentity('phone',address(2)),multiple.identity(address(2)));
  assert.equal(multiple.pairingIdentity('macbook',address(3)),multiple.identity(address(3)));
  assert.equal(network([peer(1),peer(1)]).pairingIdentity('phone',address(1)),null);
});

test('missing, expired, tagged, shared or offline peers cannot be selected, even explicitly',()=>{
  assert.equal(network([]).pairingIdentity('phone'),null);
  for(const change of [{OS:'Linux'},{OS:null},{Online:false},{Expired:true},{Tags:['tag']},{ShareeNode:true},
    {UserID:8},{AltSharerUserID:2},{ID:'local'},{ID:''},{TailscaleIPs:[]},{TailscaleIPs:['bad']}]){
    const net=network([{...peer(1),...change}]);
    assert.equal(net.pairingIdentity('phone'),null);
    assert.equal(net.pairingIdentity('phone',address(1)),null);
  }
});

test('registration never moves a pending or occupied peer to a different slot',()=>{
  const net=network([peer(1),peer(2)]);
  const first=net.pairingIdentity('ipad1',address(1));
  const second=net.pairingIdentity('ipad2',address(2));
  const registry=createRegistry();
  const pin=registry.issue('ipad1',first);
  for(let i=0;i<2;i++){
    assert.throws(()=>registry.issue('ipad2',first));
    assert.throws(()=>registry.issue('ipad1',second));
    if(!i)assert.ok(registry.pair(pin,first));
  }
  assert.deepEqual(registry.active(),['ipad1']);
  registry.revoke('ipad1');
  assert.ok(registry.issue('ipad2',first));
});

test('connect requires a matching certificate domain, free ports and empty Serve configuration',async()=>{
  for(const domains of [[],null,['other.'+host]])await assert.rejects(checkConnect(network([],domains),assert.fail),/HTTPS/);
  const net=network([],[host.toUpperCase()+'.']);
  const mock=(listeners,config)=>async(file,args,options)=>{
    assert.equal(options.shell,false);
    if(file.endsWith('powershell.exe')){
      assert.ok(args.includes('-NonInteractive'));
      assert.match(args.at(-1),/443,4380,4381/);
      return {stdout:listeners};
    }
    assert.deepEqual(args,['serve','status','--json']);
    return {stdout:config};
  };
  await checkConnect(net,mock('free\r\n','{}\n'));
  await assert.rejects(checkConnect(net,mock('busy','{}')),/포트/);
  await assert.rejects(checkConnect(net,async()=>{throw Error('unavailable')}),/포트/);
  for(const config of ['','null','[]','bad','{"TCP":{}}','{"Web":{}}','{"Foreground":{}}','{"AllowFunnel":{}}'])
    await assert.rejects(checkConnect(net,mock('free',config)),/중계 설정/);
});

function foregroundMock(){
  const events=new EventEmitter(),child=new EventEmitter();
  let closed=false,kills=0;
  const tty={close:()=>{closed=true}};
  const end=()=>{child.exitCode=1;child.emit('close',1)};
  Object.assign(child,{exitCode:null,signalCode:null,kill(){kills++;child.killed=true;end()}});
  const stop=foreground(tty,(exe,args,options)=>{
    assert.ok(exe.endsWith('tailscale.exe'));
    assert.deepEqual(args,['serve','http://127.0.0.1:4380']);
    assert.equal(options.shell,false);
    assert.equal(options.detached,false);
    assert.equal(options.stdio[0],'ignore');
    return child;
  },events);
  return {events,stop,end,kills:()=>kills,closed:()=>closed};
}
test('foreground Serve stops on console shutdown and closes registration if its child exits',async()=>{
  for(const signal of ['SIGINT','SIGTERM','SIGHUP','SIGBREAK']){
    const mock=foregroundMock();
    mock.events.emit(signal);
    assert.equal(mock.closed(),true);
    await mock.stop();
    assert.equal(mock.kills(),1);
    assert.deepEqual(mock.events.eventNames(),[]);
  }
  const mock=foregroundMock();
  mock.end();
  assert.equal(mock.closed(),true);
  await assert.rejects(mock.stop(),/종료/);
  assert.equal(mock.kills(),0);
});
