import {readFile} from 'node:fs/promises';
import * as icons from 'lucide';
import {createTeamInbox} from './team-inbox.mjs';
import {isNeighbor} from './network.mjs';
import {prepareReplies,readReply,wrapPrompt} from './replies.mjs';

const iconNames = 'House MonitorSmartphone Monitor History Sparkles Settings Tablet Wifi RefreshCw SquarePen Calculator FolderOpen Volume2 Volume1 VolumeX Mic MicOff Send ArrowUp ArrowUpRight ChevronRight ChevronLeft Plus X LoaderCircle Laptop Lightbulb Plug PlugZap Link LockKeyhole AudioLines CircleCheck Clock3 Mail Copy ClipboardList Power SlidersHorizontal MessageCircle CircleHelp ExternalLink ChevronDown FileText Bot Play CircleDot Command SquareTerminal WandSparkles Trash2 Ellipsis Pencil Check Keyboard Menu Bell CalendarDays CirclePlus ListChecks CircleAlert ScanQrCode QrCode Network LogOut StickyNote Maximize Minimize GitBranch GitCommitHorizontal Cloud Files FolderSync Undo2 CheckSquare2 Archive CheckCheck Download CirclePlay Pause SkipBack SkipForward RotateCcw RotateCw Search Square';
const subset = Object.fromEntries([...iconNames.split(' '),'Camera','CameraOff','SwitchCamera','Eye'].map(k => [k,icons[k]]));
const publicFiles = {
  '/':'text/html; charset=utf-8',
  '/app.js':'text/javascript',
  '/actions.js':'text/javascript',
  '/background.js':'text/javascript',
  '/background.css':'text/css',
  '/team.js':'text/javascript',
  '/team.css':'text/css',
  '/studio.js':'text/javascript',
  '/monitor.js':'text/javascript',
  '/push-sw.js':'text/javascript',
  '/database.js':'text/javascript',
  '/studio.css':'text/css',
  '/lab.js':'text/javascript',
  '/developer.js':'text/javascript',
  '/speech.js':'text/javascript',
  '/device-senses.js':'text/javascript',
  '/gemini-review.js':'text/javascript',
  '/spoken-reply.js':'text/javascript',
  '/screen-speech.js':'text/javascript',
  '/voice-controls.js':'text/javascript',
  '/eyes.js':'text/javascript',
  '/sight.js':'text/javascript',
  '/wake-word.mjs':'text/javascript',
  '/screen-request.mjs':'text/javascript',
  '/icons.js':'text/javascript',
  '/app.css':'text/css',
  '/avatar.js':'text/javascript',
  '/captain.js':'text/javascript',
  '/routines.js':'text/javascript',
  '/calendar.js':'text/javascript',
  '/calendar-core.js':'text/javascript',
  '/computers.js':'text/javascript',
  '/operations.js':'text/javascript',
  '/operations.css':'text/css',
  '/concierge.js':'text/javascript',
  '/companion.js':'text/javascript',
  '/pretendard.woff2':'font/woff2',
  '/racing.woff2':'font/woff2',
  '/icon.png':'image/png',
  '/app.webmanifest':'application/manifest+json',
};

async function payload(req,limit=16384) {
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    if ((size+=chunk.length)>limit) throw new Error('요청이 너무 길어요.');
    chunks.push(chunk);
  }
  try {
    const data=JSON.parse(Buffer.concat(chunks).toString());
    if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new Error('잘못된 요청이에요.'); }
}

const privateAction = '원본 기록과 개인 설정은 노트북에서 관리해요. 작업은 운영실이나 Codex로 요청해 주세요.';
export async function readAvatar(classic, read=readFile) {
  for(const file of classic ? ['avatar.webp'] : ['avatar-hd.webp','avatar.webp']){
    try { return await read(new URL('../.local/'+file,import.meta.url)); }
    catch(error) { if(error.code!=='ENOENT') throw error; }
  }
  return null;
}

