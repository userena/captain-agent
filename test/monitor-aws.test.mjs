import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {createMonitorAWS} from '../server/monitor-aws.mjs';

const targets={ec2:'i-00000000000000000',distribution:'EXAMPLE000TEST',api:'example000'};
const start='2026-05-08T09:55:00.000Z';
const end='2026-05-08T10:00:00.000Z';
const now=()=>Date.parse('2026-05-08T10:06:59.999Z');
const option=(args,key)=>args[args.indexOf(key)+1];
const point=(stat,value,Timestamp=start)=>({Timestamp,[stat]:value});
const response=Datapoints=>({stdout:JSON.stringify({Datapoints})});
const aws={profile:'demo',databases:[{id:'sample-database',engine:'postgres'},{id:'sample-aurora',engine:'aurora-postgresql'}],
  labels:{ec2:'sample-server',distribution:'example.invalid',api:'sample-api'}};
const settings={aws,targets,now,getProfile:()=> 'demo'};

test('all resource groups use the same completed interval, at most three subprocesses and one in-flight collection',async()=>{
  const calls=[];
  let running=0,peak=0;
  const values={CPUUtilization:83.2,DatabaseConnections:15,FreeLocalStorage:2**29,FreeStorageSpace:20*2**30,
    StatusCheckFailed:1,NetworkIn:2**21,BytesDownloaded:2**20,Requests:263,'5xxErrorRate':3.5,'4xxErrorRate':0,
    Count:58,'5xx':3,'4xx':5,Latency:125};
  const collect=createMonitorAWS({...settings,run:async(file,args,options)=>{
    const name=option(args,'--metric-name');
    const stat=option(args,'--statistics');
    calls.push({file,args,options,name,stat});
    peak=Math.max(peak,++running);
    await setImmediate();
    running--;
    return response([point(stat,999,end),point(stat,values[name],'2026-05-08T18:55:00+09:00')]);
  }});
  const [result,overlap]=await Promise.all([collect(),collect()]);
  assert.deepEqual(result,overlap);
  assert.equal(calls.length,17);
  assert.equal(peak,3);
  assert.equal(result.signals.length,17);
  assert.equal(result.sources.length,5);
  assert.ok(result.sources.every(s=>s.ok));
  assert.deepEqual(result.findings,[]);
  assert.ok(result.signals.every(s=>s.at===start&&Number.isFinite(s.value)));
  for(const id of Object.values(targets))assert.ok(!JSON.stringify(result).includes(id));
  for(const {file,args,options} of calls){
    assert.equal(file,'aws');
    assert.deepEqual(args.slice(0,2),['cloudwatch','get-metric-statistics']);
    assert.equal(option(args,'--period'),'300');
    assert.equal(option(args,'--start-time'),start);
    assert.equal(option(args,'--end-time'),end);
    assert.equal(option(args,'--profile'),'demo');
    assert.equal(option(args,'--output'),'json');
    assert.ok(args.includes('--no-cli-pager') && args.includes('--no-cli-auto-prompt'));
    assert.equal(options.shell,false);
    assert.ok(options.timeout>0&&options.timeout<10000);
    assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');
    const ns=option(args,'--namespace');
    assert.equal(option(args,'--region'),ns==='AWS/CloudFront'?'us-east-1':'ap-northeast-2');
    if(ns==='AWS/CloudFront'){
      assert.ok(args.includes('Name=Region,Value=Global'));
      assert.ok(args.includes('Name=DistributionId,Value='+targets.distribution));
    }else if(ns==='AWS/ApiGateway')assert.ok(args.includes('Name=ApiId,Value='+targets.api));
    else if(ns==='AWS/EC2')assert.ok(args.includes('Name=InstanceId,Value='+targets.ec2));
    else assert.ok(ns==='AWS/RDS' && option(args,'--dimensions').startsWith('Name=DBInstanceIdentifier,Value='));
  }
  const stats=Object.fromEntries(calls.map(({name,stat})=>[name,stat]));
  assert.deepEqual(stats,{CPUUtilization:'Average',DatabaseConnections:'Maximum',FreeStorageSpace:'Minimum',
    FreeLocalStorage:'Minimum',StatusCheckFailed:'Maximum',NetworkIn:'Sum',Requests:'Sum','5xxErrorRate':'Average',
    '4xxErrorRate':'Average',BytesDownloaded:'Sum',Count:'SampleCount','5xx':'Sum','4xx':'Sum',Latency:'Average'});
  const read=target=>Object.fromEntries(result.signals.filter(s=>s.target===target).map(s=>[s.key,[s.value,s.unit]]));
  assert.deepEqual(read('sample-database'),{cpu:[83.2,'%'],connections:[15,'count'],storage:[20,'GiB']});
  assert.deepEqual(read('sample-aurora').storage,[0.5,'GiB']);
  assert.deepEqual(read('sample-server'),{cpu:[83.2,'%'],health:[1,'count'],traffic:[2,'MiB']});
  assert.deepEqual(read('example.invalid'),{requests:[263,'count'],errorRate:[3.5,'%'],clientErrorRate:[0,'%'],traffic:[1,'MiB']});
  assert.deepEqual(read('sample-api'),{requests:[58,'count'],errors:[3,'count'],clientErrors:[5,'count'],latency:[0.125,'seconds']});
  await collect();
  assert.equal(calls.length,34);
});

