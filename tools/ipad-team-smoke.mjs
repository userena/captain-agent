// node tools/ipad-team-smoke.mjs         Paired handler check, no model calls.
// node tools/ipad-team-smoke.mjs --live  One fixed team review through the installed CLIs.
// node tools/ipad-team-smoke.mjs --dialog  One short, real Dot conversation.
// node tools/ipad-team-smoke.mjs --directed  One real Dot plan and team review.
// Only the HTTPS transport and the transcribed iPad input are simulated.
// --dialog and --directed use the configured profile and queue, never the camera or personal history.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readdir,unlink,rmdir,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareReplies} from '../server/replies.mjs';
import {locateCodex} from '../server/assistant.mjs';
import {createRuntime} from '../server/runtime.mjs';

const args=process.argv.slice(2);
if(args.length>1 || (args.length && !['--live','--directed','--dialog'].includes(args[0]))){
  console.error('Usage: node tools/ipad-team-smoke.mjs [--live|--directed|--dialog]');
  process.exit(2);
}
const dialog=args[0]==='--dialog';
const directed=args[0]==='--directed';
const live=directed||args[0]==='--live';
const topic=directed?'셋이 아이패드 팡팡이의 말투가 어색할 때 더 자연스럽게 답하는 방법을 검토해 줘':'셋이 아이패드에서 음성 버튼이 두 번 눌리는 문제를 나눠서 검토해 줘';
const spoken=dialog?'팡팡아, 우리 잠깐 쉬자. 창가에 자리를 잡았는데 뭐부터 할까? 차 얘기를 넣어서 한 문장으로 말해 줘.':'팡팡아, '+topic;
const labels=['Gemini와 Antigravity, Codex','Antigravity의 Neon·Helium과 Codex']
  .map(name=>(directed?'Dot 지휘 → ':'')+'캡틴 자동 검사 · '+name+'에 검토 요청 전송 · '+topic);
const directory=await mkdtemp(join(tmpdir(),'captain-ipad-team-'));
const home={name:'Wi-Fi',address:'192.168.9.8',netmask:'255.255.255.0',mac:'02:00:00:00:00:01'};
const address='192.168.9.9',host=home.address+':4378';
let runtime,handle,client,reviewed=false,approvals=0;
const unexpected=()=>{throw Error('Unexpected fallback outside the team review')};
async function say(text,cookie,receipt){
  const req={method:'POST',url:receipt?'/api/replies':'/api/command',socket:{localPort:4378,remoteAddress:address,encrypted:true},
    headers:{host,cookie,origin:'https://'+host,'content-type':'application/json','x-captain-agent':'1'},
    async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(receipt?{ids:[receipt]}:{teamInbox:live,voiceDot:true,text,conversation:'d'.repeat(32)}))}};
  let status,result;
  await handle(req,Object.assign(new EventEmitter(),{
    setHeader(){},writeHead(code){status=code},end(data){result=JSON.parse(data)}
  }));
  return {status,result};
}

try{
  let options={dispatch:unexpected};
  if(directed||dialog){
    const {thread,dotUrl}=JSON.parse(await readFile(new URL('../.local/preferences.json',import.meta.url),'utf8'));
    const cli=await locateCodex();
    assert.ok(thread&&dotUrl&&cli);
    await writeFile(join(directory,'preferences.json'),JSON.stringify({thread,dotUrl}));
    await prepareReplies();
    options={cli};
  }
  runtime=createRuntime({directory,current:()=>home,identify:async()=>'a'.repeat(64),
    bind:async opts=>{handle=opts.handle;return {close(){}}},
    ...options,fetchImpl:unexpected,chat:unexpected,
    review:async({target,text,caller})=>{
      if(!client||caller!==client||target!=='operation'||!labels.includes(text)||reviewed)return false;
      reviewed=true;
      if(!live)return false;
      approvals++;
      return true;
    }
  });
  const {code}=await runtime.openWifi({auto:false,code:true});
  const cookie=runtime.access.pair(code,address,true).split(';')[0];
  client=runtime.access.client(cookie,address,true);
  assert.ok(client);
  assert.equal((await say(spoken,'')).status,401);
  const start=Date.now();
  const {status,result}=await say(spoken,cookie);
  const ackMs=Date.now()-start;
  assert.equal(status,200);
  if(live||dialog){
    assert.equal(result.type,'queued');
    if(live)assert.equal(result.team,true);
    assert.match(result.receipt,/^[0-9a-f]{32}$/);
    let reply;
    for(let i=0;i<190&&!reply;i++){
      await new Promise(resolve=>setTimeout(resolve,3000));
      const poll=await say('',cookie,result.receipt);
      assert.equal(poll.status,200);
      reply=poll.result.replies[result.receipt];
    }
    assert.ok(reply,'The approved operation did not reach the tablet inbox');
    result.reply=reply;
  }
  if(dialog){
    assert.ok(result.reply&&result.reply.length<350&&/차|티백|홍차|녹차|찻잔/.test(result.reply),'No matching live Dot reply');
    console.log(JSON.stringify({mode:'dialog',transport:'simulated paired HTTPS',spoken,reply:result.reply,ackMs,elapsedMs:Date.now()-start}));
  }else{
    if(!live)assert.equal(result.type,'answer');
    assert.ok(reviewed,'Unexpected request or team approval label. No approval granted.');
    assert.equal(approvals,Number(live));
    const last=await say('더스크렛 작업 결과',cookie);
    const recall=live?last.status===200&&last.result.reply===result.reply:null;
    console.log(JSON.stringify({mode:directed?'directed':live?'live':'dry-run',transport:'simulated paired HTTPS',
      spoken,approvals,ackMs,elapsedMs:Date.now()-start,reply:result.reply,recall},null,2));
    if(live){
      assert.match(result.reply,/^3\/3 응답/);
      assert.match(result.reply,/캡틴 자동 검사 [1-9][0-9]*개 통과/);
      if(directed)assert.match(result.reply,/Dot 지휘 · /);
      assert.ok(recall,'The result could not be recalled in this session');
    }else assert.match(result.reply,/승인되지/);
  }
}finally{
  runtime?.close();
  for(const name of await readdir(directory))await unlink(join(directory,name));
  await rmdir(directory);
}
