import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createLab } from '../server/lab.mjs';
import { runLabCli } from '../tools/captain-test.mjs';
import { runLabCli as previousCli } from '../tools/pang-test.mjs';

test('Captain Agent CLI maps the display name to the local runner and keeps legacy automation working', async () => {
  const calls=[];
  const mock=async (url,options)=>{
    assert.equal(url,'http://127.0.0.1:4377/api/lab');
    const body=JSON.parse(options.body);
    calls.push(body);
    return {ok:true,json:async()=>({models:{pang:{ready:true}},jobs:[{provider:'pang',state:'running'}]})};
  };
  const args=['start','--provider','captain','--suite','smoke','--distro','Ubuntu'];
  await assert.rejects(runLabCli(args,mock));
  assert.equal(calls.length,0);
  assert.equal((await runLabCli([...args,'--confirm'],mock)).provider,'captain');
  assert.equal(calls[0].provider,'pang');
  assert.deepEqual((await runLabCli(['list'],mock)).providers,['captain']);
  assert.deepEqual((await previousCli(['list'],mock)).providers,['pang']);
});

const start = { op: 'start', distro: 'Ubuntu', provider: 'pang', suite: 'smoke', confirm: true };
async function until(read) {
  for (let i = 0; i < 250; i++) {
    const value = await read();
    if (value) return value;
    await delay(8);
  }
  assert.fail('job did not reach expected state');
}

function fake(t, options = {}) {
  const saveReport = t.mock.fn();
  const ask = t.mock.fn(async () => 'RUN');
  const list = t.mock.fn(async () => ({ stdout: Buffer.from('\ufeffUbuntu\r\nDebian\r\ndocker-desktop\r\n--bad\r\n', 'utf16le') }));
  const launch = t.mock.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      kill: () => assert.fail('runner should stop via stdin'),
    });
    child.stdin.once('finish', () => setImmediate(() => child.emit('close', 130)));
    return child;
  });
  const models = () => ({ pang: {ready:true}, codex: {ready:true}, gemini: {ready:true}, claude: {ready:false} });
  const lab = createLab({ platform:'win32', getRepo:() => process.cwd(), models, list, launch, ask, saveReport, ...options });
  return { lab, saveReport, ask, launch, list,
    child: (n = 0) => until(() => launch.mock.calls[n]?.result),
    done: (n = 0) => until(() => saveReport.mock.calls[n]?.arguments[0]) };
}

test('WSL registration and explicit confirmation bound the only permitted command', async t => {
  const { lab, list, launch, ask, saveReport } = fake(t);
  const status = await lab({op:'status'});
  assert.equal(status.repo, basename(process.cwd()));
  assert.deepEqual(status.distros, ['Ubuntu','Debian']);
  assert.deepEqual(list.mock.calls[0].arguments[1], ['-l', '-q']);
  for (const bad of [{confirm:false}, {confirm:'true'}, {suite:'node; exit'}, {suite:['npm']},
    {provider:'claude'}, {provider:'constructor'}, {distro:'--help'}, {distro:'Fedora'}, {op:'retry'}, {op:'cancel'}, {op:'exec'}]) {
    await assert.rejects(lab({...start, ...bad}));
  }
  assert.equal(launch.mock.callCount() + ask.mock.callCount() + saveReport.mock.callCount(), 0);
  const missing = fake(t, {getRepo:() => ''});
  assert.equal((await missing.lab()).repo, '');
  await assert.rejects(missing.lab(start));
  const unavailable = fake(t, {list:async () => { throw new Error('unavailable'); }});
  assert.deepEqual((await unavailable.lab()).distros, []);
  await assert.rejects(unavailable.lab(start));
});

