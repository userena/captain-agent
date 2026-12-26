import test from 'node:test';
import assert from 'node:assert/strict';
import {teamReport} from '../server/pang-team.mjs';
import {recognize,createDotPipeline,quotaOf} from '../server/dot-pipeline.mjs';
import {assistant,defaults} from '../server/assistant.mjs';

test('voice questions reach Dot once while keyboard, explicit GPT and camera stay separate',async()=>{
  const calls=[];
  const app=assistant({prefs:defaults,voiceDot:async t=>calls.push(t),converse:async()=> 'ok'});
  const text='팡팡아, 내일은 뭘 하면서 쉬면 좋을까?';
  await app.submit({text,voiceDot:true});
  await app.submit({text});
  await app.submit({text:'지피티, 오늘 어때?',voiceDot:true});
  assert.deepEqual(calls,['내일은 뭘 하면서 쉬면 좋을까?']);
});
test('natural commands preserve boundaries, topics and approval',async()=>{
  assert.equal(recognize('더스크렛 서버 지금 괜찮아?').op,'status');
  assert.equal(recognize('더스크렛 테스트 좀 돌려줄래?').op,'verify');
  assert.equal(recognize('셋이 검토하지 마'),undefined);
  assert.equal(recognize('셋이 배포해줘'),undefined);
  assert.equal(recognize('이거 셋이 나눠서 봐줘').op,'team');
  const service=createDotPipeline();
  const ctx={scope:'a',secure:true,allowed:async()=>true,caller:'tablet',review:async({text})=>{assert.ok(text.includes('음성 인식'));return false}};
  service.remember('a','음성 인식');
  assert.match((await service.command('이거 셋이 나눠서 봐줘',ctx)).reply,/승인되지/);
  assert.match((await service.command('이거 셋이 나눠서 봐줘',{...ctx,scope:'b'})).reply,/주제가/);
});
test('team report uses distinct evidence, excluding failed answers',async()=>{
  const single=async(id,t)=>{assert.ok(t.includes(id==='agy'?'재현':'경험'));return id==='agy'?'오류 재현':'가독성'};
  const reply=await teamReport('검토',{single,allowed:async()=>true,finish:async t=>{
    assert.ok(t.includes('오류 재현')&&t.includes('가독성'));return '하나로 정리';
  }});
  assert.match(reply,/3\/3 응답/);
  const partial=await teamReport('검토',{single:async()=>{throw Error('private')},allowed:async()=>true,finish:async()=> '단독 의견'});
  assert.match(partial,/1\/3 응답/);
  assert.doesNotMatch(partial,/private/);
});
test('both Gemini limits must be known and positive',()=>{
  const check=(a,b)=>quotaOf({command:{data:{groups:[{name:'Gemini Models',buckets:[{id:'gemini-5h',remaining_fraction:a},{id:'gemini-weekly',remaining_fraction:b}]}]}}});
  assert.equal(check(1,0).ready,false);
  assert.equal(check(0,1).ready,false);
  assert.equal(check(.5,.4).ready,true);
  assert.throws(()=>check(1,undefined));
  assert.throws(()=>check(1,-1));
});

test('paired iPad voice command reaches configured Dot and a follow-up keeps just the requested topic',async t=>{
  const {createRuntime}=await import('../server/runtime.mjs');
  const {mkdtemp,writeFile,readdir,realpath,unlink,rmdir}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {EventEmitter}=await import('node:events');
  const directory=await mkdtemp(join(await realpath(tmpdir()),'captain-pad-team-'));
  const home={name:'Wi-Fi',address:'192.168.9.8',netmask:'255.255.255.0',mac:'02:00:00:00:00:01'};
  const thread='11111111-2222-3333-4444-555555555555';
  const dotUrl='https://chatgpt.com/dots/'+thread+'~'+'b'.repeat(32);
  await writeFile(join(directory,'preferences.json'),JSON.stringify({thread,dotUrl}));
  const jobs=[],reviews=[];
  let handle;
  const runtime=createRuntime({directory,cli:'fixture',current:()=>home,identify:async()=>'a'.repeat(64),
    bind:async opts=>{handle=opts.handle;return {close(){}}},
    review:async r=>{reviews.push(r);return false},
    dispatch:async(_,id,prompt)=>{jobs.push(prompt);return {resumeUnconfirmed:false}},
    fetchImpl:assert.fail,chat:assert.fail});
  t.after(async()=>{
    runtime.close();
    for(const name of await readdir(directory))await unlink(join(directory,name));
    await rmdir(directory);
  });
  const {code}=await runtime.openWifi();
  const address='192.168.9.9',host=home.address+':4378';
  const cookie=runtime.access.pair(code,address,true).split(';')[0];
  async function say(text){
    const req={method:'POST',url:'/api/command',socket:{localPort:4378,remoteAddress:address,encrypted:true},
      headers:{host,cookie,origin:'https://'+host,'content-type':'application/json','x-captain-agent':'1'},
      async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({voiceDot:true,text,conversation:'d'.repeat(32)}))}};
    let result;
    await handle(req,Object.assign(new EventEmitter(),{setHeader(){},writeHead(){},end(data){result=JSON.parse(data)}}));
    return result;
  }
  assert.equal((await say('팡팡아, 음성 버튼이 자꾸 눌려서 불편해')).type,'queued');
  assert.ok(jobs[0].includes(dotUrl));
  assert.match((await say('그거 셋이 나눠서 봐줘')).reply,/승인되지/);
  assert.ok(reviews[0].text.includes('음성 버튼'));
  assert.equal(jobs.length,1);
});
