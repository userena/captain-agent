import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { privateFile, privacyKinds, requirePrivateScan } from './git-privacy.mjs';

const execute = promisify(execFile);
const runCLI = async (file, args, options) => (await execute(file, args, options)).stdout;
const hash = data => createHash('sha256').update(data).digest('hex');
const busy = new Set();
const stale = '작업 폴더나 변경 내용이 달라졌어요. 상태를 다시 확인해 주세요.';
const profileName = /^[a-zA-Z0-9_][a-zA-Z0-9_.@+-]{0,127}$/;
const clean = s => typeof s === 'string' && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/.test(s);

function githubRepo(url, httpsOnly = false) {
  if (!clean(url)) return '';
  const m = /^(https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,104})\/?$/i.exec(url);
  if (!m || (httpsOnly && !m[1].startsWith('https://'))) return '';
  const name = m[3].replace(/\.git$/i, '');
  return !name || /^\.+$/.test(name) || name.length > 100 ? '' : m[2] + '/' + name;
}

function options(extra = {}, timeout = 12000) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(?:GIT_(?:DIR|COMMON_DIR|INDEX_FILE|WORK_TREE|CONFIG.*|OBJECT_DIRECTORY|NAMESPACE|ASKPASS|TRACE.*)|SSH_ASKPASS)$/i.test(name)) delete env[name];
  }
  return { shell: false, windowsHide: true, timeout, cwd:process.platform==='win32'?process.env.SystemRoot:'/',
    maxBuffer: 4 * 1024 * 1024, env: {
    ...env, AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off', GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GIT_OPTIONAL_LOCKS: '0',
    AWS_EC2_METADATA_DISABLED:'true', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',
    GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ClearAllForwardings=yes',
    GIT_ALLOW_PROTOCOL: 'https:ssh', ...extra,
  } };
}

async function services(run, profile) {
  const check = async (cli, args) => {
    try {
      const response = await run(cli, args, options());
      return cli === 'aws' && !/^\d{12}$/.test(response.trim()) ? '연결 확인 필요' : '연결됨';
    } catch (e) {
      if (cli === 'gh') {
        try {
          const accounts = await run('git', ['credential-manager', 'github', 'list'], options());
          const login = accounts.split(/\r?\n/).find(s =>
            s.length <= 39 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(s));
          if (login) return 'Git에 등록됨 · @' + login;
        } catch { /* Older installations may not have Git Credential Manager. */ }
      }
      return e.code === 'ENOENT' ? 'CLI 설치 필요' : '연결 확인 필요';
    }
  };
  const [profiles, aws, github] = await Promise.all([
    run('aws', ['configure', 'list-profiles'], options())
      .then(s => s.split(/\r?\n/).filter(name => profileName.test(name))).catch(() => []),
    check('aws', ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text',
      ...(profile ? ['--profile', profile] : [])]),
    check('gh', ['auth', 'status', '--hostname', 'github.com']),
  ]);
  return { profiles, profile, aws, github };
}

const sensitiveText = /-----BEGIN [^\r\n-]*PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AIza|xox[baprs]-)[a-zA-Z0-9_-]{20,}|(?:aws_secret_access_key|api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*["']?[a-zA-Z0-9_+/=-]{12,}|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:@]+:[^\s/@]+@/i;

// Porcelain v2 reports the index and worktree columns separately. Only an
// unstaged regular file, a deletion or a new file can enter the picker.
async function changes(root, records) {
  const files = [], fingerprints = [];
  let omitted = 0, budget = 64 * 1024 * 1024;
  for (const line of records) {
    if (!line || line.startsWith('# ')) continue;
    const entry = /^1 \.([MD]) N\.\.\. (100644|100755) \d+ \d+ \w+ \w+ (.+)$/s.exec(line);
    const kind = line.startsWith('? ') ? '?' : entry?.[1];
    const name = kind === '?' ? line.slice(2) : entry?.[3];
    if (!name || !clean(name) || name.includes('\\') || name.includes(':') ||
        name.split('/').some(part => !part || part === '.' || part === '..') ||
        privateFile(name) || privacyKinds(name).length || files.length >= 300) {
      omitted++;
      continue;
    }
    const path = join(root, name);
    if (kind === 'D') {
      // A path which became a directory could select all of its descendants.
      try { await lstat(path); omitted++; continue; }
      catch (e) { if (e.code !== 'ENOENT') { omitted++; continue; } }
    } else {
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || stat.size > Math.min(budget, 8 * 1024 * 1024) ||
            relative(path, await realpath(path))) { omitted++; continue; }
        budget -= stat.size;
        const bytes = await readFile(path);
        const text=bytes.toString('utf8');
        if (sensitiveText.test(text) || privacyKinds(text,name).length) { omitted++; continue; }
        fingerprints.push([name, stat.mode, hash(bytes)]);
      } catch { omitted++; continue; }
    }
    files.push({ name, status: { '?': '추가', M: '수정', D: '삭제' }[kind] });
  }
  return { files, fingerprints, omitted };
}