test('only one process at a time, bounded live output and safe retry of the same project', async t => {
  let cwd = process.cwd();
  const { lab, launch, child, done, ask, saveReport } = fake(t, { getRepo:() => cwd });
  const attempts = await Promise.allSettled([lab({...start, repo:'unsafe'}), lab(start)]);
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  const first = await child();
  const [file, args, options] = launch.mock.calls[0].arguments;
  assert.match(file, /\\System32\\wsl\.exe$/i);
  assert.deepEqual(args.slice(0,9), ['--distribution','Ubuntu','--cd', cwd, '--exec','/usr/bin/python3','-I','-u','-c']);
  assert.equal(args.length, 11);
  assert.match(args[9], /start_new_session=True/);
  assert.equal(args[10], 'smoke');
  assert.equal(options.shell, false);
  assert.equal(options.env.WSLENV, undefined);
  first.stdout.write('x'.repeat(18000) + '\ntoken=do-not-copy\n');
  first.stderr.write('\x1b[34m확인\x1b[0m\n');
  const live = (await lab()).jobs[0];
  assert.equal(live.state, 'running');
  assert.ok(live.logs.length <= 12000);
  assert.match(live.logs, /확인/);
  assert.doesNotMatch(live.logs, /do-not-copy|\x1b/);
  first.emit('close', 0);
  first.emit('close', 1);
  const previous = await done();
  assert.equal(previous.state, 'success');
  assert.equal(saveReport.mock.callCount(), 1);
  const retry = {op:'retry', id:live.id, confirm:true};
  await assert.rejects(lab({...retry, confirm:false}));
  cwd = dirname(cwd);
  await assert.rejects(lab(retry));
  cwd = process.cwd();
  const { jobs } = await lab({...retry, suite:'npm', provider:'gemini', distro:'Debian'});
  assert.equal(jobs.length, 2);
  assert.notEqual(jobs[0].id, jobs[1].id);
  assert.equal(jobs[0].distro, 'Ubuntu');
  assert.equal(jobs[0].suite, 'smoke');
  (await child(1)).emit('close', 7);
  assert.equal((await done(1)).state, 'failed');
  assert.equal(ask.mock.callCount(), 0);
});

test('model sees only the suite and numeric result, with a local fallback for report errors', async t => {
  for (const withReport of [true, false]) {
    const ask = t.mock.fn(async (_, prompt) => {
      if (prompt.includes('RUN')) return 'RUN\n';
      if (withReport) return '테스트 결과를 확인했어요.';
      throw new Error('private credentials');
    });
    const { lab, child, done } = fake(t, { ask, platform:'linux' });
    assert.deepEqual((await lab()).distros, ['Linux']);
    await lab({...start, suite:'pytest', provider:'gemini', distro:'Linux', prompt:'do not echo'});
    const proc = await child();
    proc.stdout.write('PRIVATE_SOURCE_CODE do not echo');
    proc.emit('close', 5);
    const job = await done();
    assert.equal(ask.mock.calls.length, 2);
    assert.match(ask.mock.calls[0].arguments[1], /pytest/);
    assert.match(ask.mock.calls[1].arguments[1], /실패.*5/);
    for (const {arguments:[provider, prompt, {signal}]} of ask.mock.calls) {
      assert.equal(provider, 'gemini');
      assert.ok(signal instanceof AbortSignal);
      assert.doesNotMatch(prompt, /PRIVATE_SOURCE_CODE|do not echo|Linux\/|Windows\\/);
      assert.ok(!prompt.includes(process.cwd()));
    }
    assert.equal(job.state, 'failed');
    assert.match(job.reply, withReport ? /결과를 확인/ : /실패/);
    assert.doesNotMatch(job.reply, /private/);
  }
});

test('no execution until exact RUN, cancellation interrupts a pending model', async t => {
  for (const response of ['STOP', 'RUN npm test', 'run', undefined]) {
    const { lab, launch, done } = fake(t, {ask:async () => response});
    await lab({...start, provider:'codex'});
    assert.equal((await done()).state, response === 'STOP' ? 'cancelled' : 'failed');
    assert.equal(launch.mock.callCount(), 0);
  }
  let signal;
  const { lab, launch, done } = fake(t, {ask: (_, __, opts) => {
    signal = opts.signal;
    return new Promise(() => {});
  }});
  const {jobs:[job]} = await lab({...start, provider:'codex'});
  await lab({op:'cancel', confirm:true, id:job.id});
  assert.ok(signal.aborted);
  assert.equal((await done()).state, 'cancelled');
  assert.equal(launch.mock.callCount(), 0);
});

