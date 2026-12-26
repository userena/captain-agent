import {directorFor} from './team-director.mjs';
import {createDotPipeline} from './dot-pipeline.mjs';
import {createCalendar} from './calendar.mjs';
import {createCompanion} from './companion.mjs';
import {createMobileVoice} from './mobile-voice.mjs';
import {createDirectChat} from './direct-chat.mjs';
import {createDesktopRelay} from './desktop-relay.mjs';
import {createRelayHealth} from './relay-health.mjs';
import {createGeminiReview} from './gemini-review.mjs';
import {createDesktopReview} from './desktop-review.mjs';
import {createControlStatus} from './control-status.mjs';
import {createScreenSpeech} from './screen-speech.mjs';
import {createRoutines} from './routines.mjs';
import {routineHandlers,selfCheck} from './routine-handlers.mjs';
import {createOpsStatus} from './ops-status.mjs';
import { randomUUID } from 'node:crypto';
import {createComputers} from './home-computers.mjs';
import {createOperations} from './operations.mjs';
import {createDockerOps} from './docker-ops.mjs';
import {createCiOps} from './ci-ops.mjs';
import {createCloudOps} from './cloud-ops.mjs';
import {createReleaseCheck} from './release-check.mjs';
import {createCalls} from './calls.mjs';
import {createVoiceProvider} from './retell.mjs';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { powerGuard, wakeInfo } from './power.mjs';
import { createWork } from './work.mjs';
import { createStudio } from './studio.mjs';
import {createDevVoice} from './dev-voice.mjs';
import {openDeveloperCli} from './dev-tools.mjs';
import { createMonitor } from './monitor.mjs';
import { createPush } from './push.mjs';
import { createOrganizer } from './organize.mjs';
import { createStorage } from './storage.mjs';
import { createAccess } from './access.mjs';
import { assistant, defaults, updatePreferences, validatePreferences, queueCommand, enqueue } from './assistant.mjs';
import { createDevices } from './devices.mjs';
import { handler } from './http.mjs';
import { isNeighbor, wifiIdentity, wifiNetwork } from './network.mjs';

export const port = 4377;
const homeError = '집 Wi-Fi 연결을 확인한 뒤 PC에서 다시 연결해 주세요.';
const matches = (a, b) => !!a && !!b && a.name === b.name && a.mac === b.mac &&
  a.address === b.address && a.netmask === b.netmask;

function optionalFile(path) {
  try { return readFileSync(path); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function readJSON(path, fallback) {
  const bytes = optionalFile(path);
  return bytes === null ? fallback : JSON.parse(bytes.toString().replace(/^\uFEFF/, ''));
}

function writeJSON(path, data) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true });
  try { renameSync(temporary, path); }
  catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

async function listen({ network, port, tls, handle }) {
  const server = tls ? createSecureServer(tls, handle) : createServer(handle);
  server.listen(port, network.address);
  await once(server, 'listening');
  return server;
}

