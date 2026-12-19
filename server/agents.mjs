import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { win32 } from 'node:path';

const validId = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const sourceKinds = ['subAgentThreadSpawn','subAgent','subAgentOther','vscode','appServer','unknown'];

// Only the proxy can observe or interrupt turns on the already-running server.
// A new stdio server is used solely to read persisted metadata.
async function withServer(cli, mode, work) {
  const child = spawn(cli,['app-server',mode],{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  const pending = new Map();
  let next = 0, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const task of pending.values()) task.reject(new Error('Codex 연결이 종료됐어요.'));
    pending.clear();
    lines.close();
    child.stdin.end();
    if (child.pid && child.exitCode === null) child.kill();
  }
  child.once('error',close);
  child.once('close',close);
  child.stdin.on('error',close);
  lines.on('error',close);
  lines.on('line',line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const task = pending.get(msg?.id);
    if (!task || msg.method) return; // Ignore notifications, never accept approvals.
    pending.delete(msg.id);
    if (msg.error) task.reject(new Error('Codex에서 요청을 처리하지 못했어요.'));
    else task.resolve(msg.result);
  });
  const send = payload => child.stdin.write(JSON.stringify(payload) + '\n');
  const request = (method,params) => new Promise((resolve,reject) => {
    if (closed) return reject(new Error('Codex 연결이 종료됐어요.'));
    const id = ++next;
    pending.set(id,{resolve,reject});
    send({id,method,params});
  });
  const timer = setTimeout(close,mode === 'proxy' ? 6000 : 12000);
  try {
    await request('initialize',{
      clientInfo:{name:'captain-agent',title:'Captain Agent',version:'1.0.0'},
      capabilities:{experimentalApi:true},
    });
    send({method:'initialized'});
    return await work(request);
  } finally {
    clearTimeout(timer);
    close();
  }
}

const metadata = async (rpc,threadId) => (await rpc('thread/read',{threadId,includeTurns:false})).thread;
const spawnInfo = row => row?.source?.subAgent?.thread_spawn;
function directChild(row,root) {
  return validId(row?.id) && row.id !== root.id && row.cwd === root.cwd && row.projectId === root.projectId &&
    row.parentThreadId === root.id && spawnInfo(row)?.parent_thread_id === root.id;
}

async function children(rpc,root,history) {
  const matches = new Map();
  for (const archived of history ? [false,true] : [false]) {
    const result = await rpc('thread/list',{
      parentThreadId:root.id, currentAccountOnly:true, useStateDbOnly:true, sourceKinds,
      archived, limit:50, sortKey:'updated_at',
    });
    for (const row of result.data) {
      if (directChild(row,root) && !matches.has(row.id)) matches.set(row.id,{row,archived});
    }
  }
  return [...matches.values()];
}

async function latest(rpc,threadId) {
  const {data} = await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
  return data[0];
}

function agentName(row,index) {
  const info = spawnInfo(row);
  const name = typeof info.agent_path === 'string' ? info.agent_path.split('/').at(-1) : row.agentNickname;
  return typeof name === 'string' && /^[\p{L}\p{N}_-]{1,48}$/u.test(name) ? name : '하위 에이전트 ' + (index+1);
}

async function list(rpc,thread,proxy) {
  const root = await metadata(rpc,thread);
  if (root?.id !== thread || !root.cwd) throw new Error();
  const rows = await children(rpc,root,true);
  const loaded = row => ['active','idle'].includes(row?.status?.type);
  const live = proxy && (loaded(root) || rows.some(({row}) => loaded(row)));
  const items = await Promise.all(rows.map(async ({row,archived},index) => {
    const last = await latest(rpc,row.id).catch(() => null);
    const active = live && !archived && row.status?.type === 'active';
    const canStop = active && last?.status === 'inProgress' && validId(last.id);
    const status = active ? 'active' :
      ['completed','interrupted','failed'].includes(last?.status) ? last.status :
      live && row.status?.type === 'idle' ? 'idle' : 'unknown';
    return {id:row.id,name:agentName(row,index),status,canStop,...(archived && {archived:true}),...(canStop && {turnId:last.id})};
  }));
  const reply = (items.length ? '카드를 누르면 이름과 역할을 바꿀 수 있어요.' : '아직 하위 에이전트가 없어요. 나눠서 진행을 선택하고 연결된 Codex 대화에 첫 업무를 보내세요.') +
    (live ? '' : ' 저장된 기록이라 현재 실행 상태와 다를 수 있어요. 중단은 PC에서 할 수 있어요.');
  return {items,reply,live};
}

async function interrupt(rpc,{thread,id,turnId}) {
  const root = await metadata(rpc,thread);
  if (root?.id !== thread || !root.cwd) throw new Error();
  const rows = await children(rpc,root,false);
  if (!rows.some(({row}) => row.id === id && row.status?.type === 'active')) throw new Error();
  const row = await metadata(rpc,id);
  if (row?.id !== id || !directChild(row,root) || row.status?.type !== 'active') throw new Error();
  const last = await latest(rpc,id);
  if (last?.id !== turnId || last.status !== 'inProgress') throw new Error();
  await rpc('turn/interrupt',{threadId:id,turnId});
  return {items:[],live:true,reply:'해당 작업의 중단을 요청했어요. 목록을 새로고침해 결과를 확인하세요.'};
}

export async function agents(input, open = withServer) {
  const {cli,thread,op,id,turnId,confirm} = input;
  if (typeof cli !== 'string' || !win32.isAbsolute(cli) || !validId(thread)) {
    throw new Error('PC에서 Codex와 대화 ID를 먼저 연결해 주세요.');
  }
  if (op === 'interrupt') {
    if (confirm !== true || !validId(id) || !validId(turnId) || id === thread) {
      throw new Error('중단할 하위 에이전트와 작업을 확인해 주세요.');
    }
    try { return await open(cli,'proxy',rpc => interrupt(rpc,input)); }
    catch { throw new Error('실행 중인 하위 작업과 연결을 확인할 수 없어요. PC에서 상태를 다시 확인하세요.'); }
  }
  if (op !== 'list') throw new Error('지원하지 않는 에이전트 요청이에요.');
  try { return await open(cli,'proxy',rpc => list(rpc,thread,true)); }
  catch {
    try { return await open(cli,'--stdio',rpc => list(rpc,thread,false)); }
    catch { throw new Error('Codex에서 하위 에이전트 목록을 읽지 못했어요. PC에서 연결한 대화를 확인하세요.'); }
  }
}
