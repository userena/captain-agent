import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createWork } from '../server/work.mjs';

const execute = promisify(execFile);
const url = 'https://github.com/sample-org/captain-agent.git';
const privateValue = 'test-credential-never-return';

// Only disposable local fixtures use Git. No remote or login command runs.
async function setup(t) {
  const repo = await mkdtemp(join(tmpdir(), 'pang-work-'));
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 4 }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(repo, 'no-config') };
  const git = async (...args) => (await execute('git', args, { cwd: repo, env })).stdout.trim();
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.invalid');
  const write = (name, text) => writeFile(join(repo, name), text);
  const pushed = [];
  const calls = [];
  const run = async (name, args, options) => {
    assert.equal(options.shell, false);
    calls.push([name, args]);
    if (name === 'gh') return privateValue;
    if (name === 'aws') return args[0] === 'configure' ? 'one\ntwo\n' : '123456789012\n';
    assert.equal(name, 'git');
    if (args.includes('ls-remote')) return pushed.length?pushed.at(-1).at(-1).replace(':','\t')+'\n':'';
    if (args.includes('push')) { pushed.push(args); return ''; }
    return (await execute(name, args, { ...options, env: { ...options.env,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: env.GIT_CONFIG_GLOBAL } })).stdout;
  };
  const work = createWork({ repo, profile: 'two', run });
  const status = () => work({ op: 'status' });
  return { repo, git, write, pushed, calls, work, status, run };
}

test('profiles and connection states expose no command output, tokens or account IDs', async t => {
  const { status, calls } = await setup(t);
  const state = await status();
  assert.deepEqual(state.profiles, ['one', 'two']);
  assert.equal(state.profile, 'two');
  assert.ok(calls.some(([cmd,args]) => cmd === 'aws' && args.includes('get-caller-identity')
    && args[args.indexOf('--profile') + 1] === 'two'));
  assert.ok(calls.some(([cmd,args]) => cmd === 'gh' && args.includes('status')));
  assert.doesNotMatch(JSON.stringify(state), /123456789012|test-credential/);
  const offline = await createWork({ repo: '', run: async () => { throw new Error(privateValue); } })({ op: 'status' });
  assert.equal(offline.canCommit, false);
  assert.equal(offline.canConnect, false);
  assert.doesNotMatch(JSON.stringify(offline), /test-credential/);
});

test('Git Credential Manager reports only a valid GitHub login when gh is absent', async () => {
  const calls = [];
  const run = async (cli, args) => {
    calls.push([cli, ...args]);
    if (cli === 'git') return 'ghp_fake_storage_value\r\nhttps://user:password@github.com\r\n'
      + 'bad--example\r\nvalid-user1\r\n';
    throw Object.assign(new Error(privateValue), { code: 'ENOENT' });
  };
  const result = await createWork({ run })({ op: 'status' });
  assert.deepEqual(calls.filter(([cmd]) => cmd === 'git'), [['git', 'credential-manager', 'github', 'list']]);
  assert.equal(result.github, 'Git에 등록됨 · @valid-user1');
  assert.doesNotMatch(JSON.stringify(result), /test-credential|password|ghp_fake/);
});

test('selected files only, literal names, staged isolation, draft and content protection', async t => {
  const { git, work, write, status, pushed } = await setup(t);
  await write('already', 'staged');
  await git('add', 'already');
  await write('already', 'unstaged');
  await write('여기 [1].txt', 'one');
  await write('--option', 'two');
  await write('.env.local', 'secret');
  await write('key.pem', 'secret');
  await write('example.txt', '-----BEGIN PRIVATE KEY-----');
  let s = await status();
  assert.deepEqual(s.files.map(f => f.name).sort(), ['--option', '여기 [1].txt']);
  const commit = (files, message = '이름 & "test" ; anything') =>
    work({ op: 'commit', files, message, token: s.token });
  for (const files of [[], ['.env.local'], ['../outside'], ['already'], ['*'], ['--option', '--option']]) {
    await assert.rejects(commit(files));
  }
  await write('여기 [1].txt', 'new');
  await assert.rejects(commit(['여기 [1].txt']), /다시/);
  s = await status();
  const next = await commit(['여기 [1].txt']);
  assert.notEqual(next.token, s.token);
  assert.equal(await git('show', 'HEAD:여기 [1].txt'), 'new');
  assert.equal(await git('log', '-1', '--format=%s'), '이름 & "test" ; anything');
  assert.equal(await git('diff', '--cached', '--name-only'), 'already');
  assert.equal(await git('show', ':already'), 'staged');
  assert.deepEqual(pushed, []);
  await assert.rejects(commit(['--option']), /다시/);
});

test('failed commit keeps original index intact and cleans up its lock', async t => {
  const { repo, git, work, status, write } = await setup(t);
  await write('new.txt', 'new');
  await git('config', 'user.name', '');
  const { token } = await status();
  await assert.rejects(work({ op: 'commit', message: 'test', files: ['new.txt'], token }));
  assert.equal(await git('status', '--porcelain'), '?? new.txt');
  await assert.rejects(readFile(join(repo, '.git', 'index.lock')), { code: 'ENOENT' });
});

