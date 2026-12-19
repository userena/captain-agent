import {validateAwsTargets,matchesProfile,setupHint,profileHint} from './aws-targets.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const region='ap-northeast-2';
const fields='DBInstances[].{id:DBInstanceIdentifier,engine:Engine,state:DBInstanceStatus,version:EngineVersion,multiAZ:MultiAZ,storageGiB:AllocatedStorage}';
const empty=()=>({cpu:null,connections:null,freeGiB:null,at:''});
const iso=ms=>new Date(ms).toISOString();

// Restrict the CLI output as well as the response. Never return AWS errors or connection details.
async function query({run,profile},args){
  try{
    const {stdout}=await run('aws',[...args,'--region',region,'--profile',profile,'--output','json',
      '--no-cli-pager','--no-cli-auto-prompt','--no-paginate'],{
      shell:false,windowsHide:true,timeout:10000,maxBuffer:128*1024,encoding:'utf8',
      cwd:process.platform==='win32'?process.env.SystemRoot:'/',
      env:{...process.env,AWS_PAGER:'',AWS_CLI_AUTO_PROMPT:'off',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',
        AWS_EC2_METADATA_DISABLED:'true',AWS_MAX_ATTEMPTS:'2'},
    });
    const rows=JSON.parse(stdout);
    if(!Array.isArray(rows))throw new Error();
    return rows;
  }catch(error){
    if(error.code==='ENOENT')throw new Error('PC에서 AWS CLI 설치를 확인해 주세요.');
    throw new Error('AWS 응답을 확인할 수 없어요. PC의 AWS 로그인과 조회 권한을 확인해 주세요.');
  }
}

function instance(rows,id,{engine:expected,name}){
  const row=rows.find(r=>r?.id===id && r.engine===expected);
  if(!row)return null;
  const {engine,state,version,multiAZ,storageGiB}=row;
  return {id,name,engine,
    state:typeof state==='string' && /^[a-z][a-z0-9-]{0,63}$/.test(state)?state:'unknown',
    version:typeof version==='string' && /^\d[\w.-]{0,39}$/.test(version)?version:'',
    multiAZ:typeof multiAZ==='boolean'?multiAZ:null,
    // Aurora cluster volume capacity isn't the DB instance's AllocatedStorage placeholder.
    storageGiB:engine==='postgres' && Number.isSafeInteger(storageGiB) && storageGiB>0?storageGiB:null,
  };
}

async function recent(client,id,engine,now){
  const end=Math.floor(now/60000)*60000;
  const start=end-15*60000;
  const space=engine==='postgres'?'FreeStorageSpace':'FreeLocalStorage';
  const requests=[['cpu','CPUUtilization'],['connections','DatabaseConnections'],['free',space]]
    .map(([Id,MetricName])=>({Id,MetricStat:{
      Metric:{Namespace:'AWS/RDS',MetricName,Dimensions:[{Name:'DBInstanceIdentifier',Value:id}]},
      Period:60,Stat:'Average',
    },ReturnData:true}));
  const results=await query(client,['cloudwatch','get-metric-data','--metric-data-queries',JSON.stringify(requests),
    '--start-time',iso(start),'--end-time',iso(end),'--scan-by','TimestampDescending',
    '--query','MetricDataResults[].{Id:Id,StatusCode:StatusCode,Timestamps:Timestamps,Values:Values}']);

  // One timestamp represents one minute. Do not silently mix stale values into a newer sample.
  let latest=-Infinity;
  let metrics=empty();
  for(const r of results){
    if(!['Complete','PartialData'].includes(r?.StatusCode) || !['cpu','connections','free'].includes(r.Id)
      || !Array.isArray(r.Timestamps) || !Array.isArray(r.Values))continue;
    for(const [index,time] of r.Timestamps.entries()){
      const ms=typeof time==='string'?Date.parse(time):NaN;
      const value=r.Values[index];
      if(!Number.isFinite(ms) || ms<start || ms>=end || ms<latest || !Number.isFinite(value) ||
        value<0 || (r.Id==='cpu' && value>100))continue;
      if(ms>latest){
        metrics={...empty(),at:iso(ms)};
        latest=ms;
      }
      if(r.Id==='connections')metrics.connections=Math.round(value);
      if(r.Id==='cpu')metrics.cpu=Number(value.toFixed(2));
      if(r.Id==='free')metrics.freeGiB=Number((value/1024**3).toFixed(2));
    }
  }
  return metrics;
}

export function createDatabase({getProfile,aws,run=execute,now=Date.now}){
  const config=validateAwsTargets(aws);
  const profile=config?.profile;
  const client={run,profile};
  const targets=new Map((config?.databases||[]).map(item=>[item.id,item]));
  return async function database(data={}){
    const {op,id}=data??{};
    if(!['status','metrics'].includes(op)||Object.keys(data).some(key=>!['op','id'].includes(key))){
      throw new Error('데이터베이스 상태와 지표만 조회할 수 있어요.');
    }
    if(!config || !targets.size)throw new Error(setupHint);
    if((op==='metrics'||id!==undefined)&&!targets.has(id)){
      throw new Error('등록한 데이터베이스를 선택해 주세요.');
    }
    if(!matchesProfile(await getProfile(),profile))throw new Error(profileHint);
    const ids=id?[id]:[...targets.keys()];
    const rows=await query(client,['rds','describe-db-instances','--filters','Name=db-instance-id,Values='+ids.join(','),'--query',fields]);
    const instances=ids.map(key=>instance(rows,key,targets.get(key))).filter(Boolean);
    if(!instances.length)throw new Error('서울 리전에서 선택한 PostgreSQL 인스턴스를 확인할 수 없어요.');
    const result={profile,instances,incomplete:instances.length<ids.length,reply:'서울 리전에서 DB 인스턴스 '+instances.length+'개를 확인했어요.'};
    if(instances.length<ids.length)result.reply+=' 일부 인스턴스는 확인하지 못했어요.';
    if(op==='metrics'){
      try{
        result.metrics=await recent(client,id,targets.get(id).engine,now());
        result.reply=result.metrics.at?'최근 1분 평균 지표예요.':'최근 15분간 수집된 지표가 없어요.';
        if(result.metrics.freeGiB!==null && targets.get(id).engine==='aurora-postgresql'){
          result.reply+=' Aurora 여유 공간은 인스턴스의 로컬 임시 공간이에요.';
        }
      }catch{
        result.metrics=empty();
        result.reply='인스턴스 상태만 확인했어요. CloudWatch 지표 조회 권한과 연결을 확인해 주세요.';
      }
    }
    return result;
  };
}
