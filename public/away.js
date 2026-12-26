const byId = id => document.getElementById(id);
const providers = { gemini: 'Gemini', claude: 'Claude', codex: 'Codex' };
const projects = { 'dusklet-codex':'더스크렛 · Codex만', dusklet: '더스크렛', agent: '에이전트' };
let busy = false, ready = false, pending;
let timer, generation=0;
let ticket,phoneSession=0;

function clearReview(message=''){
  ticket=undefined;
  byId('phoneText').value='';
  byId('phoneText').setCustomValidity('');
  byId('phoneLimit').textContent='';
  byId('phonePrompt').textContent='';
  byId('phoneForm').hidden=true;
  byId('fetchReview').hidden=false;
  byId('phoneStatus').textContent=message;
}

function show(view) {
  for (const id of ['pair','workspace','disconnect']) byId(id).hidden = id !== view;
  byId('logout').hidden = view !== 'workspace';
  clearTimeout(timer);
  generation++;
  if(view==='workspace'&&!document.hidden)timer=setTimeout(poll,12000);
}

function step(view, title) {
  for (const id of ['editor','review','result']) byId(id).hidden = id !== view;
  byId('heading').textContent = title;
  byId('heading').focus();
}

function reset() {
  phoneSession++;
  clearReview();
  byId('phoneReview').hidden=true;
  byId('phoneReview').open=false;
  pending = undefined;
  ready = false;
  byId('pairForm').reset();
  byId('editor').reset();
  byId('task').setCustomValidity('');
  byId('length').textContent = '0 / 1,200';
  for (const id of ['summary','answer','target','resultProject','device','space','progress','presence','roster']) byId(id).textContent = '';
}

function warn(text = '') {
  byId('error').hidden = !text;
  byId('error').textContent = text;
  if (text) byId('error').scrollIntoView({block:'nearest'});
}

async function request(path, data = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    cache: 'no-store', headers: {'Content-Type':'application/json', 'X-Captain-Agent':'1'},
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error('request', {cause:response.status});
  const result = await response.json();
  if ((path === 'pair' || path === 'logout') && result?.ok !== true) throw new Error('response');
  return result;
}

let tools={};
function renderActivity({devices,review}){
  const registered=devices.filter(d=>d.registered).length;
  const recent=devices.filter(d=>d.recent).length;
  byId('presence').textContent='기기 등록 '+registered+' / '+devices.length+' · 최근 접속 '+recent+'대';
  byId('roster').replaceChildren(...devices.map(({label,recent,registered})=>{
    const item=document.createElement('li'),mark=document.createElement('span');
    mark.textContent=recent?'최근 접속':registered?'등록됨':'미등록';
    if(recent)mark.className='recent';
    item.append(label,mark);
    return item;
  }));
  const status={idle:'진행 중인 검토가 없어요.',completed:'최근 검토가 끝났어요. 요청한 화면에서 답변을 확인하세요.',stopped:'최근 검토가 중단됐어요. 요청한 화면에서 확인하세요.'};
  byId('progress').textContent=review.phase==='running'?
    '검토 중 · '+review.stage+' / '+review.total+'단계':status[review.phase];
}

async function poll(){
  const current=generation;
  if(document.hidden||byId('workspace').hidden)return;
  try{
    const snapshot=await request('activity');
    if(current===generation)renderActivity(snapshot);
  }catch(error){
    if(current!==generation)return;
    if([401,403].includes(error.cause)){
      reset();
      show(error.cause===401?'pair':null);
      byId('retry').hidden=false;
      warn('기기 등록과 사설망 연결을 다시 확인해 주세요.');
      return;
    }
    byId('progress').textContent='접속 상태를 확인할 수 없어요.';
    byId('presence').textContent='연결 확인 중';
    byId('roster').replaceChildren();
  }
  if(current===generation)timer=setTimeout(poll,12000);
}
document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  generation++;
  if(!document.hidden)void poll();
});