export function captainGit(root) {
  return gitFor(runCLI, root);
}

export async function captainSelection(root, git, message) {
  if (!clean(message) || !message.trim() || message.length > 160 || sensitiveText.test(message) || privacyKinds(message).length) {
    throw Error('커밋 제목에 민감한 내용을 넣지 마세요.');
  }
  const records = (await git(['status','--porcelain=v2','-z','--no-renames','--untracked-files=all'])).split('\0');
  const {files} = await changes(root, records);
  return files.filter(entry=>entry.status!=='삭제').map(entry=>entry.name);
}

function gitFor(run, root) {
  return (args, env) => run('git', ['--literal-pathspecs', '-C', root,
    '-c', 'core.fsmonitor=false', '-c', 'http.followRedirects=false',
    ...(args[0] === 'push' ? ['-c', 'remote.origin.mirror=false'] : []),
    ...args], options(env, args[0] === 'push' ? 60000 : 20000));
}

const unavailable = { repo: '', branch: '', remote: '', ahead: 0, files: [], token: '',
  canConnect: false, canCommit: false, canPush: false, note: 'PC에서 Git 저장소 폴더를 지정해 주세요.' };

async function inspect(git, root) {
  const repoPath = (await git(['rev-parse', '--show-toplevel'])).trimEnd();
  if (relative(root, await realpath(repoPath))) throw new Error('잘못된 폴더');
  const [raw, remotes] = await Promise.all([
    git(['status', '--porcelain=v2', '--branch', '--no-renames', '-z', '-uall']),
    git(['remote']),
  ]);
  const records = raw.split('\0');
  const value = prefix => records.find(s => s.startsWith(prefix))?.slice(prefix.length);
  const head = value('# branch.oid ');
  const current = value('# branch.head ');
  if (!head || !clean(current)) throw new Error('브랜치 오류');
  const branch = current === '(detached)' ? '' : current;
  const hasOrigin = remotes.split(/\r?\n/).includes('origin');
  const [fetchURL, pushURL] = hasOrigin ? await Promise.all([
    git(['remote', 'get-url', '--all', 'origin']),
    git(['remote', 'get-url', '--push', '--all', 'origin']),
  ]).then(urls => urls.map(s => s.replace(/\r?\n$/, ''))) : ['', ''];
  const id = githubRepo(fetchURL);
  const remote = id && id.toLowerCase() === githubRepo(pushURL).toLowerCase() ? id : '';
  const note = [];
  if (!branch) note.push('PC에서 작업할 브랜치를 선택해 주세요.');
  if (hasOrigin && !remote) note.push('origin의 가져오기와 푸시 주소가 같은 GitHub 저장소인지 확인해 주세요.');
  let ahead = 0, behind = 0, tracking = '';
  if (remote && branch && head !== '(initial)') {
    const ref = 'refs/remotes/origin/' + branch;
    tracking = (await git(['for-each-ref', '--format=%(refname) %(objectname)', ref]))
      .split(/\r?\n/).find(s => s.startsWith(ref + ' '))?.slice(ref.length + 1) ?? '';
    if (tracking) {
      const counts = await git(['rev-list', '--left-right', '--count', tracking + '...' + head]);
      [behind, ahead] = counts.trim().split(/\s+/).map(Number);
      if (behind) note.push('로컬 기록상 GitHub에만 있는 커밋이 ' + behind + '개예요. PC에서 변경을 동기화한 뒤 다시 확인해 주세요.');
    } else {
      ahead = Number((await git(['rev-list', '--count', head])).trim());
      note.push('원격 브랜치의 로컬 기록이 없어 전체 커밋 수를 표시해요.');
    }
    if (![behind,ahead].every(n => Number.isSafeInteger(n) && n>=0)) throw new Error('브랜치 기록 오류');
  }
  const { files, fingerprints, omitted } = await changes(root, records);
  if (omitted) note.push('스테이징된 파일, 민감하거나 지원하지 않는 변경 등 ' + omitted + '건을 제외했어요.');
  const token = hash(JSON.stringify([root, raw, fetchURL, pushURL, tracking, files, fingerprints]));
  const state = { repo: basename(root), branch, remote, ahead, files, token, canConnect: !hasOrigin,
    canCommit: !!branch && !!files.length, canPush: !!branch && !!remote && ahead > 0 && !behind, note: note.join(' ') };
  return { state, head };
}