export function createRuntime({
  directory = fileURLToPath(new URL('../.local/', import.meta.url)),
  voiceCheck, devExecute, cli = null, current = wifiNetwork, identify = wifiIdentity, bind = listen, fetchImpl = fetch,
  chat = createDirectChat({cli}),
  review = createDesktopReview(), dispatch = enqueue, readTaskReply, controlStatus:statusProbe,
  voiceProvider=createVoiceProvider(),allowCalls=process.env.CAPTAIN_ALLOW_KR_CALLS==='1',
} = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const organize = createOrganizer({dataDir:directory});
  const storage = createStorage({dataDir:directory});
  const ownerGuard = powerGuard();
  const preferencesFile = join(directory, 'preferences.json');
  const accessFile = join(directory, 'access.json');
  let prefs = validatePreferences({ ...defaults, ...readJSON(preferencesFile, {}) });
  const controlStatus=statusProbe??createControlStatus({cli,hasThread:()=>!!prefs.thread});
  const screenSpeech=createScreenSpeech({directory});
  const queue=task=>dispatch(cli,prefs.thread,task);
  const health=createRelayHealth({directory,thread:()=>cli&&prefs.thread,queue,read:readTaskReply});
  const desktop=createDesktopRelay({queue,read:readTaskReply,health});
  const calls=createCalls({provider:voiceProvider,enabled:allowCalls,review});
  const push=createPush({dataDir:directory});
  const monitor=createMonitor({dataDir:directory,getProfile:()=>prefs.profile,readJSON,writeJSON,push,storage});
  const calendar=createCalendar({dataDir:directory,readJSON,writeJSON});
  const companion=createCompanion();
  const routines=createRoutines({dataDir:directory,readJSON,writeJSON,
    handlers:routineHandlers({monitor,storage,list:()=>getService().team({op:'list'})})});
  const agentFile=join(directory,'agent-profiles.json');
  const agentPrefs={
    get(thread,id){return readJSON(agentFile,{})[thread]?.[id]},
    set(thread,id,profile){
      if(thread!==prefs.thread)throw new Error('연결한 대화가 변경됐어요.');
      const next=readJSON(agentFile,{});
      next[thread]??={};
      next[thread][id]=profile;
      writeJSON(agentFile,next);
    }
  };
  const studio = createStudio({dataDir:directory,getRepo:()=>prefs.repo,cli,fetchImpl,readJSON,writeJSON,
    getProfile:()=>prefs.profile,canQueue:()=>!!prefs.thread,queue:request=>queueCommand(cli,prefs.thread,request)});
  const ops=createOpsStatus({studio,monitor,selfCheck});
  const developer=createDevVoice({dev:studio.dev,execute:devExecute,openCli:op=>openDeveloperCli(op,prefs.repo,cli)});
  let work = createWork({repo:prefs.repo??'',profile:prefs.profile??''});
  const saved = readJSON(accessFile, {});
  let trusted = typeof saved?.identity==='string' && /^[a-f0-9]{64}$/.test(saved.identity) ? saved.identity : null;
  let auto = !!trusted && saved.auto === true;
  let sessions = trusted ? saved.sessions ?? [] : [];
  function save(next, automatic = auto) {
    writeJSON(accessFile, { identity: trusted, sessions: next, auto: automatic });
    sessions = next;
    auto = automatic;
  }
  const access = createAccess({ saved: sessions, save });
  let active = null;
  let opening = false;
  let wifiTimer, checkingWifi = false;
  let epoch = 0;
  const mobileVoice=createMobileVoice({
    directory,bind,verify:binding=>verifyHome(true,binding),
    getBinding(){
      try{return trusted&&active?.identity===trusted&&matches(current(),active.network)?active:null}
      catch{return null}
    },
  });

  const computers=createComputers({directory,readJSON,writeJSON,credentials(){
    const live=mobileVoice.connection();
    if(!live||!active||live.url===active.url)throw new Error('노트북에서 모바일 음성용 HTTPS 연결을 켜 주세요.');
    return live;
  }});
  const operations=createOperations({computers,review,release:createReleaseCheck(),
    docker:createDockerOps({directory,readJSON}),
    cloud:createCloudOps({directory,readJSON,getProfile:()=>prefs.profile}),
    ci:createCiOps({directory,readJSON,fetchImpl})});
  // A lost adapter retires all live access, but keeps the saved home watcher.
  function disconnect() {
    computers.reset();
    epoch++;
    access.cancelCode();
    companion.reset();
    const previous = active;
    active = null;
    mobileVoice.close();
    if (!previous) return;
    previous.cancel.abort();
    previous.server.close();
    previous.server.closeAllConnections?.();
  }

  function close() {
    clearInterval(wifiTimer);
    wifiTimer = undefined;
    disconnect();
  }

  function stopWifi() {
    close();
    computers.revokeAll();
    trusted = null;
    auto = false;
    access.revoke();
    push.revoke();
    return { ok: true };
  }

  function wifiStatus() {
    const voiceUrl=mobileVoice.url();
    return { url: active?.url || '', count: access.count(), trusted: !!trusted, ...(auto && { auto }),
      ...(voiceUrl&&{voiceUrl}) };
  }

  async function verifyHome(fresh = true, binding = active) {
    if (!binding || active !== binding) return false;
    let ok = false;
    try {
      if (matches(current(), binding.network)) {
        const age = Date.now() - binding.checked;
        if (!fresh && age >= 0 && age < 10000) return true;
        // Overlapping pair and command requests share one running Windows query.
        // After it settles the next command always launches a fresh query.
        binding.probe ??= Promise.resolve(identify(binding.network))
          .finally(() => { binding.probe = null; });
        const identity = await binding.probe;
        ok = !!identity && identity === trusted && matches(current(), binding.network);
      }
    } catch { /* Losing access to the adapter is a disconnect. */ }
    if (active !== binding) return false;
    if (ok) binding.checked = Date.now();
    else disconnect();
    return ok;
  }

  // One watcher covers startup, Windows sleep/roaming and loss of HTTPS alone.
  // Always check the adapter. The normal cache limits idle profile probes to
  // about one per 14 seconds. Reopening either listener needs a fresh identity.
  function watchWifi() {
    if (wifiTimer || !trusted) return;
    const marker = join(directory, 'mobile-voice', 'wifi.sha256');
    wifiTimer = setInterval(async () => {
      if (!wifiTimer || !trusted || opening || checkingWifi) return;
      checkingWifi = true;
      try {
        const binding = active;
        if (!binding) {
          await resumeWifi();
          return;
        }
        const restoreVoice = mobileVoice.nameOffline() || (!mobileVoice.url() && existsSync(marker));
        const ok = await verifyHome(restoreVoice, binding);
        // A new DHCP lease can be verified on this tick, once the old
        // sockets have been retired. Don't spin on a failed profile lookup.
        if (!ok && wifiTimer && !active && !opening) {
          const next = current();
          if (next && !matches(next, binding.network)) await resumeWifi();
        }
        if (ok && restoreVoice && active === binding) await mobileVoice.restore();
      } catch { /* A later check can retry without trusting a new network. */ }
      finally { checkingWifi = false; }
    }, 7000);
    wifiTimer.unref();
  }

  // Also guard requests from the PC. Never send hub credentials to an address
  // on another network after roaming, even if it reuses the same private IPs.
  const geminiReview=createGeminiReview();
  const dotPipeline=createDotPipeline({geminiReview});
  function getService({ deferTeam,secure=false,guest = false, caller = 'owner', authorized = () => true, signal } = {}) {
    const binding = active;
    const selected = prefs;
    const requireHome = async () => {
      if (!await verifyHome(true,binding) || !authorized() || selected!==prefs) throw new Error(homeError);
    };
    const guard = request => {
      if (caller==='owner' && !guest) return ownerGuard(request);
      if (!binding || active!==binding || (guest && !auto)) throw new Error(homeError);
      return binding.guard(request,caller);
    };
    const devices = createDevices(prefs, (url, options) => {
      const host = new URL(url).hostname;
      if (!authorized() || selected!==prefs || !binding || active !== binding || !matches(current(), binding.network) ||
          (host !== '127.0.0.1' && !isNeighbor(host, binding.network))) throw new Error(homeError);
      return fetchImpl(url, { ...options, signal: AbortSignal.any([options.signal, binding.cancel.signal]) });
    }, requireHome);
    const local=caller==='owner'&&!guest;
    const signals=[signal,!local&&binding?.cancel.signal].filter(Boolean);
    const cancel=signals.length?AbortSignal.any(signals):undefined;
    const allowed=async()=>!cancel?.aborted&&selected===prefs&&(local||!!(binding&&active===binding&&(!guest||auto)&&authorized()&&
      await verifyHome(false,binding)&&active===binding&&authorized()&&(!guest||auto)));
    const converse=(text,conversation,frame)=>chat(text,{caller,conversation,authorized:allowed,signal:cancel,frame});
    async function relay(target,text){
      if(!cli||!selected.thread)throw new Error('노트북 설정에서 작업용 Codex 대화를 연결해 주세요.');
      if(!await allowed())throw new Error(homeError);
      const needsReview=guest&&target!=='youtube';
      if(needsReview){
        if(text.length>320)throw new Error('노트북에서 확인할 요청은 320자 이내로 말해 주세요.');
        if(!await review({target,text,caller,signal:cancel}))
          throw new Error('노트북에서 승인되지 않아 요청을 보내지 않았어요.');
        await requireHome();
      }
      return desktop.send({target,text,caller,authorized:allowed,dotUrl:selected.dotUrl,guest:guest&&!needsReview});
    }
    // Conversation never grants a guest access to the private Codex thread.
    const hosts={list:computers.list,async run(id,action){
      if(action==='projectTest')throw new Error('프로젝트 테스트는 운영실에서 실행해 주세요.');
      await requireHome();return computers.run(id,action);
    }};
    const scope=id=>caller+':'+(/^[a-f0-9]{32}$/.test(id)?id:'default');
    async function voiceDot(text,id,tone){
      if(!local&&!secure)throw Error('음성 대화는 페어링한 HTTPS 화면에서 시작해 주세요.');
      const manner=tone==='friend'?'가까운 친구처럼 다정한 반말로':tone==='polite'?'편안하고 다정한 해요체로':'평소 우리 말투로';
      const prompt='아이패드에서 팡팡이가 소리 내어 답하는 대화야. '+manner+' 바로 답해 줘. 보고서나 인사말 없이 자연스러운 한두 문장으로, 도구나 재전달은 쓰지 말아 줘. 내 말은 '+JSON.stringify(text);
      const result=await relay('dot',prompt);
      if(!guest&&result.type==='queued'&&!result.resumeUnconfirmed)dotPipeline.remember(scope(id),text);
      return result;
    }
    const direct=cli&&selected.thread&&selected.dotUrl?directorFor({desktop,dotUrl:selected.dotUrl,caller,allowed,signal:cancel}):undefined;
    // Only the reviewed pipeline holds this callback. A browser handoff cannot select this target.
    const implement=(local||secure)&&cli&&selected.thread?async task=>{
      if(!await allowed())throw Error(homeError);
      return desktop.send({target:'development',text:task,caller,authorized:allowed});
    }:undefined;
    return assistant({
      devCommand:mode=>developer(mode,{local,pairedSecure:!guest&&secure,allowed,defer:deferTeam}),
      voiceDot:selected.dotUrl?voiceDot:undefined,orchestrate:(text,id,view)=>dotPipeline.command(text,{allowed,caller,view,deferTeam,scope:scope(id),review,signal:cancel,secure:local||secure,guest,conversation:id,direct,implement}),prefs, guard, guest, converse, relay, ops, hosts, controlStatus, ...(!guest && {agentPrefs, studio, work, organize, storage, wake:wakeInfo(binding?.network)}), cli: guest ? null : cli, ...(guest && {
      queue: async () => { throw new Error('노트북의 Codex에 작업을 요청해 주세요.'); },
    }), devices: {
      catalog: devices.catalog,
      async list() {
        const catalog = devices.catalog();
        return catalog.length && await verifyHome(true, binding) ? devices.list() : catalog;
      },
      async run(...args) {
        await requireHome();
        return devices.run(...args);
      },
    } });
  }

  function saveConfig(data) {
    const next = updatePreferences(prefs, data);
    const nextWork = data.type==='work' ? createWork({repo:next.repo,profile:next.profile}) : work;
    writeJSON(preferencesFile, next);
    if(prefs.thread!==next.thread)health.reset();
    work = nextWork;
    prefs = next;
    return { ok: true };
  }

  async function activate(manual, options = {}) {
    if (['auto', 'code'].some(key => Object.hasOwn(options, key) && typeof options[key] !== 'boolean')) {
      throw new Error('연결 옵션을 확인해 주세요.');
    }
    if (opening) throw new Error('Wi-Fi 연결을 확인하고 있어요. 잠시 후 다시 시도해 주세요.');
    opening = true;
    const start = epoch;
    try {
      if (active && !await verifyHome(true)) throw new Error(homeError);
      if (!active) {
        const network = current();
        const identity = network && await identify(network);
        if (typeof identity!=='string' || !/^[a-f0-9]{64}$/.test(identity) ||
            start !== epoch || !matches(network, current())) throw new Error(homeError);
        if (trusted && identity !== trusted) {
          throw new Error('저장한 집 Wi-Fi와 달라요. 집을 변경하려면 먼저 연결을 해제해 주세요.');
        }
        const key = optionalFile(join(directory, 'tls.key'));
        const cert = optionalFile(join(directory, 'tls.crt'));
        const tls = key || cert ? { key, cert } : null;
        if (tls && (!key?.length || !cert?.length)) throw new Error('Wi-Fi 인증서와 키 파일을 모두 확인해 주세요.');
        const url = `${tls ? 'https' : 'http'}://${network.address}:${port}/`;
        const binding = { network, identity, url, checked: Date.now(), cancel: new AbortController(), guard:powerGuard() };
        const handle = handler({
          network, access, voiceCheck, monitor, routines, calendar, companion, mobileVoice, computers, calls, operations, controlStatus, screenSpeech, getService, taskReplies:desktop.replies, verifyHome: fresh => verifyHome(fresh, binding),
          automatic: () => auto && active === binding,
        });
        const server = await bind({ network, port, tls, handle });
        try {
          if (start !== epoch || !matches(network, current())) throw new Error(homeError);
          if (!trusted) {
            writeJSON(accessFile, { identity, sessions: [], auto: false });
            trusted = identity;
          }
        } catch (error) {
          server.close();
          server.closeAllConnections?.();
          throw error;
        }
        active = binding;
        binding.handle = handle;
        binding.server = server;
        watchWifi();
        await mobileVoice.restore();
        if (active !== binding) throw new Error(homeError);
      }
      if (!manual) return;
      const { url } = active;
      const qr = await QRCode.toDataURL(url, { width: 288, margin: 4, errorCorrectionLevel: 'M' });
      if (start !== epoch || !active) throw new Error(homeError);
      if (Object.hasOwn(options, 'auto') && options.auto !== auto) {
        if(!options.auto){push.revokeHome();companion.resetHome()}
        save(sessions, options.auto);
        access.cancelCode();
        active.guard=powerGuard();
      }
      if(options.code===false || (auto && options.code!==true))return {url,qr,auto};
      return {url,qr,...access.issue()};
    } finally {
      opening = false;
    }
  }

  async function resumeWifi() {
    if (trusted) {
      watchWifi();
      try { await activate(false); }
      catch { /* Local controls remain available when the saved home is unavailable. */ }
    }
    return wifiStatus();
  }

  return {
    dotPipeline,voiceCheck,monitor, routines, calendar, companion, mobileVoice, calls, operations, controlStatus, screenSpeech, computers:{
      async manage(data){
        if(data.op==='add'&&!await verifyHome())throw new Error(homeError);
        return computers.manage(data,[prefs.pcName,...createDevices(prefs).catalog().map(d=>d.name)]);
      }
    }, maintain: () => storage.maintain(),
    access, verifyHome, getService, saveConfig, wifiStatus, stopWifi, resumeWifi,
    controlCheck:health.check,geminiReview:geminiReview.handle,
    close(){geminiReview.close();health.reset();close()},
    openWifi: options => activate(true, options),
  };
}
