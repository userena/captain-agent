import {randomUUID} from 'node:crypto';
import {isNeighbor} from './network.mjs';

// The OS receives /s /t 0 only after a separate, time-limited confirmation.
// Dropping the client midway leaves no scheduled shutdown on Windows.
export function powerGuard(clock=Date.now) {
  const pending=new Map();
  return (request,client='owner')=>{
    const now=clock();
    for (const [ticket,{start}] of pending) if(now-start>=90000)pending.delete(ticket);
    if(request.ticket===undefined){
      // A second request replaces this client's earlier confirmation.
      for(const [ticket,info] of pending)if(info.client===client)pending.delete(ticket);
      if(pending.size>=128)throw new Error('종료 요청이 많아요. 잠시 후 다시 시도해 주세요.');
      const ticket=randomUUID();
      pending.set(ticket,{start:now,client});
      return {type:'confirmShutdown',ticket,seconds:15};
    }
    const issued=pending.get(request.ticket);
    if(!issued||issued.client!==client)throw new Error('종료를 요청한 기기에서 다시 확인해 주세요.');
    pending.delete(request.ticket);
    if(now-issued.start<15000||request.route!=='device'||request.confirm!==true)
      throw new Error('종료 확인이 만료되었어요. 다시 요청해 주세요.');
    return null;
  };
}

export function wakeInfo(network){
  if(!network||!isNeighbor(network.address,network)||!/^([\da-f]{2}:){5}[\da-f]{2}$/i.test(network.mac))return null;
  const masks=network.netmask.split('.');
  const broadcast=network.address.split('.').map((b,i)=>Number(b)|(255^Number(masks[i]))).join('.');
  return {mac:network.mac.toUpperCase(),address:network.address,broadcast,port:9};
}
