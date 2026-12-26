import {existsSync} from 'node:fs';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { locateCodex } from './assistant.mjs';
import { handler } from './http.mjs';
import {createVoiceCheck} from './voice-check.mjs';
import { createRuntime, port } from './runtime.mjs';
import { prepareReplies } from './replies.mjs';

function showHome() {
  if (process.argv.includes('--open') && process.platform === 'win32') {
    execFile(join(process.env.SystemRoot,'explorer.exe'), ['http://127.0.0.1:' + port + '/'], { windowsHide:true }, ()=>{});
  }
}

try {
  await prepareReplies();
  const runtime = createRuntime({ cli: await locateCodex(),
    voiceCheck:process.env.CAPTAIN_VOICE_CHECK==='1'?createVoiceCheck():undefined });
  const local = createServer(handler(runtime));
  local.listen(port, '127.0.0.1');
  await once(local, 'listening');
  showHome();
  console.log(`Captain Agent PC 설정  http://127.0.0.1:${port}/`);
  let maintaining = false;
  async function tick() {
    if (maintaining) return;
    maintaining = true;
    try { await runtime.maintain(); }
    catch { console.warn('저장 공간 자동 점검을 나중에 다시 시도합니다.'); }
    finally { maintaining = false; }
  }
  const maintenance = setInterval(tick, 15*60*1000);
  const monitoring = setInterval(() => void runtime.monitor.check(), 5*60*1000);
  const cycle=()=>runtime.routines.tick().catch(()=>console.warn('반복 작업 점검을 다시 시도합니다.'));
  const jobs=setInterval(cycle,30_000);
  jobs.unref();
  monitoring.unref();
  maintenance.unref();
  const watch=()=>{if(existsSync(new URL('../.local/dusklet-watch.enabled',import.meta.url)))void runtime.dotPipeline.tick()};
  const watcher=setInterval(watch,15000);
  watcher.unref();
  watch();
  function shutdown() {
    clearInterval(watcher);
    clearInterval(jobs);
    clearInterval(maintenance);
    clearInterval(monitoring);
    runtime.close();
    local.close();
    local.closeAllConnections();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  const { url, trusted } = await runtime.resumeWifi();
  void runtime.monitor.check();
  void cycle();
  void tick();
  if (trusted) console.log(url ? '저장한 집 Wi-Fi에 연결했어요.' : '집 Wi-Fi를 확인할 수 없어 PC에서만 실행 중이에요.');
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    showHome();
    process.exit(0);
  }
  console.error(error.code === 'EADDRINUSE'
    ? `이미 실행 중인지 http://127.0.0.1:${port}/ 에서 확인해 주세요.`
    : '캡틴을 시작하지 못했어요. .local 폴더와 설정 파일을 확인해 주세요.');
  process.exitCode = 1;
}