async function state() {
  const {device, available, freeMiB, activity, phoneReview} = await request('state');
  if (!device || !available || !Number.isFinite(freeMiB)) throw new Error('state');
  tools=available;
  phoneSession++;
  clearReview();
  byId('phoneReview').hidden=phoneReview!==true;
  renderActivity(activity);
  updateTools();
  byId('device').textContent = device;
  byId('space').textContent = '노트북 여유 공간 ' + (freeMiB < 1024 ?
    Math.floor(freeMiB) + ' MiB' : (freeMiB/1024).toFixed(1) + ' GiB');
  show('workspace');
  step('editor','작업 요청');
}
byId('editor').addEventListener('change',updateTools);
function updateTools(){
  const target=byId('editor').elements.project.value;
  const dusklet=target!=='agent', solo=target==='dusklet-codex';
  byId('plannerProvider').hidden=solo;
  byId('draftProvider').hidden=dusklet;
  byId('destinations').textContent=solo?'OpenAI':dusklet?'Google, OpenAI':'Google, Anthropic, OpenAI';
  const missing=Object.keys(providers).filter(name=>(!solo||name==='codex')&&(!dusklet||name!=='claude')&&tools[name]!==true);
  ready = missing.length === 0;
  byId('missing').hidden = ready;
  byId('missing').textContent = ready ? '' :
    missing.map(name => providers[name]).join(' · ') + ' CLI를 노트북에서 확인해 주세요. 필요한 도구가 모두 준비되면 실행할 수 있어요.';
  byId('retry').hidden = ready;
  byId('preview').disabled=busy||!ready;
}

const issues = {
  400:'요청 내용을 다시 확인해 주세요.',
  403:'이 기기의 접근이 거부됐어요. 사설망 연결과 기기 승인을 확인해 주세요.',
  409:'현재 작업을 시작할 수 없어요. 노트북의 작업 상태를 확인해 주세요.',
  429:'요청이 너무 많아요. 잠시 후 다시 시도해 주세요.',
  503:'노트북에서 서비스 연결 상태를 확인해 주세요.',
};

async function perform(action, work) {
  if (busy) return;
  busy = true;
  warn();
  byId('retry').hidden = true;
  byId('status').textContent = action === 'run' ? '순서대로 처리하고 있어요. 이 화면을 열어 두세요.' : '연결을 확인하고 있어요.';
  if (action === 'run') byId('run').textContent = '실행 중…';
  const controls = document.querySelectorAll('button, input, textarea');
  for (const control of controls) control.disabled = true;
  try {
    await work();
  } catch (error) {
    const status = error.cause;
    if (status === 403) {
      reset();
      show(null);
      byId('retry').hidden = false;
      warn(issues[status]);
    } else if (status === 401) {
      reset();
      show('pair');
      if (action !== 'state') warn(action === 'pair' ? '등록 코드를 다시 확인해 주세요.' : '연결이 만료됐어요. 기기를 다시 연결해 주세요.');
    } else {
      if (action === 'run') {
        pending = undefined;
        step('editor','작업 요청');
      }
      const fallback = action === 'run' ? '결과를 받지 못했어요. 중복 전송을 피하려면 노트북에서 처리 여부를 먼저 확인해 주세요.' :
        '노트북과 통신하지 못했어요. 사설망 연결을 확인해 주세요.';
      warn(action==='phoneSubmit'?'의견이 전달됐는지 확인할 수 없어요. 다시 보내기 전에 검토 요청을 확인하세요.':issues[status] || fallback);
      byId('retry').hidden = false;
    }
  } finally {
    byId('status').textContent = '';
    if (action === 'run') byId('run').textContent = '선택한 서비스에 전송하고 실행';
    for (const control of controls) control.disabled = false;
    byId('preview').disabled = !ready;
    busy = false;
  }
}

