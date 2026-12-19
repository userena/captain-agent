import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createStorage } from '../server/storage.mjs';

const GiB = 1024 ** 3;

// Both the cache root and the settings file are restricted to disposable fixtures.
async function fixture(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'captain-agent-storage-'));
  t.after(async () => {
    const dir = await realpath(root);
    assert.equal(dirname(dir), temp);
    assert.equal(basename(dir), basename(root));
    await rm(dir, { recursive: true });
  });
  const localDir = join(root, 'AppData', 'Local');
  const cache = join(localDir, 'Temp');
  const dataDir = join(root, 'settings');
  await mkdir(cache, { recursive: true });
  await mkdir(dataDir);
  const state = { now: Date.now() + 15 * 86400000, free: GiB };
  const make = () => createStorage({
    localDir, dataDir, clock: () => state.now,
    space: async () => ({ total: 470 * GiB, free: state.free }),
  });
  return { root, cache, localDir, state, make, storage: make() };
}

test('status and preview never delete, approval only covers the unchanged snapshot, once', async t => {
  const { root, cache, storage } = await fixture(t);
  const first = join(cache, 'tmpA94D.tmp');
  const second = join(cache, 'tmpBDE0.tmp');
  const later = join(cache, 'tmp9000.tmp');
  const personal = join(cache, '작업노트.tmp');
  const original = join(root, '원본.txt');
  await writeFile(first, 'A');
  await writeFile(second, 'BB');
  await writeFile(personal, 'keep');
  await writeFile(original, 'keep');
  await link(original, join(cache, 'tmpAAAA.tmp'));
  await mkdir(join(cache, 'tmpBBBB.tmp'));
  const status = await storage({ op: 'status' });
  assert.ok(status.low && !status.auto);
  const plan = await storage({ op: 'preview' });
  await assert.rejects(storage({op:'clean',token:plan.token},'different-tablet'));
  assert.equal(plan.bytes, 3);
  assert.equal(plan.count, 2);
  assert.equal(plan.groups[0].bytes, 3);
  assert.ok(!JSON.stringify(plan).includes('tmpA94D'));
  assert.equal(await readFile(first, 'utf8'), 'A');
  await assert.rejects(storage({ op: 'clean', token: 'wrong' }));
  await writeFile(later, 'CC');
  await writeFile(second, 'changed');
  const result = await storage({ op: 'clean', token: plan.token });
  assert.equal(result.count, 1);
  assert.equal(result.bytes, 1);
  await assert.rejects(readFile(first), { code: 'ENOENT' });
  assert.equal(await readFile(later, 'utf8'), 'CC');
  assert.equal(await readFile(second, 'utf8'), 'changed');
  assert.equal(await readFile(personal, 'utf8'), 'keep');
  assert.equal(await readFile(original, 'utf8'), 'keep');
  await assert.rejects(storage({ op: 'clean', token: plan.token }));
});

test('auto requires opt-in, low space and old files, and cannot be invoked as a client action', async t => {
  const { cache, state, make, storage } = await fixture(t);
  const file = join(cache, 'tmp1111.tmp');
  await writeFile(file, 'old');
  assert.equal((await storage.maintain()).count, 0);
  await assert.rejects(storage({ op: 'maintain' }));
  await assert.rejects(storage({ op: 'settings', auto: 'true' }));
  assert.equal((await storage({ op: 'settings', auto: true })).auto, true);
  const next = make();
  state.free = 40 * GiB;
  assert.equal((await next.maintain()).count, 0);
  state.free = GiB;
  const future = state.now;
  state.now = Date.now();
  assert.equal((await next.maintain()).count, 0);
  assert.equal(await readFile(file, 'utf8'), 'old');
  state.now = future;
  assert.equal((await next.maintain()).bytes, 3);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await next({ op: 'settings', auto: false });
  assert.equal((await make()({ op: 'status' })).auto, false);
});

test('expired approvals reject and hidden/system files remain outside the preview', async t => {
  const { cache, storage, state } = await fixture(t);
  await writeFile(join(cache, 'tmp1B2C.tmp'), 'ok');
  if (process.platform === 'win32') {
    const file = join(cache, 'tmp2B2C.tmp');
    await writeFile(file, 'hidden');
    const attr = join(process.env.SystemRoot, 'System32', 'attrib.exe');
    execFileSync(attr, ['+H', '+S', file], { windowsHide: true });
  }
  const plan = await storage({ op: 'preview' });
  assert.equal(plan.count, 1);
  state.now += 300001;
  await assert.rejects(storage({ op: 'clean', token: plan.token }));
  assert.equal(await readFile(join(cache, 'tmp1B2C.tmp'), 'utf8'), 'ok');
});

test('redirected Temp never exposes Downloads', async t => {
  const { root, cache, storage } = await fixture(t);
  const downloads = join(root, 'Downloads');
  await mkdir(downloads);
  await writeFile(join(downloads, 'tmp1234.tmp'), 'keep');
  await rmdir(cache);
  await symlink(downloads, cache, 'junction');
  assert.equal((await storage({ op: 'preview' })).count, 0);
  assert.equal(await readFile(join(downloads, 'tmp1234.tmp'), 'utf8'), 'keep');
});
