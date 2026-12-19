import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createOrganizer } from '../server/organize.mjs';

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const tmp = await mkdtemp(join(parent, 'captain-agent-organize-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(tmp)), parent);
    assert.ok(tmp.startsWith(join(parent, 'captain-agent-organize-')));
    await rm(tmp, { recursive: true, force: true });
  });
  const desktop = join(tmp, 'OneDrive 샘플', '바탕 화면');
  const dataDir = join(tmp, 'data');
  await mkdir(desktop, { recursive: true });
  const start = () => createOrganizer({ desktop, dataDir });
  const file = (...names) => join(desktop, ...names);
  const write = (name, value = name) => writeFile(file(name), value);
  return { tmp, file, write, dataDir, start, organize: start() };
}

test('preview reads only eligible root files, a confirmed move preserves bytes and survives restart for undo', async t => {
  const { file, write, dataDir, start, organize } = await fixture(t);
  const photo = "가족 [봄] '🌸'.JPG";
  await write(photo, 'image-data');
  await write('노트.txt');
  await mkdir(file('보관'));
  await write('보관/파일.txt');
  for (const name of ['.비밀.png', '~$temp.docx', '바로가기.lnk', 'website.url', '실행.ps1', '숨김.exe.png', 'setup.cmd', 'desktop.ini']) {
    await write(name);
  }
  const before = await readdir(file());
  const preview = await organize({ op: 'preview' });
  assert.deepEqual(preview.items.map(i => i.name).sort(), [photo, '노트.txt'].sort());
  assert.equal(preview.items.find(i => i.name === photo).folder, '캡틴 정리/사진');
  assert.deepEqual(await readdir(file()), before);
  assert.equal(preview.canUndo, false);
  assert.ok(!JSON.stringify(preview).includes(file()));
  await assert.rejects(organize({ op: 'apply' }));
  await assert.rejects(organize({ op: 'apply', token: 'invalid' }));
  await write('새 파일.png');
  const applied = await organize({ op: 'apply', token: preview.token });
  assert.deepEqual(applied.items, preview.items);
  assert.equal(applied.canUndo, true);
  assert.equal(await readFile(file('캡틴 정리/사진', photo), 'utf8'), 'image-data');
  assert.equal(await readFile(file('새 파일.png'), 'utf8'), '새 파일.png');
  assert.equal(await readFile(file('보관/파일.txt'), 'utf8'), '보관/파일.txt');
  await assert.rejects(organize({ op: 'apply', token: preview.token }));
  assert.equal((await readdir(dataDir)).length, 1);
  const restored = await start()({ op: 'undo' });
  assert.equal(restored.canUndo, false);
  assert.deepEqual(restored.items, applied.items);
  assert.equal(await readFile(file(photo), 'utf8'), 'image-data');
  assert.equal(await readFile(file('노트.txt'), 'utf8'), '노트.txt');
});

test('changed, removed or colliding files cannot be moved or overwritten under a prior approval', async t => {
  const { file, write, organize } = await fixture(t);
  for (const name of ['A.txt', 'B.txt', 'C.txt', 'D.txt']) await write(name);
  const { token } = await organize({ op: 'preview' });
  await write('A.txt', 'changed');
  await unlink(file('B.txt'));
  await mkdir(file('캡틴 정리/문서'), { recursive: true });
  await write('캡틴 정리/문서/C.txt', 'destination');
  const result = await organize({ op: 'apply', token });
  assert.deepEqual(result.items.map(i => i.name), ['D.txt']);
  assert.equal(await readFile(file('A.txt'), 'utf8'), 'changed');
  assert.equal(await readFile(file('캡틴 정리/문서/C.txt'), 'utf8'), 'destination');
  await write('D.txt', 'new');
  assert.ok((await organize({ op: 'undo' })).canUndo);
  assert.equal(await readFile(file('D.txt'), 'utf8'), 'new');
  await unlink(file('D.txt'));
  assert.equal((await organize({ op: 'undo' })).items[0].name, 'D.txt');
  assert.equal(await readFile(file('D.txt'), 'utf8'), 'D.txt');
});