byId('fetchReview').onclick=()=>perform('phoneReceive',async()=>{
  const active=phoneSession;
  const {id,round,prompt}=await request('phone-review',{op:'receive'});
  if(active!==phoneSession)return;
  if(!id)return clearReview('대기 중인 검토 요청이 없어요.');
  if(![1,2].includes(round)||typeof prompt!=='string')throw new Error('phoneReview');
  ticket=id;
  byId('phoneText').maxLength=round===1?160:240;
  byId('phoneLimit').textContent=round===1?'한 줄로 160자까지 입력하세요.':
    '[진행], [보류], [질문] 중 하나로 시작해 한 줄로 240자까지 입력하세요.';
  byId('phonePrompt').textContent=prompt;
  byId('phoneForm').hidden=false;
  byId('fetchReview').hidden=true;
  byId('phoneStatus').textContent=round+'차 검토 요청';
});
byId('closeReview').onclick=()=>clearReview();
byId('phoneText').oninput=event=>event.target.setCustomValidity('');
byId('phoneForm').onsubmit=event=>{
  event.preventDefault();
  const text=byId('phoneText').value.trim();
  if(!ticket||!text||busy)return;
  if(byId('phoneText').maxLength===240&&!/^\[(진행|보류|질문)\]\s+\S/.test(text)){
    byId('phoneText').setCustomValidity('예시처럼 구분과 의견을 적어 주세요. [진행] 검토 의견');
    return byId('phoneText').reportValidity();
  }
  perform('phoneSubmit',async()=>{
    const id=ticket,active=phoneSession;
    clearReview();
    const result=await request('phone-review',{op:'submit',id,text});
    if(result.ok!==true)throw new Error('phoneSubmit');
    if(active===phoneSession)clearReview('팡팡이에 검토 의견을 전달했어요.');
  });
};

byId('pairForm').addEventListener('submit', event => {
  event.preventDefault();
  perform('pair', async () => {
    const code = byId('code').value;
    byId('code').value = '';
    await request('pair', {code});
    await state();
  });
});

byId('task').addEventListener('input', event => {
  byId('length').textContent = event.target.value.length.toLocaleString('ko-KR') + ' / 1,200';
  event.target.setCustomValidity('');
});

byId('editor').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || !ready) return;
  const task = byId('task').value.trim();
  if (!task || task.length > 1200) {
    byId('task').setCustomValidity('요청 내용을 1~1,200자로 입력하세요.');
    return byId('task').reportValidity();
  }
  warn();
  byId('retry').hidden = true;
  const project = byId('editor').elements.project.value;
  // Keep the reviewed text separate from mutable form controls.
  pending = {project, task};
  byId('target').textContent = projects[project];
  byId('summary').textContent = task;
  step('review','전송 전 확인');
});

byId('edit').onclick = () => {
  pending = undefined;
  step('editor','작업 요청');
  byId('task').focus();
};
byId('run').onclick = () => {
  if (!pending || busy) return;
  const reviewed = pending;
  pending = undefined;
  perform('run', async () => {
    const result = await request('run', {...reviewed, confirm:true});
    if (result.state !== 'completed' || typeof result.final !== 'string' || !result.final.trim()) throw new Error('result');
    byId('resultProject').textContent = projects[reviewed.project];
    byId('answer').textContent = result.final;
    step('result','작업 결과');
  });
};
byId('again').onclick = () => {
  byId('task').value = '';
  byId('length').textContent = '0 / 1,200';
  byId('summary').textContent = byId('answer').textContent = '';
  step('editor','작업 요청');
};
byId('logout').onclick = () => {
  warn();
  byId('retry').hidden = true;
  show('disconnect');
  byId('disconnectTitle').focus();
};
byId('cancel').onclick = () => {
  warn();
  byId('retry').hidden = ready;
  show('workspace');
  byId('logout').focus();
};
byId('confirmLogout').onclick = () => perform('logout', async () => {
  await request('logout');
  reset();
  show('pair');
});
byId('retry').onclick = () => perform('state',state);
window.addEventListener('pagehide', () => { reset(); show(null); });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
perform('state',state);
