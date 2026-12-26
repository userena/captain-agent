import test from 'node:test';
import assert from 'node:assert/strict';
import {linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {createIncidents} from '../server/agent-incidents.mjs';

function fixture(t) {
  const temp = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(temp, 'captain-incidents-'));
  t.after(() => {
    assert.equal(dirname(realpathSync.native(root)), temp);
    assert.ok(basename(root).startsWith('captain-incidents-'));
    rmSync(root, {recursive:true});
  });
  const directory = join(root, 'state');
  mkdirSync(directory);
  const file = join(directory, 'agent-incidents.json');
  let at = 0;
  const make = () => createIncidents({directory, now:() => at += 86400000});
  return {directory, root, file, make};
}

test('only ready clears initialization failures across days, restarts and history rollover', t => {
  const {make, file} = fixture(t);
  const first = make();
  assert.deepEqual(first.snapshot(), {blocked:false, streak:0, events:[], persisted:true});
  assert.equal(first.record('init').blocked, false);
  for (const code of ['queue','target','timeout','uncertain']) first.record(code);
  const second = make();
  assert.equal(second.snapshot().streak, 1);
  assert.equal(second.record('init').blocked, true);
  for (let i = 0; i < 51; i++) second.record('timeout');
  const third = make();
  const saved = third.snapshot();
  assert.equal(saved.streak, 2);
  assert.equal(saved.blocked, true);
  assert.equal(saved.events.length, 50);
  assert.ok(saved.events[0].at > saved.events.at(-1).at);
  assert.ok(readFileSync(file).length < 4096);
  assert.equal(third.record('ready').blocked, false);
  assert.equal(make().snapshot().streak, 0);
  assert.equal(third.record('init').blocked, false);
});

test('events are isolated and reject raw messages or unexpected codes', t => {
  const {file, make} = fixture(t);
  const incidents = make();
  for (const code of [null, 'raw message', '__proto__', {code:'init'}, '../ready']) {
    assert.throws(() => incidents.record(code), TypeError);
  }
  const copy = incidents.record('queue');
  copy.events[0].code = 'init';
  copy.events.push({code:'ready', at:0});
  const data = {streak:0, events:[{code:'queue', at:86400000}]};
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')), data);
  assert.deepEqual(incidents.snapshot(), {...data, blocked:false, persisted:true});
});

test('invalid, inconsistent and oversized storage never permits an automatic retry', t => {
  const {file, make} = fixture(t);
  for (const text of ['{', 'x'.repeat(4097), '{"streak":-1,"events":[]}',
    '{"streak":0,"events":[{"code":"init","at":1}]}',
    '{"streak":0,"events":[{"code":"text","at":0}]}']) {
    writeFileSync(file, text);
    const incidents = make();
    assert.deepEqual(incidents.snapshot(), {blocked:true, streak:2, events:[], persisted:false});
    assert.equal(incidents.record('ready').blocked, false);
    assert.equal(readFileSync(file,'utf8'), text);
  }
});

test('directory replacement keeps new events in memory and leaves the new location untouched', t => {
  const {directory, root, make} = fixture(t);
  const incidents = make();
  incidents.record('init');
  const outside = join(root, 'other');
  mkdirSync(outside);
  renameSync(directory, join(root,'original'));
  let linked = true;
  try { symlinkSync(outside, directory, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (!['EPERM','EACCES'].includes(error.code)) throw error;
    t.diagnostic('Junction unavailable. Checking replacement with a new directory.');
    linked = false;
    mkdirSync(directory);
  }
  const state = incidents.record('init');
  assert.ok(state.blocked && !state.persisted);
  assert.equal(state.events.length, 2);
  if (linked) assert.equal(make().record('queue').persisted, false);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(readdirSync(outside), []);
});

test('hard links, path traversal and unexpected target replacement do not overwrite files', t => {
  const {root, directory, file, make} = fixture(t);
  const existing = join(root,'existing');
  writeFileSync(existing, 'keep');
  const incidents = make();
  linkSync(existing, file);
  assert.equal(incidents.record('init').persisted, false);
  assert.equal(make().snapshot().persisted, false);
  assert.equal(readFileSync(existing, 'utf8'), 'keep');
  assert.equal(readFileSync(file, 'utf8'), 'keep');
  const moved = createIncidents({directory:directory + '/../'});
  assert.equal(moved.record('target').persisted, false);
  assert.deepEqual(readdirSync(root).sort(), ['existing','state']);
});