// Hold Git's normal index lock, but let Git work on a private copy. A failed
// commit must not leave intent-to-add entries in the user's staging area.
async function commit(git, names, newFiles, message) {
  const index = (await git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trimEnd();
  const lock = index + '.lock';
  const temp = index + '.captain-agent-' + randomUUID();
  const env = { GIT_INDEX_FILE: temp };
  const handle = await open(lock, 'wx');
  try {
    await handle.close();
    try {
      const bytes = await readFile(index);
      const file = await open(temp, 'wx', 0o600);
      try { await file.writeFile(bytes); } finally { await file.close(); }
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (newFiles.length) await git(['add', '--intent-to-add', '--', ...newFiles], env);
    await git(['commit', '--only', '-m', message, '--', ...names], env);
    await rename(temp, index);
  } finally {
    await unlink(temp).catch(() => {});
    await unlink(lock);
  }
}

export function createWork({ repo = '', profile = '', run = runCLI } = {}) {
  return async function work({ op, token, files, message, url } = {}) {
    if (!['status', 'commit', 'push', 'connect'].includes(op)) throw new Error('지원하지 않는 작업이에요.');
    if (typeof profile !== 'string' || (profile && !profileName.test(profile))) throw new Error('AWS 프로필을 확인해 주세요.');
    const status = op === 'status';
    const empty = { ...unavailable, files: [], reply: '' };
    if (!repo || typeof repo !== 'string' || !isAbsolute(repo) || !clean(repo) || /^[/\\]{2}/.test(repo)) {
      if (!status) throw new Error(empty.note);
      return { ...empty, ...await services(run, profile) };
    }
    const root = await realpath(repo).catch(() => '');
    const git = gitFor(run, root);
    if (busy.has(root)) throw new Error('작업이 진행 중이에요. 잠시 후 다시 시도해 주세요.');
    if (!status) busy.add(root);
    try {
      const [snapshot, accounts] = await Promise.all([
        root ? inspect(git, root).catch(() => null) : null,
        status ? services(run, profile) : null,
      ]);
      if (!snapshot) {
        const note = 'PC에서 Git 설치와 저장소의 최상위 폴더를 확인해 주세요.';
        if (!status) throw new Error(note);
        return { ...empty, ...accounts, note };
      }
      const { state, head } = snapshot;
      if (status) return { ...state, ...accounts, reply: '' };
      if (token !== state.token) throw new Error(stale);
      let reply;
      if (op === 'connect') {
        if (!state.canConnect || !githubRepo(url, true)) throw new Error('기존 origin과 GitHub HTTPS 주소를 확인해 주세요.');
        try { await git(['remote', 'add', 'origin', url]); }
        catch { throw new Error('원격 저장소를 등록하지 못했어요. PC에서 설정을 확인해 주세요.'); }
        reply = 'GitHub 주소를 origin에 등록했어요.';
      } else if (op === 'commit') {
        const allowed = new Map(state.files.map(f => [f.name, f.status]));
        if (!state.canCommit || !Array.isArray(files) || !files.length || files.length > allowed.size ||
            new Set(files).size !== files.length || !files.every(f => allowed.has(f))) {
          throw new Error('목록에 있는 변경 파일을 선택해 주세요.');
        }
        if (!clean(message) || !message.trim() || message.length > 240 || sensitiveText.test(message) || privacyKinds(message).length) {
          throw new Error('민감한 정보 없이 커밋 메시지를 240자 이내로 입력해 주세요.');
        }
        try { await commit(git, files, files.filter(f => allowed.get(f) === '추가'), message.trim()); }
        catch { throw new Error('커밋을 확인하지 못했어요. PC에서 Git 작성자와 저장소 상태를 확인해 주세요.'); }
        reply = '선택한 파일 ' + files.length + '개를 로컬에 커밋했어요.';
      } else {
        if (!state.canPush) throw new Error('푸시할 커밋과 GitHub 원격 설정을 확인해 주세요.');
        const ref='refs/heads/'+state.branch;
        const remoteHead=async()=>{
          const row=(await git(['ls-remote','--refs','origin',ref])).trim();
          if(!row)return;
          const [id,name,...extra]=row.split(/\s+/);
          if(name!==ref||extra.length||!/^([a-f\d]{40}|[a-f\d]{64})$/.test(id))throw Error();
          return id;
        };
        let base;
        try{
          base=await remoteHead();
          if(base===head)throw Error();
          if(base)await git(['merge-base','--is-ancestor',base,head]);
        }catch{throw Error('GitHub 브랜치와 로컬 기록을 동기화한 뒤 다시 확인해 주세요.')}
        await requirePrivateScan(root,head,{history:true,base});
        try {
          await git(['push', '--no-force', '--no-follow-tags', '--recurse-submodules=no', 'origin',
            head + ':' + ref]);
        } catch { throw new Error('푸시를 확인하지 못했어요. PC에서 인증과 원격 브랜치 상태를 확인해 주세요.'); }
        try {
          if(await remoteHead()!==head)throw Error();
          await requirePrivateScan(root,head,{history:true,base});
        } catch { throw new Error('푸시 후 GitHub 확인이 끝나지 않았어요. 다시 보내지 말고 원격 기록과 민감 정보를 확인하세요.'); }
        reply = 'GitHub의 ' + state.branch + ' 브랜치에 푸시하고 민감 정보 검사를 마쳤어요.';
      }
      const [updated, connection] = await Promise.all([inspect(git, root).catch(() => null), services(run, profile)]);
      return { ...(updated?.state ?? { ...empty, note: '상태를 다시 확인해 주세요.' }), ...connection, reply };
    } finally {
      if (!status) busy.delete(root);
    }
  };
}
