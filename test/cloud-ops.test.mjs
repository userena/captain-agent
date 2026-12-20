import assert from 'node:assert/strict';
import {basename} from 'node:path';
import test from 'node:test';
import {createCloudOps} from '../server/cloud-ops.mjs';

const account='123456789012',arn='arn:aws:rds:ap-northeast-2:'+account+':';
const ec2='i-1234567890abcdef0',profile='mock-profile';
const postgres={id:'test-postgres',name:'1호점',engine:'postgres'};
const aurora={id:'test-aurora',name:'2호점',engine:'aurora-postgresql'};
const cluster='test-group';
const value=(args,k)=>args[args.indexOf(k)+1];
function fixture(options={},patch={}){
  const files={
    'aws-targets.json':{profile,databases:[{...postgres},{...aurora}],labels:{ec2:'앱 서버'}},
    'monitor-targets.json':{ec2,enabled:true},'cloud-ops.json':options,...patch
  };
  const state={
    profile,account,owner:account,instance:{id:ec2,state:'running',root:'ebs'},
    db:[postgres,aurora].map(({id,engine},i)=>({id,engine,arn:arn+'db:'+id,uid:'db-ABC'+i,state:'available',cluster:i?cluster:null})),
    group:{id:cluster,engine:aurora.engine,arn:arn+'cluster:'+cluster,uid:'cluster-ABC',state:'available',members:[aurora.id]}
  };
  const history=[],mutations=[];
  async function run(file,args,opts){
    history.push({file,args,opts});
    const op=args[1];
    if(state.fail===op)throw new Error('private AWS details');
    const json=data=>({stdout:JSON.stringify(data)});
    if(op==='get-caller-identity')return json(state.account);
    if(op==='describe-instances')return json([{owner:state.owner,items:[state.instance]}]);
    if(op==='describe-db-instances')return json(state.db);
    if(op==='describe-db-clusters')return json([state.group]);
    mutations.push(args);
    if(state.badAck)return json(['unrelated resource']);
    if(op==='reboot-instances')return {stdout:''};
    if(op==='create-db-snapshot')return json([postgres.id,value(args,'--db-snapshot-identifier')]);
    if(op==='create-db-cluster-snapshot')return json([cluster,value(args,'--db-cluster-snapshot-identifier')]);
    return json([ec2]);
  }
  const ops=createCloudOps({directory:'mock',readJSON:(path,fallback)=>files[basename(path)]??fallback,
    getProfile:()=>state.profile,run,now:()=>1700000000000});
  return {ops,state,files,history,mutations};
}

test('only public labels, coarse states and applicable controls leave the hub',async()=>{
  const {ops,history}=fixture();
  const [list,other]=await Promise.all([ops.list(),ops.list()]);
  assert.deepEqual(list,[
    {key:'ec2',kind:'ec2',label:'앱 서버',state:'running',actions:['stop','reboot']},
    {key:'db0',kind:'db',label:'1호점',state:'available',actions:['snapshot']},
    {key:'db1',kind:'db',label:'2호점',state:'available',actions:[]}
  ]);
  assert.deepEqual(other,list);
  list[0].actions.push('terminate');
  await assert.rejects(ops.run('ec2','terminate'));
  assert.equal(history.length,3);
  for(const {file,args,opts} of history){
    assert.equal(file,'aws');
    assert.equal(opts.shell,false);
    assert.equal(opts.windowsHide,true);
    assert.equal(opts.timeout,7000);
    assert.equal(opts.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS,'true');
    assert.equal(opts.env.AWS_MAX_ATTEMPTS,'1');
    assert.equal(value(args,'--region'),'ap-northeast-2');
    assert.equal(value(args,'--profile'),profile);
    assert.ok(args.includes('--query')&&args.includes('--no-cli-pager'));
  }
  assert.equal(value(history.find(x=>x.args[0]==='rds').args,'--filters'),'Name=db-instance-id,Values='+postgres.id+','+aurora.id);
});

test('missing targets have no operations and malformed or mismatched pins fail closed',async()=>{
  const empty=fixture({}, {'aws-targets.json':null});
  assert.deepEqual(await empty.ops.list(),[]);
  assert.equal(empty.history.length,0);
  for(const options of [{accountId:'bad'},{profile:'default'},{dbClusters:{foreign:cluster}},
    {dbClusters:{[postgres.id]:cluster}},{dbClusters:{[aurora.id]:'--foreign'}}]){
    const f=fixture(options);
    await assert.rejects(f.ops.list(),/설정/);
    assert.equal(f.history.length,0);
  }
  const wrong=fixture({accountId:'000000000000'});
  await assert.rejects(wrong.ops.list(),/계정/);
  assert.equal(wrong.history.length,1);
  const bad=fixture({}, {'monitor-targets.json':{ec2:'--instance-ids'}});
  await assert.rejects(bad.ops.list(),/설정/);
  assert.equal(bad.history.length,0);
});

