import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const sha=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const workflow=v=>typeof v==='string'&&/^[\w-][\w.-]{0,119}\.ya?ml$/.test(v)&&!v.includes('..');
const fields=(v,names)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>names.includes(k));
const invalid=()=>new Error('노트북에서 GitHub 워크플로 설정을 확인해 주세요.');
const stale=()=>new Error('승인한 커밋과 현재 브랜치 또는 검사 결과가 일치하지 않아요. 새로고침해 주세요.');
const uncertain=()=>new Error('실행 결과를 확인하지 못했어요. 다시 요청하기 전에 GitHub Actions에서 확인해 주세요.');

function config(raw){
  if(!fields(raw,['projects'])||!Array.isArray(raw.projects)||raw.projects.length>12)throw invalid();
  const labels=new Set();
  return raw.projects.map((p,i)=>{
    if(!fields(p,['label','repo','branch','check','deploy','public'])||
       typeof p.label!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N} ._·()\-]{0,79}$/u.test(p.label)||
       p.label.trim()!==p.label||labels.has(p.label)||
       typeof p.repo!=='string'||!/^[\w-]{1,100}\/[\w.-]{1,100}$/.test(p.repo)||/\/\.{1,2}$|\.git$/i.test(p.repo)||
       typeof p.branch!=='string'||!/^[\w][\w./-]{0,160}$/.test(p.branch)||/\.\.|\/\/|\/\.|[./]$|\.lock(?:\/|$)/i.test(p.branch)||
       !workflow(p.check)||p.deploy!==undefined&&(!workflow(p.deploy)||p.deploy===p.check)||
       p.public!==undefined&&typeof p.public!=='boolean')throw invalid();
    labels.add(p.label);
    return {...p,key:'ci'+i};
  });
}

function matches(row,p,file,event,commit){
  const path='.github/workflows/'+file;
  return !!row&&row.head_sha===commit&&row.head_branch===p.branch&&row.event===event&&
    typeof row.path==='string'&&row.path.split('@')[0]===path&&
    (!row.repository||typeof row.repository.full_name==='string'&&row.repository.full_name.toLowerCase()===p.repo.toLowerCase());
}
function state(row){
  if(row.status==='completed')return !row.conclusion?'unknown':row.conclusion==='success'?'success':'failed';
  return ['queued','in_progress','waiting','pending','requested'].includes(row.status)?'running':'unknown';
}

// A manual test cannot replace a successful push check. An earlier failure
// stops blocking only when a newer run for this exact revision has succeeded.
function after(a,b){
  const started=row=>Date.parse(row.run_started_at??row.created_at);
  const left=started(a),right=started(b);
  if(Number.isFinite(left)&&Number.isFinite(right)&&left!==right)return left>right;
  for(const field of ['run_number','id']){
    if(Number.isSafeInteger(a[field])&&Number.isSafeInteger(b[field])&&a[field]!==b[field])return a[field]>b[field];
  }
  return false;
}

