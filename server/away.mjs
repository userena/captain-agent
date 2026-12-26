import {readFile} from 'node:fs/promises';
import {devices, localMachine} from './away-devices.mjs';
import {createPipeline} from './pipeline.mjs';
import {createPhoneReview} from './phone-review.mjs';

const assets = new Map([['/',['away.html','text/html']],['/away.css',['away.css','text/css']],['/away.js',['away.js','text/javascript']]]);
const routes = new Set(['/api/state','/api/activity','/api/pair','/api/logout','/api/run','/api/phone-review']);

async function payload(req) {
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
    if ((length+=chunk.length)>8192) throw new Error();
    chunks.push(chunk);
  }
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error();
  return value;
}

export function createWorkspace({registry,discover,space,now=Date.now,phoneReview=createPhoneReview()}) {
  let running=false;
  let progress,expires=0;
  function activity(slot){
    return {devices:registry.presence(slot),review:progress&&now()<expires?progress:{phase:'idle'}};
  }
  const rates=new Map();
  function limit(id,kind,cap) {
    const key=id+'/'+kind;
    const time=now();
    for (const [k,v] of rates) if (v.until<=time) rates.delete(k);
    if (!rates.has(key)) {
      if (rates.size>=256) return false;
      rates.set(key,{count:0,until:time+60000});
    }
    return ++rates.get(key).count<=cap;
  }
  // Two distinct listeners. Neither shares the Captain desktop owner handler.
  return function handler({network,authority}={}) {
    return async function handle(req,res) {
      const h=req.headers;
      const host=network?authority:'127.0.0.1:'+req.socket.localPort;
      const origin=(network?'https://':'http://')+host;
      const send=(status,body)=> {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
        res.end(JSON.stringify(body));
      };
      const fail=status=>send(status,{error:'요청을 완료하지 못했어요.'});
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
      res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
      if (req.socket.remoteAddress!=='127.0.0.1' || h.host!==host ||
          (h.origin && h.origin!==origin) || (!network && Object.keys(h).some(k=>/^(?:forwarded|x-forwarded-|tailscale-)/.test(k)))) return fail(403);
      const path=req.url;
      const get=req.method==='GET' && assets.has(path);
      if (!get && (req.method!=='POST' || !routes.has(path))) return fail(404);
      if (!get && (h.origin!==origin || h['x-captain-agent']!=='1' || h['content-type']!=='application/json')) return fail(403);
      const identity=async()=>network?(await network()).authenticate(h):localMachine;
      try {
        if (!limit('all','requests',180)) return fail(429);
        const id=await identity();
        if (!id) return fail(403);
        if (get) {
          const [file,type]=assets.get(path);
          const body=await readFile(new URL('../public/'+file,import.meta.url));
          res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
          return res.end(body);
        }
        if (!limit(id,'requests',45)) return fail(429);
        let data;
        try { data=await payload(req); } catch { return fail(400); }
        if (path==='/api/pair') {
          if (!limit(id,'codes',8)) return fail(429);
          if (await identity()!==id) return fail(403);
          const cookie=registry.pair(data.code,id);
          if (!cookie) return fail(401);
          res.setHeader('Set-Cookie',cookie);
          return send(200,{ok:true});
        }
        const slot=registry.client(id,h.cookie);
        if (!slot) return fail(401);
        const authorized=async()=> !res.destroyed && await identity()===id &&
          registry.client(id,h.cookie)===slot;
        if (path==='/api/logout') {
          registry.revoke(slot);
          res.setHeader('Set-Cookie',registry.clear(id));
          return send(200,{ok:true});
        }
        if (path==='/api/phone-review') {
          if(slot!=='phone'||!await authorized())return fail(403);
          if(!limit(id,'phone-review',10))return fail(429);
          if(data.op==='receive'&&Object.keys(data).length===1){
            const {id:ticket,round,prompt}=await phoneReview.receive();
            return await authorized()?send(200,ticket?{id:ticket,round,prompt}:{}):fail(401);
          }
          if(data.op!=='submit'||Object.keys(data).length!==3||typeof data.id!=='string'||
            !/^[a-f0-9]{32}$/.test(data.id)||typeof data.text!=='string'||!data.text.trim()||data.text.length>240||/[\r\n]/.test(data.text))return fail(400);
          const result=await phoneReview.submit(data.id,data.text);
          if(!await authorized())return fail(401);
          return result?.ok===true?send(200,{ok:true}):fail(409);
        }
        if (path==='/api/activity') {
          if(Object.keys(data).length)return fail(400);
          return await authorized()?send(200,activity(slot)):fail(401);
        }
        if (path==='/api/state') {
          const {available}=await discover();
          const freeMiB=Math.floor((await space())/1048576);
          return await authorized()?send(200,{device:devices[slot],phoneReview:slot==='phone',available,freeMiB,activity:activity(slot)}):fail(401);
        }
        if (data.confirm!==true || Object.keys(data).some(k=>!['project','task','confirm'].includes(k))) return fail(400);
        if (running) return fail(409);
        if (!limit(id,'runs',3)) return fail(429);
        running=true;
        let started=false;
        const stop=new AbortController();
        const abort=()=>stop.abort();
        res.once('close',abort);
        try {
          const codexOnly=data.project==='dusklet-codex';
          const pipeline=createPipeline({...await discover(),codexOnly});
          const project=codexOnly?'dusklet':data.project, task=data.task;
          let plan;
          try {plan=await pipeline({project,task});} catch {return fail(400);}
          if (plan.missing.length) return fail(409);
          let stage=0;
          const result=await pipeline({project,task,confirm:true,signal:stop.signal,
            onStage:async()=>{
              if (!await authorized())return stop.abort();
              started=true;
              progress={phase:'running',stage:++stage,total:plan.stages.length};
              expires=Infinity;
            }});
          if (!await authorized()) return fail(401);
          progress={phase:'completed'};
          expires=now()+600000;
          return send(200,{state:result.state,final:result.final});
        } catch {
          return fail(stop.signal.aborted?401:503);
        } finally {
          if(started&&progress.phase==='running'){
            progress={phase:'stopped'};
            expires=now()+600000;
          }
          res.off('close',abort);
          running=false;
        }
      } catch {return fail(503);}
    };
  };
}
