import assert from 'node:assert/strict';
import test from 'node:test';
import { createAvatar } from '../public/avatar.js';
import { usesDotCalls, dotCallIntent, dotWakeIntent } from '../public/voice-controls.js';
import { createReplyInbox } from '../public/speech.js';

const ko = { lang: 'ko-KR', localService: true };
const remote = { lang: 'ko-KR', localService: false };

function setup(t, voices = [remote, ko], voiceChoice, deviceSpeech) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const paints = [], notices = [], moods = [], sounds = [], images = [];
  const ctx = { clearRect() {}, drawImage(img, ...coords) { paints.push(coords); },
    save(){}, restore(){}, translate(){}, scale(){}, beginPath(){}, ellipse(){}, clip(){},
    moveTo(){}, quadraticCurveTo(){}, stroke(){}, fill(){} };
  const canvas = { style: {}, getContext: () => ctx, setAttribute() {} };
  const mount = { clientWidth: 180, clientHeight: 260, replaceChildren(node) { this.firstChild = node; } };
  const stage = { dataset: {} };
  const motion = Object.assign(new EventTarget(), { matches: false });
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => voices, cancel: t.mock.fn(), speak: voice => sounds.push(voice),
  });
  const globals = {
    document: Object.assign(new EventTarget(), { createElement: () => canvas }),
    window: {
      speechSynthesis: synth, matchMedia: () => motion, devicePixelRatio: 2,
      SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    },
    ResizeObserver: class { constructor(callback) { mount.resize = callback; } observe() {} },
    Image: class {
      naturalWidth = 512;
      naturalHeight = 512;
      set src(url) { images.push(url); queueMicrotask(() => this.onload()); }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const avatar = createAvatar({ mount, stage, voiceChoice, deviceSpeech, notify: msg => notices.push(msg), onMood: mood => moods.push(mood) });
  return { avatar, mount, stage, canvas, motion, synth, paints, notices, moods, sounds, images };
}

test('Dot calls keep the iPad output silent even for a saved device voice, warmup or remote read', t => {
  const {avatar,sounds,notices}=setup(t,[ko],()=>ko.voiceURI,false);
  assert.equal(avatar.prepareVoice(),false);
  assert.deepEqual(avatar.voices('ko-KR'),[]);
  let played;
  assert.equal(avatar.speak('테스트',ok=>played=ok),false);
  assert.equal(played,false);
  assert.equal(avatar.speaking,false);
  assert.deepEqual(sounds,[]);
  assert.deepEqual(notices,[]);
});

test('only an isolated spoken PangPang address can trigger a shortcut',()=>{
  for(const text of ['팡팡아',' 팡 팡 아! ','팡팡이야…','팡팡아?'])assert.equal(dotWakeIntent(text),true);
  for(const text of ['','팡팡','캡틴','팡팡아, 서버 확인해 줘','팡팡아 멈춰','팡팡아라고 해','안녕 팡팡아','팡팡아 팡팡아'])
    assert.equal(dotWakeIntent(text),false,text);
});

test('Dot call routing distinguishes desktop iPadOS and regular tasks',()=>{
  assert.equal(usesDotCalls({userAgent:'Mozilla/5.0 (iPad; CPU OS)'}),true);
  assert.equal(usesDotCalls({platform:'MacIntel',maxTouchPoints:5}),true);
  assert.equal(usesDotCalls({platform:'MacIntel',maxTouchPoints:0}),false);
  assert.equal(usesDotCalls({platform:'Win32',maxTouchPoints:10}),false);
  for(const line of ['닷 통화','팡팡이랑 통화해 줘','call Dot'])assert.equal(dotCallIntent(line),true);
  for(const line of ['닷 통화 기록 보여 줘','예약 전화해 줘','call dot tomorrow'])assert.equal(dotCallIntent(line),false);
});

test('only the authenticated Dot URL loads, expressions keep the original portrait in bounds', async t => {
  const { avatar, canvas, paints, mount, images } = setup(t);
  assert.deepEqual(images, []);
  await assert.rejects(avatar.load('https://example.invalid/pet'));
  await assert.rejects(avatar.custom(new Blob(['x'], { type: 'image/svg+xml' })));
  await avatar.load('/api/avatar');
  assert.deepEqual(images, ['/api/avatar']);
  assert.deepEqual([canvas.width, canvas.height], [360, 520]);
  assert.deepEqual(paints[0].slice(0, 4), [0, 0, 512, 512]);
  for (const mood of ['idle', 'listening', 'thinking', 'happy', 'error', 'speaking']) {
    avatar.set(mood);
    for (let i = 0; i < 110; i++) t.mock.timers.tick(100);
  }
  assert.ok(paints.some(p=>p[2]===10));
  for (const [x, y, w, h, dx, dy, dw, dh] of paints) {
    assert.ok(x >= 0 && x + w <= 512 && y >= 0 && y + h <= 512);
    if (w!==512) continue;
    assert.ok(dx >= 0 && dx + dw <= canvas.width && dy >= 0 && dy + dh <= canvas.height);
    assert.ok(Math.abs(w / h - dw / dh) < 1e-10);
  }
  mount.clientWidth = 100;
  mount.resize();
  assert.equal(canvas.width, 200);
});

test('reduced motion stops cycling while preserving mood and idle transitions', async t => {
  const { avatar, motion, stage, paints } = setup(t);
  await avatar.load('/api/avatar');
  motion.matches = true;
  motion.dispatchEvent(new Event('change'));
  for (const mood of ['happy', 'error']) {
    avatar.set(mood);
    const count = paints.length;
    t.mock.timers.tick(2000);
    assert.equal(stage.dataset.mood, mood);
    assert.equal(paints.length, count);
    t.mock.timers.tick(100);
    assert.equal(stage.dataset.mood, 'idle');
  }
});

test('Korean local speech follows the current utterance and ignores stale results', t => {
  const { avatar, sounds, synth, moods, notices } = setup(t);
  avatar.speak('  안녕하세요  ');
  assert.equal(sounds[0].text, '안녕하세요');
  assert.equal(sounds[0].lang, 'ko-KR');
  assert.equal(sounds[0].voice, ko);
  avatar.speak('두 번째');
  assert.equal(synth.cancel.mock.callCount(), 1);
  sounds[0].onend();
  sounds[0].onerror();
  assert.equal(moods.at(-1), 'speaking');
  sounds[1].onstart();
  sounds[1].onend();
  assert.equal(moods.at(-1), 'happy');
  avatar.speak('안녕');
  avatar.stop();
  sounds[2].onend();
  t.mock.timers.tick(20000);
  assert.equal(moods.at(-1), 'idle');
  assert.deepEqual(notices, []);
});

test('waits briefly for the voice list, handles denied playback, never picks a remote service', t => {
  const { avatar, sounds, synth, notices, moods } = setup(t, []);
  avatar.speak('테스트');
  assert.equal(sounds.length, 0);
  synth.getVoices = () => [ko];
  synth.dispatchEvent(new Event('voiceschanged'));
  sounds[0].onerror({ error: 'not-allowed' });
  assert.equal(moods.at(-1), 'happy');
  assert.equal(notices.length, 1);
  synth.getVoices = () => [remote];
  avatar.speak('기기 제어');
  assert.equal(sounds.length, 1);
  assert.equal(notices.length, 2);
  assert.match(notices[1], /한국어/);
});

test('English replies prefer an installed voice and never select a remote voice', t=>{
  const english={lang:'en-US',localService:true};
  const {avatar,sounds}=setup(t,[ko,{...english,localService:false},english]);
  avatar.speak('How can I help?');
  assert.equal(sounds[0].voice,english);
  assert.equal(sounds[0].lang,'en-US');
  avatar.stop();
});

test('the two local pickers keep stable IDs, deduplicate repeated entries and distinguish identical display names',t=>{
  const one={...ko,name:'가람',voiceURI:'ko-one'};
  const two={...ko,name:'가람',voiceURI:'ko-two',lang:'ko_KR'};
  const uk={name:'Robin',voiceURI:'en-uk',lang:'en_GB',localService:true};
  const us={name:'Taylor',voiceURI:'en-us',lang:'en-US',localService:true};
  const prefs={'ko-KR':'ko-two','en-US':'en-uk'};
  const {avatar,sounds,synth}=setup(t,[remote,one,{...one},two,uk,us,{...one,localService:undefined,voiceURI:'unknown'}],lang=>prefs[lang]);
  assert.deepEqual(avatar.voices('ko-KR'),[
    {id:'ko-one',name:'가람',lang:'ko-KR'},{id:'ko-two',name:'가람 (2)',lang:'ko-KR'},
  ]);
  assert.deepEqual(avatar.voices('en-US').map(v=>v.id),['en-us','en-uk']);
  assert.deepEqual(avatar.voices('fr-FR'),[]);
  synth.getVoices=()=>[uk,two,one,us];
  avatar.speak('두 번째 목소리');
  assert.equal(sounds.at(-1).voice,two);
  avatar.speak('Read the next answer');
  assert.equal(sounds.at(-1).voice,uk);
  assert.equal(sounds.at(-1).lang,'en-GB');
  synth.getVoices=()=>[one,{...two,localService:false},us];
  avatar.speak('로컬 음성으로 대체');
  assert.equal(sounds.at(-1).voice,one);
  avatar.speak('Use the remaining installed voice.');
  assert.equal(sounds.at(-1).voice,us);
  avatar.stop();
});

test('partial or missing voice events are retried briefly and never resume a cancelled utterance',t=>{
  const {avatar,sounds,synth,notices}=setup(t,[]);
  const results=[];
  avatar.speak('곧 시작',ok=>results.push(ok));
  synth.getVoices=()=>[remote];
  synth.dispatchEvent(new Event('voiceschanged'));
  t.mock.timers.tick(300);
  assert.equal(sounds.length,0);
  synth.getVoices=()=>[ko];
  t.mock.timers.tick(151);
  assert.equal(sounds.length,1);
  synth.dispatchEvent(new Event('voiceschanged'));
  sounds[0].onend();
  assert.deepEqual(results,[true]);
  synth.getVoices=()=>[];
  avatar.speak('기다리다 취소');
  avatar.stop();
  synth.getVoices=()=>[ko];
  synth.dispatchEvent(new Event('voiceschanged'));
  t.mock.timers.tick(2000);
  assert.equal(sounds.length,1);
  assert.deepEqual(notices,[]);
  synth.getVoices=()=>[];
  avatar.speak('목록 없음',ok=>results.push(ok));
  t.mock.timers.tick(2000);
  assert.deepEqual(results,[true,false]);
  assert.equal(notices.length,1);
});

test('gesture preparation is silent, local, optional and does not alter playback callbacks',t=>{
  const {avatar,sounds,synth,notices}=setup(t,[remote]);
  assert.equal(avatar.prepareVoice(),false);
  assert.equal(sounds.length,0);
  synth.getVoices=()=>[ko];
  assert.equal(avatar.prepareVoice(),true);
  avatar.prepareVoice();
  assert.equal(sounds.length,1);
  assert.equal(sounds[0].voice,ko);
  assert.equal(sounds[0].volume,0);
  assert.equal(sounds[0].text.trim(),'');
  const completed=[];
  avatar.speak('준비 후 첫 응답',ok=>completed.push(ok));
  sounds[0].onerror();
  assert.equal(sounds.length,2);
  assert.equal(sounds[1].text,'준비 후 첫 응답');
  sounds[1].onend();
  avatar.prepareVoice();
  assert.equal(sounds.length,2);
  assert.deepEqual(completed,[true]);
  assert.deepEqual(notices,[]);
});

test('a long team report keeps one voice, waits for every section and finishes once',t=>{
  const {avatar,sounds,notices}=setup(t);
  const done=[];
  const text='3/3 응답\nGemini · '+'가'.repeat(65)+'다.\nAntigravity · '+'나'.repeat(90)+'다.\nCodex · '+'💡'.repeat(180)+' 끝.';
  avatar.speak(text,ok=>done.push(ok));
  assert.equal(sounds.length,1);
  for(let i=0;i<sounds.length;i++){
    assert.ok(i<10);
    assert.ok(avatar.speaking);
    assert.deepEqual(done,[]);
    const part=sounds[i];
    assert.equal(part.voice,ko);
    assert.ok(Array.from(part.text).length<=140&&part.text.isWellFormed());
    part.onstart();part.onend();part.onend();part.onerror();
  }
  assert.ok(sounds.length>2);
  assert.equal(sounds.map(s=>s.text).join('').replace(/\s/g,''),text.replace(/\s/g,''));
  assert.equal(avatar.speaking,false);
  assert.deepEqual(done,[true]);
  assert.deepEqual(notices,[]);
});

test('stopping midway cancels the report while an OS interruption releases the turn',t=>{
  const {avatar,sounds}=setup(t);
  const done=[];
  avatar.speak('긴 답변입니다. '.repeat(60),ok=>done.push(ok));
  sounds[0].onend();
  avatar.stop();
  sounds[1].onend();
  assert.equal(sounds.length,2);
  assert.deepEqual(done,[]);
  avatar.speak('다음 요청',ok=>done.push(ok));
  sounds[2].onerror({error:'interrupted'});
  sounds[2].onend();
  assert.equal(avatar.speaking,false);
  assert.deepEqual(done,[false]);
});

test('incoming Dot replies survive an occupied mic and reload, then play in order once',t=>{
  const {avatar,sounds}=setup(t);
  let history=[{receipt:'second'},{receipt:'first'},{receipt:'missing'}],saved,blocked=true,mode='paired';
  const inbox=createReplyInbox({
    entries:()=>history,save:()=>{saved=JSON.stringify(history)},audience:()=>mode,
    canPlay:()=>!blocked&&!avatar.speaking,
    deliver(entry){
      history=history.filter(e=>e!==entry);
      avatar.speak(entry.reply,ok=>{if(ok)inbox.playNext(true)});
    }
  });
  const pending=[...history,{receipt:'erased'}];
  const replies={first:'첫 답장',second:'다음 답장',erased:'삭제된 요청'};
  inbox.receive(pending,replies);
  assert.equal(inbox.playNext(),false);
  history=JSON.parse(saved);
  assert.equal(history.length,3);
  assert.deepEqual(history.map(h=>h.receipt),[undefined,undefined,'missing']);
  blocked=false;
  mode='guest';
  assert.equal(inbox.playNext(),false);
  mode='paired';
  avatar.speak('팀 보고',()=>inbox.playNext(true));
  assert.equal(inbox.playNext(),false);
  sounds[0].onend();
  assert.equal(sounds.length,2);
  assert.equal(inbox.playNext(),false);
  sounds[1].onend();
  sounds[2].onend();
  inbox.receive(pending,replies);
  assert.equal(inbox.playNext(),false);
  assert.deepEqual(sounds.map(s=>s.text),['팀 보고','첫 답장','다음 답장']);
});

test('absent speech synthesis exposes no choices and never delegates to another service',t=>{
  const {avatar,sounds,notices}=setup(t);
  delete window.speechSynthesis;
  assert.deepEqual(avatar.voices('ko-KR'),[]);
  assert.equal(avatar.prepareVoice(),false);
  const results=[];
  avatar.speak('읽지 못하는 기기',ok=>results.push(ok));
  assert.deepEqual(results,[false]);
  assert.equal(sounds.length,0);
  assert.equal(notices.length,1);
});
