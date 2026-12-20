import {randomBytes,randomUUID} from 'node:crypto';
import {isIPv4} from 'node:net';

const activeMs=12000, commandMs=10000, sessionMs=15*60000;
const valid=(s,n)=>typeof s==='string' && !!s.trim() && s.length<=n && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s);
const actions=['character','dashboard','chime','speak'];
const fields={
  join:['name'], poll:['session'], leave:['session'], pause:['session'],
  send:['session','target','action','text','requestId'], ack:['session','id','ok'],
};

// Caller identities come exclusively from the authenticated HTTP connection.
// A public screen ID cannot serve as either an identity or a tab's private session.
export function createCompanion({now=Date.now}={}){
  const personal=group(now,false),home=group(now,true);
  return {request:personal.request,home:home.request,resetHome:home.reset,
    reset(){personal.reset();home.reset()}};
}

// The HTTP handler selects a group, never the posted data. Separate maps
// isolate names, quotas, device discovery, commands and acknowledgements.
function group(now,home){
  const screens=new Map();
  function finish(screen,state){
    if(!screen.pending)return;
    screen.pending.receipt.state=state;
    screen.pending=null;
  }
  function remove(screen){
    finish(screen,'expired');
    for(const other of screens.values())if(other.pending?.sender===screen.id)finish(other,'expired');
    screens.delete(screen.caller);
  }
  function request(data,caller){
    const allowed=typeof caller==='string'&&(home?caller.startsWith('guest:')&&isIPv4(caller.slice(6)):
      caller==='owner'||/^[a-f0-9]{64}$/i.test(caller));
    if(!allowed)throw new Error('이 화면의 연결 상태를 다시 확인해 주세요.');
    caller=caller.toLowerCase();
    const op=data?.op;
    if(typeof op!=='string'||!Object.hasOwn(fields,op)||Object.keys(data).some(k=>k!=='op'&&!fields[op].includes(k)))
      throw new Error('지원하지 않는 화면 요청이에요.');
    const time=now();
    const online=screen=>screen.until>time;
    for(const screen of screens.values()){
      if(screen.seen+sessionMs<=time||home&&!online(screen)){remove(screen);continue}
      if(screen.pending&&(!online(screen)||screen.pending.expires<=time))finish(screen,'expired');
      for(const [id,at] of screen.requests)if(time-at>=60000)screen.requests.delete(id);
    }
    let me=screens.get(caller);
    if(op==='join'){
      if(!valid(data.name,24))throw new Error('기기 이름을 1~24자로 적어 주세요.');
      const name=data.name.trim();
      if([...screens.values()].some(s=>s!==me&&online(s)&&s.name===name))throw new Error('다른 화면과 구분할 수 있는 이름을 적어 주세요.');
      if(!me&&screens.size>=32)throw new Error('참여 중인 기기가 많아요. 다른 화면에서 참여를 해제해 주세요.');
      if(me)remove(me);
      me={caller,id:randomUUID(),session:randomBytes(24).toString('hex'),name,requests:new Map()};
      screens.set(caller,me);
    }else if(!me||data.session!==me.session){
      return {joined:false,devices:[],reply:'참여가 끝났어요. 이 화면에서 다시 참여해 주세요.'};
    }
    if(op==='leave'||home&&op==='pause'){
      remove(me);
      return {joined:false,devices:[],reply:'이 화면의 참여를 해제했어요.'};
    }
    if(op==='pause'){
      me.until=time;
      finish(me,'expired');
      return {joined:true};
    }
    if(op==='send'){
      const {target,action,text,requestId}=data;
      if(!online(me))throw new Error('이 화면의 연결을 다시 확인해 주세요.');
      if(!actions.includes(action)||home&&action==='speak'||!valid(requestId,64)||!/^[a-f0-9-]{16,64}$/i.test(requestId)||
        (action==='speak'?!valid(text,120):text!==undefined))throw new Error('화면 동작과 읽어 줄 내용을 확인해 주세요.');
      if(!me.requests.has(requestId)){
        const to=[...screens.values()].find(s=>s.id===target&&online(s)&&s!==me);
        if(!to)throw new Error('참여 중인 다른 화면을 선택해 주세요.');
        if(to.pending||me.receipt?.state==='pending')throw new Error('먼저 보낸 동작의 수신 확인을 기다려 주세요.');
        if(me.requests.size>=20)throw new Error('요청이 많아요. 잠시 후 다시 보내 주세요.');
        me.requests.set(requestId,time);
        me.receipt={id:randomUUID(),name:to.name,action,state:'pending'};
        to.pending={receipt:me.receipt,sender:me.id,from:me.name,expires:time+commandMs,
          ...(action==='speak'?{text:text.trim()}:{})};
      }
    }
    if(op==='ack'&&me.pending&&me.pending.receipt.id===data.id&&typeof data.ok==='boolean'){
      finish(me,data.ok?'received':'failed');
    }
    // An acknowledgement can arrive after the page has been hidden.
    if(op==='poll'||op==='join'){
      me.seen=time;
      me.until=time+activeMs;
    }
    const devices=[...screens.values()].filter(s=>s!==me&&online(s)).map(({id,name})=>({id,name}));
    const result={joined:true,id:me.id,name:me.name,devices};
    if(op==='join')result.session=me.session;
    if(me.receipt)result.receipt={...me.receipt};
    if(op==='poll'&&me.pending){
      const {receipt:{id,action},from,text,expires}=me.pending;
      result.command={id,action,from,remainingMs:expires-time,...(text?{text}:{})};
    }
    return result;
  }
  return {request,reset:()=>screens.clear()};
}
