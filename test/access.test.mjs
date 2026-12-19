import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccess } from '../server/access.mjs';

const tablet = '192.168.15.7';
const fiveMinutes = 5 * 60_000;
const thirtyDays = 30 * 24 * 60 * 60_000;

function fixture() {
  let time = 1_800_000_000_000;
  let saved = [];
  const clock = () => time;
  const save = value => { saved = structuredClone(value); };
  const restore = () => createAccess({ saved, clock, save });
  return {
    access: restore(), restore, clock,
    advance: ms => { time += ms; },
    saved: () => saved,
  };
}

test('pairing requires a fresh eight-digit string, one successful use within five minutes', () => {
  const { access, clock, advance } = fixture();
  assert.equal(access.pair('', tablet, true), null);
  const { code, deadline } = access.issue();
  assert.match(code, /^\d{8}$/);
  assert.equal(deadline, clock() + fiveMinutes);
  assert.equal(access.pair(Number(code), tablet, true), null);
  advance(fiveMinutes - 1);
  assert.ok(access.pair(code, tablet, true));
  assert.equal(access.pair(code, tablet, true), null);
  const second = access.issue();
  advance(fiveMinutes);
  assert.equal(access.pair(second.code, tablet, true), null);
  assert.equal(access.count(), 1);
});

test('the attempt budget belongs to the pairing code, even when the peer changes', () => {
  const { access } = fixture();
  const { code } = access.issue();
  for (let i = 1; i <= 6; i++) {
    assert.equal(access.pair('invalid', '192.168.15.' + i, true), null);
  }
  assert.equal(access.pair(code, tablet, true), null);
  const fresh = access.issue();
  for (let i = 1; i <= 5; i++) assert.equal(access.pair('invalid', tablet, true), null);
  assert.ok(access.pair(fresh.code, tablet, true));
});

test('paired sessions persist without raw tokens, stay IP-bound and expire at 30 days', () => {
  const { access, restore, saved, advance } = fixture();
  const { code } = access.issue();
  const header = access.pair(code, tablet, true);
  const [cookie, ...attributes] = header.split('; ');
  assert.match(cookie, /^captain-agent=[a-f\d]{64}$/);
  for (const flag of ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure', 'Max-Age=2592000']) {
    assert.ok(attributes.includes(flag), flag);
  }
  assert.equal(saved().length, 1);
  assert.ok(!JSON.stringify(saved()).includes(cookie.slice('captain-agent='.length)));
  const restored = restore();
  assert.equal(restored.verify('other=value; ' + cookie + '; theme=light', tablet), true);
  assert.equal(restored.verify(cookie, '192.168.15.9'), false);
  for (const invalid of [null, '', 'x' + cookie, cookie + 'a', cookie.slice(0, -1)]) {
    assert.equal(restored.verify(invalid, tablet), false);
  }
  advance(thirtyDays - 1);
  assert.equal(restored.verify(cookie, tablet), true);
  advance(1);
  assert.equal(restored.verify(cookie, tablet), false);
  assert.equal(restored.count(), 0);
  assert.equal(restore().count(), 0);
});

test('only the newest 12 sessions survive and revocation invalidates pending codes too', () => {
  const { access, restore, saved } = fixture();
  const cookies = Array.from({ length: 13 }, () =>
    access.pair(access.issue().code, tablet, false).split(';')[0]);
  assert.equal(access.count(), 12);
  assert.equal(restore().verify(cookies[0], tablet), false);
  assert.equal(restore().verify(cookies[1], tablet), true);
  const pending = access.issue();
  access.revoke();
  assert.deepEqual(saved(), []);
  assert.equal(access.pair(pending.code, tablet, false), null);
  assert.equal(access.count(), 0);
  assert.equal(access.verify(cookies.at(-1), tablet), false);
  assert.equal(restore().verify(cookies.at(-1), tablet), false);
});

test('old cookie names keep valid sessions while new secure pairings require HTTPS',()=>{
  const {access,restore,clock,saved}=fixture();
  const cookie=access.pair(access.issue().code,tablet,true).split(';')[0];
  const legacy=cookie.replace('captain-agent=','pang=');
  const {key,end,ip}=saved()[0];
  const migrated=createAccess({saved:[{key,end,ip}],clock});
  assert.equal(migrated.client(legacy,tablet,false),key);
  assert.equal(restore().verify(cookie,tablet,false),false);
  assert.equal(restore().verify(cookie,tablet,true),true);
  const unrecognized=createAccess({saved:[null,{key,ip,end:String(end)}],clock});
  assert.equal(unrecognized.count(),0);
});

test('unsaved pairing does not grant a session or evict a tablet',()=>{
  const access=createAccess({save:()=>{throw new Error('disk full')}});
  assert.throws(()=>access.pair(access.issue().code,tablet,true));
  assert.equal(access.count(),0);
});
