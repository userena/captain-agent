import {drawCaptain} from './captain.js';
// Classic and high definition portraits share a normalized 512-unit face rig.
// Draw expressions temporarily on the canvas. Never write to the source image.
const reactions = {
  idle: {tilt: 2, lift: 3, period: 2150},
  listening: {tilt: -8, lift: 5, period: 830},
  thinking: {tilt: 6, lift: 2, period: 980},
  speaking: {tilt: 3, lift: 4, period: 420},
  happy: {tilt: 10, lift: 6, period: 400},
  error: {tilt: -6, lift: -3, period: 750},
};
const slots = Object.keys(reactions);
// Keep the original single-portrait key for users who already chose a photo.
const slotKey = slot => slot === 'idle' ? 'pet' : 'pet:' + slot;

const gestures = {
  left: [[0,0,0],[-3,-1,-5],[-3.5,-2,-6],[-2,0,-2],[0,0,0]],
  right: [[0,0,0],[3,-1,5],[3.5,-2,6],[2,0,2],[0,0,0]],
  nod: [[0,0,0],[0,3,2],[0,-3,-2],[0,1,1],[0,0,0]],
  wave: [[0,0,0],[-2,-3,-9],[2,-4,10],[-1,-2,-6],[0,0,0]],
  heart: [[0,0,0],[0,-5,4],[0,1,-4],[0,-4,4],[0,0,0]],
  dance: [[0,0,0],[-4,-3,-12],[0,1,1],[4,-3,12],[0,1,-1],[-4,-3,-12],[3,-3,10],[0,0,0]],
  hear: [[0,0,0],[-1,-2,-7],[0,0,-3],[0,0,0]],
};

function expression(ctx, image, mood, elapsed, beat) {
  const ratio=image.naturalWidth/512;
  const blink = elapsed % 3850;
  const closed = (blink > 3500 && blink < 3650) || (mood === 'happy' && elapsed < 800);
  if (closed) {
    // Sample the original plush texture either side of the eye and feather it inward.
    for (const cx of [205,307]) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx,202,33,46,0,0,Math.PI*2);
      ctx.clip();
      for (let x=-34; x<34; x++) {
        ctx.globalAlpha=1;
        ctx.drawImage(image,(cx-43)*ratio,155*ratio,10*ratio,94*ratio,cx+x,155,1.2,94);
        ctx.globalAlpha=(x+34)/68;
        ctx.drawImage(image,(cx+32)*ratio,155*ratio,10*ratio,94*ratio,cx+x,155,1.2,94);
      }
      ctx.restore();
      ctx.strokeStyle='#2d2029';
      ctx.lineWidth=10;
      ctx.lineCap='round';
      ctx.beginPath();
      ctx.moveTo(cx-19,205);
      ctx.quadraticCurveTo(cx,mood==='happy'?178:219,cx+19,205);
      ctx.stroke();
    }
  }
  if(!closed&&mood==='listening'){
    for(const cx of [205,307]){
      ctx.fillStyle='rgba(255,247,255,.72)';
      ctx.beginPath();ctx.ellipse(cx-8,186,5.8,7.1,-.25,0,Math.PI*2);ctx.fill();
      ctx.fillStyle='rgba(255,233,251,.38)';
      ctx.beginPath();ctx.ellipse(cx+5,195,2.3,2.8,0,0,Math.PI*2);ctx.fill();
    }
  }
  if(mood==='happy'){
    ctx.strokeStyle='#441627';ctx.lineWidth=5;ctx.lineCap='round';ctx.beginPath();
    ctx.moveTo(237,254);ctx.quadraticCurveTo(256,274,275,254);ctx.stroke();
  }
  if (mood==='speaking') {
    const open=4+15*Math.abs(Math.sin(elapsed/95)*Math.cos(elapsed/297))+5*beat;
    ctx.fillStyle='#4a1c31';
    ctx.beginPath();
    ctx.ellipse(256,268,22-open*.27,open,0,0,Math.PI*2);
    ctx.fill();
    ctx.fillStyle='#ff88aa';
    ctx.beginPath();
    ctx.ellipse(256,268+open*.55,10,open*.32,0,0,Math.PI*2);
    ctx.fill();
  }
}

