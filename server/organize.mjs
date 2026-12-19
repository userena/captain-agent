import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, parse, resolve } from 'node:path';
import { promisify } from 'node:util';

const container = '캡틴 정리';
const legacyContainer = '팡팡이 정리'; // Only for undoing a move recorded before the rename.
const categories = new Map();
for (const [label, formats] of Object.entries({
  사진: 'jpg jpeg jpe png heic heif avif gif webp bmp tif tiff dng cr2 cr3 nef arw raf',
  문서: 'txt md csv tsv pdf rtf doc docx xls xlsx ppt pptx odp odt ods hwp hwpx epub',
  동영상: 'mp4 mov mkv avi webm m4v wmv mpg mpeg 3gp',
  음악: 'mp3 m4a wav flac ogg aac wma opus',
  압축: 'zip 7z rar tar gz bz2 xz alz egg',
  디자인: 'psd psb ai eps indd clip kra xcf',
})) {
  for (const ext of formats.split(' ')) categories.set('.' + ext, container + '/' + label);
}

function destination(name) {
  if (typeof name !== 'string' || /^[.~]/.test(name) || /[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(name)) return;
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name)) return;
  if (/\.(?:exe|dll|msi|scr|bat|cmd|ps1|com|vbs|js|hta|lnk|url|pif|reg|sys|tmp|part|crdownload)\./i.test(name)) return;
  return categories.get(extname(name).toLowerCase());
}

function containerFor(entry,undo) {
  const current=destination(entry?.name);
  if(!current)return null;
  if(entry.folder===current)return container;
  if(undo && entry.folder===legacyContainer+current.slice(container.length))return legacyContainer;
  return null;
}

// File names are data on stdin, never PowerShell source. DesktopDirectory
// follows the user's Windows known-folder redirection, including OneDrive.
const exec = promisify(execFile);
async function windows(script, data) {
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const operation = exec(ps, ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())))
$excluded = [IO.FileAttributes]'Hidden,System,Directory,ReparsePoint,Offline'
${script}`], { windowsHide: true, shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  operation.child.stdin.on('error', () => {}); // A failed child is reported by execFile.
  operation.child.stdin.end(Buffer.from(JSON.stringify(data)).toString('base64'));
  return JSON.parse((await operation).stdout.replace(/^\uFEFF/, ''));
}

async function inventory(desktop, scan) {
  // A supplied test root must never fall back to the logged-in user's desktop.
  if (desktop !== undefined && (!isAbsolute(desktop) || resolve(desktop) === parse(desktop).root ||
      !(await info(desktop))?.isDirectory())) throw new Error('바탕화면 경로를 확인해 주세요.');
  if (process.platform === 'win32') return windows(`
$root = if ($request.desktop) { $request.desktop } else { [Environment]::GetFolderPath('DesktopDirectory') }
if (!$root -or $root.StartsWith('\\') -or [IO.Path]::GetPathRoot($root) -eq $root) { throw 'No local desktop' }
$names = @(if ($request.scan) {
  foreach ($file in [IO.DirectoryInfo]::new($root).EnumerateFiles()) {
    if (!($file.Attributes -band $excluded)) { $file.Name }
  }
})
ConvertTo-Json -InputObject @{root=$root; names=$names} -Compress`, { desktop, scan });
  if (!desktop) throw new Error('Windows 전용 기능이에요.');
  return { root: desktop, names: scan ? await readdir(desktop) : [] };
}

async function info(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

function fingerprint(stat) {
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size].join(':');
}

// Every path component below the desktop is chosen by destination(), even
// when restoring from a file on disk. Never traverse a shortcut or junction.
async function prepare(root, entry, op) {
  const { name, folder } = entry;
  const undo = op === 'undo';
  const parent = containerFor(entry,undo);
  if (!parent) return;
  const direct = join(root, name);
  const nested = join(root, folder, name);
  const from = undo ? nested : direct;
  const to = undo ? direct : nested;
  if (op === 'apply') {
    const original = await info(direct);
    if (!original || fingerprint(original) !== entry.stamp) return;
  }
  for (const path of [join(root, parent), join(root, folder)]) {
    let dir = await info(path);
    if (!dir && op === 'apply') {
      await mkdir(path);
      dir = await info(path);
    }
    if (dir && (!dir.isDirectory() || await realpath(path) !== path)) return;
  }
  const source = await info(from);
  if (!source?.isFile() || source.nlink !== 1n || await info(to)) return;
  const stamp = fingerprint(source);
  if (op !== 'preview' && stamp !== entry.stamp) return;
  return {
    entry: { name, folder, stamp },
    job: { from, to, dir: join(root, folder), container:join(root,parent), size: String(source.size),
      ticks: String(source.mtimeNs / 100n + 621355968000000000n) },
  };
}

async function move(rows) {
  if (!rows.length) return [];
  if (process.platform === 'win32') {
    // File.Move with two arguments refuses an existing destination, even when
    // it appeared after preview. Never use rename() on a user's files.
    const indices = await windows(`