test('origin is explicit, HTTPS only, added once, and push pins the previewed commit', async t => {
  const { git, work, status, pushed, write } = await setup(t);
  const first = await status();
  assert.equal(first.canConnect, true);
  const connect = (url, token = first.token) => work({ op: 'connect', url, token });
  for (const bad of ['git@github.com:user/name.git', 'https://x@github.com/a/b', 'https://github.com.evil/a/b',
    url + '?token=foo', 'file:///repo', 'https://github.com/a/../b']) {
    await assert.rejects(connect(bad));
  }
  const connected = await connect(url);
  assert.equal(connected.remote, 'sample-org/captain-agent');
  assert.equal(connected.canConnect, false);
  await assert.rejects(connect(url, connected.token));
  assert.equal(await git('remote', 'get-url', 'origin'), url);
  await write('first', 'ok');
  const s = await status();
  const done = await work({ op: 'commit', token: s.token, files: ['first'], message: '초기' });
  assert.equal(done.ahead, 1);
  assert.equal(done.canPush, true);
  assert.equal(pushed.length, 0);
  await work({ op: 'push', token: done.token });
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].at(-1), (await git('rev-parse', 'HEAD')) + ':refs/heads/main');
  assert.ok(!pushed[0].some(a => a.startsWith('--force') || a === '-f'));
  await git('remote', 'set-url', '--push', 'origin', 'https://other.invalid/repo');
  const unsafe = await status();
  assert.equal(unsafe.canPush, false);
  await assert.rejects(work({ op: 'push', token: unsafe.token }));
  assert.equal(pushed.length, 1);
});

test('SSH origin, tracked changes, deletions, same-branch ahead count and changed HEAD', async t => {
  const { repo, git, work, status, pushed, write } = await setup(t);
  await git('remote', 'add', 'origin', 'git@github.com:my-org/hello.git');
  await write('keep', 'before');
  await write('gone', 'before');
  await git('add', '--', 'keep', 'gone');
  await git('commit', '-qm', 'initial');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await write('keep', 'after');
  await unlink(join(repo, 'gone'));
  const start = await status();
  assert.equal(start.remote, 'my-org/hello');
  assert.equal(start.ahead, 0);
  assert.equal(start.canPush, false);
  assert.deepEqual(start.files, [{ name: 'gone', status: '삭제' }, { name: 'keep', status: '수정' }]);
  const next = await work({ op: 'commit', token: start.token, files: ['gone'], message: 'remove' });
  assert.equal(next.ahead, 1);
  assert.deepEqual(next.files, [{ name: 'keep', status: '수정' }]);
  assert.equal(await git('show', 'HEAD:keep'), 'before');
  await git('commit', '--allow-empty', '-qm', 'other');
  await assert.rejects(work({ op: 'push', token: next.token }), /다시/);
  await git('remote', 'set-url', '--add', '--push', 'origin', url);
  await git('remote', 'set-url', '--add', '--push', 'origin', 'git@github.com:my-org/hello.git');
  assert.equal((await status()).canPush, false);
  assert.equal(pushed.length, 0);
});

test('diverged tracking refs require synchronization before a push can be offered', async t => {
  const { git, status, work, pushed } = await setup(t);
  await git('remote','add','origin',url);
  await git('commit','--allow-empty','-qm','base');
  const other = await git('commit-tree','HEAD^{tree}','-p','HEAD','-m','remote-only');
  await git('update-ref','refs/remotes/origin/main',other);
  await git('commit','--allow-empty','-qm','local-only');
  const result = await status();
  assert.equal(result.ahead,1);
  assert.equal(result.canPush,false);
  assert.match(result.note,/동기화/);
  await assert.rejects(work({op:'push',token:result.token}));
  assert.equal(pushed.length,0);
});

test('a removed secret in an intermediate outgoing commit stops a push from the panel',async t=>{
  const {git,write,work,status,pushed}=await setup(t);
  await git('remote','add','origin',url);
  await write('notes.txt',['tskey','auth','x'.repeat(28)].join('-'));
  await git('add','notes.txt');
  await git('commit','-qm','first');
  await write('notes.txt','safe');
  await git('commit','-qam','corrected');
  const state=await status();
  assert.ok(state.canPush);
  await assert.rejects(work({op:'push',token:state.token}),/민감 정보/);
  assert.equal(pushed.length,0);
});

test('omit private databases and plain text credentials from a first commit', async t => {
  const { write, status } = await setup(t);
  for(const name of ['events.sqlite-wal','account.db','db.sqlite3','backup.dump','.pgpass','.git-credentials']){
    await write(name,'fixture');
  }
  await write('local.txt','postgresql://'+'demo:example@localhost/sample');
  await write('separate.txt','sk-'+'x'.repeat(30));
  await write('hello.txt','hello');
  assert.deepEqual((await status()).files,[{name:'hello.txt',status:'추가'}]);
});
