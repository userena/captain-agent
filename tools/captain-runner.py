"""Captain Agent Linux tests. stdin belongs to the supervisor, never to tests."""
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time


COMMANDS = {
    'node': ['node', '--test'],
    'npm': ['npm', 'test'],
    'pytest': [sys.executable, '-m', 'pytest'],
    'unittest': [sys.executable, '-m', 'unittest', 'discover'],
    'go': ['go', 'test', './...'],
    'cargo': ['cargo', 'test'],
}


def stop_group(process):
    # Don't reap the group leader until both signals have been sent. Its PID
    # stays reserved even if a grandchild is the only process ignoring TERM.
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            break
        if sig == signal.SIGTERM:
            time.sleep(1)
    process.wait()


def run(suite, captain=False):
    if suite == 'smoke':
        if not os.path.isdir(os.getcwd()) or not os.access('.', os.R_OK | os.X_OK):
            print('프로젝트 폴더를 읽을 수 없어요.')
            return 1
        print('Python ' + sys.version.split()[0] + ' · 프로젝트 폴더 읽기 확인 완료')
        return 0
    if suite not in COMMANDS:
        return 2

    stopped = False

    def interrupt(*_):
        nonlocal stopped
        stopped = True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, interrupt)
    # The user may already have cancelled while WSL was starting up.
    if stopped or select.select([sys.stdin], [], [], 0)[0]:
        return 130
    deadline = time.monotonic() + 600
    args = COMMANDS[suite]
    # Node's default discovery also runs every helper in test/, including
    # the Windows-only Edge UI harness. Respect the project's unit test set.
    if suite == 'node' and os.path.isdir('test'):
        files = sorted('test/' + name for name in os.listdir('test')
                       if name.endswith(('.test.mjs', '.test.cjs', '.test.js')))
        if files:
            args = args + files
    # Only the local Captain checkout identifies itself as the prepared lab.
    # Other projects keep their own test commands and dependency layout.
    if (captain and suite in ('node', 'npm') and os.environ.get('WSL_DISTRO_NAME') == 'Ubuntu'
            and Path('tools/linux-check.py').is_file()
            and Path('tools/captain-pipeline.mjs').is_file()
            and (Path.home() / '.cache/pang/npm').is_dir()):
        args = [sys.executable, '-I', '-u', 'tools/linux-check.py', 'linux']
    try:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    except OSError:
        print('Linux에서 테스트 도구와 실행 권한을 확인해 주세요.')
        return 127
    try:
        while process.poll() is None:
            if stopped or select.select([sys.stdin], [], [], 0.2)[0]:
                # A byte means cancel. EOF means our parent has disappeared.
                return 130
            if time.monotonic() >= deadline:
                return 124
        return process.returncode if process.returncode >= 0 else 128 - process.returncode
    finally:
        if process.returncode is None:
            stop_group(process)


if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[2:] not in ([], ['captain']):
        sys.exit(2)
    sys.exit(run(sys.argv[1], bool(sys.argv[2:])))