test('only the Captain project in Ubuntu requests the prepared Linux Node test workspace',async t=>{
  for(const [suite,distro,cwd,prepared] of [
    ['npm','Ubuntu',process.cwd(),true],['node','Ubuntu',process.cwd(),true],
    ['npm','Debian',process.cwd(),false],['node','Ubuntu',join(process.cwd(),'test'),false],
    ['pytest','Ubuntu',process.cwd(),false]
  ]){
    const {lab,child,launch,done}=fake(t,{getRepo:()=>cwd});
    await lab({...start,suite,distro});
    const proc=await child();
    const args=launch.mock.calls[0].arguments[1];
    assert.deepEqual(args.slice(10),prepared?[suite,'captain']:[suite]);
    proc.emit('close',0);
    await done();
  }
});

test('cancel and timeout close stdin, failed launches are reported only once', async t => {
  for (const state of ['cancelled','timeout','failed']) {
    const { lab, child, done, saveReport } = fake(t, state === 'timeout' ? {timeoutMs:20} : {});
    const {jobs:[job]} = await lab(start);
    const proc = await child();
    if (state === 'cancelled') {
      await assert.rejects(lab({op:'cancel', id:'bad', confirm:true}));
      await assert.rejects(lab({op:'cancel', id:job.id, confirm:false}));
      await lab({op:'cancel', id:job.id, confirm:true});
    } else if (state === 'failed') {
      proc.emit('error', new Error('confidential'));
      proc.emit('close', 1);
    }
    const report = await done();
    assert.equal(report.state, state);
    assert.doesNotMatch(report.reply, /confidential/);
    assert.equal(saveReport.mock.callCount(), 1);
    if (state !== 'failed') assert.equal(proc.stdin.read().toString(), 'stop\n');
  }
});

test('the isolated Python wrapper uses fixed argv and kills only its own group on EOF and timeout', async t => {
  const runner = readFileSync(new URL('../tools/captain-runner.py', import.meta.url), 'utf8');
  const check = [
    "import sys, os, time, signal, select, subprocess",
    "scope = {'__name__':'test'}",
    "exec(sys.argv[1], scope)",
    "assert scope['run']('invalid') == 2",
    "assert scope['run']('smoke') == 0",
    "class Child:",
    "    pid = 123456",
    "    returncode = None",
    "    def poll(self): return None",
    "    def wait(self): return 0",
    "def launch(args, **kwargs):",
    "    expected = sorted('test/' + name for name in os.listdir('test') if name.endswith(('.test.mjs', '.test.js', '.test.cjs')))",
    "    assert args == ['node', '--test', *expected]",
    "    assert 'test/browser.mjs' not in args and 'test/studio-browser.mjs' not in args",
    "    assert kwargs['start_new_session'] and kwargs['stdin'] == subprocess.DEVNULL",
    "    return Child()",
    "subprocess.Popen = launch",
    "signal.signal = lambda *args: None",
    "signal.SIGHUP = 1",
    "signal.SIGKILL = 9",
    "time.sleep = lambda _: None",
    "events = []",
    "os.killpg = lambda *args: events.append(args)",
    "select.select = lambda *args: ([sys.stdin], [], [])",
    "assert scope['run']('node') == 130",
    "assert not events",
    "select.select = lambda *args: ([sys.stdin] if args[3] else [], [], [])",
    "assert scope['run']('node') == 130",
    "select.select = lambda *args: ([], [], [])",
    "time.monotonic = iter([10, 611]).__next__",
    "assert scope['run']('node') == 124",
    "assert events == [(Child.pid, signal.SIGTERM), (Child.pid, signal.SIGKILL)] * 2",
  ].join('\n');
  try {
    const { stdout } = await promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3',
      // Isolated mode ignores PYTHONUTF8. Set the stream encoding explicitly
      // on English Windows hosts as well as on Korean workstations.
      ['-I', '-X', 'utf8', '-B', '-c', check, runner], {windowsHide:true, timeout:12000});
    assert.match(stdout, /Python/);
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('Python 3 unavailable');
    throw err;
  }
});
