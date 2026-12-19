import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const ssh = process.platform === 'win32'
  ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
  : '/usr/bin/ssh';
const options = [
  '-n', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oUpdateHostKeys=no',
  '-oVerifyHostKeyDNS=no', '-oPreferredAuthentications=publickey', '-oClearAllForwardings=yes',
  '-oForwardAgent=no', '-oForwardX11=no', '-oPermitLocalCommand=no',
  '-oControlMaster=no', '-oControlPath=none', '-oConnectTimeout=5', '-oConnectionAttempts=1',
];
const alias = name => typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(name);
const actions = { open: 'Xcode 열기', build: 'Xcode 빌드', test: '테스트' };
const replies = {
  idle: '실행 중인 작업이 없어요.', running: '진행 중이에요.', stopped: '작업을 중지했어요.',
  success: '완료했어요.', failed: '실패했어요. 원격 컴퓨터에서 자세한 내용을 확인해 주세요.',
};
const issues = {
  config: '원격 컴퓨터에서 프로젝트와 실행 설정을 확인해 주세요.',
  busy: '이미 진행 중인 작업이 있어요. 완료 후 다시 시도해 주세요.',
  unsupported: '이 동작은 Mac에서만 사용할 수 있어요. Linux에서는 테스트를 실행할 수 있어요.',
  stopping: '중지를 요청했어요. 잠시 후 상태를 확인해 주세요.',
  inactive: '현재 중지할 작업이 없어요.',
  interrupted: '이전 작업의 종료를 확인하지 못했어요. 원격 컴퓨터에서 확인해 주세요.',
  failed: '원격 도구를 실행하지 못했어요. 설치와 실행 권한을 확인해 주세요.',
};
const blank = { platform: '', state: 'unconfigured', logs: '' };
const help = 'PC에서 OpenSSH에 등록된 Mac 또는 Linux의 별칭을 지정해 주세요.';

// Accept an explicitly declared Host entry only. Do not expand host patterns into new targets.
async function registered(config, host) {
  const text = await readFile(config, 'utf8').catch(() => '');
  return text.split(/\r?\n/).some(line => {
    const names = /^\s*Host(?:\s*=\s*|\s+)([^#]+)/i.exec(line)?.[1];
    return names?.trim().split(/\s+/).some(name => name.toLowerCase() === host.toLowerCase());
  });
}

function decode(host, stdout) {
  const { platform, state, action, issue, logs } = JSON.parse(stdout);
  if (!['macOS', 'Linux'].includes(platform) || !Object.hasOwn(replies, state)) throw new Error();
  const title = Object.hasOwn(actions, action) ? actions[action] + ' · ' : '';
  const reply = Object.hasOwn(issues, issue) ? issues[issue] : title + replies[state];
  // The helper emits compact event labels and counts, never raw terminal output.
  const recent = Array.isArray(logs) ? logs.slice(-12).filter(line =>
    typeof line === 'string' && /^[가-힣0-9 .·:()-]{1,90}$/.test(line)) : [];
  return { host, platform, state, reply, logs: recent.join('\n') };
}

export function createRemoteDev({ dataDir, run = execute, config = join(homedir(), '.ssh', 'config') }) {
  const file = join(dataDir, 'remote-dev.json');
  return async function remoteDev(data = {}) {
    const { op, host: input, confirm } = data;
    if (Object.keys(data).some(key => !['op', 'host', 'confirm'].includes(key)) ||
        !['status', 'configure', 'open', 'build', 'test', 'stop'].includes(op)) {
      throw new Error('지원하지 않는 원격 작업이에요.');
    }
    if (op === 'configure') {
      if (input !== '' && (!alias(input) || !await registered(config, input))) {
        throw new Error('PC의 OpenSSH 설정에 등록한 영문 별칭을 입력해 주세요.');
      }
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify({ host: input, version: 2 }), { flag: 'wx', mode: 0o600 });
        await rename(temp, file);
      } catch {
        await unlink(temp).catch(() => {});
        throw new Error('연결 설정을 저장하지 못했어요.');
      }
      return { ...blank, host: input, state: input ? 'idle' : 'unconfigured',
        reply: input ? '별칭을 저장했어요. 상태를 눌러 연결을 확인해 주세요.' : '저장한 별칭을 지웠어요.' };
    }
    let host, version;
    try { ({host,version} = JSON.parse(await readFile(file, 'utf8'))); }
    catch (e) { if (e.code !== 'ENOENT') throw new Error('PC에서 연결을 다시 설정해 주세요.'); }
    if (!host) return { ...blank, host: '', reply: help };
    if (!alias(host) || (input !== undefined && host !== input)) throw new Error('선택한 컴퓨터를 다시 확인해 주세요.');
    if (op !== 'status' && confirm !== true) throw new Error('원격 컴퓨터와 실행할 작업을 확인해 주세요.');
    const offline = { ...blank, host, state: 'offline' };
    if (!await registered(config, host)) return { ...offline, reply: help };
    try {
      // Existing hosts keep their installed helper until configured again.
      const helper = version === undefined ? '.local/share/pangpang/pang-remote.py' : '.local/share/captain-agent/captain-remote.py';
      const { stdout } = await run(ssh, [...options, host, 'python3 -I ' + helper + ' ' + op], {
        shell: false, windowsHide: true, timeout: 11000, maxBuffer: 32768,
      });
      return decode(host, stdout);
    } catch {
      return { ...offline, reply: '원격 응답을 확인하지 못했어요. 다시 실행하기 전에 SSH 키, 등록된 호스트 키와 원격 도구를 확인해 주세요.' };
    }
  };
}
