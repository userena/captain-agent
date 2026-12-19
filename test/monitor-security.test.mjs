import assert from 'node:assert/strict';
import test from 'node:test';
import {createMonitorSecurity} from '../server/monitor-security.mjs';

const now = Date.parse('2026-05-20T11:00:00Z');
const recent = '2026-05-20T19:57:00+09:00';
const old = '2026-05-20T10:44:59.999Z';
const future = '2026-05-20T11:00:00.001Z';
const seoul = 'ap-northeast-2', global = 'us-east-1';
const more = ['us-east-2','us-west-2','eu-north-1','ap-southeast-2'];
const uid = n => 'cfd72fab-9b1e-49d8-b7a8-'+String(n).padStart(12,'0');
const gid = n => String(n).padStart(32,'a');
const option = (args,name) => args[args.indexOf(name)+1];
const secret = 'secret-user@example.invalid arn:aws:iam::123456789012:user/name 192.0.2.64';
const noLeaks = data => assert.doesNotMatch(JSON.stringify(data),/secret-user|arn:aws|123456789012|192\.0\.2\.64|2001:db8::|private-token/);

function event(n, service, name, extra={}, time=recent) {
  return {
    EventId:uid(n),EventSource:service+'.amazonaws.com',EventName:name,EventTime:time,Username:secret,
    CloudTrailEvent:JSON.stringify({eventID:uid(n),eventName:name,eventSource:service+'.amazonaws.com',
      userIdentity:{userName:secret},sourceIPAddress:'2001:db8::1',accessKeyId:'private-token',...extra}),
  };
}
const login = (n,outcome='Failure',time=recent) => event(n,'signin','ConsoleLogin',
  {responseElements:{ConsoleLogin:outcome},errorMessage:outcome==='Failure'?'Failed authentication':undefined},time);
const finding = (n,Severity,UpdatedAt=recent,Archived=false) => ({Id:gid(n),UpdatedAt,Severity,Archived,
  Description:secret,Title:secret,Resource:{ip:'192.0.2.64'}});

// All calls are intercepted. No CLI, AWS account, home network or process credentials needed.
function fixture({profile='demo',regions={},guard={}}={}) {
  const calls = [];
  const guardData = {'list-detectors':{DetectorIds:[gid(99)]},'get-detector':{Status:'ENABLED'},
    'list-findings':{FindingIds:[]},...guard};
  const run = async (file,args,options) => {
    const region = option(args,'--region');
    calls.push({file,args,options,region,op:args[1]});
    const result = args[0]==='cloudtrail' ? regions[region] ?? {Events:[]} : guardData[args[1]];
    if (result instanceof Error) throw result;
    return {stdout:typeof result==='string'?result:JSON.stringify(result)};
  };
  return {calls,collect:createMonitorSecurity({profile:'demo',getProfile:()=>profile,run,now:()=>now})};
}

