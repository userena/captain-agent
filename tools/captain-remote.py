"""Local SSH helper. Install on the Mac/Linux account, outside the project."""
import collections
import json
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import sys
import time
import uuid

BASE = Path(__file__).resolve().parent
CONFIG = BASE / "config.json"
STATE = BASE / "status.json"
STOP = BASE / "stop"
PLATFORM = {"darwin": "macOS", "linux": "Linux"}.get(sys.platform)
LIMIT = 3600


def command(platform, action, settings):
    path = Path(settings["project"])
    if not path.is_absolute() or not path.is_dir() or path == Path("/"):
        raise ValueError()
    if platform == "Linux" and action == "test":
        tests = {"node": ["node", "--test"],
                 "unittest": [sys.executable, "-m", "unittest", "discover"]}
        return path, tests[settings["runner"]]
    if platform != "macOS" or action not in ("open", "build", "test"):
        raise ValueError()
    flag = {".xcodeproj": "-project", ".xcworkspace": "-workspace"}[path.suffix]
    if action == "open":
        return path.parent, ["/usr/bin/open", "-a", "Xcode", str(path)]
    scheme = settings["scheme"]
    if not re.fullmatch(r"[\w][\w .+-]{0,99}", scheme):
        raise ValueError()
    simulator = str(uuid.UUID(settings["simulator"]))
    return path.parent, [
        "/usr/bin/xcodebuild", flag, str(path), "-scheme", scheme,
        "-configuration", "Debug", "-destination", "platform=iOS Simulator,id=" + simulator,
        "CODE_SIGNING_ALLOWED=NO", action,
    ]


def save(path, value):
    temporary = BASE / (uuid.uuid4().hex + ".tmp")
    with temporary.open("x", encoding="utf-8") as out:
        json.dump(value, out, ensure_ascii=False)
    temporary.replace(path)


def read(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def summarize(line):
    # Project scripts may print environment variables or credentials. Do not
    # write raw output to disk or send it to the phone, even when a test fails.
    text = line.decode("utf-8", errors="replace").strip()
    counts = re.match(r"^[#ℹ]?\s*(tests|pass|fail|skipped|Ran|Executed)\s+([0-9]{1,7})\b", text)
    if counts:
        labels = {"tests": "전체", "pass": "통과", "fail": "실패", "skipped": "건너뜀",
                  "Ran": "실행", "Executed": "실행"}
        return labels[counts[1]] + " " + counts[2] + "개"
    for pattern, label in [
        (r"\berror:|^ERROR\b", "오류 발생"), (r"\bwarning:", "경고 발생"),
        (r"^Compile|^SwiftCompile", "컴파일 중"), (r"^Ld ", "링크 중"),
        (r"^Test Suite .* started", "테스트 시작"), (r"^Test Case .* passed", "테스트 통과"),
        (r"^Test Case .* failed|^FAIL\b|^not ok ", "테스트 실패"),
        (r"^ok \d+", "테스트 통과"),
    ]:
        if re.search(pattern, text):
            return label
    return ""


def terminate(process):
    # The only signal target is a new process group created by this worker.
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
    except ProcessLookupError:
        pass


def worker(job):
    start = time.monotonic()
    recent = collections.deque(maxlen=12)
    job["state"] = "running"

    def record(event):
        seconds = int(time.monotonic() - start)
        recent.append(f"{seconds}초 · {event}")
        job["logs"] = list(recent)

    process = None
    try:
        folder, argv = command(PLATFORM, job["action"], read(CONFIG))
        record("작업 시작")
        save(STATE, job)
        process = subprocess.Popen(argv, cwd=folder, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   start_new_session=True, shell=False)
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            pending = b""
            last = start
            while True:
                now = time.monotonic()
                if now - start >= LIMIT or read(STOP).get("id") == job["id"]:
                    terminate(process)
                    job["state"] = "stopped"
                    record("제한 시간 초과" if now - start >= LIMIT else "중지됨")
                    break
                if selector.select(timeout=.5):
                    chunk = os.read(process.stdout.fileno(), 16384)
                    if not chunk:
                        selector.unregister(process.stdout)
                    lines = (pending + chunk).split(b"\n")
                    pending = lines.pop()[-512:]
                    for line in lines:
                        event = summarize(line)
                        if event:
                            record(event)
                if process.poll() is not None:
                    job["state"] = "success" if process.returncode == 0 else "failed"
                    record(f"종료 코드 {process.returncode}")
                    break
                if now - last >= 1:
                    save(STATE, job)
                    last = now
    except Exception:
        if process is not None:
            terminate(process)
        job["state"] = "failed"
        record("도구 실행 오류")
    save(STATE, job)


def dispatch(action):
    import fcntl

    if action not in ("status", "open", "build", "test", "stop"):
        raise ValueError()
    with (BASE / "task.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            running = False
        except BlockingIOError:
            running = True
        job = read(STATE) or {"state": "idle"}
        if not running and job["state"] == "running":
            job.update(state="failed", issue="interrupted")
        if action == "stop":
            if running and job["state"] == "running":
                save(STOP, {"id": job["id"]})
                return dict(job, issue="stopping")
            return dict(job, issue="inactive")
        if PLATFORM == "Linux" and action in ("build", "open"):
            return dict(job, issue="unsupported")
        try:
            if CONFIG.is_symlink() or CONFIG.stat().st_mode & 0o077 or CONFIG.stat().st_uid != os.getuid():
                raise ValueError()
            command(PLATFORM, "test" if action == "status" else action, read(CONFIG))
        except (ValueError, KeyError, TypeError, OSError, AttributeError):
            return dict(job, issue="config")
        if action == "status":
            return job
        if running:
            return dict(job, issue="busy")
        job = {"action": action, "id": uuid.uuid4().hex, "state": "running", "logs": ["시작 요청"]}
        save(STATE, job)
        # The inherited descriptor keeps the job lock until the worker exits.
        subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "_worker"],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True, pass_fds=(lock.fileno(),), shell=False)
        return job


def main():
    os.umask(0o077)
    if (not PLATFORM or len(sys.argv) != 2 or BASE.is_symlink()
            or BASE.stat().st_uid != os.getuid() or BASE.stat().st_mode & 0o077):
        raise ValueError()
    if sys.argv[1] == "_worker":
        worker(read(STATE))
        return
    answer = dispatch(sys.argv[1])
    answer.pop("id", None)
    print(json.dumps(dict(answer, platform=PLATFORM)))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print(json.dumps({"platform": PLATFORM, "state": "failed", "issue": "failed"}))
