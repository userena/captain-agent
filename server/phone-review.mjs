import {randomBytes} from 'node:crypto';
import {lstat,mkdir,readFile,readdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {createPipeline} from './pipeline.mjs';
import {createRegistry} from './away-devices.mjs';
import {privacyKinds} from './git-privacy.mjs';

const validate=createPipeline({ask:async()=>{}});
export async function reviewText(value,max=240){
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\r\n@]|https?:|[a-zA-Z0-9_-]{32,}/i.test(value)||privacyKinds(value).length)throw Error('검토 길이와 민감 정보 포함 여부를 확인해 주세요.');
  await validate({project:'dusklet',task:value});
  return value.trim();
}
export async function reviewReply(round,text){
  const note=await reviewText(text,round===1?160:240);
  if(round===2&&!/^\[(진행|보류|질문)\] +\S/.test(note))throw Error('검토 판단을 붙여 주세요.');
  return note;
}

// The desktop and the authenticated away page run in separate processes.
// Each round has its own single-use reply file. Never read a previous round.
export function createPhoneReview({directory=fileURLToPath(new URL('../.local/',import.meta.url)),now=Date.now,sleep=wait}={}){
  const folder=join(directory,'phone-review');
  const filename=(id,type)=>join(folder,id+'.'+type);
  const ttl=150000;
  async function prepare(){
    for(const path of [directory,folder]){
      await mkdir(path,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e});
      if(!(await lstat(path)).isDirectory())throw Error('검토 위치 확인 필요');
    }
  }
  async function load(path){
    const info=await lstat(path);
    if(!info.isFile()||info.nlink!==1||info.size>8192)throw Error('검토 자료 확인 필요');
    return JSON.parse(await readFile(path,'utf8'));
  }
  async function ready(){
    try{
      if(!(await lstat(directory)).isDirectory())return false;
      const saved=await load(join(directory,'away-devices.json'));
      return createRegistry({saved,now}).active().includes('phone');
    }catch{return false}
  }
  async function clear(id){
    for(const type of ['request','reply'])await unlink(filename(id,type)).catch(()=>{});
  }
  async function receive(){
    await prepare();
    for(const name of await readdir(folder)){
      if(!/^[a-f0-9]{32}\.request$/.test(name))continue;
      const id=name.slice(0,32);
      const item=await load(join(folder,name)).catch(()=>null);
      if(!item||item.id!==id||![1,2].includes(item.round)||!Number.isSafeInteger(item.until))continue;
      if(item.until<=now()){await clear(id);continue}
      if(item.until>now()+ttl||await lstat(filename(id,'reply')).catch(()=>null))continue;
      return {id,round:item.round,prompt:await reviewText(item.prompt,1200)};
    }
    return {};
  }
  async function submit(id,text){
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw Error('잘못된 검토 요청');
    const pending=await receive();
    if(pending.id!==id)throw Error('종료된 검토 요청');
    const note=await reviewReply(pending.round,text);
    await writeFile(filename(id,'reply'),JSON.stringify({id,note}),{flag:'wx',mode:0o600});
    return {ok:true};
  }
  async function request(round,prompt,{allowed,signal}){
    const id=randomBytes(16).toString('hex');
    const until=now()+ttl;
    if(![1,2].includes(round)||signal?.aborted||!await allowed())throw Error('중단');
    const item={id,round,prompt:await reviewText(prompt,1200),until};
    await prepare();
    await writeFile(filename(id,'request'),JSON.stringify(item),{flag:'wx',mode:0o600});
    try{
      while(now()<until&&!signal?.aborted&&await allowed()){
        const result=await load(filename(id,'reply')).catch(()=>null);
        if(result?.id===id&&now()<until&&!signal?.aborted&&await allowed())return reviewText(result.note);
        await sleep(1200,undefined,{signal});
      }
      throw Error('휴대폰 응답 미확인');
    }finally{await clear(id)}
  }
  return {request,receive,submit,ready};
}