test('demo-only, read-only, bounded queries cover Seoul, global IAM and global sign-in regions',async()=>{
  for (const profile of ['default','demo --debug',undefined,'']) {
    const bad = fixture({profile:profile??null});
    const result = await bad.collect();
    assert.equal(bad.calls.length,0);
    assert.deepEqual(result.findings,[]);
    assert.equal(result.sources[0].ok,false);
  }
  const {calls,collect} = fixture();
  const [result,overlap] = await Promise.all([collect(),collect()]);
  assert.deepEqual(overlap,result);
  assert.ok(result.sources.every(source=>source.ok));
  assert.deepEqual(result.findings,[]);
  const trail = calls.filter(c=>c.op==='lookup-events');
  assert.deepEqual(trail.map(c=>c.region),[seoul,global,...more]);
  assert.deepEqual(calls.filter(c=>c.args[0]==='guardduty').map(c=>c.op),['list-detectors','get-detector','list-findings']);
  assert.equal(calls.length,9);
  for (const {file,args,options,region} of calls) {
    assert.equal(file,'aws');
    assert.equal(option(args,'--profile'),'demo');
    assert.equal(option(args,'--output'),'json');
    assert.ok(args.includes('--no-cli-auto-prompt') && args.includes('--no-cli-pager'));
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert.equal(options.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');
    assert.equal(options.env.AWS_EC2_METADATA_DISABLED,'true');
    assert.equal(options.env.AWS_SECRET_ACCESS_KEY,undefined);
    assert.ok(options.timeout>0 && options.timeout<=10000);
    if (args[0]==='cloudtrail') {
      assert.equal(args[1],'lookup-events');
      assert.equal(option(args,'--start-time'),'2026-05-20T10:45:00.000Z');
      assert.equal(option(args,'--end-time'),'2026-05-20T11:00:00.000Z');
      assert.equal(option(args,'--lookup-attributes'),more.includes(region)?
        'AttributeKey=EventName,AttributeValue=ConsoleLogin':'AttributeKey=ReadOnly,AttributeValue=false');
      assert.equal(option(args,'--max-items'),'100');
      assert.equal(option(args,'--page-size'),'50');
      assert.match(option(args,'--query'),/ConsoleLogin/);
      assert.doesNotMatch(option(args,'--query'),/Username|AccessKeyId|Resources/);
    } else assert.equal(region,seoul);
  }
});

test('login failures use distinct event IDs across regions and expose only a count and latest event ID',async()=>{
  const regions = {
    [seoul]:{Events:[login(1),login(2),login(1),login(3,'Success'),login(4,'Failure',old)]},
    [global]:{Events:[login(1),login(5,'Failure',future)]},
  };
  assert.deepEqual((await fixture({regions}).collect()).findings,[]);
  regions['eu-north-1']={Events:[login(6,'Failure','2026-05-20T10:59:00Z')]};
  const result = await fixture({regions}).collect();
  assert.equal(result.findings.length,1);
  const [alert] = result.findings;
  assert.equal(alert.key,'login:'+uid(6));
  assert.equal(alert.level,'warn');
  assert.match(alert.detail,/3건/);
  assert.equal(alert.at,'2026-05-20T10:59:00.000Z');
  assert.ok(result.sources.some(s=>s.detail.includes('침입이 확정된 것은 아니에요')));
  noLeaks(result);
});

test('only recognized, non-failed security changes and root sign-ins generate change signals',async()=>{
  const events = [
    event(1,'cloudtrail','StopLogging'),event(2,'cloudtrail','UpdateTrail'),
    event(3,'guardduty','UpdateDetector',{requestParameters:{enable:false}}),event(4,'config','StopConfigurationRecorder'),
    event(5,'securityhub','DisableSecurityHub'),event(6,'iam','CreateAccessKey'),event(7,'iam','DeactivateMFADevice'),
    event(8,'signin','ConsoleLogin',{userIdentity:{type:'Root'},responseElements:{ConsoleLogin:'Success'}}),
    event(9,'iam','CreateUser',{errorCode:'AccessDenied'}),event(10,'cloudtrail','DeleteTrail',{errorMessage:secret}),
    event(11,'iam','StopLogging'),event(12,'iam','ListUsers'),event(13,'iam','UpdateLoginProfile',{},old),
    event(14,'iam','AddUserToGroup',{responseElements:{errorCode:'denied'}}),
  ];
  const regions = {[global]:{Events:events},[seoul]:{Events:[events[0]]},'us-west-2':{Events:[event(15,'iam','CreateUser')]}};
  const result = await fixture({regions}).collect();
  const byId = new Map(result.findings.map(f=>[f.key,f]));
  assert.equal(result.findings.length,8);
  for (const n of [1,3,4,5,7]) assert.equal(byId.get('trail:'+uid(n)).level,'critical');
  for (const n of [2,6,8]) assert.equal(byId.get('trail:'+uid(n)).level,'warn');
  assert.match(byId.get('trail:'+uid(8)).label,/루트/);
  for (const alert of result.findings) {
    assert.equal(alert.at,'2026-05-20T10:57:00.000Z');
    assert.match(alert.key,/^[a-z0-9:-]+$/);
    assert.deepEqual(Object.keys(alert).sort(),['at','detail','key','label','level','target']);
  }
  noLeaks(result);
});

test('missing, disabled or malformed detector never triggers findings lookup, creation or changes',async()=>{
  for (const [guard,operations] of [
    [{'list-detectors':{DetectorIds:[]}},['list-detectors']],
    [{'list-detectors':{DetectorIds:['--debug']}},['list-detectors']],
    [{'get-detector':{Status:'DISABLED'}},['list-detectors','get-detector']],
    [{'list-findings':{FindingIds:['--region']}},['list-detectors','get-detector','list-findings']],
  ]) {
    const {collect,calls} = fixture({guard});
    const result = await collect();
    assert.equal(result.sources.at(-1).ok,false);
    assert.deepEqual(result.findings,[]);
    assert.deepEqual(calls.filter(c=>c.args[0]==='guardduty').map(c=>c.op),operations);
  }
});

test('existing GuardDuty detector is queried for recent medium and higher unarchived findings only',async()=>{
  const rows = [finding(1,9),finding(2,7),finding(3,4),finding(4,3.9),finding(5,10,old),
    finding(6,8,future),finding(7,9,recent,true)];
  const guard = {'list-findings':{FindingIds:rows.map(r=>r.Id)},'get-findings':{Findings:[...rows,rows[0],finding(8,10)]}};
  const {calls,collect} = fixture({guard});
  const result = await collect();
  assert.deepEqual(result.findings.map(item=>item.key),[1,2,3].map(n=>'guard:'+gid(n)));
  assert.deepEqual(result.findings.map(item=>item.level),['critical','warn','warn']);
  assert.match(result.findings[0].label,/심각/);
  assert.match(result.findings[1].label,/높음/);
  assert.match(result.findings[2].label,/중간/);
  const args = calls.find(c=>c.op==='list-findings').args;
  assert.equal(option(args,'--max-items'),'10');
  assert.deepEqual(JSON.parse(option(args,'--sort-criteria')),{AttributeName:'severity',OrderBy:'DESC'});
  assert.deepEqual(JSON.parse(option(args,'--finding-criteria')).Criterion,{
    'service.archived':{Equals:['false']},severity:{GreaterThanOrEqual:4},
    updatedAt:{GreaterThanOrEqual:now-900000,LessThanOrEqual:now}});
  const get = calls.find(c=>c.op==='get-findings').args;
  assert.equal(option(get,'--detector-id'),gid(99));
  assert.doesNotMatch(option(get,'--query'),/Description|Resource|Arn|Title|IpAddress/);
  assert.ok(rows.every(row=>get.includes(row.Id)));
  noLeaks(result);
});

test('partial data, invalid JSON, access denial and malformed IDs never hide good data or reveal diagnostics',async()=>{
  const events = [event(1,'cloudtrail','DeleteTrail'), {...event(2,'iam','CreateUser'),CloudTrailEvent:secret},
    {...event(3,'iam','CreateUser'),EventId:secret}];
  const regions = {[seoul]:{Events:events,Partial:true},[global]:new Error(secret),'eu-north-1':'not JSON '+secret};
  const guard = {'get-detector':new Error(secret)};
  const result = await fixture({regions,guard}).collect();
  assert.ok(result.sources.every(source=>!source.ok));
  assert.equal(result.findings.length,1);
  assert.equal(result.findings[0].key,'trail:'+uid(1));
  noLeaks(result);
  const moreRows = Array.from({length:12},(_,n)=>finding(n,8));
  const limited = fixture({guard:{'list-findings':{FindingIds:moreRows.map(r=>r.Id)},'get-findings':{Findings:moreRows}}});
  assert.equal((await limited.collect()).findings.length,10);
  assert.ok(!limited.calls.find(c=>c.op==='get-findings').args.includes(gid(10)));
});

test('a burst is capped at fifty entries with critical events retained first',async()=>{
  const events = Array.from({length:55},(_,n)=>event(n,'iam','CreateUser'));
  events.push(event(100,'cloudtrail','StopLogging'));
  const result = await fixture({regions:{[seoul]:{Events:events}}}).collect();
  assert.equal(result.findings.length,50);
  assert.equal(result.findings[0].key,'trail:'+uid(100));
  assert.match(result.sources.at(-1).detail,/50건/);
});

test('an unsubscribed GuardDuty account reports the coverage gap without enabling anything',async()=>{
  const error = Object.assign(new Error(secret),{stderr:'An error occurred (SubscriptionRequiredException): '+secret});
  const {calls,collect} = fixture({guard:{'list-detectors':error}});
  const result = await collect();
  assert.deepEqual(result.sources.at(-1),{name:'GuardDuty · 서울',ok:false,detail:'GuardDuty 구독이 필요해 탐지 결과를 조회할 수 없어요.'});
  assert.deepEqual(calls.filter(c=>c.args[0]==='guardduty').map(c=>c.op),['list-detectors']);
  noLeaks(result);
});
