const suites = {
  smoke:'기본 점검 · Python과 폴더 확인', node:'Node.js · node --test', npm:'npm test',
  pytest:'Python · pytest', unittest:'Python · unittest discover', go:'Go · go test ./...', cargo:'Rust · cargo test',
};
const agents = {pang:'캡틴', codex:'Codex', gemini:'Gemini', claude:'Claude'};
const states = {running:'진행 중', success:'통과', failed:'실패', cancelled:'취소됨', timeout:'시간 초과'};
const labels = {start:'테스트 실행', retry:'같은 조건으로 재실행', cancel:'실행 중인 테스트 취소'};
const date = ms => new Date(ms).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const matches = (distro, name) => !name || distro === name || (name === 'Ubuntu' && /^Ubuntu-/i.test(distro));

export function createLabPanel({getState, api, modal, notify, safe, row, svg, pair, track}) {
  const options = entries => entries.map(([id, label]) => `<option value="${safe(id)}">${safe(label)}</option>`).join('');
  return async function lab(task = {}) {
    const state = getState();
    if (state.guest || state.paired === false) return pair();
    const inspect = ['status','cancel','retry'].includes(task.op);
    const setup = `<section class="stack">
      <label>Linux 배포판<select name="distro"></select></label>
      <label>담당<select name="provider"></select></label>
      <label>테스트 종류<select name="suite">${options(Object.entries(suites))}</select></label>
      <p id="labHint"></p>
      <button type="button" id="labStart" class="primary" disabled>${svg('Play')}실행 전 확인</button>
    </section>`;
    const history = `<section class="stack">
      <div class="sectionhead"><strong>최근 실행</strong><button type="button" class="text" id="labRefresh">${svg('RefreshCw')}새로고침</button></div>
      <label id="labChoose">실행 기록<select name="job"></select></label>
      <p id="labMessage" role="status"></p>
      <button type="button" id="labAction" class="soft" hidden></button>
      <div id="labLog" class="listbox" tabindex="0" role="region" aria-label="테스트 로그" hidden><pre class="record"></pre></div>
    </section>`;
    modal('Linux 테스트', `<div class="stack" id="labPanel">
      <div id="labReview" hidden></div>
      <div id="labMain" class="stack">
        <p id="labProject" role="status">프로젝트와 Linux 환경을 확인하고 있어요…</p>
        ${inspect ? history+setup : setup+history}
        <div class="rowlist">${row('models','AI 연결 설정','Settings')}${row('studio','개발실로','ChevronLeft')}</div>
      </div>
    </div>`);
    const root = document.querySelector('#labPanel');
    const sheet = root.closest('dialog');
    const open = () => root.isConnected && sheet.open;
    const $ = selector => root.querySelector(selector);
    const select = name => $('select[name="'+name+'"]');
    const provider = select('provider'), suite = select('suite'), distro = select('distro'), jobs = select('job');
    const action = $('#labAction'), start = $('#labStart'), review = $('#labReview'), refresh = $('#labRefresh');
    const log = $('#labLog'), main = $('#labMain');
    let data, timer, busy = false, previousLog, follow = !inspect;
    let wanted = task.distro || '';
    suite.value = task.suite || 'smoke';

    const selected = () => data.jobs.find(job => job.id === jobs.value);
    const running = () => data.jobs.some(job => job.state === 'running');
    function populate(select, entries, value) {
      // Preserve the native picker and focus during background updates.
      const key = JSON.stringify(entries);
      if (select.dataset.entries !== key) {
        select.innerHTML = options(entries);
        select.dataset.entries = key;
      }
      select.value = value;
    }
    function render() {
      const job = selected(), active = running();
      let problem = '';
      if (!data.repo) problem = 'PC에서 먼저 프로젝트 폴더를 지정해 주세요.';
      else if (!data.distros.length) problem = '사용할 수 있는 배포판이 없어요. PC에서 WSL과 Ubuntu 설치를 확인해 주세요.';
      else if (!distro.value) problem = '테스트할 Linux 배포판을 선택해 주세요.';
      else if (!data.models[provider.value]?.ready) problem = 'AI 연결 설정에서 담당을 연결하거나 캡틴을 선택해 주세요.';
      else if (active) problem = '진행 중인 테스트가 끝나면 새 테스트를 실행할 수 있어요.';
      $('#labHint').textContent = problem || (suite.value === 'smoke'
        ? '프로젝트를 실행하지 않고 Python 버전과 폴더 읽기 권한을 확인해요.'
        : '선택한 프로젝트의 테스트 코드를 실행해요. 신뢰하는 프로젝트만 선택해 주세요.');
      start.disabled = !!problem || !suite.value;
      $('#labChoose').hidden = !data.jobs.length;
      $('#labMessage').textContent = job ? `${states[job.state]} · ${job.distro} · ${suites[job.suite]}\n${job.reply}`
        : data.jobs.length ? '요청과 일치하는 기록이 없어요. 실행 기록에서 직접 골라 주세요.' : '아직 실행한 테스트가 없어요.';
      action.hidden = !job;
      if (job) {
        const cancel = job.state === 'running';
        action.disabled = !cancel && (active || !data.repo || !data.distros.includes(job.distro) || !data.models[job.provider]?.ready);
        const label = labels[cancel ? 'cancel' : 'retry'];
        if (action.textContent !== label) action.innerHTML = svg(cancel ? 'Square' : 'RotateCcw') + label;
      }
      log.hidden = !job;
      const output = log.firstElementChild;
      const text = job?.logs || (job?.state === 'running' ? '로그를 기다리고 있어요…' : '출력된 로그가 없어요.');
      if (output.textContent !== text || previousLog !== job?.id) {
        const bottom = previousLog !== job?.id || log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
        output.textContent = text;
        if (bottom) log.scrollTop = log.scrollHeight;
        previousLog = job?.id;
      }
    }
    function update(next, launched) {
      const agent = data ? provider.value : task.provider || 'pang';
      let id = jobs.value;
      if (!data && inspect) {
        id = next.jobs.find(job => (!task.provider || task.provider === job.provider) &&
          (!task.suite || task.suite === job.suite) && matches(job.distro, task.distro) &&
          (task.op !== 'cancel' || job.state === 'running'))?.id || '';
      }
      if (launched) { follow = true; id = launched.id; }
      if (follow) id = next.jobs[0]?.id || '';
      data = next;
      $('#labProject').textContent = data.repo ? `${data.repo} · 최대 10분` : '프로젝트 미설정';
      const available = data.distros.filter(name => matches(name, wanted));
      if (!wanted && available.length === 1) wanted = available[0];
      const choice = data.distros.includes(wanted) ? wanted : available.length === 1 ? available[0] : '';
      if (choice) wanted = choice;
      populate(distro, [['','배포판 선택'], ...data.distros.map(name => [name,name])], choice);
      populate(provider, Object.entries(agents).map(([key,label]) =>
        [key, label + (data.models[key]?.ready ? '' : ' · 연결 필요')]), agent);
      populate(jobs, [['','기록 선택'], ...data.jobs.map(job =>
        [job.id, `${date(job.started)} · ${agents[job.provider]} · ${job.suite} · ${states[job.state]}`])], id);
      render();
    }
    async function load(request = {op:'status'}) {
      if (busy || !open()) return;
      clearTimeout(timer);
      busy = refresh.disabled = true;
      try {
        const next = await api('lab', request);
        const launched = ['start','retry'].includes(request.op) && next.jobs[0];
        if (launched) track('lab', launched.id);
        if (open()) update(next, launched);
      } catch (error) {
        if (open()) {
          if (request.op !== 'status') notify(error.message);
          else $('#labProject').textContent = error.message;
        }
      } finally {
        busy = refresh.disabled = false;
        if (open()) timer = setTimeout(poll, data && running() ? 2200 : 10000);
      }
    }
    function poll() {
      if (!open()) return;
      if (document.hidden || !review.hidden) timer = setTimeout(poll, 2200);
      else load();
    }
    function confirm(op, target) {
      if (!target || busy || !open()) return;
      const request = op === 'start' ? {op, ...target} : {op, id:target.id};
      const cancel = op === 'cancel';
      review.innerHTML = `<div class="stack">
        <strong>${labels[op]}할까요?</strong>
        <div class="record">${safe(data.repo)} · ${safe(target.distro)}\n${agents[target.provider]} · ${suites[target.suite]}${target.started ? '\n'+safe(date(target.started)) : ''}</div>
        <p>${cancel ? '이 테스트만 중지해요. 이미 변경한 파일은 그대로 남아요.' :
          target.suite === 'smoke' ? 'Python과 폴더 접근만 확인해요.' : '프로젝트 코드가 파일과 시스템을 변경할 수 있어요. 신뢰하는 프로젝트만 실행해 주세요.'}</p>
        ${!cancel && target.provider !== 'pang' ? '<p>담당 AI에 테스트 종류와 결과 요약을 보내요. 연결한 서비스에 따라 비용이 발생할 수 있어요. 로그는 보내지 않아요.</p>' : ''}
        <button type="button" class="primary" id="labAccept">${svg(cancel?'Square':'Play')}${labels[op]}</button>
        <button type="button" class="soft" id="labBack">${svg('ChevronLeft')}돌아가기</button>
      </div>`;
      main.hidden = true;
      review.hidden = false;
      sheet.scrollTop = 0;
      const back = $('#labBack'), accept = $('#labAccept');
      back.onclick = () => {
        review.hidden = true;
        main.hidden = false;
        if (data) render();
      };
      accept.onclick = async () => {
        if (busy || accept.disabled) return;
        accept.disabled = back.disabled = true;
        accept.textContent = '요청 중…';
        await load({...request, confirm:true});
        if (open()) {
          back.onclick();
          if (jobs.value) $('#labMessage').scrollIntoView({block:'nearest'});
        }
      };
      back.focus();
    }
    refresh.onclick = () => load();
    provider.onchange = suite.onchange = () => { if (data) render(); };
    distro.onchange = () => { wanted = distro.value; if (data) render(); };
    jobs.onchange = () => { follow = false; render(); };
    start.onclick = () => confirm('start', {provider:provider.value, suite:suite.value, distro:distro.value});
    action.onclick = () => confirm(selected()?.state === 'running' ? 'cancel' : 'retry', selected());
    await load();
  };
}
