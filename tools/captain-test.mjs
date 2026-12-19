import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://127.0.0.1:4377';
const providers = ['pang','codex','gemini','claude'];
const suites = ['smoke','node','npm','pytest','unittest','go','cargo'];
const displayName = name => name === 'pang' ? 'captain' : name;
const help = `node tools/captain-test.mjs list
node tools/captain-test.mjs status [--id UUID [--logs]]
node tools/captain-test.mjs start --provider captain --distro Ubuntu --suite smoke --confirm
node tools/captain-test.mjs wait --id UUID [--logs]
node tools/captain-test.mjs cancel --id UUID --confirm
node tools/captain-test.mjs retry --id UUID --confirm

담당  ${providers.map(displayName).join(' / ')}
종류  ${suites.join(' / ')}
배포판 이름과 작업 ID는 list로 확인하세요. 실행, 재실행, 취소는 사용자 승인 후에만 요청하세요.`;

function parse([op, ...args]) {
  const allowed = {
    list:[], status:['id','logs'], wait:['id','logs'], start:['provider','distro','suite','confirm'],
    cancel:['id','confirm'], retry:['id','confirm'],
  };
  if (!Object.hasOwn(allowed, op)) throw new Error(help);
  let result;
  try {
    result = parseArgs({ args, tokens:true, options:Object.fromEntries(allowed[op].map(name =>
      [name, {type:['logs','confirm'].includes(name) ? 'boolean' : 'string'}])) });
  } catch { throw new Error(help); }
  const flags = result.values;
  if (flags.provider === 'captain') flags.provider = 'pang';
  if (result.tokens.length !== Object.keys(flags).length) throw new Error(help);
  if (allowed[op].includes('confirm') && !flags.confirm) throw new Error('사용자 확인 후 --confirm을 지정하세요.');
  if ((['wait','retry','cancel'].includes(op) || flags.logs || flags.id !== undefined) &&
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(flags.id || ''))
    throw new Error('list에서 확인한 작업 ID를 --id로 지정하세요.');
  if (op === 'start' && (!providers.includes(flags.provider) || !suites.includes(flags.suite) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,99}$/u.test(flags.distro || '') || /^docker-desktop(?:-|$)/i.test(flags.distro)))
    throw new Error('담당, 등록된 배포판 이름, 테스트 종류를 모두 지정하세요.\n'+help);
  return {op,...flags};
}

function summary(job, logs) {
  if (!job) throw new Error('작업을 찾지 못했어요. 서버가 다시 시작됐거나 기록이 만료됐을 수 있어요.');
  const { id, provider, distro, suite, state, reply, started, ended } = job;
  return { id, provider, distro, suite, state, reply, started, ended, ...(logs ? {logs:job.logs} : {}) };
}

// Only these structured requests can reach the Windows owner's loopback API.
// No shell, executable path, URL, project path or free-form task is accepted.
export async function runLabCli(args, fetchImpl = fetch, legacy = false) {
  const {op, id, logs, ...options} = parse(args);
  async function call(data) {
    let response, body;
    try {
      response = await fetchImpl(origin + '/api/lab', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
        headers:{'Content-Type':'application/json', 'Origin':origin, [legacy?'X-Pang':'X-Captain-Agent']:'1'},
        body:JSON.stringify(data),
      });
      body = await response.json();
    } catch {
      throw new Error('PC의 Captain Agent 서버 응답을 확인할 수 없어요. 다시 요청하기 전에 list로 상태를 확인하세요.');
    }
    if (!response.ok || !Array.isArray(body?.jobs)) throw new Error(body?.error || '테스트 서버 응답을 확인해 주세요.');
    if (!legacy) body.jobs = body.jobs.map(job => ({...job,provider:displayName(job.provider)}));
    return body;
  }
  if (['start','retry','cancel'].includes(op)) {
    const data = await call(op === 'start' ? {op,...options} : {op,id,confirm:true});
    const job = op === 'cancel' ? data.jobs.find(row => row.id === id) : data.jobs[0];
    return summary(job);
  }
  // Allow time for the two model requests as well as the ten-minute test.
  const until = Date.now() + 13 * 60000;
  do {
    const data = await call({op:'status'});
    if (!id) {
      return {
        repo:data.repo, distros:data.distros, suites,
        providers:providers.filter(name => data.models[name]?.ready === true).map(name => legacy ? name : displayName(name)),
        jobs:data.jobs.map(job => summary(job)),
      };
    }
    const job = summary(data.jobs.find(item => item.id === id), logs);
    if (op !== 'wait' || job.state !== 'running') return job;
    await delay(2000);
  } while (Date.now() < until);
  throw new Error('대기 시간이 지났어요. 테스트를 취소하지 않았어요. status로 상태를 확인하세요.');
}

export async function main(legacy = false) {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && ['--help','-h'].includes(args[0]))) console.log(help);
  else try {
    if (process.platform !== 'win32') throw new Error('Windows의 node.exe로 실행해 주세요.');
    const data = await runLabCli(args, fetch, legacy);
    console.log(JSON.stringify(data, null, 2));
    if (args[0] === 'wait' && data.state !== 'success') process.exitCode = 1;
  } catch (error) {
    console.error(JSON.stringify({error:error.message}));
    process.exitCode = 2;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