// Only the selected image bytes are stored, in this browser's own origin.
function portraitStore(operation, slot, blob) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pangpang-avatar', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('portraits');
    open.onerror = open.onblocked = () => reject(new Error('이 기기에서 사진을 저장할 수 없어요.'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('portraits', operation === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('portraits');
        if (operation === 'get') {
          const requests = slots.map(name => [name, store.get(slotKey(name))]);
          tx.oncomplete = () => resolve(requests.map(([name, request]) => [name, request.result]));
        } else {
          if (operation === 'put') store.put(blob, slotKey(slot));
          else store.delete(slotKey(slot));
          tx.oncomplete = () => resolve();
        }
        tx.onabort = () => reject(tx.error);
      } catch (err) {
        reject(err);
      } finally {
        db.close();
      }
    };
  });
}

function imageFrom(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.alt = '';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 열 수 없어요. 다른 파일을 골라 주세요.'));
    img.src = src;
  });
}

async function portrait(blob) {
  if (!(blob instanceof Blob) || !/^image\/(png|gif|webp|jpeg)$/.test(blob.type)) {
    throw new Error('PNG, GIF, WebP, JPEG 사진을 선택해 주세요.');
  }
  const src = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('사진을 읽을 수 없어요.'));
    reader.readAsDataURL(blob);
  });
  return imageFrom(src);
}

// Keep the browser's actual voice object private. Identifiers are scoped to
// the language picker and remain stable when the OS reorders its voice list.
function installed(list,locale) {
  if (!['ko-KR','en-US'].includes(locale)) return [];
  const family=locale.slice(0,2);
  const unique=new Map();
  for (const voice of list) {
    if (voice?.localService!==true || typeof voice.lang!=='string') continue;
    let lang;
    try { [lang]=Intl.getCanonicalLocales(voice.lang.trim().replaceAll('_','-')); }
    catch { continue; }
    if (lang?.split('-')[0]!==family) continue;
    const name=voice.name?.trim() || (family==='ko'?'한국어 기본 음성':'English voice');
    const id=voice.voiceURI?.trim() || lang+'/'+name;
    const quality=/premium|프리미엄/i.test(name+' '+id)?0:/enhanced|고품질|향상된/i.test(name+' '+id)?1:2;
    const rank=(lang===locale?0:10)+(family==='ko'?quality*2:0)+(voice.default?0:1);
    if (!unique.has(id)||rank<unique.get(id).rank) unique.set(id,{id,name,lang,voice,rank});
  }
  const choices=[...unique.values()].sort((a,b)=>a.rank-b.rank);
  const counts=new Map();
  for (const item of choices) {
    const key=item.lang+'/'+item.name;
    const number=(counts.get(key)||0)+1;
    counts.set(key,number);
    if(number>1)item.name+=' ('+number+')';
  }
  return choices;
}

// Keep long reports in short utterances with a single local voice. Prefer
// sentence or word boundaries and never cut through a surrogate pair.
function speechChunks(text) {
  const chars=Array.from(text.trim());
  const chunks=[];
  for(let start=0; start<chars.length;){
    let end=Math.min(start+140,chars.length);
    if(end<chars.length){
      let space=0;
      for(let i=end-1;i>=start+60;i--){
        if(/[.!?。！？\n]/.test(chars[i])){end=i+1;space=0;break}
        if(!space&&/\s/.test(chars[i]))space=i+1;
      }
      if(space)end=space;
    }
    const chunk=chars.slice(start,end).join('').trim();
    if(chunk)chunks.push(chunk);
    start=end;
  }
  return chunks;
}