test('only listed exact EC2 actions are submitted once with a fresh state and account check',async()=>{
  for(const action of ['start','stop','reboot']){
    const f=fixture();
    if(action==='start')f.state.instance.state='stopped';
    await assert.rejects(f.ops.run('ec2',action));
    await f.ops.list();
    const task=f.ops.run('ec2',action);
    await assert.rejects(f.ops.run('ec2',action));
    const reply=await task;
    assert.match(reply,/요청/);
    assert.ok(!reply.includes(ec2));
    assert.equal(f.history.filter(({args})=>args[0]==='sts').length,2);
    assert.equal(f.history.filter(({args})=>args[1]==='describe-instances').length,2);
    assert.equal(f.mutations.length,1);
    assert.deepEqual(f.mutations[0].slice(0,4),['ec2',action+'-instances','--instance-ids',ec2]);
    assert.ok(!f.mutations[0].includes('--force'));
    await assert.rejects(f.ops.run('ec2',action));
  }
});

test('arbitrary identifiers, unsupported actions and non-EBS stops never reach the CLI',async()=>{
  const f=fixture();
  f.state.instance.root='instance-store';
  const [entry]=await f.ops.list();
  assert.deepEqual(entry.actions,['reboot']);
  const before=f.history.length;
  for(const [key,action] of [[ec2,'stop'],[postgres.id,'snapshot'],['ec2','stop'],['ec2','snapshot'],
    ['ec2','__proto__'],['db0','start'],['db1','snapshot'],['db0','delete'],['db0',['snapshot']]])
    await assert.rejects(f.ops.run(key,action));
  assert.equal(f.history.length,before);
});

test('an intervening profile, state, account, owner or allowlist change cancels a reviewed action',async()=>{
  for(const edit of [
    f=>f.state.profile='other',f=>f.state.account='000000000000',f=>f.state.owner='000000000000',
    f=>f.state.instance.state='stopping',f=>f.state.instance.id='i-deadbeef',
    f=>f.files['monitor-targets.json'].ec2='i-deadbeef',f=>f.files['aws-targets.json'].databases.reverse()
  ]){
    const f=fixture();
    await f.ops.list();
    edit(f);
    await assert.rejects(f.ops.run('ec2','stop'));
    assert.equal(f.mutations.length,0);
  }
});

test('database snapshots bind to the approved instance and never infer a cluster from a member',async()=>{
  const f=fixture();
  await f.ops.list();
  const reply=await f.ops.run('db0','snapshot');
  assert.match(reply,/스냅샷 생성.*요청/);
  assert.ok(!reply.includes(postgres.id));
  assert.deepEqual(f.mutations[0].slice(0,5),['rds','create-db-snapshot','--db-instance-identifier',postgres.id,'--db-snapshot-identifier']);
  assert.match(f.mutations[0][5],/^captain-1700000000000-[a-f0-9]{8}$/);
  for(const edit of [{uid:'db-REPLACED'},{state:'deleting'},{engine:'mysql'},{cluster},{arn:arn+'db:other'}]){
    const g=fixture();
    await g.ops.list();
    Object.assign(g.state.db[0],edit);
    await assert.rejects(g.ops.run('db0','snapshot'));
    assert.equal(g.mutations.length,0);
  }
});

test('Aurora needs explicit cluster approval, matching immutable identity and live membership',async()=>{
  const options={accountId:account,dbClusters:{[aurora.id]:cluster}};
  const f=fixture(options);
  const row=(await f.ops.list())[2];
  assert.match(row.label,/클러스터/);
  assert.deepEqual(row.actions,['snapshot']);
  await f.ops.run(row.key,'snapshot');
  assert.deepEqual(f.mutations[0].slice(0,5),['rds','create-db-cluster-snapshot','--db-cluster-identifier',cluster,'--db-cluster-snapshot-identifier']);
  for(const edit of [{uid:'cluster-REPLACED'},{members:[]},{arn:'wrong'},{id:'other'},{state:'deleting'}]){
    const g=fixture(options);
    await g.ops.list();
    Object.assign(g.state.group,edit);
    await assert.rejects(g.ops.run('db1','snapshot'));
    assert.equal(g.mutations.length,0);
  }
});

test('partial failures, missing friendly labels and unexpected CLI replies cannot expose private identifiers',async()=>{
  const f=fixture({}, {'aws-targets.json':{profile,databases:[{id:postgres.id,engine:'postgres'}],labels:{ec2}}});
  f.state.fail='describe-instances';
  const list=await f.ops.list();
  assert.equal(list[0].state,'unknown');
  assert.deepEqual(list[0].actions,[]);
  assert.deepEqual(list[1].actions,['snapshot']);
  for(const value of [profile,arn,account,postgres.id,ec2,'private'])assert.ok(!JSON.stringify(list).includes(value));
  f.state.badAck=true;
  await assert.rejects(f.ops.run('db0','snapshot'),/처리 여부/);
  assert.equal(f.mutations.length,1);
  f.state.fail='stop-instances';
  await f.ops.list();
  await assert.rejects(f.ops.run('ec2','stop'),e=>/처리 여부/.test(e.message)&&!e.message.includes('private'));
});
