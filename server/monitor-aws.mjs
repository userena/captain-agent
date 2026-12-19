import {validateAwsTargets,matchesProfile,setupHint,profileHint} from './aws-targets.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const period=300;
const cpu={name:'CPUUtilization',stat:'Average',key:'cpu',label:'평균 CPU 사용률',unit:'%'};
const connections={name:'DatabaseConnections',stat:'Maximum',key:'connections',label:'최대 DB 연결 수',unit:'count'};

function resources({ec2,distribution,api}={}, {databases,labels}){
  const db=(target,aurora)=>({
    target,namespace:'AWS/RDS',dimensions:{DBInstanceIdentifier:target},
    metrics:[cpu,connections,{
      name:aurora?'FreeLocalStorage':'FreeStorageSpace',stat:'Minimum',key:'storage',
      label:aurora?'최소 로컬 임시 여유 공간':'최소 DB 여유 공간',unit:'GiB',divide:1024**3,
    }],
  });
  return [
    ...databases.map(({id,engine})=>db(id,engine==='aurora-postgresql')),
    {
      target:labels.ec2??'EC2',namespace:'AWS/EC2',
      dimensions:typeof ec2==='string' && /^i-(?:[0-9a-f]{8}|[0-9a-f]{17})$/.test(ec2) && {InstanceId:ec2},
      metrics:[cpu,
        {name:'StatusCheckFailed',stat:'Maximum',key:'health',label:'상태 검사 실패',unit:'count'},
        {name:'NetworkIn',stat:'Sum',key:'traffic',label:'수신 트래픽',unit:'MiB',divide:1024**2},
      ],
    },
    {
      // CloudFront publishes global distribution metrics only in us-east-1.
      target:labels.distribution??'CloudFront',namespace:'AWS/CloudFront',region:'us-east-1',
      dimensions:typeof distribution==='string' && /^E[A-Z0-9]{7,24}$/.test(distribution) &&
        {DistributionId:distribution,Region:'Global'},
      metrics:[
        {name:'Requests',stat:'Sum',key:'requests',label:'요청 수',unit:'count'},
        {name:'5xxErrorRate',stat:'Average',key:'errorRate',label:'5xx 오류율',unit:'%'},
        {name:'4xxErrorRate',stat:'Average',key:'clientErrorRate',label:'4xx 오류율',unit:'%'},
        {name:'BytesDownloaded',stat:'Sum',key:'traffic',label:'다운로드 트래픽',unit:'MiB',divide:1024**2},
      ],
    },
    {
      target:labels.api??'API Gateway',namespace:'AWS/ApiGateway',
      dimensions:typeof api==='string' && /^[a-z0-9]{10}$/.test(api) && {ApiId:api},
      metrics:[
        {name:'Count',stat:'SampleCount',key:'requests',label:'요청 수',unit:'count'},
        {name:'5xx',stat:'Sum',key:'errors',label:'5xx 오류 수',unit:'count'},
        {name:'4xx',stat:'Sum',key:'clientErrors',label:'4xx 오류 수',unit:'count'},
        {name:'Latency',stat:'Average',key:'latency',label:'평균 응답 시간',unit:'seconds',divide:1000},
      ],
    },
  ].filter(item=>item.namespace==='AWS/RDS' || ({'AWS/EC2':ec2,'AWS/CloudFront':distribution,'AWS/ApiGateway':api})[item.namespace]!==undefined);
}

async function measure(run,profile,resource,metric,start,end){
  const {namespace,region='ap-northeast-2',dimensions,target}=resource;
  const {name,stat,key,label,unit,divide=1}=metric;
  const args=['cloudwatch','get-metric-statistics','--namespace',namespace,'--metric-name',name,
    '--dimensions',...Object.entries(dimensions).map(([k,v])=>'Name='+k+',Value='+v),
    '--start-time',start,'--end-time',end,'--period',String(period),'--statistics',stat,
    '--profile',profile,'--region',region,'--output','json','--no-cli-pager','--no-cli-auto-prompt'];
  const {stdout}=await run('aws',args,{
    shell:false,windowsHide:true,timeout:9000,maxBuffer:32*1024,encoding:'utf8',
    cwd:process.platform==='win32'?process.env.SystemRoot:'/',
    env:{...process.env,AWS_PAGER:'',AWS_CLI_AUTO_PROMPT:'off',AWS_MAX_ATTEMPTS:'1',
      AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',AWS_EC2_METADATA_DISABLED:'true'},
  });
  const {Datapoints}=JSON.parse(stdout);
  if(!Array.isArray(Datapoints))throw new Error();
  const sample=Datapoints.find(p=>typeof p?.Timestamp==='string' && Date.parse(p.Timestamp)===Date.parse(start));
  if(!sample)return null;
  const value=sample[stat];
  if(!Number.isFinite(value)||value<0||(unit==='%'&&value>100)||
    (unit==='count'&&!Number.isSafeInteger(value))||(key==='health'&&value>1))throw new Error();
  return {key,label,target,value:value/divide,unit,at:start};
}

function summary({target:name,dimensions,metrics},results){
  if(!dimensions)return {name,ok:false,detail:'PC에서 감시 대상 설정을 확인해 주세요.'};
  const failed=results.filter(x=>x===false).length;
  const received=results.filter(Boolean).length;
  if(failed)return {name,ok:false,detail:failed+'개 지표 조회 실패 · AWS 로그인과 CloudWatch 권한을 확인해 주세요.'};
  if(!received)return {name,ok:false,detail:'해당 5분 구간에 수집된 지표가 없어요.'};
  const missing=metrics.length-received;
  return {name,ok:true,detail:received+'개 지표 확인'+(missing?' · 미관측 '+missing+'개':'')};
}

export function createMonitorAWS({getProfile,aws,targets,run=execute,now=Date.now}){
  const config=validateAwsTargets(aws);
  const monitored=config?resources(targets,config):[];
  let pending;
  async function collect(){
    if(!config||!matchesProfile(await getProfile(),config.profile)){
      return {signals:[],findings:[],sources:[{name:'AWS',ok:false,detail:config?profileHint:setupHint}]};
    }
    // Use the same completed, UTC-aligned window for all calls, allowing two minutes for ingestion.
    const width=period*1000;
    const boundary=Math.floor((now()-120000)/width)*width;
    const start=new Date(boundary-width).toISOString();
    const end=new Date(boundary).toISOString();
    const results=monitored.map(()=>[]);
    const jobs=monitored.flatMap((resource,i)=>resource.dimensions?
      resource.metrics.map((metric,j)=>({resource,metric,i,j})):[]);
    let next=0;
    let missingCLI=false;
    async function worker(){
      while(next<jobs.length && !missingCLI){
        const {resource,metric,i,j}=jobs[next++];
        try{results[i][j]=await measure(run,config.profile,resource,metric,start,end)}
        catch(error){
          results[i][j]=false;
          if(error?.code==='ENOENT')missingCLI=true;
        }
      }
    }
    await Promise.all([worker(),worker(),worker()]);
    if(missingCLI)return {signals:[],findings:[],sources:[{name:'AWS CLI',ok:false,detail:'PC에서 AWS CLI 설치를 확인해 주세요.'}]};
    const sources=monitored.map((resource,i)=>summary(resource,results[i]));
    return {signals:results.flat().filter(Boolean),sources,findings:[]};
  }
  // Share one collection if a manual refresh overlaps the scheduled run.
  return async()=>pending??=collect().finally(()=>{pending=undefined});
}
