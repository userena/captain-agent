import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {readAwsTargets,matchesProfile,profileHint} from './aws-targets.mjs';

const execute=promisify(execFile),region='ap-northeast-2';
const invalid=()=>new Error('노트북의 AWS 운영 대상 설정을 확인한 뒤 서버를 다시 시작해 주세요.');
const unavailable=()=>new Error('대상이나 상태가 바뀌었어요. AWS 운영 목록을 다시 확인해 주세요.');
const unknown=()=>new Error('AWS 처리 여부를 확인하지 못했어요. 다시 요청하기 전에 콘솔에서 상태를 확인해 주세요.');
const accountId=v=>typeof v==='string'&&/^\d{12}$/.test(v);
const resourceId=v=>typeof v==='string'&&/^[a-z][a-z0-9-]{0,62}$/.test(v)&&!/--|-$/.test(v);
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const ec2States=['pending','running','shutting-down','terminated','stopping','stopped'];
const dbStates=['available','backing-up','creating','deleting','failed','maintenance','modifying','rebooting',
  'renaming','resetting-master-credentials','starting','stopped','stopping','storage-full','storage-optimization','upgrading'];
const one=(rows,predicate)=>{const matches=rows.filter(predicate);return matches.length===1?matches[0]:null};

function configuration(directory,readJSON){
  try{
    const aws=readAwsTargets(directory,readJSON);
    if(!aws)return null;
    const monitor=readJSON(join(directory,'monitor-targets.json'),{});
    const ops=readJSON(join(directory,'cloud-ops.json'),{});
    const {accountId:account,dbClusters={}}=ops;
    const {ec2}=monitor;
    if(!object(monitor)||ec2!==undefined&&(typeof ec2!=='string'||!/^i-(?:[a-f0-9]{8}|[a-f0-9]{17})$/.test(ec2))||
      !object(ops)||Object.keys(ops).some(k=>!['accountId','dbClusters'].includes(k))||
      account!==undefined&&!accountId(account)||!object(dbClusters)||
      Object.entries(dbClusters).some(([id,cluster])=>!resourceId(cluster)||
        !aws.databases.some(d=>d.id===id&&d.engine==='aurora-postgresql')))throw invalid();
    const hidden=[ec2,...aws.databases.map(d=>d.id),...Object.values(dbClusters)].filter(Boolean);
    const label=(value,fallback)=>value&&!/\d{12}|i-[0-9a-f]{8}/i.test(value)&&
      !hidden.some(id=>value.toLowerCase().includes(id))?value:fallback;
    const targets=aws.databases.map(({id,name,engine},i)=>{
      const cluster=Object.hasOwn(dbClusters,id)?dbClusters[id]:undefined;
      const fallback=(engine==='postgres'?'PostgreSQL ':'Aurora ')+(i+1);
      return {id,key:'db'+i,kind:'db',engine,cluster,label:label(name,fallback)+(cluster?' · Aurora 클러스터':'')};
    });
    if(ec2)targets.unshift({key:'ec2',kind:'ec2',id:ec2,label:label(aws.labels.ec2,'EC2')});
    return {profile:aws.profile,account,targets};
  }catch{throw invalid()}
}