test('links, Windows hidden and system files are excluded and a redirected output cannot receive a file', async t => {
  const { tmp, file, write, organize } = await fixture(t);
  await write('linked.txt');
  await link(file('linked.txt'), join(tmp, 'linked-copy.txt'));
  if (process.platform === 'win32') {
    for (const [name, flag] of [['hidden.png', '+H'], ['system.txt', '+S']]) {
      await write(name);
      execFileSync(join(process.env.SystemRoot, 'System32', 'attrib.exe'), [flag, file(name)], { windowsHide: true });
    }
  }
  await write('고양이.png');
  const preview = await organize({ op: 'preview' });
  assert.deepEqual(preview.items.map(i => i.name), ['고양이.png']);
  const other = join(tmp, 'other');
  await mkdir(other);
  await symlink(other, file('캡틴 정리'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = await organize({ op: 'apply', token: preview.token });
  assert.deepEqual(result.items, []);
  assert.deepEqual(await readdir(other), []);
  assert.equal(await readFile(file('고양이.png'), 'utf8'), '고양이.png');
});

test('approval belongs to one server and expires without side effects', async t => {
  const { organize, start, write, file } = await fixture(t);
  await write('예약.pdf');
  const plan = await organize({ op: 'preview' });
  await assert.rejects(start()({ op: 'apply', token: plan.token }));
  await assert.rejects(organize({ op:'apply', token:plan.token },'tablet'));
  await assert.rejects(organize({ op: 'move', name: '../예약.pdf' }));
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 300_001);
  await assert.rejects(organize({ op: 'apply', token: plan.token }));
  assert.deepEqual(await readdir(file()), ['예약.pdf']);
});

test('undo restores files placed by the previous app before the folder rename',async t=>{
  const {organize,start,write,file,dataDir}=await fixture(t);
  await write('수업.txt');
  const plan=await organize({op:'preview'});
  await organize({op:'apply',token:plan.token});
  const journal=join(dataDir,'desktop-undo.json');
  const saved=JSON.parse(await readFile(journal,'utf8'));
  await rename(file('캡틴 정리'),file('팡팡이 정리'));
  saved.items[0].folder='팡팡이 정리/문서';
  await writeFile(journal,JSON.stringify(saved));
  const result=await start()({op:'undo'});
  assert.equal(result.canUndo,false);
  assert.equal(await readFile(file('수업.txt'),'utf8'),'수업.txt');
});

test('only server-approved paths are used, and modified files or malformed undo records are left alone', async t => {
  const { tmp, organize, start, file, dataDir, write } = await fixture(t);
  await write('봄.png');
  await write('오늘.txt');
  const { token } = await organize({ op: 'preview' });
  const result = await organize({ op: 'apply', token, items: [{ name: '../other.txt', folder: '..' }] });
  assert.equal(result.items.length, 2);
  await write('캡틴 정리/사진/봄.png', 'newer edition');
  const log = join(dataDir, 'desktop-undo.json');
  const saved = JSON.parse(await readFile(log, 'utf8'));
  saved.items.find(entry => entry.name === '오늘.txt').folder = '../other';
  await mkdir(join(tmp, 'OneDrive 샘플/other'));
  await write('쓰기.txt', 'unrelated');
  await writeFile(log, JSON.stringify(saved));
  const undo = await start()({ op: 'undo' });
  assert.deepEqual(undo.items, []);
  assert.equal(await readFile(file('캡틴 정리/사진/봄.png'), 'utf8'), 'newer edition');
  assert.equal(await readFile(file('캡틴 정리/문서/오늘.txt'), 'utf8'), '오늘.txt');
  assert.equal(await readFile(file('쓰기.txt'), 'utf8'), 'unrelated');
});
