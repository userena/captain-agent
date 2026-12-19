import {randomBytes} from 'node:crypto';
import {wrapPrompt} from './replies.mjs';

export function teamIntent(text){
  if(typeof text!=='string')return null;
  const clean=text.trim().replace(/^(?:캡\s*틴(?:아|이야)?|captain(?:[-\s]*agent)?)[\s,，:~!?.]*/iu,'');
  const match=/^(?:(?:코덱스|codex)\s*)?(?:하네스|(?:서브\s*)?에이전트(?:들|팀)?|작업\s*팀)(?:에게|한테|에|보고|으로|로|을|를|이|가)?[\s,:]*(.*)$/isu.exec(clean);
  if(!match)return null;
  const task=match[1].trim();
  const list=/^(?:(?:작업|진행|전체|현재)\s*)?(?:목록|상태|현황|상황|열어|보여|조회|확인)(?:\s*(?:확인해|알려|보여|열어|해))?(?:\s*(?:줘|주세요))?[.?!]*$/u;
  return {task:list.test(task)?'':task};
}

const modes={
  parallel:'요청을 독립적인 일로 나누고 필요한 하위 에이전트에게 병렬 배분하세요. 파일 편집 영역이 겹치지 않게 조정하고 결과를 통합해 검증하세요.',
  review:'검토와 검증을 서로 다른 에이전트에게 요청하세요. 파일이나 외부 서비스를 변경하지 말고 확인한 문제와 근거를 우선순위별로 정리하세요.',
  direct:'지정된 작업을 수행하고 완료 여부를 확인하세요. 추가적인 역할 배분은 필요할 때만 하세요.',
  report:'현재 연결된 작업의 하위 에이전트별 진행 상태, 완료한 일, 막힌 일을 확인해 요약하세요. 다른 작업을 시작하거나 중단하지 마세요.',
};

const validId=value=>typeof value==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const validField=(value,max)=>typeof value==='string'&&value.length<=max&&!/[\0-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);
function card(profile){
  if(!profile||!validField(profile.name,24)||!validField(profile.role,60)||!validField(profile.draft,300)||
     !['rose','lilac','sky','mint','peach'].includes(profile.color))return undefined;
  return {name:profile.name.trim(),role:profile.role.trim(),draft:profile.draft.trim(),color:profile.color};
}

export function teamRouter({prefs,cli,queue,guest=false,adapter,agentPrefs}){
  return async ({op,task,mode,id,turnId,confirm,profile}={})=>{
    if(guest||!prefs.thread||!cli)throw new Error('개인 인증과 PC의 Codex 대화 연결을 확인해 주세요.');
    const query=adapter??(async data=>(await import('./agents.mjs')).agents(data));
    const scope={cli,thread:prefs.thread};
    if(op==='list'){
      const data=await query({...scope,op});
      if(!agentPrefs)return data;
      return {...data,items:data.items.map(item=>({...item,profile:card(agentPrefs.get(scope.thread,item.id))}))};
    }
    if(confirm!==true)throw new Error('작업을 먼저 확인해 주세요.');
    if(op==='edit'){
      const saved=card(profile);
      if(!agentPrefs||!saved||!validId(id)||id===scope.thread)
        throw new Error('이름, 역할, 업무 양식과 색상을 확인해 주세요.');
      const snapshot=await query({...scope,op:'list'});
      if(!snapshot.items.some(item=>item.id===id))throw new Error('이 대화에 연결된 에이전트를 선택해 주세요.');
      agentPrefs.set(scope.thread,id,saved);
      return {profile:saved,reply:'에이전트 카드를 저장했어요.'};
    }
    if(op==='interrupt'){
      if(!validId(id)||id===prefs.thread||!validId(turnId))throw new Error('중단할 하위 에이전트를 선택해 주세요.');
      return query({...scope,op,id,turnId,confirm:true});
    }
    if(op!=='send'||typeof mode!=='string'||!Object.hasOwn(modes,mode))throw new Error('작업 방식을 선택해 주세요.');
    let thread=prefs.thread;
    if(id!==undefined&&id!==''){
      if(!validId(id)||id===thread||mode!=='direct')throw new Error('같은 작업의 에이전트를 다시 선택해 주세요.');
      const snapshot=await query({...scope,op:'list'});
      const target=snapshot.items.find(item=>item.id===id);
      if(!target||target.archived)
        throw new Error('같은 작업의 에이전트를 다시 선택해 주세요.');
      thread=target.id;
    }
    if(mode==='report')task='진행 상황을 알려 주세요.';
    if(typeof task!=='string'||!task.trim()||task.length>1200||/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(task))
      throw new Error('업무를 1~1,200자로 적어 주세요.');
    const receipt=randomBytes(16).toString('hex');
    const prompt=`[Captain Agent · 에이전트 업무]
${modes[mode]}
현재 작업 범위에서 기존 권한과 승인 절차를 유지하세요. 외부 발송, 게시, 푸시, 배포, 유료 작업이나 파일 삭제가 필요하면 해당 동작 전에 별도 승인을 받으세요. 확인되지 않은 진행 상황은 구분해서 보고하세요.
요청
${task.trim()}`;
    return {type:'queued',receipt,reply:await queue(cli,thread,wrapPrompt(prompt,receipt))};
  };
}
