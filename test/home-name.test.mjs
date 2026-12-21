import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import dns from 'dns-packet';
import {advertiseHomeName} from '../server/home-name.mjs';

const name='captain-0123456789ab.local';
const network={name:'Wi-Fi',address:'192.168.8.20',netmask:'255.255.255.0',mac:'02:00:00:00:00:01'};
const peer={address:'192.168.8.25',port:5353};
const host={name,type:'A',data:network.address,ttl:30};
const query=(q={},answers=[])=>dns.encode({type:'query',questions:[{name,type:'A',...q}],answers});
const conflict=dns.encode({type:'response',answers:[{...host,data:peer.address}]});
function fixture(t){
  const env={active:true,nic:{...network},time:0,sent:[],waits:[]};
  const socket=Object.assign(new EventEmitter(),{
    bind(port,address){env.bind=[port,address];this.emit('listening')},
    setMulticastInterface(address){env.outgoing=address},
    setMulticastTTL(ttl){env.ttl=ttl},
    addMembership(group,address){env.membership=[group,address]},
    send(data,port,address,done){env.sent.push({data:dns.decode(data),address,port});done()},
    close(){env.stopped=true;this.emit('close')},unref(){}
  });
  const receive=(bytes=query(),sender=peer)=>socket.emit('message',bytes,sender);
  async function start(overrides={}){
    const client=await advertiseHomeName({name,network,active:()=>env.active,...overrides},{
      makeSocket:opts=>{env.options=opts;return socket},
      current:()=>env.nic,now:()=>env.time,
      wait:async delay=>{env.waits.push(delay);env.duringProbe?.(receive)}
    });
    t.after(client.close);
    env.time+=1000;
    return client;
  }
  return {start,env,socket,receive};
}

test('only the home interface probes the alias then sends a cache-flushing A record',async t=>{
  const {start,env,receive}=fixture(t);
  const client=await start();
  assert.deepEqual(env.options,{type:'udp4',reuseAddr:true});
  assert.deepEqual(env.bind,[5353,'0.0.0.0']);
  assert.equal(env.outgoing,network.address);
  assert.deepEqual(env.membership,['224.0.0.251',network.address]);
  assert.equal(env.ttl,255);
  assert.deepEqual(env.waits.slice(1),[250,250,250]);
  assert.deepEqual(env.sent.map(({data})=>data.type),['query','query','query','response']);
  assert.deepEqual(env.sent[0].data.questions,[{name,type:'ANY',class:'IN'}]);
  const qu=query({name:name.toUpperCase()});
  qu[qu.length-2]|=128;
  receive(qu);
  for(let i=0;i<20;i++)receive();
  assert.equal(env.sent.length,5);
  env.time+=1000;
  receive(query({type:'ANY'}));
  assert.equal(env.sent.length,6);
  for(const {address,port,data} of env.sent){
    assert.equal(address,'224.0.0.251');
    assert.equal(port,5353);
    if(data.type==='response'){
      assert.equal(data.flag_aa,true);
      assert.deepEqual(data.answers,[{...host,class:'IN',flush:true}]);
      assert.deepEqual(data.additionals,[]);
    }
  }
  client.close();
  env.time+=1000;
  receive();
  assert.equal(client.closed,true);
  assert.equal(env.sent.length,6);
});

test('ignores invalid packets, off-link traffic, other names and fresh known answers',async t=>{
  const {start,env,receive}=fixture(t);
  await start();
  for(const ip of ['192.168.8.255','192.168.9.25','127.0.0.1'])receive(query(),{...peer,address:ip});
  receive(query(),{...peer,port:9876});
  const excessive=query();
  excessive.writeUInt16BE(65535,6);
  for(const packet of [Buffer.alloc(3),Buffer.alloc(4097),excessive,query().subarray(0,25),
    query({name:'other.local'}),query({type:'PTR'}),query({type:'AAAA'}),query({class:'CH'}),
    query({},[host]),dns.encode({type:'response',questions:[{name,type:'A'}]})])receive(packet);
  assert.equal(env.sent.length,4);
  receive(query({},[{...host,data:'192.168.8.19'}]));
  assert.equal(env.sent.length,5);
});

test('an invalid name, wrong interface or absent authorization never binds a socket',async t=>{
  const {start,env}=fixture(t);
  for(const alias of ['captain.local','user.example.com',name+'\n',name+'.example',{}])
    await assert.rejects(start({name:alias}));
  env.nic={...network,name:'Ethernet'};
  await assert.rejects(start());
  env.nic=network;
  env.active=false;
  await assert.rejects(start());
  assert.equal(env.bind,undefined);
});

test('a changed binding, revoked authorization or address conflict stops publication',async t=>{
  for(const change of ['address','mac','active','conflict','socketError']){
    const {start,env,socket,receive}=fixture(t);
    const client=await start();
    if(change==='conflict')receive(conflict);
    else if(change==='socketError')socket.emit('error',new Error('port unavailable'));
    else if(change==='active')env.active=false;
    else env.nic[change]='changed';
    receive();
    assert.equal(env.sent.length,4);
    assert.equal(env.stopped,true);
    assert.equal(client.closed,true);
  }
});

test('probe conflict and bind failure cancel initialization without advertising',async t=>{
  const {start,env}=fixture(t);
  env.duringProbe=receive=>receive(conflict);
  await assert.rejects(start(),/Wi-Fi/);
  assert.equal(env.sent.length,0);
  const blocked=fixture(t);
  blocked.socket.bind=function(){this.emit('error',new Error('private OS detail'))};
  await assert.rejects(blocked.start(),/Wi-Fi/);
  assert.equal(blocked.env.stopped,true);
});