export function handler({network, voiceCheck, verifyHome, access, getService, monitor, routines, calendar, companion, mobileVoice, taskReplies, saveConfig, openWifi, stopWifi, wifiStatus,
  computers, calls, operations, controlStatus, controlCheck, geminiReview, screenSpeech, automatic = () => false, avatar = readAvatar}) {
  const owner = !network;
  const host = network?.address || '127.0.0.1';
  const rates = new Map();
  const teams=createTeamInbox();
  return async function handle(req,res) {
    let stillAuthorized;
    const reply = (status, data) => {
      // A long-running request cannot outlive the pairing that authorized it.
      if (status === 200 && stillAuthorized && !stillAuthorized()) {
        status = 401;
        data = {error:'연결이 해제됐어요.'};
      }
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    const fail = (code, error) => reply(code,{error});
    const address = req.socket.remoteAddress;
    const secure = !!req.socket.encrypted;
    const alias = !owner && secure && req.socket.localPort===4378 && mobileVoice?.authority?.();
    const authority = alias && req.headers.host===alias ? alias : host + ':' + req.socket.localPort;
    const origin = (secure ? 'https://' : 'http://') + authority;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
    if (req.headers.host !== authority || (owner ? address !== host : !isNeighbor(address,network))) {
      return fail(403,'허용된 네트워크가 아니에요.');
    }
    try {
      const path=req.url;
      const paired = () => access.verify(req.headers.cookie, address, secure);
      const allowed = () => owner || paired() || automatic();
      if(req.method==='GET' && path.startsWith('/mobile-voice/')){
        if(owner||secure||req.socket.localPort!==4377||!mobileVoice?.certificate(path)||!await verifyHome(true))
          return fail(404,'인증서 전송 기간을 확인해 주세요.');
        const bytes=mobileVoice.certificate(path);
        if(!bytes)return fail(404,'PC에서 음성 연결을 다시 열어 주세요.');
        res.writeHead(200,{'Content-Type':'application/x-x509-ca-cert','Content-Length':bytes.length,
          'Content-Disposition':'attachment; filename="Captain-Agent-Voice.cer"'});
        return res.end(bytes);
      }
      if (!owner && path.startsWith('/api/')) {
        const bucket=rates.get(address);
        if (!bucket || bucket.end<Date.now()) rates.set(address,{end:Date.now()+60000, n:1});
        else if (++bucket.n > 120) return fail(429,'잠시 후 다시 시도해 주세요.');
      }
      if (req.method==='GET' && ['/api/avatar','/api/avatar-classic'].includes(path)) {
        if (req.headers.origin && req.headers.origin !== origin) return fail(403,'앱을 다시 열어 주세요.');
        if (!allowed() || (!owner && !await verifyHome(!paired())) || !allowed()) return fail(401,'PC와 연결해 주세요.');
        const bytes = await avatar(path==='/api/avatar-classic');
        if (!allowed()) return fail(401,'연결이 해제됐어요.');
        if(bytes===null){ res.writeHead(204);return res.end(); }
        res.writeHead(200,{'Content-Type':'image/webp','Cross-Origin-Resource-Policy':'same-origin'});
        return res.end(bytes);
      }
      if (req.method==='GET' && Object.hasOwn(publicFiles,path)) {
        const content = path==='/icons.js' ? 'export default ' + JSON.stringify(subset) :
          path==='/pretendard.woff2' ? await readFile(new URL('../node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2', import.meta.url)) :
          path==='/racing.woff2' ? await readFile(new URL('../node_modules/@fontsource/racing-sans-one/files/racing-sans-one-latin-400-normal.woff2', import.meta.url)) :
          await readFile(new URL('../public' + (path==='/' ? '/index.html' : path),import.meta.url));
        if (path.endsWith('.woff2') || path==='/icon.png') res.setHeader('Cache-Control','private, max-age=86400');
        res.writeHead(200,{'Content-Type':publicFiles[path]});
        return res.end(content);
      }
      if (req.method!=='POST' || !path.startsWith('/api/')) return fail(404,'찾을 수 없어요.');
      if (req.headers.origin!==origin || req.headers['content-type']!=='application/json' ||
          (req.headers['x-captain-agent']??req.headers['x-pang'])!=='1') return fail(403,'앱을 다시 열어 주세요.');
      const vision=path==='/api/vision';
      const audio=path==='/api/screen-speech';
      if(audio&&!owner&&(!secure||!allowed()))return fail(403,'노트북 음성 인식은 집 Wi-Fi의 HTTPS 주소에서 사용하세요.');
      if(vision&&!owner&&(!secure||!allowed()))return fail(403,'집 Wi-Fi의 음성용 HTTPS 주소에서 카메라를 열어 주세요.');
      const data=await payload(req,vision?2113536:audio?860000:16384);
      if(path==='/api/home-poll'){
        if(owner||!secure||!computers?.trusted(data.id,req.headers.authorization)||!await verifyHome(true)||
           !computers.trusted(data.id,req.headers.authorization))return fail(403,'컴퓨터 연결을 확인해 주세요.');
        const stop=new AbortController();
        res.once('close',()=>stop.abort());
        const result=await computers.poll(data,stop.signal);
        if(!stop.signal.aborted)return reply(200,result);
        return;
      }
      if(path==='/api/computers'){
        if(!owner||!computers)return fail(403,'노트북에서 컴퓨터를 추가하거나 삭제할 수 있어요.');
        return reply(200,await computers.manage(data));
      }
      if (!owner) {
        if (path !== '/api/pair' && !allowed()) return fail(401,'집 Wi-Fi 자동 연결을 기다리고 있어요.');
        const wasPaired = paired();
        const summary = path==='/api/monitor' && data.op==='summary';
        const fresh = !wasPaired || (!summary && !['/api/state','/api/control-status','/api/replies'].includes(path));
        if (!await verifyHome(fresh)) return fail(403,'집 Wi-Fi를 확인해 주세요.');
        if (path !== '/api/pair' && !allowed()) return fail(401,'연결이 해제됐어요.');
        if (path !== '/api/pair' && wasPaired && !paired()) return fail(403,privateAction);
        if (path === '/api/pair') {
          const cookie=access.pair(data.code,address,secure);
          if (!cookie) {
            monitor?.failedPairing();
            return fail(401,'기존 연결이 만료됐어요. 집 Wi-Fi에서 앱을 다시 열어 주세요.');
          }
          res.setHeader('Set-Cookie',cookie);
          return reply(200,{ok:true});
        }
      }
      const guest = !owner && !paired();
      if (!owner) stillAuthorized = guest ? automatic : paired;
      // The request body never gets to choose the caller identity or the owner role.
      const caller = owner ? 'owner' : guest ? 'guest:'+address : access.client(req.headers.cookie,address,secure);
      if (!caller) return fail(401,'PC와 연결해 주세요.');
      if(path==='/api/operations'){
        if(!operations||(!owner&&!secure))return fail(403,'운영실은 노트북 또는 집 Wi-Fi의 HTTPS 주소에서 열어 주세요.');
        const authorized=async()=>owner||(stillAuthorized()&&await verifyHome(data.op==='start')&&stillAuthorized());
        return reply(200,await operations(data,{caller,secure:owner||secure,authorized}));
      }
      if(path==='/api/calls'){
        if(!calls||(!owner&&!secure&&data.op!=='status'))return fail(403,'집 Wi-Fi의 HTTPS 연결에서 사용할 수 있어요.');
        const controller=new AbortController();
        const abort=()=>controller.abort();
        res.once?.('close',abort);
        const authorized=async()=>owner||(stillAuthorized()&&await verifyHome(data.op==='start')&&stillAuthorized());
        try{return reply(200,await calls(data,{caller,secure:owner||secure,authorized,signal:controller.signal}))}
        finally{res.off?.('close',abort)}
      }
      if(path==='/api/companion'){
        if(guest){
          if(!secure||!companion?.home||!stillAuthorized())return fail(403,'집 Wi-Fi의 HTTPS 주소에서 화면 연결을 열어 주세요.');
          return reply(200,await companion.home(data,caller));
        }
        return reply(200,await companion.request(data,caller));
      }
      if (path==='/api/calendar'||path==='/api/routines') {
        if(guest)return fail(403,privateAction);
        if(path==='/api/calendar')return reply(200,await calendar.request(data));
        if(!owner&&!['status','pause','remove'].includes(data.op))return fail(403,'PC에서만 시작할 수 있어요.');
        return reply(200,await routines.request(data,owner));
      }
      if (path==='/api/monitor') {
        if(guest){
          if(!['summary','subscribe','unsubscribe'].includes(data.op)||(data.op!=='summary'&&!secure)||!monitor?.home)
            return fail(403,privateAction);
          return reply(200,await monitor.home(data,{secure}));
        }
        if(!owner && data.op==='settings')return fail(403,privateAction);
        const client=owner?'0'.repeat(64):secure?caller:null;
        return reply(200,await monitor.request(data,client));
      }
      if (path==='/api/seat' && ['join','contribute'].includes(data.op)) {
        return reply(200,await getService().studio.discuss(data));
      }
      if (['/api/lab','/api/dev','/api/remote','/api/discuss','/api/apple','/api/reports','/api/database'].includes(path)) {
        if (guest) return fail(403,privateAction);
        if (!owner && ['configure','clear'].includes(data.op)) return fail(403,'연결 설정은 노트북에서만 바꿀 수 있어요.');
        const result=await getService().studio[path.slice(5)](data);
        if (!owner && !paired()) return fail(403,privateAction);
        return reply(200,result);
      }
      if (guest && ['/api/replies','/api/draft','/api/work','/api/organize','/api/storage','/api/agents'].includes(path)) {
        return fail(403, privateAction);
      }
      switch (path) {
        case '/api/mobile-voice':
          if(!owner || data.op!=='setup' || !mobileVoice)return fail(403,'노트북에서만 설정할 수 있어요.');
          return reply(200,await mobileVoice.setup({preferName:true}));
        case '/api/screen-speech': {
          if(!screenSpeech)return reply(200,{ready:false});
          const controller=new AbortController();
          const stop=()=>controller.abort();
          res.once?.('close',stop);
          try{
            const result=await screenSpeech(data,{signal:controller.signal});
            if(controller.signal.aborted)return;
            if(!owner&&(!stillAuthorized()||!await verifyHome(false)))return fail(403,'집 Wi-Fi에 다시 연결해 주세요.');
            // Recognition is separate from the reviewed desktop handoff.
            return reply(200,data.op==='status'?{ready:result.ready===true}:{text:result.text||''});
          }finally{res.off?.('close',stop)}
        }
        case '/api/gemini-review':
          if(!owner||!geminiReview)return fail(403,privateAction);
          return reply(200,await geminiReview(data));
        case '/api/control-check':
          if(!owner||!controlCheck)return fail(403,privateAction);
          if(!['start','status'].includes(data.op))return fail(400,'연결 점검 항목을 확인해 주세요.');
          return reply(200,await controlCheck(data.op));
        case '/api/control-status': {
          const status=await controlStatus();
          return reply(200,{configured:status.configured===true,
            computerUse:['enabled','disabled'].includes(status.computerUse)?status.computerUse:'unknown'});
        }
        case '/api/voice-check':
          if(owner)return reply(200,voiceCheck?.snapshot()??{enabled:false,checks:[]});
          if(!secure||!voiceCheck?.ack(caller,data.id,data.audio))return fail(403,privateAction);
          return reply(200,{ok:true});
        case '/api/state': {
          const state = await getService({guest}).snapshot(owner);
          if (owner) return reply(200,{...state,owner,wifi:wifiStatus()});
          if (!allowed()) return fail(401,'연결이 해제됐어요.');
          const voiceUrl=!secure&&mobileVoice?.url();
          const voiceLink=voiceUrl?{voiceUrl}:{};
          if (!paired()) {
            return reply(200,{owner,auto:true,paired:false,...voiceLink,devices:state.devices,
              codex:false,dot:'',dotUrl:'https://chatgpt.com/dots'});
          }
          return reply(200,{...state,owner,...voiceLink,...(automatic() && {auto:true,paired:true})});
        }
        case '/api/agents':
          return reply(200,await getService().team(data));
        case '/api/vision':
        case '/api/command': {
          if(vision&&(typeof data.frame!=='string'||!data.frame.startsWith('data:image/jpeg;base64,')||data.route!==undefined))
            return fail(400,'카메라에서 한 장을 다시 촬영해 주세요.');
          if (guest && ![undefined,'device','dot','handoff','youtube'].includes(data.route)) return fail(403, privateAction);
          const disconnect=new AbortController();
          const abort=()=>disconnect.abort();
          res.once?.('close',abort);
          const trace=!owner&&(!vision||data.reviewView===true)&&data.voiceDot===true&&voiceCheck?.start(caller,secure);
          const deferTeam=data.teamInbox===true&&(owner||secure)?
            (run,kind)=>teams.defer(caller,run,result=>trace?voiceCheck.finish(trace,result):undefined,kind):undefined;
          let result;
          try{
            const service=getService({guest,caller,secure:owner||secure,authorized:stillAuthorized,signal:disconnect.signal,deferTeam});
            result=vision?await service.see(data):await service.submit(data);
          }
          finally{res.off?.('close',abort)}
          if (guest && result.target === 'codex') return fail(403, privateAction);
          if(trace&&!result.team&&voiceCheck.finish(trace,result))return reply(200,{...result,voiceCheck:trace});
          return reply(200,result);
        }
        case '/api/task-replies':
          if(!guest||!taskReplies)return fail(403,privateAction);
          return reply(200,await teams.guestReplies(data.ids,caller,taskReplies));
        case '/api/draft':
          if (typeof data.text !== 'string' || data.text.length>1400 || !data.text.trim()) return fail(400,'내용을 확인해 주세요.');
          await prepareReplies();
          return reply(200,{text:wrapPrompt(data.text,data.receipt)});
        case '/api/replies': {
          if (!Array.isArray(data.ids) || data.ids.length>40) return fail(400,'답장 번호를 확인해 주세요.');
          const items=await Promise.all(data.ids.map(async id=>[id,await teams.lookup(id,caller,readReply)]));
          return reply(200,teams.collect(data.ids,caller,{replies:Object.fromEntries(items.filter(([,answer])=>answer))}));
        }
        case '/api/organize':
          return reply(200,await getService().organize(data,caller));
        case '/api/work': {
          if (!owner && data.op === 'connect') break;
          const state=await getService().work(data);
          return reply(200,owner||!state.profiles?state:{...state,profiles:[]});
        }
        case '/api/storage':
          if (!owner && data.op === 'settings') break;
          return reply(200,await getService().storage(data,caller));
        case '/api/config':
          if (owner) return reply(200,saveConfig(data));
          break;
        case '/api/wifi':
          if (owner) return reply(200,await openWifi(data));
          break;
        case '/api/revoke':
          if (owner) return reply(200,stopWifi());
          break;
        default: return fail(404,'없는 기능이에요.');
      }
      return fail(403,'이 설정은 PC에서만 바꿀 수 있어요.');
    } catch (error) {
      if (!res.headersSent) fail(400, /^[가-힣]|^(?:PC|Windows|Home Assistant|Shelly|Codex|Dot|Wi-Fi)[ 가-힣]/.test(error.message)
        ? error.message : '요청을 처리하지 못했어요. PC의 연결과 설정을 확인해 주세요.');
    }
  };
}
