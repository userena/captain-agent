import assert from 'node:assert/strict';
import {mkdtemp,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {assistant,defaults} from '../server/assistant.mjs';
import {readAwsTargets,validateAwsTargets} from '../server/aws-targets.mjs';
import {createDatabase} from '../server/database.mjs';
import {createMonitorAWS} from '../server/monitor-aws.mjs';
import {createMonitorCost} from '../server/monitor-cost.mjs';
import {createMonitorSecurity} from '../server/monitor-security.mjs';
import {createMonitor} from '../server/monitor.mjs';
import {createStudio} from '../server/studio.mjs';

const db={id:'shop-db',name:'온라인 매장',engine:'postgres',aliases:['가게','shop']};
const archive={id:'archive-db',name:'문서 보관소',engine:'aurora-postgresql',aliases:['자료실','archive']};
const aws={profile:'office.user+test',databases:[db,archive],labels:{ec2:'테스트 서버',distribution:'cdn.example.org',api:'예제 API'}};

test('private configuration validates IDs, engines, labels and normalized voice aliases as one unit',()=>{
  const config=validateAwsTargets(aws);
  assert.deepEqual(config,aws);
  assert.notEqual(config.databases[0].aliases,db.aliases);
  assert.equal(validateAwsTargets({profile:'work'}).databases.length,0);
  for(const invalid of [
    null,[],{},'bad',{profile:'--debug'},{profile:'x y'},{profile:'../aws'}, {...aws,credentials:'no'},
    {...aws,labels:{ec2:'<script>'}},{...aws,labels:{api:'x',ec2:'x'}},{...aws,labels:{endpoint:'x'}},
    {...aws,databases:[db,db]}, {...aws,databases:[db,{...archive,aliases:['S H O P']}]},
    {...aws,databases:Array(17).fill(db)},
  ])assert.equal(validateAwsTargets(invalid),null);
  for(const change of [
    {id:'a--b'}, {id:'bad-'}, {id:'1a'}, {id:'a,b'}, {id:'a'.repeat(64)}, {id:'file://local'},
    {engine:'mysql'}, {name:'bad\nline'}, {aliases:[' ']} ,{aliases:'any'}, {aliases:['.*']}, {profile:'other'},
  ])assert.equal(validateAwsTargets({...aws,databases:[{...db,...change}]}),null);
  assert.equal(readAwsTargets('unused',()=>{throw new Error('private path');}),null);
});

test('fresh installation or invalid profile never calls a CLI even when the user has a default AWS profile',async t=>{
  const run=t.mock.fn();
  for (const value of [null,{}, {profile:'--debug'}, {profile:'work',databases:[{...db,id:'untrusted,other'}]}]) {
    const config=validateAwsTargets(value);
    const getProfile=()=>value?.profile||'default';
    const database=createDatabase({getProfile,run,aws:value});
    await assert.rejects(database({op:'status'}),/aws-targets\.json/);
    for (const make of [createMonitorAWS,createMonitorCost,createMonitorSecurity]){
      const result=await make({getProfile,run,profile:config?.profile,aws:value})();
      assert.deepEqual(result.findings,[]);
      assert.ok(result.sources.length && result.sources.every(source=>!source.ok));
    }
  }
  assert.equal(run.mock.callCount(),0);
});

test('configured voice names resolve through the studio while unknown names cannot pick a database',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'captain-agent-voice-'));
  t.after(()=>rmdir(dataDir));
  const studio=createStudio({dataDir,readJSON:(file,fallback)=>file===join(dataDir,'aws-targets.json')?aws:fallback,
    getProfile:()=>'',canQueue:()=>false});
  const svc=assistant({prefs:defaults,studio});
  for(const [text,id] of [
    ['캡틴아, 온라인 매장 DB 상태 보여 줘',db.id],['가게 디비 확인해 줘',db.id],
    ['Captain Agent SHOP RDS 상태',db.id],['자료실의 데이터베이스 조회해 줘',archive.id],
    ['문서 보관소 DB 목록',archive.id],['archive 디비 알려 줘',archive.id],['DB 상태 알려줘',''],
  ]){
    const result=await svc.submit({text});
    assert.equal(result.panel,'database',text);
    assert.equal(result.task.id,id,text);
  }
  assert.equal(studio.intent('다른 DB 확인해 줘'),null);
  assert.equal(studio.intent('가게 디비 삭제해 줘'),null);
  await assert.rejects(studio.database({op:'status'}),/프로필/);
});

test('configured operator selects only the named database and voice aliases stay on the server',async()=>{
  const calls=[];
  const database=createDatabase({getProfile:()=>aws.profile,aws,run:async(file,args)=>{
    calls.push([file,args]);
    return {stdout:JSON.stringify([db,archive])};
  }});
  const result=await database({op:'status',id:archive.id});
  assert.deepEqual(result.instances.map(({id,name})=>({id,name})),[{id:archive.id,name:archive.name}]);
  assert.equal(result.instances[0].aliases,undefined);
  assert.equal(result.profile,aws.profile);
  const [file,args]=calls[0];
  assert.equal(file,'aws');
  assert.equal(args[args.indexOf('--profile')+1],aws.profile);
  assert.equal(args[args.indexOf('--filters')+1],'Name=db-instance-id,Values='+archive.id);
  await assert.rejects(database({op:'status',id:'unregistered'}));
  assert.equal(calls.length,1);
});

test('without private AWS settings the local monitor still runs and explains skipped cloud checks',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'captain-agent-checks-'));
  t.after(()=>rmdir(dataDir));
  const local=t.mock.fn(async()=>({sources:[{name:'저장 공간',ok:true}],signals:[]}));
  const blocked=t.mock.fn();
  const monitor=createMonitor({dataDir,getProfile:()=>'default',
    readJSON:(file,fallback)=>file===join(dataDir,'monitor-targets.json')?{enabled:true}:fallback,
    writeJSON:()=>{},collectors:{local,security:blocked,performance:blocked,cost:blocked}});
  await monitor.check();
  const status=await monitor.request();
  assert.equal(local.mock.callCount(),1);
  assert.equal(blocked.mock.callCount(),0);
  assert.match(status.awsSetup,/aws-targets\.json/);
  assert.ok(status.sources.some(item=>item.name==='저장 공간'&&item.ok));
  assert.ok(status.sources.some(item=>item.name==='AWS'&&!item.ok));
});
