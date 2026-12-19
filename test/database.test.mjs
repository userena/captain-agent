import assert from 'node:assert/strict';
import test from 'node:test';
import {createDatabase} from '../server/database.mjs';

const db={name:'예제',id:'sample-database',engine:'postgres',state:'available',version:'16.6',multiAZ:false,storageGiB:40};
const aurora={name:'테스트',id:'sample-aurora',engine:'aurora-postgresql',state:'stopped',version:'16.4',multiAZ:true,storageGiB:1};
const aws={profile:'demo',databases:[db,aurora].map(({id,engine,name})=>({id,engine,name}))};
const at='2026-05-08T09:57:00.000Z';
const now=()=>Date.parse('2026-05-08T10:00:43Z');
const series=(Id,value,time=at)=>({Id,StatusCode:'Complete',Values:[value],Timestamps:[time]});
const option=(args,key)=>args[args.indexOf(key)+1];
const empty={cpu:null,connections:null,freeGiB:null,at:''};

function mock({rows=[aurora,db],metrics=[],profile='demo'}={}){
  const calls=[];
  const run=async(file,args,opts)=>{
    calls.push({file,args,opts});
    const result=args[0]==='rds'?rows:metrics;
    if(result instanceof Error)throw result;
    return {stdout:JSON.stringify(result)};
  };
  return {calls,database:createDatabase({aws,getProfile:()=>profile,run,now})};
}

test('status scopes AWS to the configured pair, never exposing extra details or identifiers',async()=>{
  const {database,calls}=mock({rows:[{...db,id:'other'},aurora,{...db,endpoint:'hidden',username:'private',password:'redacted'}]});
  const result=await database({op:'status'});
  assert.equal(result.profile,'demo');
  assert.deepEqual(result.instances,[db,{...aurora,storageGiB:null}]);
  assert.doesNotMatch(JSON.stringify(result),/hidden|private|redacted|other/);
  assert.equal(calls.length,1);
  const {file,args,opts}=calls[0];
  assert.equal(file,'aws');
  assert.deepEqual(args.slice(0,4),['rds','describe-db-instances','--filters','Name=db-instance-id,Values='+db.id+','+aurora.id]);
  assert.doesNotMatch(option(args,'--query'),/Endpoint|Password|User|Arn/i);
  assert.equal(option(args,'--profile'),'demo');
  assert.equal(option(args,'--region'),'ap-northeast-2');
  assert.equal(option(args,'--output'),'json');
  assert.ok(args.includes('--no-cli-pager')&&args.includes('--no-paginate'));
  assert.equal(opts.shell,false);
  assert.equal(opts.env.AWS_PAGER,'');
  assert.equal(opts.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');
  assert.ok(opts.timeout>0&&opts.timeout<=11000);
});

test('reject unsupported operations, arbitrary targets, overrides and alternate profiles before CLI invocation',async()=>{
  const {database,calls}=mock();
  for(const request of [null,{}, {op:'connect'}, {op:'metrics'}, {op:'status',id:'bad-id'},
    {op:'metrics',id:db.id+' --debug'}, {op:'status',region:'us-east-2'}, {op:'status',profile:'demo'}]){
    await assert.rejects(database(request),/조회|선택/);
  }
  assert.equal(calls.length,0);
  for(const profile of ['default','', 'demo --debug']){
    const other=mock({profile});
    await assert.rejects(other.database({op:'status'}),/프로필/);
    assert.equal(other.calls.length,0);
  }
});

test('only a matching PostgreSQL instance authorizes a metric lookup',async()=>{
  const {database,calls}=mock({rows:[{...db,engine:'mysql'},aurora]});
  const result=await database({op:'status',id:aurora.id});
  assert.deepEqual(result.instances,[{...aurora,storageGiB:null}]);
  assert.equal(option(calls[0].args,'--filters'),'Name=db-instance-id,Values='+aurora.id);
  await assert.rejects(database({op:'metrics',id:db.id}),/인스턴스/);
  assert.equal(calls.length,2);
  assert.ok(calls.every(c=>c.args[0]==='rds'));
});

test('metrics query groups CPU, connections and disk into a single bounded CloudWatch request',async()=>{
  const {database,calls}=mock({metrics:[
    {...series('cpu',2.257),Timestamps:['2026-05-08T09:56:00Z',at],Values:[12,2.257]},
    series('connections',0),series('free',3.25*1024**3),series('free',999,'2026-05-07T08:00:00Z')
  ]});
  const response=await database({op:'metrics',id:db.id});
  assert.deepEqual(response.instances,[db]);
  assert.deepEqual(response.metrics,{cpu:2.26,connections:0,freeGiB:3.25,at});
  assert.equal(calls.length,2);
  const args=calls[1].args;
  assert.deepEqual(args.slice(0,2),['cloudwatch','get-metric-data']);
  assert.equal(option(args,'--start-time'),'2026-05-08T09:45:00.000Z');
  assert.equal(option(args,'--end-time'),'2026-05-08T10:00:00.000Z');
  const metrics=JSON.parse(option(args,'--metric-data-queries'));
  assert.deepEqual(metrics.map(m=>m.MetricStat.Metric.MetricName),['CPUUtilization','DatabaseConnections','FreeStorageSpace']);
  for(const {MetricStat:{Period,Stat,Metric}} of metrics){
    assert.equal(Period,60);assert.equal(Stat,'Average');
    assert.equal(Metric.Namespace,'AWS/RDS');
    assert.deepEqual(Metric.Dimensions,[{Name:'DBInstanceIdentifier',Value:db.id}]);
  }
});

test('Aurora uses local temporary space and does not present stale or invalid values as current measurements',async()=>{
  const {database,calls}=mock({metrics:[series('cpu',0,'2026-05-08T09:56:00Z'),series('free',8*1024**3),
    series('cpu',103),series('connections',-1),series('free',0,'2026-05-08T10:02:00Z'),
    {...series('connections',45),StatusCode:'Forbidden'},series('extra',99)]});
  const result=await database({op:'metrics',id:aurora.id});
  assert.deepEqual(result.metrics,{...empty,freeGiB:8,at});
  assert.match(result.reply,/로컬 임시/);
  assert.match(option(calls[1].args,'--metric-data-queries'),/FreeLocalStorage/);
});

test('no data, expired login and permission errors do not leak AWS error details or create fake metrics',async()=>{
  const secret=new Error('AccessDenied arn:aws:test/secret');
  const {database}=mock({rows:secret});
  await assert.rejects(database({op:'status'}),error=>/조회 권한/.test(error.message)&&!error.message.includes('secret'));
  for(const metrics of [[],secret]){
    const response=await mock({metrics}).database({op:'metrics',id:db.id});
    assert.deepEqual(response.metrics,empty);
    assert.deepEqual(response.instances,[db]);
    assert.doesNotMatch(response.reply,/secret/);
    assert.match(response.reply,metrics===secret?/조회 권한/:/15분/);
  }
});