$done = @(for ($i = 0; $i -lt $request.jobs.Count; $i++) {
  $job = $request.jobs[$i]
  try {
    $source = [IO.FileInfo]::new($job.from)
    if (($source.Attributes -band $excluded) -or $source.Length -ne [long]$job.size -or
        $source.LastWriteTimeUtc.Ticks -ne [long]$job.ticks) { continue }
    $attrs = [IO.File]::GetAttributes($job.dir) -bor [IO.File]::GetAttributes($job.container)
    if ($attrs -band [IO.FileAttributes]'Hidden,System,ReparsePoint,Offline') { continue }
    [IO.File]::Move($job.from, $job.to)
    $i
  } catch { continue }
})
ConvertTo-Json -InputObject $done -Compress`, {
      jobs: rows.map(row => row.job),
    });
    return indices.map(i => rows[i].entry);
  }
  // Explicitly supplied non-Windows directories (test fixtures) only.
  const done = [];
  for (const { job, entry } of rows) {
    try {
      await link(job.from, job.to);
      await unlink(job.from);
      done.push(entry);
    } catch { /* A conflicting file is left untouched. */ }
  }
  return done;
}

export function createOrganizer({ dataDir, desktop }) {
  const journal = join(dataDir, 'desktop-undo.json');
  let pending, busy = false;

  async function save(rootKey, items) {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const tmp = journal + '.' + randomUUID() + '.tmp';
    await writeFile(tmp, JSON.stringify({ rootKey, items }), { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, journal);
  }

  return async function organize({ op, token } = {}, caller='owner') {
    if (busy) throw new Error('바탕화면 정리 중이에요. 잠시 후 다시 시도해 주세요.');
    if (!['preview', 'apply', 'undo'].includes(op)) throw new Error('바탕화면 정리 요청을 확인해 주세요.');
    if (op === 'apply' && (!pending || caller !== pending.caller || token !== pending.token || Date.now() >= pending.expires)) {
      throw new Error('미리보기가 만료됐어요. 이동할 파일을 다시 확인해 주세요.');
    }
    busy = true;
    const plan = pending;
    pending = null;
    try {
      const { root: directory, names } = await inventory(desktop, op === 'preview');
      if (!isAbsolute(directory) || resolve(directory) === parse(directory).root || !(await info(directory))?.isDirectory()) {
        throw new Error();
      }
      const root = await realpath(directory);
      const stat = await info(root);
      const rootKey = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
      if (op === 'apply' && plan.rootKey !== rootKey) throw new Error();
      let last = [];
      const history = await info(journal);
      if (history) {
        if (!history.isFile() || history.nlink !== 1n) throw new Error();
        const saved = JSON.parse(await readFile(journal, 'utf8'));
        if (saved.rootKey === rootKey) {
          last = saved.items.filter(e => containerFor(e,true) && typeof e.stamp === 'string');
        }
      }
      const entries = op === 'preview'
        ? names.map(name => ({ name, folder: destination(name) })).filter(e => e.folder)
        : op === 'apply' ? plan.items : last;
      const rows = [];
      for (const entry of entries) {
        const row = await prepare(root, entry, op).catch(() => null);
        if (row) rows.push(row);
      }
      const items = rows.map(row => row.entry);
      const visible = list => list.map(({ name, folder }) => ({ name, folder }));
      if (op === 'preview') {
        if (items.length) pending = { rootKey, caller, token: randomUUID(), expires: Date.now() + 300_000, items };
        return {
          items: visible(items), canUndo: !!last.length, skipped: entries.length - items.length,
          ...(pending && { token: pending.token }),
          reply: items.length ? `바탕화면 파일 ${items.length}개의 이동 위치를 확인해 주세요.` : '지금 정리할 파일이 없어요.',
        };
      }
      // Write ahead so interruption during a batch still leaves an undo plan.
      if (op === 'apply' && items.length) await save(rootKey, items);
      const done = await move(rows);
      const namesDone = new Set(done.map(item => item.name));
      const remaining = op === 'undo' ? last.filter(item => !namesDone.has(item.name)) : done.length ? done : last;
      if (items.length) await save(rootKey, remaining);
      const skipped = entries.length - done.length;
      const result = op === 'undo' ? '바탕화면에 되돌렸어요.' : '폴더로 옮겼어요.';
      return {
        items: visible(done), canUndo: !!remaining.length, skipped,
        reply: (done.length ? `파일 ${done.length}개를 ${result}` : '이동한 파일이 없어요.') +
          (skipped ? ` 변경됐거나 이동할 수 없는 파일 ${skipped}개는 건너뛰었어요.` : ''),
      };
    } catch {
      throw new Error('바탕화면과 정리 기록을 확인해 주세요. 일부 파일이 이동됐다면 실행 취소를 사용할 수 있어요.');
    } finally {
      busy = false;
    }
  };
}
