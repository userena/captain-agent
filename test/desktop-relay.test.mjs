import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopRelay } from '../server/desktop-relay.mjs';
import { youtubeTask } from '../server/youtube.mjs';

const owner='owner', visitor='guest:tablet';
const dotUrl='https://chatgpt.com/dots/11111111-2222-3333-4444-555555555555~'+'a'.repeat(32);
const request={target:'dot',caller:owner,text:'오늘 일정을 정리해 줘.\n"오후"만.',dotUrl};
const video={target:'youtube',caller:visitor,guest:true,text:youtubeTask({action:'pause'})};
function fixture(options={}){
  const queued=[],reads=[];
  let time=0;
  const relay=createDesktopRelay({
    queue:async text=>{queued.push(text);return 'private-metadata'},
    read:async id=>{reads.push(id);return '완료'},
    now:()=>time,...options
  });
  return {...relay,queued,reads,advance:ms=>{time+=ms}};
}

test('Dot transfers exactly one literal message through a bounded logged-in UI task',async()=>{
  const {send,queued}=fixture();
  const result=await send(request);
  assert.match(result.receipt,/^[a-f0-9]{32}$/);
  assert.deepEqual(Object.keys(result).sort(),['receipt','reply','type']);
  assert.equal(result.type,'queued');
  assert.ok(!JSON.stringify(result).includes(dotUrl));
  assert.doesNotMatch(result.reply,/private-metadata|전송했|오후/);
  assert.equal(queued.length,1);
  const [task,reply]=queued[0].split('\n\n[Captain Agent 답장]');
  assert.ok(task.includes(dotUrl));
  assert.match(task,/로그인/);
  assert.match(task,/재전송하지/);
  assert.deepEqual(JSON.parse(task.split('\n').at(-1)),{message:request.text});
  assert.ok(reply.includes(result.receipt+'.txt'));
  for(const invalid of ['https://example.invalid',dotUrl+'?next=private',dotUrl+'/other',dotUrl+'\nprivate',
    dotUrl.replace('11111111','bad'),undefined]){
    await send({...request,dotUrl:invalid});
    assert.match(queued.at(-1),/https:\/\/chatgpt\.com\/dots\n/);
    assert.doesNotMatch(queued.at(-1),/example\.invalid|private|\/other/);
  }
});

test('generic tasks require desktop approval and preserve sensitive action confirmations',async()=>{
  const {send,queued}=fixture();
  for(const target of ['dot','computer','codex']){
    await assert.rejects(send({...request,target,guest:true,caller:visitor}),/승인/);
    await assert.rejects(send({...request,target,guest:'false'}),/승인/);
  }
  for(const patch of [{target:'__proto__'},{caller:''},{text:'\0'},{text:' '},{text:'a'.repeat(2101)},
    {authorized:()=>false},{authorized:()=>{throw new Error('private')}}]){
    await assert.rejects(send({...request,...patch}),e=>!e.message.includes('private'));
  }
  assert.equal(queued.length,0);
  for(const target of ['computer','codex']){
    const {receipt}=await send({...request,target,caller:visitor,guest:false});
    const prompt=queued.at(-1);
    assert.match(prompt,target==='computer'?/Computer Use/:/Codex/);
    assert.match(prompt,/민감한 작업.*별도 확인/);
    assert.ok(prompt.includes(receipt)&&!prompt.includes(dotUrl));
  }
  assert.equal(queued.length,2);
});

test('guest YouTube requests require canonical tasks, including validation of query and numeric options',async()=>{
  const {send,queued,advance}=fixture();
  const inputs=['home','play','pause','stop','next','previous','louder','quieter','mute','unmute','status']
    .map(action=>({action}));
  inputs.push({action:'load',url:'https://youtu.be/abcdefgh123'},{action:'watch',query:'한국어 곡'},
    {action:'search',query:'Q&A "a"'},{action:'volume',value:0},{action:'volume',value:100},
    {action:'forward',value:600},{action:'back',value:1});
  for(const input of inputs){
    const text=youtubeTask(input);
    assert.equal((await send({...video,text})).type,'queued');
    assert.ok(queued.at(-1).startsWith(text+'\n\n[Captain Agent 답장]'));
    advance(60_000);
  }
  for(const text of ['자유 요청',video.text+'\n또 다른 명령',video.text.replace('일시정지','삭제'),
    youtubeTask({action:'home'}).replace('www.youtube.com','example.invalid'),
    youtubeTask({action:'volume',value:100}).replace('100%','101%'),
    youtubeTask({action:'search',query:'노래'}).replace('search_query=','user=')]){
    await assert.rejects(send({...video,text}),/유튜브/);
  }
  assert.equal(queued.length,inputs.length);
});

test('only issued receipts for this caller are read, including during expiry',async()=>{
  const {send,replies,advance,reads}=fixture();
  const {receipt:a}=await send(request);
  const {receipt:b}=await send(video);
  assert.notEqual(a,b);
  assert.deepEqual(await replies([a,b,'1'.repeat(32),b],visitor),{replies:{[b]:'완료'}});
  assert.deepEqual(await replies([b,a],owner),{replies:{[a]:'완료'}});
  assert.deepEqual(await replies([b],'guest:other'),{replies:{}});
  for(const ids of [undefined,'abc',[a,'bad'],[[a]],Array(41).fill(a)])
    await assert.rejects(replies(ids,owner),/번호/);
  advance(600_000);
  assert.deepEqual(await replies([a,b],visitor),{replies:{}});
  assert.deepEqual(reads,[b,a]);

  const expired=fixture({read:async()=>{expired.advance(600_000);return 'private'}});
  const {receipt}=await expired.send(video);
  assert.deepEqual(await expired.replies([receipt],visitor),{replies:{}});
});

test('failed or revoked requests are never retried and never publish a receipt',async()=>{
  for(const fail of [true,false]){
    const prompts=[];
    const {send,replies,reads}=fixture({queue:async prompt=>{
      prompts.push(prompt);
      if(fail)throw new Error('private');
    }});
    await assert.rejects(send({...request,authorized:async()=>!prompts.length}),e=>!e.message.includes('private'));
    assert.equal(prompts.length,1);
    const id=prompts[0].match(/([a-f0-9]{32})\.txt/)[1];
    assert.deepEqual(await replies([id],owner),{replies:{}});
    assert.deepEqual(reads,[]);
  }
});

test('dispatch limits cover concurrent attempts by each caller and the whole laptop',async()=>{
  const {send,queued,advance}=fixture();
  for(const caller of ['one','two','three']){
    await Promise.all(Array.from({length:8},()=>send({...video,caller})));
    await assert.rejects(send({...video,caller}),/1분/);
  }
  await assert.rejects(send({...video,caller:'four'}),/1분/);
  advance(60_000);
  await send({...video,caller:'four'});
  assert.equal(queued.length,25);
});
