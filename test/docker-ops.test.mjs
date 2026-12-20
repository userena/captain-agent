import test from 'node:test';
import assert from 'node:assert/strict';
import {basename,win32} from 'node:path';
import {createDockerOps} from '../server/docker-ops.mjs';

const id='a'.repeat(64),other='b'.repeat(64);
const bind={Type:'bind',Source:'/mnt/c/Users/example/project/config',Destination:'/app/config',RW:false};
const volume={Type:'volume',Source:'/var/lib/docker/volumes/db_data/_data',Destination:'/data',RW:true,Driver:'local'};
const prefix=['--distribution','Ubuntu','--user','root','--exec','/usr/bin/env','-i',
  'HOME=/nonexistent','PATH=/usr/bin:/bin','/usr/bin/docker','--host','unix:///var/run/docker.sock'];
function fixture(config={distro:'Ubuntu',useRoot:true,containers:[id]}){
  const item=[id,'exited','first',[{...bind},{...volume}],false,false,null,[],null,null,null,null,'','private','bridge',''];
  const calls=[],writes=[],state={item,config,counts:[4,0,0,4]};
  async function run(file,args,opts){
    calls.push({file,args,opts});
    const [op,sub,...rest]=args.slice(prefix.length);
    if(state.fail===op||state.fail===sub)throw new Error('private '+id);
    if(op==='info')return {stdout:JSON.stringify(state.counts)};
    if(sub==='inspect'){
      state.onInspect?.();
      return {stdout:JSON.stringify(item)};
    }
    writes.push([op,sub,...rest]);
    if(!state.stale){item[1]=sub==='stop'?'exited':'running';item[2]+='next'}
    return {stdout:(state.ack??id)+'\n'};
  }
  const ops=createDockerOps({directory:'mock',run,readJSON:path=>{
    assert.equal(basename(path),'docker.json');
    return state.config;
  }});
  return {ops,calls,writes,state,item};
}

test('disabled or invalid registrations cannot reach WSL',async()=>{
  const valid={distro:'Ubuntu',useRoot:true,containers:[id]};
  for(const config of [null,{}, {...valid,useRoot:false},{...valid,distro:'Other'},{...valid,cmd:'exec'},
    ...[[],[id,id],[id.slice(0,12)],[id+';'],[null]].map(containers=>({...valid,containers}))]){
    const f=fixture(config);
    assert.deepEqual(await f.ops.list(),[]);
    await assert.rejects(f.ops.run('docker','dockerCheck'));
    assert.deepEqual(f.calls,[]);
  }
});

test('only generic labels, opaque keys and counts leave the hub, fixed engine and exact IDs only',async()=>{
  const f=fixture();
  const [engine,row]=await f.ops.list();
  assert.deepEqual(engine,{key:'docker',kind:'docker',label:'Docker 엔진',state:'running',actions:['dockerCheck']});
  assert.match(row.key,/^ct[a-f0-9]{12}$/);
  assert.deepEqual(row,{key:row.key,kind:'docker',label:'컨테이너 1',state:'exited',actions:['containerStart']});
  assert.doesNotMatch(JSON.stringify(row),/example|db_data|a{12}/);
  assert.match(await f.ops.run('docker','dockerCheck'),/전체 4개.*중지 4개/);
  row.actions.push('containerRestart');
  for(const [key,action] of [[id,'containerStart'],[row.key,'containerRestart'],[row.key,'exec'],['docker','pull']]){
    await assert.rejects(f.ops.run(key,action));
  }
  assert.match(await f.ops.run(row.key,'containerStart'),/실행/);
  await assert.rejects(f.ops.run(row.key,'containerStart'));
  for(const action of ['containerRestart','containerStop']){
    const [,next]=await f.ops.list();
    assert.deepEqual(next.actions,['containerStop','containerRestart']);
    await f.ops.run(next.key,action);
  }
  assert.deepEqual(f.writes,[['container','start',id],['container','restart','--timeout','10',id],
    ['container','stop','--timeout','10',id]]);
  for(const {file,args,opts} of f.calls){
    assert.equal(win32.basename(file),'wsl.exe');
    assert.ok(win32.isAbsolute(file));
    assert.deepEqual(args.slice(0,prefix.length),prefix);
    assert.equal(opts.shell,false);
    assert.equal(opts.windowsHide,true);
    assert.ok(opts.timeout&&opts.maxBuffer);
    assert.equal(opts.env.WSLENV,undefined);
    assert.equal(opts.env.DOCKER_HOST,undefined);
    if(args.includes('inspect')){
      assert.equal(args.at(-1),id);
      assert.doesNotMatch(args.at(-2),/\.Env|\.Name|\.Image|\.Labels/);
    }
  }
});

