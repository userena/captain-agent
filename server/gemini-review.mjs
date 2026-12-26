import {randomBytes} from 'node:crypto';
import {reviewReply,reviewText} from './phone-review.mjs';

// The laptop owner may transfer an answer from an existing conversation.
// A new round invalidates the previous ticket. No transcript goes to disk.
export function createGeminiReview({now=Date.now,ttl=150000}={}){
  let current;
  function settle(item,note){
    if(!item||item!==current)return;
    current=undefined;
    clearTimeout(item.timer);
    item.signal?.removeEventListener('abort',item.cancel);
    if(note)item.resolve(note);
    else item.reject(Error('제미나이 응답 미확인'));
  }
  async function active(item){
    if(!item||item!==current)return false;
    if(!await item.allowed()||item.signal?.aborted||now()>=item.until){
      settle(item);
      return false;
    }
    return item===current;
  }
  async function request(round,prompt,{allowed,signal}){
    const clean=await reviewText(prompt,1200);
    if(![1,2].includes(round)||!await allowed()||signal?.aborted||current)throw Error('검토를 시작할 수 없어요.');
    const item={...Promise.withResolvers(),id:randomBytes(16).toString('hex'),round,prompt:clean,
      until:now()+ttl,signal,allowed};
    current=item;
    item.cancel=()=>settle(item);
    item.timer=setTimeout(item.cancel,ttl);
    signal?.addEventListener('abort',item.cancel,{once:true});
    return item.promise;
  }
  async function handle(data){
    const item=current;
    if(data.op==='receive'&&Object.keys(data).length===1){
      if(!await active(item))return {};
      return {id:item.id,round:item.round,prompt:item.prompt};
    }
    if(data.op!=='submit'||Object.keys(data).length!==3||!item||item.id!==data.id)throw Error('검토 요청을 다시 확인해 주세요.');
    const note=await reviewReply(item.round,data.text);
    if(!await active(item)||current!==item)throw Error('이미 마감한 검토예요.');
    settle(item,note);
    return {ok:true};
  }
  return {request,handle,close:()=>settle(current)};
}
