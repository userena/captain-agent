import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const defaults = { gemini: 'gemini-3.8-flash', claude: 'claude-haiku-5-5' };
const endpoints = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/interactions',
  claude: 'https://api.anthropic.com/v1/messages',
};
const exec = promisify(execFile);
const maxResponseBytes = 256 * 1024;
const validSecret = key => typeof key === 'string' && /^[!-~]{8,512}$/.test(key);
const validModel = (name, model) => typeof model === 'string' && model.startsWith(name + '-') &&
  /^(?:gemini|claude)-[a-z0-9][a-z0-9._-]{0,79}$/.test(model) && !model.includes('..');
const validBlob = data => typeof data === 'string' && data.length <= 8192 && data.length >= 16 &&
  Buffer.from(data,'base64').toString('base64') === data;

// Only the static PowerShell program is visible on the command line. The provider
// name binds each blob to one endpoint via DPAPI's additional entropy parameter.
async function windowsDPAPI(name, encrypt, data) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const shell = join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const env = { SystemRoot: root, WINDIR: root };
  for (const field of ['USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP']) {
    if (process.env[field]) env[field] = process.env[field];
  }
  // A fresh Windows profile can take over ten seconds to initialise this
  // process. Keep DPAPI user-scoped and avoid module discovery at startup.
  const operation = exec(shell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',`
$ErrorActionPreference = 'Stop'
[void][System.Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
$name, $payload = [Console]::In.ReadToEnd().Split(':', 2)
$bytes = [Convert]::FromBase64String($payload)
$entropy = [Text.Encoding]::UTF8.GetBytes('pang.providers.' + $name)
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$result = [System.Security.Cryptography.ProtectedData]::${encrypt ? 'Protect' : 'Unprotect'}($bytes, $entropy, $scope)
[Console]::Out.Write([Convert]::ToBase64String($result))
`], { env, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 16384 });
  operation.child.stdin.on('error', () => {}); // execFile reports a failed child.
  operation.child.stdin.end(name + ':' + (encrypt ? Buffer.from(data).toString('base64') : data));
  const result = (await operation).stdout.trim();
  return encrypt ? result : Buffer.from(result, 'base64').toString();
}

function readSettings(file) {
  let saved;
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.size <= 32768) saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch { /* No usable local settings. Environment keys can still work. */ }
  const settings = {};
  for (const [name, fallback] of Object.entries(defaults)) {
    const { model, sealed } = saved?.[name] ?? {};
    settings[name] = { model: validModel(name, model) ? model : fallback };
    if (validBlob(sealed)) settings[name].sealed = sealed;
  }
  return settings;
}

function request(name, model, key, text) {
  const gemini = name === 'gemini';
  const auth = gemini
    ? { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' }
    : { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  const body = gemini
    ? { model, input: text, store: false, generation_config: { max_output_tokens: 4096 } }
    : { model, messages: [{role: 'user', content: text}], max_tokens: 2048 };
  return {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify(body),
  };
}

async function readAnswer(name, response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxResponseBytes) throw new Error();
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  let blocks;
  if (name === 'gemini') {
    const last = result.steps?.at(-1);
    if (result.status === 'completed' && last?.type === 'model_output') blocks = last.content;
  } else if (['end_turn', 'stop_sequence'].includes(result.stop_reason)) {
    blocks = result.content;
  }
  return blocks?.filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text).join('').trim();
}

function checkProvider(name) {
  if (typeof name !== 'string' || !Object.hasOwn(defaults, name)) throw new Error('토론 참여자를 선택해 주세요.');
}

export function createProviders({ dataDir, fetchImpl = fetch, env = process.env,
  platform = process.platform, dpapi = windowsDPAPI, timeoutMs = 45000 }) {
  const file = join(dataDir, 'providers.json');
  let settings = readSettings(file);
  const windows = platform === 'win32';
  const fromEnv = name => (name === 'gemini'
    ? env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() : env.ANTHROPIC_API_KEY?.trim()) || '';

  function status() {
    return Object.fromEntries(Object.entries(settings).map(([name, {model, sealed}]) => {
      const key = fromEnv(name);
      return [name, { ready: key ? validSecret(key) : windows && !!sealed, model }];
    }));
  }

  async function save({provider, key = '', model = '', clear = false} = {}) {
    checkProvider(provider);
    if (typeof clear !== 'boolean' || typeof key !== 'string' || typeof model !== 'string')
      throw new Error('모델과 API 키를 확인해 주세요.');
    key = key.trim();
    model = model.trim();
    if (key && (!validSecret(key) || clear)) throw new Error('등록할 API 키를 확인해 주세요.');
    if (key && !windows) throw new Error('이 PC에서는 환경변수로만 API 키를 등록할 수 있어요.');
    if (model && !validModel(provider, model)) throw new Error('모델 ID를 확인해 주세요.');
    const updated = { ...settings[provider] };
    if (model) updated.model = model;
    if (key && updated.model.includes(key)) throw new Error('모델 ID에 API 키가 들어 있어요.');
    if (clear) delete updated.sealed;
    const temporary = file + '.' + randomUUID();
    try {
      if (key) {
        updated.sealed = await dpapi(provider, true, key);
        if (!validBlob(updated.sealed) || updated.sealed === key || updated.sealed === Buffer.from(key).toString('base64'))
          throw new Error();
      }
      const next = { ...settings, [provider]: updated };
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, file);
      settings = next;
    } catch {
      await unlink(temporary).catch(() => {});
      throw new Error('토론 설정을 안전하게 저장하지 못했어요. PC의 사용자 계정과 저장 공간을 확인해 주세요.');
    }
    return status();
  }

  // Keep overlapping changes to different participants from overwriting one another.
  let pending = Promise.resolve();
  function configure(data) {
    const update = pending.then(() => save(data));
    pending = update.catch(() => {});
    return update;
  }

  async function ask(provider, text, { signal } = {}) {
    checkProvider(provider);
    if (typeof text !== 'string' || !text.trim() || text.length > 32000)
      throw new Error('토론 내용을 1~32,000자로 적어 주세요.');
    const { model, sealed } = settings[provider];
    const deadline = AbortSignal.timeout(timeoutMs);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let key = fromEnv(provider);
    let code;
    let answer;
    try {
      stop.throwIfAborted();
      if (!key && windows && sealed) key = await dpapi(provider, false, sealed);
      stop.throwIfAborted();
      if (validSecret(key) && !text.includes(key)) {
        const response = await fetchImpl(endpoints[provider], { ...request(provider, model, key, text), signal: stop });
        code = response.status;
        if (response.ok) answer = await readAnswer(provider, response);
        else await response.body?.cancel();
      }
    } catch {
      // Never propagate provider bodies, transport exceptions, script output or key material.
    }
    if (signal?.aborted) throw new Error('토론 요청을 취소했어요.');
    if (deadline.aborted) throw new Error('답변 시간이 초과됐어요. 잠시 후 다시 시도해 주세요.');
    if (!validSecret(key) || code === 401 || code === 403) throw new Error('토론 설정에서 API 키와 사용 권한을 확인해 주세요.');
    if (text.includes(key)) throw new Error('토론 내용에서 API 키를 빼 주세요.');
    if (code === 429) throw new Error('요청 한도에 도달했어요. 잠시 후 다시 시도해 주세요.');
    if (code === 400 || code === 404) throw new Error('모델 ID와 API 설정을 확인해 주세요.');
    if (code !== 200) throw new Error('토론 서비스에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
    if (!answer || answer.length > 8000 || answer.includes(key)) throw new Error('완전한 텍스트 답변을 받지 못했어요.');
    return answer;
  }
  return { status, configure, ask };
}
