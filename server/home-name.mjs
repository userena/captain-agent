import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import dns from 'dns-packet';
import {isNeighbor,wifiNetwork} from './network.mjs';

const group='224.0.0.251',port=5353,ttl=30;
const unavailable=()=>new Error('집 Wi-Fi에서 고정 이름을 사용할 수 없어요.');

// Keep packet sizes and all four section counts bounded before decoding UDP.
function parse(bytes){
  if(bytes.length<12||bytes.length>4096)return;
  for(let i=4;i<12;i+=2)if(bytes.readUInt16BE(i)>32)return;
  try{
    const message=dns.decode(bytes);
    if(dns.decode.bytes===bytes.length&&message.opcode==='QUERY'&&message.rcode==='NOERROR')return message;
  }catch{/* Ignore unrelated or malformed traffic on the shared multicast group. */}
}

// A single private mDNS hostname, no DNS-SD service catalogue or device details.
// Only the selected Wi-Fi interface joins the group and sends multicast replies.
export async function advertiseHomeName({name,network,active},{
  makeSocket=createSocket,current=wifiNetwork,now=()=>performance.now(),wait=pause
}={}){
  if(typeof name!=='string'||!/^captain-[a-f0-9]{12}\.local$/.test(name)||
     !isNeighbor(network?.address,network))throw unavailable();
  const {address,netmask,mac,name:adapter}=network;
  function allowed(){
    try{
      const nic=current();
      return nic?.address===address&&nic.netmask===netmask&&nic.name===adapter&&nic.mac===mac&&active()===true;
    }catch{return false}
  }
  if(!allowed())throw unavailable();
  const record={name,type:'A',class:'IN',data:address,ttl};
  const probe=dns.encode({type:'query',questions:[{name,type:'ANY'}],authorities:[record]});
  const answer=dns.encode({type:'response',flags:dns.AUTHORITATIVE_ANSWER,answers:[{...record,flush:true}]});
  const socket=makeSocket({type:'udp4',reuseAddr:true});
  let closed=false,probing=true,repeat,last=-Infinity;
  function close(){
    if(closed)return;
    closed=true;
    clearTimeout(repeat);
    socket.off('message',receive);
    try{socket.close()}catch{/* Already unbound. */}
  }
  function send(packet){
    if(closed)return;
    if(!allowed())return close();
    try{socket.send(packet,port,group,error=>{if(error)close()})}
    catch{close()}
  }
  function announce(){
    if(now()-last<1000)return;
    last=now();
    send(answer);
  }
  const owns=rr=>rr.name.toLowerCase()===name&&rr.type==='A'&&rr.class==='IN';
  function receive(bytes,peer){
    if(closed||peer.port!==port||!isNeighbor(peer.address,network))return;
    const message=parse(bytes);
    if(!message)return;
    // Known answers in queries may be stale after DHCP. Only another owner's
    // announcement or a competing probe should make us yield a name.
    const claims=message.type==='response'?message.answers:message.authorities;
    if(claims.some(rr=>owns(rr)&&rr.ttl&&rr.data!==address))return close();
    if(probing||message.type!=='query'||now()-last<1000)return;
    // dns-packet 5.x represents IN with the mDNS QU bit as UNKNOWN_32769.
    // Never send to a requester-supplied destination. Only multicast our A.
    if(!message.questions.some(q=>q.name.toLowerCase()===name&&
       (q.class==='IN'||q.class==='UNKNOWN_32769')&&(q.type==='A'||q.type==='ANY')))return;
    if(message.answers.some(rr=>owns(rr)&&rr.data===address&&rr.ttl>=ttl/2))return;
    announce();
  }
  socket.on('error',close);
  socket.on('close',close);
  try{
    const ready=once(socket,'listening');
    socket.bind(port,'0.0.0.0');
    await ready;
    socket.unref();
    socket.setMulticastInterface(address);
    socket.setMulticastTTL(255);
    socket.addMembership(group,address);
    socket.on('message',receive);
    // RFC 6762 §8. Probe before publishing, then refresh stale address caches
    // with two announcements. No periodic broadcast while the address is idle.
    await wait(Math.floor(Math.random()*251));
    for(let i=0;i<3;i++){
      send(probe);
      if(closed)throw unavailable();
      await wait(250);
    }
    probing=false;
    announce();
    if(closed)throw unavailable();
    repeat=setTimeout(announce,1000);
    repeat.unref();
    return {close,get closed(){return closed}};
  }catch{
    close();
    throw unavailable();
  }
}