// The caller obtains a Windows owner approval for each change. Pin the local
// allowlist, account and immutable DB resource IDs across the review interval.
export function createCloudOps({directory,getProfile,readJSON,run=execute,now=Date.now}){
  let config;
  try{config=configuration(directory,readJSON)}catch{/* A bad optional file must not disable the whole hub. */}
  const targets=config?.targets??[],pins=new Map(),offers=new Map();
  let account=config?.account,listing,writing=false;
  async function authorize(){
    if(!config||JSON.stringify(configuration(directory,readJSON))!==JSON.stringify(config))throw invalid();
    if(!matchesProfile(await getProfile(),config.profile))throw new Error(profileHint);
  }
  async function cli(args){
    const {stdout}=await run('aws',[...args,'--region',region,'--profile',config.profile,'--output','json',
      '--no-cli-pager','--no-cli-auto-prompt'],{
      shell:false,windowsHide:true,timeout:7000,maxBuffer:128*1024,encoding:'utf8',
      cwd:process.platform==='win32'?process.env.SystemRoot:'/',
      env:{...process.env,AWS_PAGER:'',AWS_CLI_AUTO_PROMPT:'off',AWS_MAX_ATTEMPTS:'1',
        AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',AWS_EC2_METADATA_DISABLED:'true'},
    });
    return stdout.trim()?JSON.parse(stdout):null;
  }
  async function inspect(selected){
    await authorize();
    const actual=await cli(['sts','get-caller-identity','--query','Account']).catch(()=>null);
    if(!accountId(actual)||account&&account!==actual)throw new Error('AWS 로그인과 등록한 계정을 확인해 주세요.');
    account=actual;
    const ec2=selected.find(t=>t.kind==='ec2'),db=selected.filter(t=>t.kind==='db');
    const clusters=[...new Set(db.map(t=>t.cluster).filter(Boolean))];
    const rows=args=>args?cli([...args,'--no-paginate']).then(v=>Array.isArray(v)?v:[]).catch(()=>[]):[];
    const [instances,databases,groups]=await Promise.all([
      rows(ec2&&['ec2','describe-instances','--instance-ids',ec2.id,'--query',
        'Reservations[].{owner:OwnerId,items:Instances[].{id:InstanceId,state:State.Name,root:RootDeviceType}}']),
      rows(db.length&&['rds','describe-db-instances','--filters','Name=db-instance-id,Values='+db.map(t=>t.id).join(','),'--query',
        'DBInstances[].{id:DBInstanceIdentifier,arn:DBInstanceArn,uid:DbiResourceId,state:DBInstanceStatus,engine:Engine,cluster:DBClusterIdentifier}']),
      rows(clusters.length&&['rds','describe-db-clusters','--filters','Name=db-cluster-id,Values='+clusters.join(','),'--query',
        'DBClusters[].{id:DBClusterIdentifier,arn:DBClusterArn,uid:DbClusterResourceId,state:Status,engine:Engine,members:DBClusterMembers[].DBInstanceIdentifier}'])
    ]);
    await authorize();
    const arn='arn:aws:rds:'+region+':'+account+':';
    return selected.map(({key,label,kind,id,engine,cluster})=>{
      const result={key,label,kind,state:'unknown',actions:[]};
      if(kind==='ec2'){
        const row=instances.length===1&&instances[0]?.owner===account&&instances[0]?.items?.length===1&&instances[0].items[0];
        if(row?.id!==id||!ec2States.includes(row.state))return result;
        result.state=row.state;
        if(row.root==='ebs'&&row.state==='stopped')result.actions=['start'];
        if(row.state==='running')result.actions=row.root==='ebs'?['stop','reboot']:['reboot'];
        return result;
      }
      const row=one(databases,d=>d?.id===id);
      if(row?.arn!==arn+'db:'+id||row.engine!==engine||!dbStates.includes(row.state))return result;
      result.state=row.state;
      if(row.state!=='available'||typeof row.uid!=='string'||!/^db-[A-Za-z0-9]+$/.test(row.uid))return result;
      let uid=row.uid;
      if(cluster){
        const group=one(groups,g=>g?.id===cluster);
        if(row.cluster!==cluster||group?.arn!==arn+'cluster:'+cluster||group.engine!==engine||group.state!=='available'||
           !Array.isArray(group.members)||!group.members.includes(id)||typeof group.uid!=='string'||!/^cluster-[A-Za-z0-9]+$/.test(group.uid))return result;
        uid+=':'+group.uid;
      }else if(engine!=='postgres'||row.cluster!=null)return result;
      if(!pins.has(key))pins.set(key,uid);
      if(pins.get(key)===uid)result.actions=['snapshot'];
      return result;
    });
  }

  async function list(){
    if(config===undefined)throw invalid();
    if(!targets.length)return [];
    if(writing)throw unavailable();
    if(!listing){
      offers.clear();
      listing=inspect(targets).then(items=>{
        for(const item of items)offers.set(item.key,new Set(item.actions));
        return items;
      }).finally(()=>{listing=undefined});
    }
    return structuredClone(await listing);
  }

  async function change(key,action){
    const target=targets.find(t=>t.key===key);
    if(!target||writing||listing||!offers.get(key)?.has(action))throw unavailable();
    writing=true;
    offers.delete(key);
    try{
      const [fresh]=await inspect([target]);
      if(!fresh.actions.includes(action))throw unavailable();
      const {id,cluster}=target;
      if(action==='snapshot'){
        const name='captain-'+now()+'-'+randomBytes(4).toString('hex');
        const args=cluster?['rds','create-db-cluster-snapshot','--db-cluster-identifier',cluster,'--db-cluster-snapshot-identifier',name,
          '--query','DBClusterSnapshot.[DBClusterIdentifier,DBClusterSnapshotIdentifier]']:
          ['rds','create-db-snapshot','--db-instance-identifier',id,'--db-snapshot-identifier',name,
          '--query','DBSnapshot.[DBInstanceIdentifier,DBSnapshotIdentifier]'];
        const ack=await cli(args).catch(()=>null);
        if(!Array.isArray(ack)||ack[0]!== (cluster??id)||ack[1]!==name)throw unknown();
        return fresh.label+' 스냅샷 생성을 요청했어요. 완료 여부는 AWS 콘솔에서 확인해 주세요.';
      }
      const args=['ec2',action+'-instances','--instance-ids',id];
      if(action!=='reboot')args.push('--query',action==='start'?'StartingInstances[].InstanceId':'StoppingInstances[].InstanceId');
      const ack=await cli(args).catch(()=>{throw unknown()});
      if(action!=='reboot'&&(!Array.isArray(ack)||ack.length!==1||ack[0]!==id))throw unknown();
      return fresh.label+' '+({start:'시작',stop:'중지',reboot:'재부팅'})[action]+' 요청을 보냈어요. 잠시 후 상태를 확인해 주세요.';
    }finally{writing=false}
  }
  return {list,run:change};
}
