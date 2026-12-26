"""Captain test workspace. No Windows dependencies, private settings or Git database."""
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIN = Path.home() / '.local/bin'
IMAGE = 'docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202'
DOCKER = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']
CONTAINER_TESTS = ['dev-tools', 'dev-intent', 'dev-voice', 'dusklet-harness', 'pipeline', 'dot-pipeline',
                   'voice-check', 'gemini-review', 'pang-decision', 'away', 'lab']
WINDOWS_ONLY = {
    b'Windows PowerShell can compile the native input layout without sending any input',
    b'Windows CurrentUser DPAPI round-trips a synthetic key and rejects a provider swap',
}


def run(args, env, cwd=ROOT, timeout=60):
    return subprocess.run(args, env=env, cwd=cwd, timeout=timeout, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


def require(ok, hint):
    if not ok:
        raise ValueError(hint)


def env_for(home):
    return dict(HOME=str(home), LANG='C.UTF-8', PATH=f'{BIN}:/usr/local/bin:/usr/bin:/bin',
                GIT_TERMINAL_PROMPT='0', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
                npm_config_cache=str(Path.home() / '.cache/pang/npm'))


def version(args, env):
    res = run(args, env, timeout=12)
    found = re.search(rb'\b(?:v)?(\d+\.\d+\.\d+)\b', res.stdout)
    require(res.returncode == 0 and found, '개발 도구 버전 확인 실패')
    return found[1].decode()


def engine(env):
    for _ in range(12):
        result = run(DOCKER + ['version', '--format', '{{.Server.Version}}'], env, timeout=5)
        if result.returncode == 0 and re.fullmatch(rb'\d+\.\d+\.\d+\s*', result.stdout):
            return result.stdout.decode().strip()
        time.sleep(0.5)
    raise ValueError('Ubuntu Docker 엔진 연결 실패')


def snapshot(dest, env):
    names = run(['/usr/bin/git', 'ls-files', '--cached', '-z'], env)
    require(names.returncode == 0, 'Git 작업 폴더 확인 실패')
    for raw in names.stdout.split(b'\0'):
        if not raw:
            continue
        name = Path(os.fsdecode(raw))
        if not (str(name) in ('package.json', 'package-lock.json', 'LICENSE', 'Captain Agent.cmd',
                              '.gitignore', '.gitattributes') or name.parts[0] in
                ('server', 'test', 'public', 'tools', 'notices', '.github') or
                (len(name.parts) == 1 and name.suffix == '.md')):
            continue
        require(not name.is_absolute() and '..' not in name.parts and
                not any(p in ('.local', '.git', 'node_modules') or p.startswith('.env')
                        for p in name.parts), '허용되지 않은 테스트 파일')
        source = ROOT / name
        if not source.exists() and not source.is_symlink():
            continue
        require(source.resolve(strict=True) == source and stat.S_ISREG(source.lstat().st_mode),
                '연결 파일은 테스트 복사본에 넣을 수 없어요.')
        target = dest / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    require((dest / 'test/lab.test.mjs').is_file(), '테스트 파일 확인 실패')


def install(dest, env, online):
    packages = json.loads((dest / 'package-lock.json').read_text())['packages']
    for key, entry in packages.items():
        if key:
            require(entry.get('resolved', '').startswith('https://registry.npmjs.org/') and
                    entry.get('integrity', '').startswith('sha512-'), '패키지 출처와 무결성 확인 필요')
    args = ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/']
    if not online:
        args.append('--offline')
    result = run(args, env, dest, 180)
    require(result.returncode == 0, '리눅스 패키지 준비 실패 · pang setup을 확인하세요.')


def tests(label, cmd, env, dest):
    result = run(cmd, env, dest, 540)
    counts = {key.decode(): int(v) for key, v in re.findall(
        rb'^# (tests|pass|fail|skipped|cancelled|todo) (\d+)\s*$', result.stdout, re.M)}
    skipped = re.findall(rb'^ok \d+ - (.*) # SKIP(.*)$', result.stdout, re.M)
    expected = (all(title in WINDOWS_ONLY for title, _ in skipped) if label == 'Ubuntu' else
                len(skipped) <= 1 and all(reason.strip() == b'Python 3 unavailable' for _, reason in skipped))
    ok = (result.returncode == 0 and counts.get('pass', 0) > 0 and expected and
          counts.get('skipped') == len(skipped) and counts.get('tests') == counts['pass'] + len(skipped)
          and counts.get('fail') == counts.get('cancelled') == counts.get('todo') == 0)
    print(f"{label} · {counts.get('pass', 0)}개 통과 · {counts.get('skipped', 0)}개 제외 · "
          f"{counts.get('fail', 0)}개 실패", flush=True)
    if not ok:
        failed = set(re.findall(rb'\btest/([a-z0-9-]+\.test\.mjs):\d+', result.stdout))
        print('검토할 테스트', ', '.join(sorted(f.decode() for f in failed)[:12]))
    return ok


def main(action):
    require(action in ('check', 'setup', 'linux', 'docker', 'both'), '지원하지 않는 작업')
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='pang-', dir='/tmp') as tmp:
        home = Path(tmp)
        env = env_for(home)
        node = version(['node', '--version'], env)
        require(int(node.split('.')[0]) >= 24, 'Ubuntu에 Node 24 이상을 먼저 준비하세요.')
        if action != 'linux':
            print(f"Ubuntu · Node {node} · npm {version(['npm', '--version'], env)} · "
                  f"Docker {engine(env)} · Compose {version(DOCKER + ['compose', 'version'], env)}",
                  flush=True)
            image = run(DOCKER + ['image', 'inspect', IMAGE, '--format', '{{.Os}}'], env)
            if image.returncode and action == 'setup':
                image = run(DOCKER + ['pull', IMAGE], env, timeout=200)
            require(image.returncode == 0, '도커 이미지가 없어요. pang setup을 실행하세요.')
        if action == 'check':
            return True
        dest = home / 'project'
        dest.mkdir()
        snapshot(dest, env)
        install(dest, env, action == 'setup')
        if action == 'setup':
            print('Ubuntu 패키지 캐시와 도커 테스트 이미지 준비 완료')
            return True
        ok = True
        cmd = ['node', '--test', '--test-concurrency=2', '--test-reporter=tap']
        if action in ('linux', 'both'):
            ok = tests('Ubuntu', cmd + ['test/*.test.mjs'], env, dest)
        if action in ('docker', 'both'):
            args = DOCKER + ['run', '--rm', '--pull=never', '--network=none', '--read-only',
                '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128',
                '--memory=768m', '--cpus=2', '--user', f'{os.getuid()}:{os.getgid()}',
                '--tmpfs=/tmp:rw,noexec,nosuid,size=96m', '--env', 'HOME=/tmp',
                '--mount', f'type=bind,source={dest},target=/app,readonly', '--workdir', '/app',
                IMAGE] + cmd + ['test/' + name + '.test.mjs' for name in CONTAINER_TESTS]
            ok = tests('Docker', args, env, dest) and ok
        return ok


if __name__ == '__main__':
    try:
        sys.exit(0 if main(sys.argv[1] if len(sys.argv) == 2 else '') else 1)
    except ValueError as exc:
        print(str(exc) if type(exc) is ValueError else '테스트 설정을 확인하세요.', file=sys.stderr)
        sys.exit(1)
    except (OSError, subprocess.SubprocessError):
        print('Ubuntu 도구와 실행 시간을 확인하세요.', file=sys.stderr)
        sys.exit(1)