test('reinspect and refuse changed identities, unsafe host access, transient states and changed registrations',async()=>{
  const changes=[row=>row[0]=other,row=>row[1]='paused',row=>row[2]='changed',row=>row[4]=true,
    row=>row[5]=true,row=>row[6]=['SYS_ADMIN'],row=>row[7]=[{}],row=>row[11]=['apparmor=unconfined'],
    row=>row[12]='host',row=>row[14]='host',row=>row[3][0].RW=true,row=>row[3][1].Driver='remote',
    ...['/','/etc','/var/run/docker.sock','/mnt/c/Users/name/.ssh','/mnt/c/project/docker.sock',
      '/mnt/c/project/../run','/mnt/c/Windows/System32'].map(source=>row=>row[3][0].Source=source)];
  for(const change of changes){
    const f=fixture();
    const [,row]=await f.ops.list();
    change(f.item);
    await assert.rejects(f.ops.run(row.key,'containerStart'));
    assert.deepEqual(f.writes,[]);
    // A completed state cycle needs a fresh review, unlike a blocked mount.
    assert.deepEqual((await f.ops.list())[1].actions,f.item[2]==='changed'?['containerStart']:[]);
  }
  const f=fixture(),[,row]=await f.ops.list();
  f.state.onInspect=()=>{f.state.config.containers=[other]};
  await assert.rejects(f.ops.run(row.key,'containerStart'));
  assert.deepEqual(f.writes,[]);
});

test('invalid Docker counts, failed calls, wrong acknowledgement and stale states never claim success',async()=>{
  for(const patch of [{fail:'info'},{counts:[1,0,0,0]},{counts:['private',0,0,0]}]){
    const f=fixture();Object.assign(f.state,patch);
    assert.equal((await f.ops.list())[0].state,'unavailable');
    await assert.rejects(f.ops.run('docker','dockerCheck'),e=>!/private|a{64}/.test(e.message));
  }
  for(const patch of [{fail:'start'},{ack:other},{stale:true}]){
    const f=fixture(),[,row]=await f.ops.list();Object.assign(f.state,patch);
    await assert.rejects(f.ops.run(row.key,'containerStart'),e=>/확인/.test(e.message)&&!/private|a{64}|b{64}/.test(e.message));
  }
});

test('a concurrent catalog refresh cannot rebind a review to a later start time',async()=>{
  for(const changed of [true,false]){
    const f=fixture();
    f.item[1]='running';
    const [,reviewed]=await f.ops.list();
    if(changed)f.item[2]='new-start';
    const refresh=f.ops.list();
    const approval=f.ops.run(reviewed.key,'containerRestart',reviewed);
    const [,latest]=await refresh;
    assert.deepEqual(reviewed,latest);
    assert.notEqual(reviewed,latest);
    assert.doesNotMatch(JSON.stringify([reviewed,latest]),/new-start|first/);
    if(changed)await assert.rejects(approval);
    else assert.match(await approval,/재시작/);
    assert.equal(f.writes.length,changed?0:1);
    await assert.rejects(f.ops.run(latest.key,'containerRestart',latest));
  }
});

test('only the server-issued row from the same provider pins a review',async()=>{
  const f=fixture(),otherProvider=fixture();
  const [,row]=await f.ops.list(),[,foreign]=await otherProvider.ops.list();
  for(const copy of [structuredClone(row),foreign,null]){
    await assert.rejects(f.ops.run(row.key,'containerStart',copy));
  }
  assert.deepEqual(f.writes,[]);
  await f.ops.run(row.key,'containerStart');
  assert.equal(f.writes.length,1);
});
