const states = {
  available: '사용 가능', starting: '시작 중', stopping: '중지 중', stopped: '중지됨',
  creating: '생성 중', 'backing-up': '백업 중', modifying: '변경 중',
  rebooting: '재시작 중', maintenance: '유지 보수 중', upgrading: '업데이트 중',
  failed: '오류', 'storage-full': '저장 공간 부족', unknown: '미확인',
};
const engines = { postgres: 'PostgreSQL', 'aurora-postgresql': 'Aurora PostgreSQL' };
const formatTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const amount = (value, unit) => Number.isFinite(value) ? value.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + unit : '자료 없음';

export function createDatabasePanel({getState, api, modal, safe, svg, row, pair}) {
  const guest = () => {
    const state = getState();
    return !state || state.guest || state.paired === false;
  };
  return async function database(task = {}) {
    if (guest()) return pair();
    const selected = typeof task.id === 'string' ? task.id : '';
    modal('데이터베이스', `<div class="stack" id="databasePanel">
      <div>
        <div class="sectionhead"><strong data-profile>AWS · 서울</strong><small>조회 전용</small></div>
        <p>서버 상태와 성능 지표만 확인해요. DB 안의 데이터는 열거나 수정하지 않아요.</p>
      </div>
      <p role="status" data-status>상태를 확인하고 있어요…</p>
      <div class="stack" data-instances></div>
      <div class="rowlist">
        <button type="button" class="soft" data-refresh>${svg('RefreshCw')}상태 새로고침</button>
        ${row('studio','개발실로','ChevronLeft')}
      </div>
    </div>`);
    const panel = document.querySelector('#databasePanel');
    const open = () => panel.isConnected && panel.closest('dialog')?.open;
    const status = panel.querySelector('[data-status]');
    const list = panel.querySelector('[data-instances]');
    const refresh = panel.querySelector('[data-refresh]');
    let busy = false;

    function card(item) {
      const {id, engine, state, version, multiAZ, storageGiB} = item;
      const label = Object.hasOwn(states, state) ? states[state] : state || '미확인';
      const type = Object.hasOwn(engines, engine) ? engines[engine] : engine || '엔진 미확인';
      const info = [
        type + (version ? ' ' + version : ''),
        typeof multiAZ === 'boolean' && (multiAZ ? '다중 AZ 사용' : '다중 AZ 미사용'),
        Number.isFinite(storageGiB) && '할당 ' + amount(storageGiB, ' GiB'),
      ].filter(Boolean).join(' · ');
      return `<section class="stack">
        <div>
          <div class="sectionhead"><strong>${safe(item.name || id)}</strong><small>${safe(label)}</small></div>
          <small>${safe(id)}</small><p>${safe(info)}</p>
        </div>
        <button type="button" class="${selected === id ? 'primary' : 'soft'}" data-metrics="${safe(id)}" aria-label="${safe(item.name || id)} 성능 지표 조회">${svg('ListChecks')}성능 지표 조회</button>
        <div role="status" data-result hidden></div>
      </section>`;
    }

    function metrics(item, result) {
      const {cpu, connections, freeGiB, at} = result;
      const timestamp = Date.parse(at);
      const when = Number.isFinite(timestamp) ? formatTime.format(timestamp) + ' · 서울 시간 · 1분 평균' : '측정 시각 미확인';
      const space = item.engine === 'aurora-postgresql' ? '로컬 임시 여유 공간' : 'DB 여유 공간';
      return `<div class="record"><strong>CPU 사용률 · ${amount(cpu, '%')}</strong>연결 수 · ${amount(connections, '개')}<br>${space} · ${amount(freeGiB, ' GiB')}<br><time>${safe(when)}</time></div>`;
    }

    async function load(item, output = status) {
      if (busy || !open()) return;
      if (guest()) return pair();
      busy = true;
      refresh.disabled = true;
      list.querySelectorAll('button').forEach(b => b.disabled = true);
      output.hidden = false;
      output.textContent = item ? '성능 지표를 확인하고 있어요…' : '상태를 확인하고 있어요…';
      try {
        const query = item ? {op:'metrics', id:item.id} : {op:'status'};
        const data = await api('database', query);
        if (!open()) return;
        if (guest()) return pair();
        if (item) {
          if (data.metrics && [data.metrics.cpu, data.metrics.connections, data.metrics.freeGiB].some(Number.isFinite))
            output.innerHTML = metrics(item, data.metrics);
          else output.textContent = data.reply || '조회할 지표가 없어요.';
          return;
        }
        panel.querySelector('[data-profile]').textContent = 'AWS · 서울' + (data.profile ? ' · '+data.profile : '');
        const items = (data.instances || []).filter(({id}) => typeof id === 'string')
          .sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
        list.innerHTML = items.map(card).join('');
        status.hidden = !!items.length && !data.incomplete && (!selected || items.some(item => item.id === selected));
        status.textContent = selected && !items.some(item => item.id === selected)
          ? '선택한 DB 상태를 확인하지 못했어요.' : data.reply || '조회할 DB가 없어요.';
        for (const button of list.querySelectorAll('[data-metrics]')) {
          const instance = items.find(row => row.id === button.dataset.metrics);
          const result = button.closest('section').querySelector('[data-result]');
          button.addEventListener('click', () => load(instance, result));
        }
      } catch (error) {
        if (!item) list.replaceChildren();
        output.textContent = error.message || '조회하지 못했어요. 다시 시도해 주세요.';
      } finally {
        busy = false;
        refresh.disabled = false;
        list.querySelectorAll('button').forEach(b => b.disabled = false);
      }
    }
    refresh.addEventListener('click', () => load());
    await load();
  };
}