export function createAvatar({ mount, stage, notify, onMood, deviceSpeech = true, voiceChoice = () => '', voiceRate = () => .96 }) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  canvas.setAttribute('aria-hidden', 'true');
  // A few browsers enumerate voices asynchronously on the first request.
  try { if(deviceSpeech)window.speechSynthesis?.getVoices(); } catch { /* Check again on playback. */ }
  function voices(locale) {
    if(!deviceSpeech)return [];
    try {
      return installed(window.speechSynthesis.getVoices(),locale).map(({id,name,lang})=>({id,name,lang}));
    } catch { return []; }
  }
  function choose(list,locale) {
    const choices=installed(list,locale);
    let id;
    try { id=voiceChoice(locale); } catch { /* Local preferences may be unavailable. */ }
    return choices.find(item=>item.id===id) || choices[0];
  }
  const portraits = new Map();
  const pilot = {naturalWidth:512,naturalHeight:512};
  const builtin = url => imageFrom(url).catch(() => pilot);
  let image, isDot, assetURL, original;
  let mood = 'idle', started = 0, nextFrame, revert, bob, voice;

  let gesture, gestureTimer, lastWord=0;
  function react(kind='nod'){
    if(motion.matches||document.hidden||!Object.hasOwn(gestures,kind))return;
    gesture?.cancel();
    clearTimeout(gestureTimer);
    const duration=kind==='dance'?2250:kind==='heart'?1250:kind==='hear'?780:900;
    stage.dataset.gesture=kind;
    gesture=mount.animate?.(gestures[kind].map(([x,y,r])=>({
      transform:'translate('+x+'%,'+y+'%) rotate('+r+'deg)',easing:'ease-in-out',
    })),{duration});
    gestureTimer=setTimeout(()=>delete stage.dataset.gesture,duration);
  }
  function draw() {
    if (!image || !mount.clientWidth || !mount.clientHeight) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.round(mount.clientWidth * dpr);
    const h = Math.round(mount.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const sw = image.naturalWidth, sh = image.naturalHeight;
    const scale = Math.min(w / sw, h / sh) * (isDot ? 0.84 : 0.96);
    const dw = sw * scale, dh = sh * scale;
    ctx.clearRect(0, 0, w, h);
    if(image===pilot){
      ctx.save();
      ctx.translate((w-dw)/2,(h-dh)/2);
      ctx.scale(dw/512,dh/512);
      drawCaptain(ctx,mood,motion.matches?0:Date.now()-started,
        motion.matches?0:Math.max(0,1-(Date.now()-lastWord)/180));
      ctx.restore();
      return;
    }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, sw, sh, (w - dw) / 2, (h - dh) / 2, dw, dh);
    if (isDot && !motion.matches) {
      ctx.save();
      ctx.translate((w-dw)/2,(h-dh)/2);
      ctx.scale(dw/512,dh/512);
      expression(ctx, image, mood, Date.now()-started, Math.max(0,1-(Date.now()-lastWord)/180));
      ctx.restore();
    }
  }

  function playFrame() {
    draw();
    if (!isDot || motion.matches || document.hidden) return;
    const elapsed=Date.now()-started;
    const blink=elapsed%3850;
    const nextBlink=blink<3500?3501-blink:blink<3650?3651-blink:7351-blink;
    const delay=mood==='speaking'?50:mood==='happy'&&elapsed<800?801-elapsed:nextBlink;
    nextFrame=setTimeout(playFrame,delay);
  }

  function play() {
    clearTimeout(nextFrame);
    bob?.cancel();
    started = Date.now();
    image = portraits.get(mood) ?? portraits.get('idle') ?? original;
    if (!image) return;
    isDot = image===original&&image.naturalWidth===image.naturalHeight;
    if(document.hidden||motion.matches){gesture?.cancel();clearTimeout(gestureTimer);delete stage.dataset.gesture}
    // An <img> preserves animated GIF/WebP playback. Canvas freezes the first
    // frame for people who prefer less motion.
    const node = isDot || motion.matches ? canvas : image;
    Object.assign(node.style, {
      display: 'block', minWidth: '0', minHeight: '0', width: '100%', height: '100%', objectFit: 'contain',
    });
    if (mount.firstChild !== node) mount.replaceChildren(node);
    if (node === canvas) playFrame();
    if (!motion.matches && !document.hidden) {
      const {tilt,lift,period}=reactions[mood];
      const start=mood==='idle'?0:-tilt*.6;
      bob = node.animate?.([
        {transform:'rotate('+start+'deg)'},
        {transform:'translateY(-'+Math.abs(lift)+'%) rotate('+tilt+'deg)'}
      ], { duration: period, iterations: Infinity, direction:'alternate', easing:'ease-in-out' });
    }
  }

  motion.addEventListener('change', play);
  document.addEventListener('visibilitychange', play);
  new ResizeObserver(() => { if (mount.firstChild === canvas) draw(); }).observe(mount);

  function cancelVoice() {
    const current = voice;
    if (!current) return;
    voice = null;
    clearTimeout(current.timer);
    current.detach?.();
    if (current.utterance) {
      try { current.synth.cancel(); } catch { /* Speech services can become unavailable. */ }
    }
  }

  function set(next) {
    if (!Object.hasOwn(reactions, next)) return;
    if (next !== 'speaking') cancelVoice();
    clearTimeout(revert);
    stage.dataset.mood = mood = next;
    onMood(next);
    play();
    if (next === 'happy' || next === 'error') revert = setTimeout(() => set('idle'), 2100);
  }

  let priming,prepared=false;
  function endPreparation(cancel=false) {
    if(!priming)return;
    const {timer,synth}=priming;
    priming=null;
    clearTimeout(timer);
    if(cancel)try{synth.cancel()}catch{/* Playback is optional. */}
  }
  // Called only from a user gesture enabling speech. Do not queue any text
  // until there is an explicit local voice, including for this silent request.
  function prepareVoice(locale='ko-KR') {
    if(!deviceSpeech)return false;
    if(prepared||priming||voice)return true;
    try {
      const synth=window.speechSynthesis;
      if(!synth||synth.speaking||synth.pending||synth.paused)return false;
      const choice=choose(synth.getVoices(),locale);
      if(!choice)return false;
      const utterance=new window.SpeechSynthesisUtterance(' ');
      utterance.voice=choice.voice;
      utterance.lang=choice.lang;
      utterance.volume=0;
      utterance.onend=()=>{
        if(priming?.utterance!==utterance)return;
        prepared=true;
        endPreparation();
      };
      utterance.onerror=()=>{if(priming?.utterance===utterance)endPreparation()};
      priming={synth,utterance,timer:setTimeout(()=>endPreparation(true),750)};
      synth.speak(utterance);
      return true;
    } catch { endPreparation(); return false; }
  }
  function speak(text, done) {
    if(!deviceSpeech){done?.(false);return false;}
    endPreparation(true);
    cancelVoice();
    if (!text?.trim()) {
      set('idle');
      done?.(false);
      return;
    }
    const english=!/[가-힣]/.test(text)&&/[a-z]/i.test(text);
    const locale=english?'en-US':'ko-KR';
    const chunks = speechChunks(text);
    let index = 0;
    const current = {};
    voice = current;
    const fail = () => {
      if (voice !== current) return;
      set('happy');
      notify(english?'English voice playback is unavailable. Read the reply on screen.':'기기에 한국어 음성이 없거나 재생할 수 없어요. 화면에서 답변을 확인해 주세요.');
      done?.(false);
    };
    function start() {
      if (voice !== current || current.utterance) return;
      try {
        const synth = window.speechSynthesis;
        const list = synth.getVoices();
        const selected = choose(list,locale);
        if (!selected && (!list.length || current.detach)) {
          if (!current.detach) {
            synth.addEventListener?.('voiceschanged', start);
            current.detach = () => {
              synth.removeEventListener?.('voiceschanged', start);
              clearTimeout(current.retry);
            };
            current.timer = setTimeout(fail, 1800);
          }
          // Some browsers emit multiple partial lists or omit voiceschanged.
          clearTimeout(current.retry);
          current.retry=setTimeout(start,150);
          return;
        }
        if (!selected) return fail();
        current.detach?.();
        clearTimeout(current.timer);
        current.synth = synth;
        function speakChunk() {
          if (voice !== current) return;
          const chunk = chunks[index++];
          const utterance = new window.SpeechSynthesisUtterance(chunk);
          const active = () => voice === current && current.utterance === utterance;
          utterance.voice = selected.voice;
          utterance.lang = selected.lang;
          utterance.pitch = 1;
          const rate=voiceRate();
          utterance.rate = !english&&[.84,.96,1.08].includes(rate)?rate:1;
          utterance.onboundary=()=>{if(active())lastWord=Date.now()};
          utterance.onend = () => {
            if (!active()) return;
            clearTimeout(current.timer);
            current.utterance = null;
            if (index < chunks.length) {
              try { speakChunk(); } catch { fail(); }
              return;
            }
            voice = null;
            prepared=true;
            set('happy');
            done?.(true);
          };
          // Explicit stops already clear 'voice'. A cancellation from the OS
          // still needs to finish this turn and release the microphone.
          utterance.onerror = () => { if (active()) fail(); };
          current.utterance = utterance;
          current.timer = setTimeout(fail, 9000);
          utterance.onstart = () => {
            if (!active()) return;
            clearTimeout(current.timer);
            current.timer = setTimeout(fail, 9000 + 500 * chunk.length);
          };
          synth.speak(utterance);
        }
        set('speaking');
        speakChunk();
      } catch { fail(); }
    }
    start();
  }

  async function load(url) {
    if (!['/api/avatar','/api/avatar-classic'].includes(url)) throw new Error('등록된 캐릭터 주소를 확인해 주세요.');
    assetURL = url;
    const saved = await portraitStore('get').catch(() => null);
    if (saved) {
      const restored = await Promise.all(saved.map(async ([slot, blob]) =>
        [slot, blob && await portrait(blob).catch(() => null)]));
      portraits.clear();
      for (const [slot, img] of restored) if (img) portraits.set(slot, img);
    }
    if (!portraits.has('idle')) original = await builtin(url);
    play();
  }

  async function custom(file, slot) {
    if (!slots.includes(slot)) throw new Error('캐릭터를 표시할 상황을 선택해 주세요.');
    const img = await portrait(file);
    try {
      await portraitStore('put', slot, file.slice(0, file.size, file.type));
    } catch {
      notify('사진을 저장할 수 없어 이번에만 표시해요.');
    }
    portraits.set(slot, img);
    play();
  }

  async function reset(slot) {
    if (!slots.includes(slot)) throw new Error('초기화할 상황을 선택해 주세요.');
    if (!assetURL) throw new Error('먼저 PC에 연결해 주세요.');
    if (slot === 'idle') original = await builtin(assetURL);
    await portraitStore('delete', slot).catch(() => notify('이 기기에서 저장한 사진을 지우지 못했어요.'));
    portraits.delete(slot);
    play();
  }

  // Preserve the order of quick successive choices, including changes made
  // while saved portraits are still loading from IndexedDB.
  let pending = Promise.resolve();
  function enqueue(work) {
    const task = pending.then(work);
    pending = task.catch(() => {});
    return task;
  }

  return {
    get speaking() { return !!voice; },
    set, speak, voices, prepareVoice, react, stop: () => { endPreparation(true); set('idle'); },
    load: url => enqueue(() => load(url)),
    custom: (file, slot = 'idle') => enqueue(() => custom(file, slot)),
    reset: (slot = 'idle') => enqueue(() => reset(slot)),
    status: () => slots.filter(slot => portraits.has(slot)),
  };
}
