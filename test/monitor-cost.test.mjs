import test from 'node:test';
import assert from 'node:assert/strict';
import {createMonitorCost} from '../server/monitor-cost.mjs';

const period=6*3600*1000;
const end=Date.parse('2026-05-15T12:00:00Z');
const now=()=>end+20*60000;
const time=ms=>new Date(ms).toISOString();
const series=(values,last=end)=>values.map((Maximum,i)=>({Maximum,Timestamp:time(last-(values.length-i-1)*period)}));
const option=(args,key)=>args[args.indexOf(key)+1];
const anomaly={AnomalyId:'private-monitor-id',AnomalyEndDate:'2026-05-14',Impact:{TotalImpact:25,MaxImpact:12},
  RootCauses:[{LinkedAccount:'123456789012'}],MonitorArn:'private-arn'};

function fixture({ce={Anomalies:[]},cw=[],profile='demo',clock=now}={}){
  const calls=[];
  const run=async(file,args,opts)=>{
    calls.push({file,args,opts});
    const response=args[0]==='ce'?ce:cw;
    if(response instanceof Error)throw response;
    return {stdout:JSON.stringify(response)};
  };
  const collect=createMonitorCost({profile:'demo',getProfile:async()=>profile,run,now:clock});
  return {calls,collect};
}

test('cost collector uses the existing demo profile and just two read-only commands',async()=>{
  const {collect,calls}=fixture({cw:series([0])});
  const result=await collect();
  assert.deepEqual(calls.map(c=>c.args.slice(0,2)),[['ce','get-anomalies'],['cloudwatch','get-metric-statistics']]);
  for(const {file,args,opts} of calls){
    assert.equal(file,'aws');
    assert.equal(option(args,'--region'),'us-east-1');
    assert.equal(option(args,'--profile'),'demo');
    assert.equal(option(args,'--output'),'json');
    assert.equal(opts.shell,false);
    assert.equal(opts.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');
    assert.ok(opts.timeout>0&&opts.timeout<=11000);
    assert.ok(args.includes('--no-cli-pager')&&args.includes('--no-cli-auto-prompt'));
    assert.doesNotMatch(option(args,'--query'),/Arn|LinkedAccount|RootCauses/);
  }
  assert.equal(option(calls[0].args,'--date-interval'),'StartDate=2026-05-13,EndDate=2026-05-15');
  const {args}=calls[1];
  assert.equal(option(args,'--namespace'),'AWS/Billing');
  assert.equal(option(args,'--metric-name'),'EstimatedCharges');
  assert.equal(option(args,'--dimensions'),'Name=Currency,Value=USD');
  assert.equal(option(args,'--statistics'),'Maximum');
  assert.equal(option(args,'--period'),'21600');
  assert.equal(result.signals[0].value,0);
  assert.equal(result.findings.length,0);
  assert.match(result.sources[0].detail,/24시간/);
  assert.match(result.sources[1].detail,/6시간.*\$5.*3배/);
  const other=fixture({profile:'other'});
  assert.ok((await other.collect()).sources.every(r=>!r.ok));
  assert.equal(other.calls.length,0);
});

test('AWS anomalies are deduplicated, bounded by UTC dates and omit non-spikes and private fields',async()=>{
  const rows=[anomaly,anomaly,{...anomaly,AnomalyId:'other',Impact:{MaxImpact:1.23}},
    ...[{Feedback:'NO'},{Feedback:'PLANNED_ACTIVITY'},{AnomalyEndDate:'2026-05-11'},{AnomalyEndDate:'2026-06-12'},
      {Impact:{TotalImpact:-3,MaxImpact:1}},{Impact:{TotalImpact:'12'}},{AnomalyEndDate:'invalid'}]
      .map(extra=>({...anomaly,AnomalyId:'ignored',...extra}))];
  const result=await fixture({ce:{Anomalies:rows,More:true}}).collect();
  assert.equal(result.findings.length,2);
  const [first,next]=result.findings;
  assert.equal(first.at,'2026-05-14T00:00:00.000Z');
  assert.equal(first.level,'critical');
  assert.match(first.detail,/\$25\.00/);
  assert.match(next.detail,/\$1\.23/);
  assert.equal(next.level,'warn');
  assert.match(first.key,/^[a-z0-9:-]+$/);
  assert.doesNotMatch(JSON.stringify(result),/private-|123456789012/);
  assert.equal(result.sources[0].ok,false);
  assert.match(result.sources[0].detail,/일부/);
});

test('a six-hour spike compares against earlier increases excluding the current one',async()=>{
  const cw=series([10,12,14,16,18,24]).reverse();
  cw.push(...series([15]),...series([200],end+period),{Timestamp:'invalid',Maximum:100});
  const {signals,findings}=await fixture({cw}).collect();
  assert.equal(signals.length,1);
  assert.equal(signals[0].value,24);
  assert.equal(signals[0].key,'cost');
  assert.equal(signals[0].unit,'USD');
  assert.equal(signals[0].at,time(end));
  assert.equal(findings.length,1);
  assert.equal(findings[0].level,'warn');
  assert.match(findings[0].detail,/\$6\.00.*\$2\.00/);
  const critical=await fixture({cw:series([0,0,0,0,0,25])}).collect();
  assert.equal(critical.findings[0].level,'critical');
});

test('no false spikes at the dollar or ratio boundary, after corrections, gaps or month rollover',async()=>{
  for(const cw of [series([0,1,2,3,4,9]),series([0,2,4,6,8,13.99]),series([0,1,2,3,50]),
    series([0,1,2,3,4,0,30]),series([0,1,2,3,4,5,31]).filter((_,i)=>i!==5)]){
    assert.deepEqual((await fixture({cw}).collect()).findings,[]);
  }
  const first=Date.parse('2026-06-01T00:00:00Z');
  const {signals,findings}=await fixture({clock:()=>first+60000,cw:series([0,1,2,3,4,30],first)}).collect();
  assert.equal(signals[0].value,30);
  assert.deepEqual(findings,[]);
});

test('empty, stale, unsupported and inaccessible feeds fail separately without CLI errors or invented zeroes',async()=>{
  for(const cw of [[],series([40],end-5*period),new Error('private credentials'),{},[null]]){
    const result=await fixture({cw,ce:{Anomalies:[anomaly]}}).collect();
    assert.deepEqual(result.signals,[]);
    assert.equal(result.findings.length,1);
    assert.equal(result.sources[1].ok,false);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
  const partial=await fixture({ce:new Error('secret'),cw:series([20])}).collect();
  assert.equal(partial.sources[0].ok,false);
  assert.equal(partial.signals[0].value,20);
  assert.doesNotMatch(JSON.stringify(partial),/secret/);
});