test('no observations, missing settings and failed permission checks are separate from a true zero',async()=>{
  const collect=createMonitorAWS({...settings,targets:{...targets,api:'--debug'},run:async(_file,args)=>{
    const ns=option(args,'--namespace'),stat=option(args,'--statistics');
    if(ns==='AWS/CloudFront')throw new Error('AWS denied: secret');
    if(ns==='AWS/EC2'){
      if(option(args,'--metric-name')==='StatusCheckFailed')return response([point(stat,0)]);
      return response([point(stat,99,'2026-05-08T09:50:00Z')]);
    }
    return response([]);
  }});
  const result=await collect();
  assert.equal(result.signals.length,1);
  assert.equal(result.signals[0].value,0);
  assert.doesNotMatch(JSON.stringify(result),/secret|--debug/);
  const [db,aurora,ec2,cdn,api]=result.sources;
  assert.deepEqual(result.sources.map(s=>s.ok),[false,false,true,false,false]);
  assert.match(db.detail,/없어요/);
  assert.match(aurora.detail,/없어요/);
  assert.match(ec2.detail,/미관측 2개/);
  assert.match(cdn.detail,/권한/);
  assert.match(api.detail,/설정/);
});

test('bad identifiers never enter any command, malformed or impossible measurements do not become signals',async()=>{
  const calls=[];
  const collect=createMonitorAWS({...settings,targets:{ec2:'foo',api:'a b',distribution:'file://private'},run:async(_,args)=>{
    calls.push(args);
    const name=option(args,'--metric-name');
    if(name==='DatabaseConnections')return {stdout:'not-json'};
    return response([point(option(args,'--statistics'),name==='CPUUtilization'?101:-1)]);
  }});
  const result=await collect();
  assert.equal(calls.length,6);
  assert.ok(calls.every(args=>option(args,'--namespace')==='AWS/RDS'));
  assert.equal(result.signals.length,0);
  assert.ok(result.sources.every(s=>!s.ok));
});

test('wrong profile does not run the CLI and missing CLI stops outstanding work',async()=>{
  let attempts=0;
  const run=async()=>{attempts++;throw Object.assign(new Error('secret'),{code:'ENOENT'})};
  const other=await createMonitorAWS({...settings,getProfile:()=> 'other',run})();
  assert.equal(attempts,0);
  assert.match(other.sources[0].detail,/프로필/);
  const result=await createMonitorAWS({...settings,run})();
  assert.ok(attempts<=3 && attempts>0);
  assert.equal(result.signals.length,0);
  assert.match(result.sources[0].detail,/설치/);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});