export function createCiOps({directory,readJSON,env=process.env,fetchImpl=fetch,now=Date.now,sleep=delay}){
  const token=typeof env.CAPTAIN_ACTIONS_TOKEN==='string'&&/^[A-Za-z0-9_-]{1,512}$/.test(env.CAPTAIN_ACTIONS_TOKEN)?
    env.CAPTAIN_ACTIONS_TOKEN:'';
  function read(){
    try{return config(readJSON(join(directory,'workflows.json'),{projects:[]}))}catch{throw invalid()}
  }
  let projects,cache,pending;
  const busy=new Set();
  function configured(){
    const current=read();
    projects??=current;
    if(JSON.stringify(current)!==JSON.stringify(projects))throw invalid();
    return projects;
  }
  async function api(p,path,body,timeout=8000){
    if(!token&&(body||!p.public))throw invalid();
    const response=await fetchImpl('https://api.github.com/repos/'+p.repo+'/'+path,{
      method:body?'POST':'GET',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(timeout),
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10',
        ...(token&&{Authorization:'Bearer '+token}),...(body&&{'Content-Type':'application/json'})},
      body:JSON.stringify(body)
    });
    if(response.status!==200||response.redirected)throw uncertain();
    return response.json();
  }
  async function inspect(p,checkDeployment=true){
    const item={key:p.key,kind:'ci',label:p.label,state:'unknown',commit:'',actions:[]};
    if(!token&&!p.public)return item;
    const branch=encodeURIComponent(p.branch);
    const [head,checks]=await Promise.all([
      api(p,'branches/'+branch).catch(()=>null),
      api(p,'actions/workflows/'+p.check+'/runs?branch='+branch+'&event=push&per_page=1').catch(()=>null)
    ]);
    if(head?.name!==p.branch||!sha(head.commit?.sha))return item;
    item.commit=head.commit.sha;
    const row=Array.isArray(checks?.workflow_runs)?checks.workflow_runs[0]:null;
    if(matches(row,p,p.check,'push',item.commit))item.state=state(row);
    if(checkDeployment&&token&&p.deploy&&item.state==='success'){
      const path='actions/workflows/'+p.check+'/runs?branch='+branch+'&event=workflow_dispatch&head_sha='+item.commit+'&per_page=1';
      const tests=await api(p,path).catch(()=>null);
      const runs=tests?.workflow_runs;
      if(!Array.isArray(runs)||runs.length>1||(!runs.length&&tests.total_count>0))item.state='unknown';
      else if(runs.length){
        const manual=runs[0];
        if(!matches(manual,p,p.check,'workflow_dispatch',item.commit))item.state='unknown';
        else if(!after(row,manual))item.state=state(manual);
      }
    }
    if(token){
      item.actions.push('ciTest');
      if(checkDeployment&&p.deploy&&item.state==='success')item.actions.push('deploy');
    }
    return item;
  }
  async function list(){
    const items=configured();
    if(cache&&now()-cache.at<60000)return structuredClone(cache.items);
    if(!pending)pending=Promise.all(items.map(p=>inspect(p))).then(rows=>{
      cache={at:now(),items:rows};return rows;
    }).finally(()=>{pending=undefined});
    return structuredClone(await pending);
  }

  async function run(key,action,commit,progress=()=>{}){
    const p=configured().find(project=>project.key===key);
    if(!p||busy.has(key)||!token||!sha(commit)||!['ciTest','deploy'].includes(action)||action==='deploy'&&!p.deploy)throw stale();
    busy.add(key);
    const deploy=action==='deploy',file=deploy?p.deploy:p.check,title=deploy?'배포':'테스트';
    try{
      const fresh=await inspect(p,deploy);
      configured();
      if(fresh.commit!==commit||!fresh.actions.includes(action)){
        await progress('커밋 또는 검사 결과가 달라 실행하지 않았어요.');
        throw stale();
      }
      // v2026-03-10 returns the run ID. Never follow URLs from a response, retry
      // the POST, or substitute a recent run if GitHub did not return an ID.
      let result;
      try{result=await api(p,'actions/workflows/'+file+'/dispatches',{ref:p.branch,inputs:deploy?{commit}:{}})}
      catch{throw uncertain()}
      const id=result?.workflow_run_id;
      if(!Number.isSafeInteger(id)||id<1)throw uncertain();
      const end=now()+360000;
      await progress(title+' 요청을 보냈어요. GitHub Actions 실행 결과를 확인하고 있어요.');
      for(let i=0;i<60&&now()<end;i++){
        const row=await api(p,'actions/runs/'+id,undefined,Math.max(1,Math.min(8000,end-now()))).catch(()=>null);
        if(row){
          if(row.id!==id||!matches(row,p,file,'workflow_dispatch',commit))throw uncertain();
          if(state(row)==='success')return p.label+' '+title+' 워크플로가 성공했어요.';
          if(state(row)==='failed'){
            const message=title+' 워크플로가 실패하거나 취소됐어요. GitHub Actions에서 로그를 확인해 주세요.';
            await progress(message);
            throw new Error(message);
          }
        }
        if(i%5===4)await progress(title+' 결과를 기다리고 있어요. '+Math.floor((now()-end+360000)/1000)+'초 경과');
        if(now()<end)await sleep(Math.min(6000,end-now()));
      }
      throw uncertain();
    }finally{busy.delete(key);cache=undefined}
  }
  return {list,run};
}
