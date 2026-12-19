import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { lstat, readdir, realpath, statfs, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const GiB = 1024 ** 3;
const retention = 14 * 86400000;
const system = process.env.SystemRoot || 'C:\\Windows';
const roots = [{
  name: 'Windows 임시 파일', parts: ['Temp'],
  pattern: /^(?:tmp[0-9a-f]{1,16}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.tmp$/i,
}];
for (const [name, company, processName] of [['Chrome', 'Google', 'chrome'], ['Edge', 'Microsoft', 'msedge']]) {
  for (const suffix of [['Cache','Cache_Data'], ['Code Cache','js'], ['Code Cache','wasm']]) {
    roots.push({
      name: name + ' 임시 캐시', processName,
      parts: [company, name, 'User Data', 'Default', ...suffix],
      pattern: /^(?:[a-f0-9]{16}_[01s]|f_[a-f0-9]{6})$/,
    });
  }
}

// Windows-only attributes are unavailable through fs. Never enumerate recursively.
// No path or shell fragment comes from the HTTP body.
const inspect = `
$ErrorActionPreference = 'Stop'
$base = [IO.DirectoryInfo]::new($env:CAPTAIN_AGENT_CACHE_BASE)
if (!$base.Exists) { exit 0 }
for ($ancestor = $base; $ancestor; $ancestor = $ancestor.Parent) {
  if ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 0 }
}
$skip = [IO.FileAttributes]'Hidden,System,ReadOnly,ReparsePoint,Offline,Encrypted,Device,SparseFile'
$cutoff = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:CAPTAIN_AGENT_CACHE_BEFORE).UtcDateTime
$roots = ConvertFrom-Json $env:CAPTAIN_AGENT_CACHE_TARGETS
$count = 0
for ($index = 0; $index -lt $roots.Count; $index++) {
  $root = $roots[$index]
  $dir = $base
  foreach ($part in $root.parts) {
    $dir = [IO.DirectoryInfo]::new([IO.Path]::Combine($dir.FullName, $part))
    if (!$dir.Exists -or ($dir.Attributes -band $skip)) { $dir = $null; break }
  }
  if (!$dir) { continue }
  if ($root.processName -and [Diagnostics.Process]::GetProcessesByName($root.processName).Length) { continue }
  foreach ($item in $dir.EnumerateFiles()) {
    if (($item.Attributes -band $skip) -or $item.LastWriteTimeUtc -gt $cutoff -or $item.CreationTimeUtc -gt $cutoff) { continue }
    if ($item.Name -notmatch $root.pattern) { continue }
    [Console]::WriteLine([string]$index + '|' + $item.Name)
    $count++
    if ($count -ge 5000) { exit 0 }
  }
}
`;

async function candidates(base, cutoff) {
  if (process.platform !== 'win32') {
    // No browser cache maintenance on other systems.
    const names = await readdir(join(base, 'Temp')).catch(() => []);
    return names.map(name => '0|' + name);
  }
  const shell = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const targets = roots.map(({ parts, pattern, processName }) => ({ parts, pattern: pattern.source, processName }));
  try {
    const { stdout } = await run(shell, ['-NoProfile','-NonInteractive','-Command',inspect], {
      windowsHide: true, timeout: 25000, maxBuffer: 1024 * 1024,
      env: { ...process.env, CAPTAIN_AGENT_CACHE_BASE: base, CAPTAIN_AGENT_CACHE_BEFORE: String(cutoff),
        CAPTAIN_AGENT_CACHE_TARGETS: JSON.stringify(targets) },
    });
    return stdout.trim().split(/\r?\n/).filter(Boolean);
  } catch {
    throw new Error('안전한 캐시 파일을 확인하지 못해 정리하지 않았어요.');
  }
}

async function fingerprint(path, cutoff) {
  const f = await lstat(path, { bigint: true });
  if (!f.isFile() || f.nlink !== 1n || !f.size || f.mtimeMs > cutoff || f.birthtimeMs > cutoff ||
      relative(path, await realpath(path))) return null;
  return { bytes: Number(f.size), key: [f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join('/') };
}

async function scan(base, cutoff) {
  const items = [];
  for (const line of await candidates(base, cutoff)) {
    const [index, name] = line.split('|');
    const root = roots[index];
    if (!root?.pattern?.test(name)) continue;
    const path = join(base, ...root.parts, name);
    const file = await fingerprint(path, cutoff).catch(() => null);
    if (file) items.push({ path, ...file, name: root.name });
  }
  return items;
}

function summarize(files) {
  const groups = new Map();
  let bytes = 0;
  for (const file of files) {
    const group = groups.get(file.name) || { name: file.name, bytes: 0, count: 0 };
    group.bytes += file.bytes;
    group.count++;
    groups.set(file.name, group);
    bytes += file.bytes;
  }
  return { bytes, count: files.length, groups: [...groups.values()].sort((a,b) => b.bytes - a.bytes) };
}

async function systemSpace() {
  const fs = await statfs(process.platform === 'win32' ? system : '/');
  return { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize };
}

function describe(bytes) {
  return bytes >= GiB ? (bytes / GiB).toFixed(2) + ' GiB' :
    bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MiB' : Math.ceil(bytes / 1024) + ' KiB';
}

export function createStorage({
  dataDir, localDir = join(homedir(),'AppData','Local'), space = systemSpace, clock = Date.now,
}) {
  const settings = join(dataDir, 'storage.json');
  let auto = false, busy = false, plan;
  try { auto = JSON.parse(readFileSync(settings, 'utf8')).auto === true; }
  catch { /* Missing or unreadable preferences never opt into deletion. */ }

  async function status() {
    const { free, total } = await space();
    const low = free < Math.min(20 * GiB, total * 0.1);
    const hint = low ? ' 여유 공간이 부족해요. Windows 저장소 설정에서 큰 앱도 확인해 보세요.' : '';
    return { free, total, low, auto, bytes: 0, count: 0, reply: '시스템 드라이브에 ' + describe(free) + ' 남았어요.' + hint };
  }

  async function runAction({ op, token, auto: setting } = {}, background = false, caller = 'owner') {
    if (op === 'status') return status();
    if (busy) throw new Error('용량을 확인하고 있어요. 잠시 후 다시 시도해 주세요.');
    busy = true;
    try {
      const current = await status();
      if (background && (!current.low || !auto)) return current;
      if (op === 'settings') {
        if (typeof setting !== 'boolean') throw new Error('자동 정리 설정을 확인해 주세요.');
        const temp = settings + '.' + randomBytes(8).toString('hex') + '.tmp';
        writeFileSync(temp, JSON.stringify({ auto: setting }), { flag: 'wx', mode: 0o600, flush: true });
        renameSync(temp, settings);
        auto = setting;
        return { ...current, auto, reply: auto ? '용량이 부족할 때만 오래된 임시 파일을 정리할게요.' : '자동 정리를 껐어요.' };
      }
      if (op === 'preview') {
        const items = await scan(localDir, clock() - retention);
        const summary = summarize(items);
        plan = items.length ? { items, caller, token: randomBytes(24).toString('hex'), until: clock() + 300000 } : null;
        const reply = plan ? `14일 이상 지난 ${summary.count}개 파일, ${describe(summary.bytes)}를 정리할 수 있어요. 가장 큰 항목은 ${summary.groups[0].name}이에요.`
          : '14일 이상 지난 정리 대상이 없어요. Chrome과 Edge를 닫은 뒤 다시 확인할 수 있어요.';
        return { ...current, ...summary, token: plan?.token, reply };
      }
      if (op !== 'clean') throw new Error('지원하지 않는 용량 관리 요청이에요.');
      if (!background && (!plan || plan.caller !== caller || plan.token !== token || clock() >= plan.until)) {
        throw new Error('정리할 파일을 다시 미리 확인해 주세요.');
      }
      const approved = background ? null : new Map(plan.items.map(file => [file.path, file.key]));
      if (!background) plan = null;
      const cutoff = clock() - retention;
      const removed = [];
      for (const file of await scan(localDir, cutoff)) {
        if (approved && approved.get(file.path) !== file.key) continue;
        try {
          const fresh = await fingerprint(file.path, cutoff);
          if (fresh?.key !== file.key) continue;
          await unlink(file.path);
          removed.push(file);
        } catch { /* Files in use, missing or changed are skipped. */ }
      }
      const result = summarize(removed);
      return { ...await status(), ...result, reply: result.count
        ? `임시 파일 ${result.count}개, ${describe(result.bytes)}를 정리했어요.`
        : '지금 안전하게 정리할 수 있는 파일이 없어요.' };
    } finally { busy = false; }
  }
  const storage = (request,caller) => runAction(request,false,caller);
  let maintenance;
  storage.maintain = () => maintenance ??= runAction({ op: 'clean' }, true)
    .finally(() => { maintenance=undefined; });
  return storage;
}
