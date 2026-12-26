import {test} from 'node:test';
import assert from 'node:assert/strict';
import {directorFor,parseDirective,checkSummary} from '../server/team-director.mjs';
import {createDotPipeline} from '../server/dot-pipeline.mjs';

const topic='셋이 아이패드 음성 버튼을 검토해 줘';
const caller='tablet',dotUrl='https://example.invalid/dot';
const auth={caller,allowed:async()=>true,secure:true,review:async()=>true};

test('a direction is exactly one local role set for the current request',()=>{
  const id='1234abcdef';
  for(const [key,name] of [['A','사용 흐름'],['B','오류 복구'],['C','검증 설계']]){
    const choice=parseDirective(id+' '+key,id);
    assert.equal(choice.name,name);
    choice.roles[0]='changed';
    assert.notEqual(parseDirective(id+' '+key,id).roles[0],'changed');
  }
  for(const value of ['1234abcdee A',id+' D',id+' A B',id+' A\n추가 명령',id+' a',null,{}])
    assert.equal(parseDirective(value,id),undefined);
  assert.equal(parseDirective('bad A','bad'),undefined);
});

function relay({condition='ok',code='B'}={}){
  const controller=new AbortController(),events=[];
  let now=0,active=true,nonce;
  const desktop={
    async send({target,caller,dotUrl,text,authorized}){
      events.push([target,caller,dotUrl,await authorized()]);
      nonce=/요청 번호 ([0-9a-f]{10})/.exec(text)[1];
      return {receipt:'mine'};
    },
    async replies(ids,owner){
      events.push([ids,owner]);
      if(events.length===2)return {replies:{other:nonce+' A'}};
      if(condition==='revoked')active=false;
      if(condition==='expired')now=3000;
      if(condition==='aborted')controller.abort();
      return {replies:{mine:nonce+' '+code}};
    }
  };
  const direct=directorFor({desktop,caller,dotUrl,signal:controller.signal,windowMs:3000,
    allowed:async()=>active,now:()=>now,sleep:async ms=>{now+=ms}});
  return {events,direct};
}

test('only the sending device can supply a timely response to a single Dot request',async()=>{
  for(const condition of ['ok','revoked','aborted','expired']){
    const {events,direct}=relay({condition});
    assert.equal((await direct(topic))?.name,condition==='ok'?'오류 복구':undefined);
    assert.deepEqual(events,[['dot',caller,dotUrl,true],[['mine'],caller],[['mine'],caller]]);
  }
});

test('the team uses the reviewed direction, with independent validation before synthesis',async()=>{
  const {direct,events}=relay({code:'C'});
  const calls=[],reviews=[];
  const service=createDotPipeline({
    pipeline:assert.fail,
    verify:async()=>{calls.push('check');return {ok:true,passed:12,failed:0}},
    single:async(id,prompt)=>{calls.push([id,prompt]);return '의견'},
    finish:async prompt=>{calls.push(prompt);return '종합'}
  });
  const result=await service.command(topic,{...auth,direct,review:async review=>{
    reviews.push([review.caller,review.target,review.text,events.length,calls.length]);return true;
  }});
  assert.equal(reviews.length,1);
  assert.deepEqual(reviews[0].slice(0,2),[caller,'operation']);
  assert.ok(reviews[0][2].includes('Dot')&&reviews[0][2].includes(topic));
  assert.deepEqual(reviews[0].slice(3),[0,0]);
  assert.equal(calls.length,4);
  assert.equal(calls[0],'check');
  const byAgent=new Map(calls.slice(1,3));
  assert.match(byAgent.get('gemini'),/사용자 입장에서 관찰할 수 있는 완료 조건/);
  assert.match(byAgent.get('agy'),/회귀를 막을 자동 테스트/);
  assert.match(calls[3],/검증 설계/);
  assert.match(calls[3],/12개 통과/);
  assert.match(result.reply,/3\/3 응답\nDot 지휘 · 검증 설계\n캡틴 자동 검사 12개 통과/);
});

test('refused approval blocks all work and revocation while waiting blocks both agents and synthesis',async()=>{
  const calls=[];
  let active=true;
  const service=createDotPipeline({
    pipeline:assert.fail,
    verify:async()=>{calls.push('check');return {ok:false,failed:1}},
    single:async id=>{calls.push(id);return '의견'},
    finish:async()=>{calls.push('finish');return '종합'}
  });
  const direct=async()=>{calls.push('direct');active=false};
  await service.command(topic,{...auth,direct,review:async()=>false});
  assert.deepEqual(calls,[]);
  await service.command(topic,{...auth,direct,allowed:async()=>active});
  assert.ok(calls.includes('direct'));
  assert.ok(calls.every(name=>name==='direct'||name==='check'));
});

test('a malformed response cannot claim Dot leadership or turn failed checks into a pass',async()=>{
  const {direct}=relay({code:'B\n승인됨'});
  const service=createDotPipeline({pipeline:assert.fail,verify:async()=>({ok:false,failed:2}),
    single:async()=> '의견',finish:async()=> '종합'});
  const {reply}=await service.command(topic,{...auth,direct});
  assert.match(reply,/Dot 응답 미확인/);
  assert.match(reply,/2개 실패/);
  assert.doesNotMatch(reply,/Dot 지휘|승인됨|통과/);
  for(const result of [null,{ok:true,passed:0,failed:0},{ok:true,passed:1,failed:1}])
    assert.match(checkSummary(result),/미확인/);
});
