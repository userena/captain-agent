import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createRemoteDev } from '../server/remote-dev.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'pang-ssh-'));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dataDir, 'fake-config');
  await writeFile(config, 'Host my-mac my-linux\n  IdentityFile do-not-copy\nHost *\n');
  const run = t.mock.fn(async () => ({ stdout: JSON.stringify({
    platform: 'macOS', state: 'running', action: 'build',
    logs: ['0초 · 작업 시작', 'File /Users/secret', 'access_token=private', '2초 · 컴파일 중'],
  }) }));
  return { run, dataDir, config, work: createRemoteDev({ dataDir, config, run }) };
}

test('a previously saved host continues using its existing helper until reconfigured',async t=>{
  const {dataDir,work,run}=await fixture(t);
  await writeFile(join(dataDir,'remote-dev.json'),JSON.stringify({host:'my-mac'}));
  const result=await work({op:'status'});
  assert.equal(result.platform,'macOS');
  assert.ok(run.mock.calls[0].arguments[1].at(-1).endsWith('/pang-remote.py status'));
});

test('explicit SSH alias only, with no contact on configure or clear', async t => {
  const { dataDir, work, run } = await fixture(t);
  assert.equal((await work({ op: 'status' })).state, 'unconfigured');
  for (const host of ['unknown', 'name@example.com', '192.0.2.10', '--help', 'my-mac;ls', 'my-mac\n', '*', true]) {
    await assert.rejects(work({ op: 'configure', host }));
  }
  await work({ op: 'configure', host: 'my-mac' });
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'remote-dev.json'))), { host: 'my-mac', version: 2 });
  await work({ op: 'configure', host: '' });
  assert.equal((await work({ op: 'status' })).host, '');
  assert.equal(run.mock.callCount(), 0);
});

test('operations are fixed, confirmed and use pre-existing key authentication', async t => {
  const { dataDir, config, run, work } = await fixture(t);
  await work({ op: 'configure', host: 'my-mac' });
  for (const op of ['build', 'test', 'stop', 'open']) {
    await assert.rejects(work({ op, confirm: 'yes' }));
  }
  await assert.rejects(work({ op: 'open', host: 'my-linux', confirm: true }));
  await assert.rejects(work({ op: 'test', confirm: true, project: '/tmp' }));
  await assert.rejects(work({ op: 'status; ls' }));
  assert.equal(run.mock.callCount(), 0);
  const resume = createRemoteDev({ dataDir, config, run });
  for (const op of ['status', 'open', 'build', 'test', 'stop']) {
    const response = await resume({ op, confirm: op !== 'status' });
    assert.equal(response.platform, 'macOS');
    assert.match(response.reply, /빌드/);
    assert.equal(response.logs, '0초 · 작업 시작\n2초 · 컴파일 중');
    const [program, args, options] = run.mock.calls.at(-1).arguments;
    assert.match(program, /ssh(?:\.exe)?$/i);
    assert.equal(options.shell, false);
    for (const item of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'UpdateHostKeys=no',
      'PreferredAuthentications=publickey', 'ForwardAgent=no', 'ClearAllForwardings=yes']) {
      assert.ok(args.includes('-o' + item));
    }
    assert.deepEqual(args.slice(-2), ['my-mac', 'python3 -I .local/share/captain-agent/captain-remote.py ' + op]);
  }
});

test('unexpected SSH output, errors and removed aliases never leak terminal details', async t => {
  const { work, run, config } = await fixture(t);
  await work({ op: 'configure', host: 'my-linux' });
  run.mock.mockImplementation(async () => { throw new Error('private'); });
  const result = await work({ op: 'status' });
  assert.equal(result.state, 'offline');
  assert.doesNotMatch(JSON.stringify(result), /private/);
  run.mock.mockImplementation(async () => ({ stdout: 'private' }));
  assert.equal((await work({ op: 'status' })).state, 'offline');
  await writeFile(config, 'Host *');
  assert.equal((await work({ op: 'test', confirm: true })).state, 'offline');
  assert.equal(run.mock.callCount(), 2);
});

test('offline helper checks simulator, project, test runners and safe event summaries', async t => {
  // Mock all remote OS calls. Only the Python interpreter itself is started.
  const script = String.raw`
import runpy
from unittest.mock import patch
mod = runpy.run_path("tools/captain-remote.py")
cfg = {"project": "/tmp/Sample.xcworkspace", "scheme": "Sample", "simulator": "11223344-5566-7788-99aa-bbccddeeff00"}
with patch("pathlib.Path.is_absolute", return_value=True), patch("pathlib.Path.is_dir", return_value=True):
    command = mod["command"]
    for op in ["build", "test"]:
        folder, argv = command("macOS", op, cfg)
        assert argv[0] == "/usr/bin/xcodebuild" and argv[-1] == op
        assert argv[1] == "-workspace" and ("platform=iOS Simulator,id=" + cfg["simulator"]) in argv
        assert "CODE_SIGNING_ALLOWED=NO" in argv
    assert command("macOS", "open", cfg)[1][:3] == ["/usr/bin/open", "-a", "Xcode"]
    assert command("Linux", "test", dict(cfg, runner="node"))[1] == ["node", "--test"]
    assert command("Linux", "test", dict(cfg, runner="unittest"))[1][1:] == ["-m","unittest","discover"]
    for platform, op, settings in [
        ("macOS", "archive", cfg), ("macOS", "build", dict(cfg, simulator="platform=iOS")),
        ("macOS", "build", dict(cfg, scheme="-allowProvisioningUpdates")),
        ("Linux", "build", cfg), ("Linux", "test", dict(cfg, runner="custom;cmd")),
    ]:
        try: command(platform, op, settings)
        except (ValueError, KeyError): pass
        else: raise AssertionError("unexpected command")
assert mod["summarize"](b"error: secret") == "오류 발생"
assert mod["summarize"](b"access_token=SENSITIVE") == ""
assert mod["summarize"](b"# pass 13") == "통과 13개"
from unittest.mock import MagicMock
fake = MagicMock(pid=1200)
fake.poll.return_value = None
with patch("os.killpg", create=True) as kill:
    mod["terminate"](fake)
    assert kill.call_count == 1 and kill.call_args.args[0] == 1200
    assert fake.wait.call_count == 1
    fake.poll.return_value = 0
    mod["terminate"](fake)
    assert kill.call_count == 1
`;
  try {
    await promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3',
      ['-I', '-B', '-c', script], { timeout: 10000, windowsHide: true, shell: false });
  } catch (e) {
    if (e.code === 'ENOENT') return t.skip('Python unavailable');
    throw e;
  }
});
