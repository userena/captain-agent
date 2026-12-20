import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, link, mkdir, mkdtemp, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readReply, wrapPrompt } from '../server/replies.mjs';

const receipt = '0123456789abcdef'.repeat(2);

// Copy the self-contained module so its project root is isolated from actual replies.
async function fixture(t) {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'pang-replies-'));
  t.after(async () => {
    const target = await realpath(root);
    assert.equal(dirname(target), temp);
    assert.equal(basename(target), basename(root));
    await rm(target, { recursive: true });
  });
  const dir = join(root, 'server');
  const inbox = join(root, '.local', 'replies');
  const module = join(dir, 'replies.mjs');
  await mkdir(dir);
  await copyFile(new URL('../server/replies.mjs', import.meta.url), module);
  return { root, inbox, file: join(inbox, receipt + '.txt'), ...await import(pathToFileURL(module).href) };
}

test('keeps the original Korean command and provides a profile-relative reply path and fallback', () => {
  const text = '  할 일을 정리해 줘.\n첫 항목을 알려 줘.  ';
  const result = wrapPrompt(text, receipt);
  assert.equal(result.slice(0, text.length), text);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const rel = relative(homedir(), root);
  if (isAbsolute(rel) || rel.split(sep).includes('..')) {
    // A different Windows drive cannot be expressed under %USERPROFILE%.
    assert.ok(!result.includes('%USERPROFILE%'));
    assert.ok(result.includes('현재 Captain Agent 프로젝트의 ' + win32.join('.local','replies',receipt+'.txt')));
    assert.ok(!result.includes(root));
  } else {
    assert.ok(result.includes(win32.join('%USERPROFILE%', ...rel.split(sep), '.local', 'replies', receipt + '.txt')));
  }
  assert.ok(!result.includes(homedir()));
  assert.match(result, /UTF-8/);
  assert.match(result, /비밀번호/);
  assert.match(result, /채팅/);
});

test('rejects malformed IDs before opening a path or wrapping commands', async () => {
  for (const id of [undefined, null, 1, {}, [receipt], receipt + '\n', receipt.toUpperCase(), receipt.slice(1), '../' + receipt]) {
    assert.throws(() => wrapPrompt('내용', id));
    await assert.rejects(readReply(id));
  }
});

test('reads only complete UTF-8 text replies of 16 KiB or less', async t => {
  const { file, readReply, prepareReplies } = await fixture(t);
  assert.equal(await readReply(receipt), null);
  await prepareReplies();
  await prepareReplies();
  assert.equal(await readReply(receipt), null);
  await writeFile(file, '\uFEFF읽었어요.\n처리했어요.\r\n');
  assert.equal(await readReply(receipt), '읽었어요.\n처리했어요.');
  await writeFile(file, 'x'.repeat(16384));
  assert.equal((await readReply(receipt)).length, 16384);
  for (const value of ['   ', '가'.repeat(5462), Buffer.from([0xe0, 0x80]), 'abc\0def']) {
    await writeFile(file, value);
    assert.equal(await readReply(receipt), null);
  }
});

test('does not read a directory, hard link or redirected reply folder', async t => {
  const { root, file, inbox, readReply, prepareReplies } = await fixture(t);
  await prepareReplies();
  const other = join(root, 'other.txt');
  await writeFile(other, '비공개');
  await link(other, file);
  assert.equal(await readReply(receipt), null);
  await rm(file);
  await mkdir(file);
  assert.equal(await readReply(receipt), null);
  const redirected = join(root, 'other');
  await mkdir(redirected);
  await writeFile(join(redirected, basename(file)), '내용');
  await rmdir(file);
  await rmdir(inbox);
  await symlink(redirected, inbox, 'junction');
  await assert.rejects(prepareReplies());
  assert.equal(await readReply(receipt), null);
});
