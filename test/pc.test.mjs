import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPC } from '../server/pc.mjs';

function windows(t, name, runner = t.mock.fn(async () => {})) {
  t.mock.method(os, 'platform', () => 'win32');
  return { pc: createPC({ name }, runner), runner };
}

test('PC status reads the real OS, memory and system disk without launching programs', async () => {
  const pc = createPC();
  const [device] = await pc.list();
  assert.deepEqual(
    [device.id, device.kind, device.name, device.online],
    ['pc', 'pc', '내 컴퓨터', true],
  );
  assert.ok(device.actions.includes('status'));
  const status = await pc.run('pc', 'status');
  assert.ok(status.includes(os.version()));
  assert.match(status, /메모리.*GiB/);
  assert.match(status, /디스크.*GiB/);
});

test('Windows command definitions only launch the selected app or system action', async t => {
  const name = '책상 PC"; Write-Output 999; #';
  const { pc, runner } = windows(t, name);
  const [device] = await pc.list();
  assert.equal(device.name, name);
  const commands = {
    calculator: /calc\.exe/i,
    notepad: /notepad\.exe/i,
    explorer: /explorer\.exe/i,
    mute: /Volume\(0xAD\)/,
    louder: /Volume\(0xAF\)/,
    quieter: /Volume\(0xAE\)/,
    lock: /\[CaptainAgentPC\]::LockWorkStation\(\)/,
    shutdown: /shutdown\.exe/i,
  };
  assert.deepEqual(device.actions.toSorted(), ['status', ...Object.keys(commands)].sort());
  for (const [action, expected] of Object.entries(commands)) {
    const result = await pc.run('pc', action);
    assert.match(result, /[가-힣]/);
    const [file, args, options] = runner.mock.calls.at(-1).arguments;
    assert.equal(path.win32.isAbsolute(file), true);
    assert.ok(!JSON.stringify([file, args, options]).includes('Write-Output'));
    assert.equal(options.shell, false);
    assert.match([file, ...args].join(' '), expected);
    if (/powershell\.exe$/i.test(file)) {
      assert.ok(options.timeout > 0 && options.timeout <= 10000);
      assert.equal(options.windowsHide, true);
      assert.ok(args.includes('-NoProfile') && args.includes('-NonInteractive'));
    }
  }
  assert.equal(runner.mock.callCount(), Object.keys(commands).length);
});

test('shutdown requests the local system to close without force, shell or OS countdown', async t => {
  // Inject the runner unconditionally. This test never launches an executable.
  const runner = t.mock.fn(async () => {});
  const { pc } = windows(t, '작업실', runner);
  assert.match(await pc.run('pc', 'shutdown'), /종료.*요청/);
  assert.equal(runner.mock.callCount(), 1);
  const [file, args, options] = runner.mock.calls[0].arguments;
  assert.equal(file, path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'shutdown.exe'));
  assert.deepEqual(args, ['/s', '/t', '0']);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.ok(!options.detached);
  assert.ok(options.timeout > 0);
  await assert.rejects(pc.run('remote', 'shutdown'));
  assert.equal(runner.mock.callCount(), 1);
});

test('Windows PowerShell can compile the native input layout without sending any input', {
  skip: process.platform !== 'win32',
}, async () => {
  let request;
  const pc = createPC({}, (...args) => { request = args; });
  await pc.run('pc', 'mute');
  const [file, args, options] = request;
  // Compile the C# type alone. Never execute a power, sound or keyboard action.
  const [, source] = args.at(-1).match(/Add-Type -TypeDefinition @'\n([\s\S]*?)\n'@\n/);
  const probe = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${source}
'@
$type = [CaptainAgentPC].GetNestedType('Input', [Reflection.BindingFlags]::NonPublic)
[Runtime.InteropServices.Marshal]::SizeOf([Type]$type)`;
  // Compiling .NET for the first time on a fresh Windows image can outlast
  // the interactive key timeout. This probe never calls SendInput.
  const output = execFileSync(file, [...args.slice(0, -1), probe], {...options,timeout:45_000});
  assert.equal(Number(output.toString()), process.arch === 'ia32' ? 28 : 40);
});

test('unknown targets, inherited properties, coerced and injected actions never reach a process', async t => {
  const { pc, runner } = windows(t);
  const [device] = await pc.list();
  device.actions.push('restart');
  await assert.rejects(pc.run('other', 'lock'));
  for (const action of ['restart', 'shutdown /f', 'shutdown.exe', ['shutdown'], '', 'constructor', '__proto__', 'toString', 'lock;calc', ['lock'], null, {}]) {
    await assert.rejects(pc.run('pc', action));
  }
  assert.equal(runner.mock.callCount(), 0);
});

test('unsupported hosts keep status and refuse Windows-only commands', async t => {
  t.mock.method(os, 'platform', () => 'linux');
  const runner = t.mock.fn(async () => {});
  const pc = createPC({}, runner);
  assert.deepEqual((await pc.list())[0].actions, ['status']);
  await assert.rejects(pc.run('pc', 'calculator'), /Windows/);
  await assert.rejects(pc.run('pc', 'shutdown'), /Windows/);
  assert.equal(runner.mock.callCount(), 0);
});

test('timeouts and application errors return Korean messages without internal details or retries', async t => {
  const runner = t.mock.fn(async () => { throw new Error('C:\\private-directory\\secret.txt'); });
  const { pc } = windows(t, '데스크톱', runner);
  await assert.rejects(pc.run('pc', 'mute'), err => /[가-힣]/.test(err.message) && !err.message.includes('secret'));
  runner.mock.mockImplementation(async () => { throw Object.assign(new Error(), { killed: true }); });
  await assert.rejects(pc.run('pc', 'lock'), /시간/);
  assert.equal(runner.mock.callCount(), 2);
});
