import {randomBytes} from 'node:crypto';
import {readReply,wrapPrompt} from './replies.mjs';
import {createIncidents} from './agent-incidents.mjs';

export const failureMessages=Object.freeze({
  init:'미전송. 컴퓨터 유즈 초기화 오류로 지정한 Dot 화면을 확인하지 못했습니다.',
  screen:'미실행. 컴퓨터 유즈 초기화 오류로 작업을 시작하지 못했습니다.',
  target:'미전송. Dot 대상을 확인하지 못했습니다.',
  uncertain:'전송 여부 미확인. 재전송하지 않았습니다.'
});
const failures=new Map([
  [failureMessages.init,'init'],[failureMessages.screen,'init'],
  [failureMessages.target,'target'],[failureMessages.uncertain,'uncertain']
]);
const probePrompt=[
  '[Captain 연결 점검] 이전 요청은 실행하지 마세요. 컴퓨터 유즈 초기화만 확인하세요.',
  'mcp__cua_repl.js에서 var captainState = await cua.getState({emit:false}) 한 번만 실행하세요.',
  '앱·탭 열기, 화면 내용 출력, 입력, 로그인, 권한 변경, 다른 대화나 Dot으로 전송은 금지합니다.',
  '초기화가 성공하면 아래 답장 파일에 정확히 “초기화 성공”, 초기화 오류면 “초기화 실패”, 그 외에는 “확인 불가” 한 줄만 남기세요.'
].join('\n');

export function createRelayHealth({directory,thread,queue,read=readReply,now=Date.now,
  incidents=createIncidents({directory,now})}){
  const pending=new Map();
  let timer,reading,probe,lastStart=-Infinity;
  function record(code){incidents.record(code)}
  function watch(id,diagnostic=false){
    pending.set(id,{diagnostic,until:now()+(diagnostic?120000:600000)});
    timer??=setInterval(()=>void refresh(),3000).unref();
  }
  function forget(id){
    pending.delete(id);
    if(id===probe)probe=undefined;
    if(!pending.size){clearInterval(timer);timer=undefined}
  }
  async function scan(){
    for(const [id,item] of [...pending]){
      let text;
      try{text=await read(id)}catch{/* A missing reply is not a successful check. */}
      if(!pending.has(id))continue;
      const expired=now()>=item.until;
      if(!expired&&!text)continue;
      forget(id);
      if(expired){record('timeout');continue}
      if(item.diagnostic){
        record(text==='초기화 성공'?'ready':text==='초기화 실패'?'init':'uncertain');
      }else if(failures.has(text))record(failures.get(text));
    }
  }
  function refresh(){
    return reading??=scan().finally(()=>{reading=undefined});
  }
  function assertOpen(){
    if(incidents.snapshot().blocked)
      throw Error('컴퓨터 유즈 초기화가 반복해서 실패해 화면 작업과 Dot 전달을 중지했어요. 노트북에서 컴퓨터 유즈 → 연결 점검을 실행하세요. 이전 요청은 자동으로 다시 보내지 않아요.');
  }
  async function assertReady(){
    await refresh();
    assertOpen();
  }
  async function launch(id){
    try{
      const result=await queue(wrapPrompt(probePrompt,id));
      if(result?.resumeUnconfirmed&&probe===id)record('queue');
    }catch(error){
      if(probe!==id)return;
      record('queue');
      if(error?.code!=='CAPTAIN_QUEUE_TIMEOUT')forget(id);
    }
  }
  async function check(op){
    if(op!=='status'&&op!=='start')throw Error('연결 점검 항목을 확인해 주세요.');
    const current=thread();
    await refresh();
    if(op==='start'&&!probe){
      if(!current||current!==thread())throw Error('PC 설정에서 Codex 작업 대화를 확인해 주세요.');
      if(now()-lastStart<30000)throw Error('30초 후에 연결을 다시 점검할 수 있어요.');
      lastStart=now();
      const id=randomBytes(16).toString('hex');
      probe=id;
      watch(id,true);
      void launch(id);
    }
    return {...incidents.snapshot(),checking:!!probe};
  }
  function reset(){
    for(const id of pending.keys())forget(id);
    lastStart=-Infinity;
  }
  return {assertReady,assertOpen,watch,record,check,reset};
}
