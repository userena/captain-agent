import {randomUUID} from 'node:crypto';
import {closeSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync,
  renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, resolve} from 'node:path';

const allowed = new Set(['init', 'queue', 'target', 'timeout', 'uncertain', 'ready']);
const limit = 50;
const validNumber = value => Number.isSafeInteger(value) && value >= 0;
const same = (a,b) => a.dev === b.dev && a.ino === b.ino;

function checkDirectory(directory) {
  if (!isAbsolute(directory) || directory.split(/[\\/]/).includes('..') ||
      relative(resolve(directory), realpathSync.native(directory))) throw new Error();
  const dir = lstatSync(directory, {bigint:true});
  if (!dir.isDirectory()) throw new Error();
  return dir;
}

function checkFile(path) {
  const file = lstatSync(path, {bigint:true, throwIfNoEntry:false});
  if (file && (!file.isFile() || file.nlink !== 1n || file.size > 4096n)) throw new Error();
  return file;
}

function load(path, file) {
  const fd = openSync(path, 'r');
  try {
    if (!same(file, fstatSync(fd, {bigint:true}))) throw new Error();
    const {streak, events} = JSON.parse(readFileSync(fd, 'utf8'));
    if (!validNumber(streak) || !Array.isArray(events) || events.length > limit ||
        !events.every(e => allowed.has(e?.code) && validNumber(e.at))) throw new Error();
    // Failures can outlive the window. A visible ready event fixes the exact count.
    const reset = events.findIndex(e => e.code === 'ready');
    const count = events.slice(0, reset < 0 ? limit : reset).filter(e => e.code === 'init').length;
    if (streak < count || ((reset >= 0 || events.length < limit) && streak !== count)) throw new Error();
    return {streak, events:events.map(({code, at}) => ({code, at}))};
  } finally { closeSync(fd); }
}

function save(path, state, guard) {
  const temp = path + '.' + randomUUID() + '.tmp';
  guard();
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    guard();
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* Best effort after a failed write. */ }
    throw error;
  }
}

export function createIncidents({directory, now = Date.now}) {
  let state = {streak:0, events:[]};
  let persisted = true, root, path, current;
  try {
    root = checkDirectory(directory);
    path = join(directory, 'agent-incidents.json');
    current = checkFile(path);
    if (current) state = load(path, current);
  } catch {
    // An unreadable state must never quietly clear an earlier block.
    persisted = false;
    state.streak = 2;
    root = undefined;
  }
  function guard() {
    if (!root || !same(root, checkDirectory(directory))) throw new Error();
    const file = checkFile(path);
    if (file ? !current || !same(file, current) : current) throw new Error();
  }
  function snapshot() {
    const {streak, events} = state;
    return {blocked:streak >= 2, streak, events:events.map(e => ({...e})), persisted};
  }
  function record(code) {
    if (!allowed.has(code)) throw new TypeError('Invalid incident code');
    const at = now();
    if (!validNumber(at)) throw new TypeError('Invalid incident time');
    if (code === 'init') state.streak = Math.min(Number.MAX_SAFE_INTEGER, state.streak + 1);
    if (code === 'ready') state.streak = 0;
    state.events.unshift({code, at});
    state.events.length = Math.min(limit, state.events.length);
    try {
      save(path, state, guard);
      current = checkFile(path);
      persisted = !!current;
    } catch { persisted = false; }
    return snapshot();
  }
  return {record, snapshot};
}
