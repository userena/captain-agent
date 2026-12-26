import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, win32 } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const wsl = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe');
const appRoot = fileURLToPath(new URL('../',import.meta.url));
const runner = readFileSync(new URL('../tools/captain-runner.py', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const suites = new Set(['smoke', 'node', 'npm', 'pytest', 'unittest', 'go', 'cargo']);
const providers = new Set(['pang', 'codex', 'gemini', 'claude']);
const results = {
  success: '테스트가 통과했어요.', failed: '테스트에 실패했어요. 실행 로그를 확인해 주세요.',
  cancelled: '테스트를 취소했어요.', timeout: '제한 시간 10분이 지나 테스트를 중지했어요.',
};

async function project(getRepo) {
  try {
    const path = await getRepo();
    if (typeof path !== 'string' || !isAbsolute(path) || !basename(path) || /^(?:\\\\|\/\/)|[\x00-\x1f]/.test(path)) return '';
    const cwd = await realpath(path);
    if (!basename(cwd) || relative(path, cwd) || !(await stat(cwd)).isDirectory()) return '';
    return cwd;
  } catch { return ''; }
}

// Keep only a short tail in memory, outside the model conversation.
function append(job, chunk) {
  job.logs = (job.logs + chunk).slice(-12000)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/((?:api[_-]?key|token|password|secret|authorization)\s*[:=]\s*|bearer\s+)[^\r\n]+/gi, '$1[숨김]')
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|AIza)[a-z0-9_-]{12,}/gi, '[숨김]').slice(-12000);
}

function execute({ job, cwd, controller }, { windows, launch, timeoutMs }) {
  const args = ['-I', '-u', '-c', runner, job.suite];
  if (windows) args.unshift('--distribution', job.distro, '--cd', cwd, '--exec', '/usr/bin/python3');
  // Do not forward server API keys or WSLENV to arbitrary test processes.
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'TEMP', 'TMP',
    'HOME', 'USER', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if(windows && job.distro==='Ubuntu' && ['node','npm'].includes(job.suite) && !relative(appRoot,cwd)){
    args.push('captain');
  }
  const child = launch(windows ? wsl : '/usr/bin/python3', args, {
    cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
  });
  return new Promise(resolve => {
    let finished = false, reason, fallback;
    function stop(state) {
      if (finished || reason) return;
      reason = state;
      // Normally the runner terminates its own group and exits within 2 s.
      fallback = setTimeout(() => {
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
      }, 6000);
      child.stdin.end('stop\n');
    }
    const timeout = setTimeout(() => stop('timeout'), timeoutMs);
    const cancel = () => stop('cancelled');
    controller.signal.addEventListener('abort', cancel, { once: true });
    child.stdin.on('error', () => {}); // The process can exit while we close its pipe.
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.setEncoding('utf8');
      pipe.on('data', data => { if (!finished) append(job, data); });
    }
    function close(code) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(fallback);
      controller.signal.removeEventListener('abort', cancel);
      const state = reason || (code === 0 ? 'success' : code === 124 ? 'timeout' : code === 130 ? 'cancelled' : 'failed');
      resolve({ state, code: Number.isInteger(code) ? code : -1 });
    }
    child.once('error', () => close(-1));
    child.once('close', close);
  });
}

