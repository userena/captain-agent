import assert from 'node:assert/strict';
import test from 'node:test';
import { createAvatar } from '../public/avatar.js';

const ko = { lang: 'ko-KR', localService: true };
const remote = { lang: 'ko-KR', localService: false };

function setup(t, voices = [remote, ko]) {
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
  const avatar = createAvatar({ mount, stage, notify: msg => notices.push(msg), onMood: mood => moods.push(mood) });
  return { avatar, mount, stage, canvas, motion, synth, paints, notices, moods, sounds, images };
}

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
