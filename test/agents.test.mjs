import test from 'node:test';
import assert from 'node:assert/strict';
import { agents } from '../server/agents.mjs';
import { teamRouter } from '../server/team.mjs';

const uuid = i => '12345678-1234-1234-1234-' + String(i).padStart(12,'0');
const options = { cli:'C:\\Test\\codex.exe', thread:uuid(1), op:'list' };
const stop = { ...options, op:'interrupt', confirm:true, id:uuid(2), turnId:uuid(3) };
const root = { id:options.thread, cwd:'C:\\Test\\Workspace', projectId:'project', status:{type:'active'} };
const child = {
  ...root, id:uuid(2), parentThreadId:root.id, preview:'private text', name:'private title',
  source:{subAgent:{thread_spawn:{agent_path:'/root/check_files',parent_thread_id:root.id}}},
};

// These are in-memory protocol doubles. No Codex process, user command or real
// turn interruption is involved, including the successful interrupt case.
function fixture({ live = true, data = [child], detail = child, turn = uuid(3), archived = [] } = {}) {
  const calls = [];
  const open = async (cli, mode, work) => {
    assert.equal(cli, options.cli);
    if (!live && mode === 'proxy') throw new Error('private error');
    const request = async (method, params) => {
      calls.push({method,params,mode});
      switch (method) {
        case 'thread/read':
          assert.equal(params.includeTurns,false);
          assert.ok([root.id,child.id].includes(params.threadId));
          return {thread:params.threadId === root.id ? root : detail};
        case 'thread/list':
          assert.equal(params.parentThreadId,root.id);
          assert.equal(params.currentAccountOnly,true);
          return {data:params.archived ? archived : data};
        case 'thread/turns/list':
          assert.equal(params.itemsView,'notLoaded');
          assert.equal(params.limit,1);
          return {data:[{id:turn,status:live ? 'inProgress' : 'completed'}]};
        case 'turn/interrupt':
          return {};
        default: throw new Error('Unexpected method ' + method);
      }
    };
    return work(request);
  };
  return { calls, run: input => agents(input,open) };
}

test('only direct children of the configured root in its exact project and workspace are exposed',async () => {
  const { run,calls } = fixture({data:[
    child, root, { ...child, id:uuid(8), projectId:'other' }, { ...child, id:uuid(9), cwd:'C:\\Other' },
    { ...child, id:uuid(4), parentThreadId:uuid(7) },
    { ...child, id:uuid(5), source:{subAgent:{thread_spawn:{parent_thread_id:uuid(6)}}} },
    { ...child, id:uuid(6), source:'vscode' },
  ]});
  const result = await run(options);
  assert.equal(result.live,true);
  assert.deepEqual(result.items,[{id:child.id,name:'check_files',status:'active',turnId:uuid(3),canStop:true}]);
  assert.doesNotMatch(JSON.stringify(result), /private|Workspace|parentThreadId/);
  assert.ok(calls.every(c => c.method !== 'turn/interrupt'));
  assert.ok(calls.filter(c => c.method === 'thread/turns/list').every(c => c.params.threadId === child.id));
});

test('an isolated server can report the last known status, never stop or resume a child',async () => {
  const { run,calls } = fixture({ live:false, data:[], archived:[child] });
  const result = await run(options);
  assert.equal(result.live,false);
  assert.deepEqual(result.items,[{id:child.id,name:'check_files',status:'completed',canStop:false,archived:true}]);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  await assert.rejects(run(stop));
  assert.ok(calls.every(c => !['turn/interrupt','thread/resume'].includes(c.method)));
});

test('expired, changed, unrelated and unconfirmed interrupt requests all fail closed',async () => {
  for (const [input,settings] of [
    [{...stop,confirm:false},{}], [{...stop,id:root.id},{}], [{...stop,id:uuid(8)},{}],
    [{...stop,turnId:'invalid'},{}], [stop,{turn:uuid(7)}], [stop,{detail:{...child,status:{type:'idle'}}}],
    [stop,{detail:{...child,parentThreadId:uuid(4)}}], [stop,{detail:{...child,cwd:'C:\\Other'}}],
  ]) {
    const { run,calls } = fixture(settings);
    await assert.rejects(run(input));
    assert.ok(calls.every(c => c.method !== 'turn/interrupt'));
  }
});

test('a matching live direct child and exact current turn can be interrupted once via a mock',async () => {
  const { run,calls } = fixture();
  const result = await run(stop);
  assert.equal(result.live,true);
  const sent = calls.filter(c => c.method === 'turn/interrupt');
  assert.deepEqual(sent,[{method:'turn/interrupt',mode:'proxy',params:{threadId:child.id,turnId:uuid(3)}}]);
});

test('stored card validation and direct dispatch both reject stale or untrusted data',async()=>{
  let archived=true;
  const sent=[];
  const team=teamRouter({prefs:{thread:root.id},cli:options.cli,
    adapter:async()=>({items:[{id:child.id,archived}]}),
    agentPrefs:{get:()=>({name:'Test',role:'role',draft:'draft',color:'"bad"'})},
    queue:async(...args)=>{sent.push(args);return 'queued'}});
  const job={op:'send',confirm:true,mode:'direct',id:child.id,task:'상태 확인'};
  assert.equal((await team({op:'list'})).items[0].profile,undefined);
  await assert.rejects(team(job));
  archived=false;
  for(const patch of [{mode:['direct']},{id:false},{id:root.id},{id:'bad-id'}])await assert.rejects(team({...job,...patch}));
  assert.equal(sent.length,0);
  await team(job);
  assert.equal(sent[0][1],child.id);
  assert.match(sent[0][2],/Captain Agent/);
});