export function createLab({ getRepo, ask, models, saveReport = () => {}, platform = process.platform,
  list = promisify(execFile), launch = spawn, timeoutMs = 600000 }) {
  const windows = platform === 'win32';
  const jobs = [];
  let active, cached = [], refreshAt = 0;

  async function distributions(refresh) {
    if (!windows) return platform === 'linux' ? ['Linux'] : [];
    if (refresh || Date.now() >= refreshAt) {
      try {
        const { stdout } = await list(wsl, ['-l', '-q'], { windowsHide: true, shell: false,
          timeout: 5000, maxBuffer: 65536, encoding: 'buffer' });
        const text = Buffer.isBuffer(stdout) ? stdout.toString(stdout.includes(0) ? 'utf16le' : 'utf8') : stdout;
        cached = [...new Set(text.split(/\r?\n/).map(s => s.trim()).filter(s =>
          /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,99}$/u.test(s) && !/^docker-desktop(?:-|$)/i.test(s)))];
      } catch { cached = []; }
      refreshAt = Date.now() + 5000;
    }
    return [...cached];
  }

  async function consult({ controller, job }, prompt) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
    signal.throwIfAborted();
    const stopped = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    const text = await Promise.race([ask(job.provider, prompt, { signal }), stopped]);
    return typeof text === 'string' ? text.trim() : '';
  }

  async function run(task) {
    const { job, cwd, controller: { signal } } = task;
    let result, state = 'failed', reply = '테스트를 시작하지 못했어요. Linux와 Python 설치를 확인해 주세요.';
    try {
      if (job.provider !== 'pang') {
        reply = '모델에서 실행 동의를 받지 못해 테스트를 시작하지 않았어요.';
        const decision = await consult(task, '사용자가 확인한 Linux 테스트 ' + job.suite +
          ' 실행에 동의하면 RUN, 중단하려면 STOP 한 단어만 답하세요. 직접 도구를 실행하지 마세요.');
        if (decision !== 'RUN') {
          if (decision === 'STOP') state = 'cancelled';
          return;
        }
      }
      if (await project(getRepo) !== cwd) {
        reply = '프로젝트가 바뀌어 실행하지 않았어요. 설정을 다시 확인해 주세요.';
        return;
      }
      signal.throwIfAborted();
      job.reply = '테스트를 실행하고 있어요.';
      reply = 'Linux와 테스트 도구를 실행할 수 있는지 확인해 주세요.';
      const start = Date.now();
      result = await execute(task, { windows, launch, timeoutMs });
      state = result.state;
      reply = results[state];
      if (job.provider !== 'pang' && ['success', 'failed'].includes(state) && !signal.aborted) {
        job.reply = '테스트를 마치고 결과를 정리하고 있어요.';
        // No free-form data from the machine or the user enters either prompt.
        const report = await consult(task, '테스트 결과를 한국어 한 문장으로 보고하세요. 원인은 추측하지 마세요. ' +
          (state === 'success' ? '성공' : '실패') + ', 종료 코드 ' + result.code + ', 소요 시간 ' + (Date.now() - start) + 'ms.');
        if (report && /[가-힣]/.test(report)) reply = report.slice(0, 500);
      }
    } catch { /* Keep a local summary. Never expose model errors or spawn arguments. */ }
    finally {
      if (signal.aborted && !result) {
        state = 'cancelled';
        reply = results.cancelled;
      }
      Object.assign(job, { state, reply, ended: Date.now() });
      active = null;
      try { saveReport({ ...job }); } catch { job.reply += ' 보고서를 저장하지 못했어요.'; }
    }
  }

  return async function lab({ op = 'status', confirm, id, ...options } = {}) {
    if (!['status', 'start', 'retry', 'cancel'].includes(op)) throw new Error('지원하지 않는 테스트 요청이에요.');
    if (op !== 'status' && confirm !== true) throw new Error('테스트 요청을 먼저 확인해 주세요.');
    if (op === 'cancel') {
      if (!active || active.job.id !== id) throw new Error('진행 중인 테스트를 찾지 못했어요.');
      active.job.reply = '취소 요청을 처리하고 있어요.';
      active.controller.abort();
    }
    const start = op === 'start' || op === 'retry';
    const [cwd, distros] = await Promise.all([project(getRepo), distributions(start)]);
    const available = models();
    if (start) {
      if (active) throw new Error('이미 진행 중인 테스트가 있어요.');
      if (!cwd) throw new Error('PC에서 프로젝트 폴더를 먼저 지정해 주세요.');
      const previous = op === 'retry' ? jobs.find(row => row.job.id === id) : null;
      if (op === 'retry' && (!previous || previous.cwd !== cwd)) throw new Error('이 프로젝트의 이전 테스트를 찾지 못했어요.');
      const { provider = 'pang', distro, suite } = previous?.job ?? options;
      if (!suites.has(suite)) throw new Error('목록에서 테스트 종류를 선택해 주세요.');
      if (!distros.includes(distro)) throw new Error('등록된 Linux 배포판을 선택해 주세요.');
      if (!providers.has(provider) || available[provider]?.ready !== true) throw new Error('연결된 모델을 선택해 주세요.');
      const job = { id: randomUUID(), provider, distro, suite, state: 'running', started: Date.now(), logs: '',
        reply: provider === 'pang' ? '테스트를 준비하고 있어요.' : '모델에 실행 동의를 요청하고 있어요.' };
      active = { job, cwd, controller: new AbortController() };
      jobs.unshift({ job, cwd });
      if (jobs.length > 25) jobs.pop();
      void run(active);
    }
    return { distros, models: available, repo: basename(cwd), jobs: jobs.map(({ job }) => ({ ...job })) };
  };
}
