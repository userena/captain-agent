export function openGeminiReview({getState,modal,api,submit,isBusy}){
  if(!getState()?.owner)return;
  modal('제미나이 검토',`
    <p id="reviewStatus" role="status"></p>
    <button type="button" class="soft" id="reviewRefresh">질문 확인</button>
    <form class="stack" id="reviewReply" hidden>
      <label>제미나이에게 전달할 질문
        <textarea name="question" readonly rows="6" spellcheck="false"></textarea>
      </label>
      <p>질문을 직접 복사해 제미나이 대화에 붙여넣고 답을 받아 오세요. 질문마다 150초 안에 제출해야 해요.</p>
      <label>제미나이 답변
        <textarea name="answer" required autocomplete="off" spellcheck="false" aria-describedby="reviewLimit"></textarea>
      </label>
      <p id="reviewLimit"></p>
      <button class="primary" type="submit">팡팡이에 답변 제출</button>
    </form>
    <form class="stack" id="reviewRequest" hidden>
      <label>검토 주제<input name="topic" required maxlength="90" autocomplete="off" placeholder="예) 녹음 오류"></label>
      <label>함께 검토할 대상
        <select name="team">
          <option value="local">노트북과 내 제미나이</option>
          <option value="phone">노트북과 내 제미나이, 폰의 클로드</option>
        </select>
      </label>
      <p>요청을 승인한 뒤 설정에서 ‘제미나이 검토’를 다시 여세요. 질문과 답은 직접 옮겨 주세요. 비밀번호나 개인정보는 제외하세요.</p>
      <button type="submit" class="primary">교차 검증 요청</button>
    </form>`);
  const status=document.querySelector('#reviewStatus');
  const refresh=document.querySelector('#reviewRefresh');
  const request=document.querySelector('#reviewRequest');
  const reply=document.querySelector('#reviewReply');
  const limit=document.querySelector('#reviewLimit');
  const {question,answer}=reply.elements;
  const send=reply.querySelector('button');
  let pending;
  request.onsubmit=e=>{
    e.preventDefault();
    const topic=request.elements.topic.value.trim();
    if(!topic||isBusy())return status.textContent=topic?'앞선 요청이 끝나면 다시 시도해 주세요.':'검토 주제를 입력해 주세요.';
    if(/^클로드까지\s/.test(topic))return status.textContent='클로드 참여는 검토 대상에서 선택하고 주제만 적어 주세요.';
    const team=request.elements.team.value==='phone'?'내 제미나이와 클로드까지':'내 제미나이와';
    return submit({text:'팡팡아, '+team+' '+topic+'를 교차 검증해 줘'});
  };
  async function receive(){
    if(refresh.disabled)return;
    refresh.disabled=request.hidden=true;
    status.textContent='검토 질문을 확인하고 있어요.';
    try{
      const result=await api('gemini-review',{op:'receive'});
      if(!result.id){
        reply.hidden=true;
        request.hidden=false;
        pending=null;
        reply.reset();
        status.textContent='기다리는 질문이 없어요. 검토 중이라면 잠시 뒤 질문을 다시 확인하세요.';
        return;
      }
      if(result.id!==pending?.id||result.round!==pending?.round)answer.value='';
      pending=result;
      question.value=result.prompt;
      status.textContent=result.round+'차 검토 질문이 도착했어요.';
      limit.textContent=result.round===1?'160자 이내로 한 줄만 입력하세요.':'[진행], [보류], [질문] 중 하나를 쓰고 한 칸 띄어 이유를 적으세요. 한 줄에 240자까지 입력할 수 있어요.';
      reply.hidden=send.disabled=false;
    }catch(error){
      status.textContent=error.message;
    }finally{refresh.disabled=false}
  }
  reply.onsubmit=async e=>{
    e.preventDefault();
    if(!pending||refresh.disabled||send.disabled)return;
    const text=answer.value.trim();
    const second=pending.round===2;
    if(!text||/[\r\n]/.test(text)||text.length>(second?240:160)||
       (second&&!/^\[(진행|보류|질문)\] +\S/.test(text))){
      status.textContent=limit.textContent;
      answer.focus();
      return;
    }
    refresh.disabled=send.disabled=answer.readOnly=true;
    status.textContent='답변을 제출하고 있어요.';
    try{
      const result=await api('gemini-review',{op:'submit',id:pending.id,text});
      if(!result.ok)throw new Error('제출 여부를 확인하지 못했어요.');
      status.textContent=second?'2차 답변을 제출했어요. 팡팡이의 판단을 기다려 주세요.':'1차 답변을 제출했어요. 잠시 뒤 질문 확인을 눌러 2차 질문을 받아 주세요.';
      reply.hidden=true;
      pending=null;
      reply.reset();
    }catch(error){
      status.textContent=error.message+' 다시 제출하기 전에 질문을 확인해 주세요.';
    }finally{refresh.disabled=answer.readOnly=false}
  };
  refresh.onclick=receive;
  return receive();
}
