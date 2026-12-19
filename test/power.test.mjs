import test from 'node:test';
import assert from 'node:assert/strict';
import {powerGuard} from '../server/power.mjs';

test('a shutdown confirmation is scoped to its requesting client',()=>{
  let now=0;
  const guard=powerGuard(()=>now);
  const request={id:'pc',action:'shutdown',route:'device'};
  const {ticket}=guard(request,'tablet');
  const confirmation={...request,ticket,confirm:true};
  now+=15000;
  assert.throws(()=>guard(confirmation,'phone'));
  assert.throws(()=>guard(confirmation));
  assert.equal(guard(confirmation,'tablet'),null);
  assert.throws(()=>guard(confirmation,'tablet'));
});

test('a replacement confirmation retires its predecessor and expired requests stay closed',()=>{
  let now=0;
  const guard=powerGuard(()=>now);
  const first=guard({});
  const second=guard({});
  now+=15000;
  const confirm=ticket=>guard({route:'device',confirm:true,ticket});
  assert.throws(()=>confirm(first.ticket));
  now+=75000;
  assert.throws(()=>confirm(second.ticket));
});
