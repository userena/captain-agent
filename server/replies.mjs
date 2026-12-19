import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const local = fileURLToPath(new URL('../.local', import.meta.url));
const inbox = join(local, 'replies');
const limit = 16 * 1024;

function filename(receipt) {
  if (typeof receipt !== 'string' || !/^[a-f0-9]{32}$/.test(receipt)) {
    throw new Error('답장 번호를 확인해 주세요.');
  }
  return receipt + '.txt';
}

export function wrapPrompt(text, receipt) {
  const name = filename(receipt);
  const path = relative(homedir(), inbox);
  // Never include a local account name or a path traversing another user's profile.
  const destination = isAbsolute(path) || path.split(sep).includes('..')
    ? '현재 Captain Agent 프로젝트의 ' + win32.join('.local', 'replies', name)
    : win32.join('%USERPROFILE%', ...path.split(sep), name);
  return `${text}

[Captain Agent 답장]
연결된 Windows PC에서 가능하면 짧은 한국어 답변을 아래 새 파일에 UTF-8 일반 텍스트로 저장해 주세요.
${destination}
비밀번호, 인증 코드, 토큰 등 비밀 정보는 답변에 넣지 마세요. PC에 연결되지 않았거나 파일을 쓸 수 없으면 채팅으로 답해 주세요.`;
}

async function checkDirectories(create) {
  for (const directory of [local, inbox]) {
    if (create) {
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('답장 폴더를 확인해 주세요.');
  }
}

export async function prepareReplies() {
  await checkDirectories(true);
}

function allowed(stat) {
  return stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= limit;
}

export async function readReply(receipt) {
  const path = join(inbox, filename(receipt));
  let file;
  try {
    await checkDirectories(false);
    const before = await lstat(path, { bigint: true });
    if (!allowed(before) || relative(path, await realpath(path))) return null;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    file = await open(path, flags);
    // Compare the opened file, even on Windows where O_NOFOLLOW may be unavailable.
    const opened = await file.stat({ bigint: true });
    if (!allowed(opened) || opened.dev !== before.dev || opened.ino !== before.ino) return null;
    const bytes = Buffer.alloc(Number(opened.size));
    const { bytesRead } = await file.read(bytes);
    const after = await file.stat({ bigint: true });
    if (bytesRead !== bytes.length || after.size !== opened.size ||
        after.mtimeNs !== opened.mtimeNs || after.nlink !== 1n) return null;
    const answer = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    return answer && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(answer) ? answer : null;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}
