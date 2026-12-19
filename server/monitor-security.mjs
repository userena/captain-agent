import {matchesProfile,profileHint} from './aws-targets.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const seoul = 'ap-northeast-2';
const global = 'us-east-1';
// The global sign-in endpoint can record IAM and root logins in different regions.
// https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html
const signInRegions = ['us-east-2','us-west-2','eu-north-1','ap-southeast-2'];
const iso = ms => new Date(ms).toISOString();
const eventId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const guardId = /^[a-f0-9]{32}$/i;
const guardName = 'GuardDuty · 서울';
const unavailable = '조회하지 못했어요. PC의 AWS CLI, AWS 로그인과 조회 권한을 확인해 주세요.';

const rules = new Map();
function watch(service, events, label, level='warn') {
  for (const event of events.split(' ')) rules.set(service+'.amazonaws.com/'+event,{label,level});
}
watch('cloudtrail','StopLogging DeleteTrail','감사 로그 중지 또는 추적 삭제','critical');
watch('cloudtrail','DeleteEventDataStore StopEventDataStoreIngestion','감사 이벤트 저장 또는 수집 중지','critical');
watch('cloudtrail','UpdateTrail PutEventSelectors','감사 기록 설정 변경');
watch('config','StopConfigurationRecorder DeleteConfigurationRecorder DeleteDeliveryChannel','구성 기록 중지 또는 전송 설정 삭제','critical');
watch('guardduty','DeleteDetector','위협 탐지기 삭제','critical');
watch('guardduty','UpdateDetector','위협 탐지 설정 변경');
watch('securityhub','DisableSecurityHub DisableSecurityHubV2','보안 허브 비활성화','critical');
watch('securityhub','BatchDisableStandards','보안 표준 비활성화');
watch('iam','DeactivateMFADevice DeleteVirtualMFADevice','다중 인증 장치 해제 또는 삭제','critical');
watch('iam','CreateUser CreateLoginProfile UpdateLoginProfile','사용자 생성 또는 로그인 설정 변경');
watch('iam','CreateAccessKey UpdateAccessKey','액세스 키 생성 또는 상태 변경');
watch('iam','AddUserToGroup AttachUserPolicy AttachGroupPolicy AttachRolePolicy PutUserPolicy PutGroupPolicy PutRolePolicy','사용자 또는 역할 권한 변경');
watch('iam','UpdateAssumeRolePolicy','역할 신뢰 정책 변경');
watch('iam','CreatePolicyVersion SetDefaultPolicyVersion','권한 정책 버전 변경');
watch('iam','DeleteAccountPasswordPolicy UpdateAccountPasswordPolicy','계정 암호 정책 변경');

const names = ['ConsoleLogin',...Array.from(rules.keys(),key=>key.split('/')[1])];
// Restrict the CLI projection before parsing the nested event JSON, which may contain PII.
const trailQuery = `{Events:Events[?contains(\`${JSON.stringify(names)}\`,EventName)].{EventId:EventId,EventName:EventName,EventSource:EventSource,EventTime:EventTime,CloudTrailEvent:CloudTrailEvent},Partial:NextToken!=\`null\`}`;

async function query({run,profile},region,args,projection) {
  const env = {AWS_PAGER:'',AWS_CLI_AUTO_PROMPT:'off',AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',
    AWS_EC2_METADATA_DISABLED:'true',AWS_MAX_ATTEMPTS:'2'};
  for (const key of ['PATH','PATHEXT','SystemRoot','WINDIR','HOME','USERPROFILE','APPDATA','LOCALAPPDATA',
    'TEMP','TMP','TMPDIR','LANG','AWS_CONFIG_FILE','AWS_SHARED_CREDENTIALS_FILE']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  const {stdout} = await run('aws',[...args,'--region',region,'--profile',profile,'--output','json',
    '--no-cli-pager','--no-cli-auto-prompt','--query',projection],{
    env, shell:false, windowsHide:true, encoding:'utf8', timeout:10000, maxBuffer:2*1024*1024,
    cwd:process.platform==='win32'?process.env.SystemRoot:'/',
  });
  return JSON.parse(stdout);
}

function readEvent(item,region,start,end) {
  const {EventName:name,EventSource:source,EventId:id,EventTime:time} = item;
  const login = name==='ConsoleLogin' && source==='signin.amazonaws.com';
  const rule = rules.get(source+'/'+name);
  if (!login && (!rule || signInRegions.includes(region))) return;
  const ms = typeof time==='string' ? Date.parse(time) : NaN;
  if (!Number.isFinite(ms) || typeof id!=='string' || !eventId.test(id)) throw new Error();
  if (ms<start || ms>end) return;
  const record = JSON.parse(item.CloudTrailEvent);
  if (!record || typeof record!=='object' || Array.isArray(record) ||
    (record.eventID && record.eventID!==id) || (record.eventSource && record.eventSource!==source) ||
    (record.eventName && record.eventName!==name)) throw new Error();
  const at = iso(ms);
  if (login && record.responseElements?.ConsoleLogin==='Failure') return {id,at,failure:true};
  if (record.errorCode || record.errorMessage || record.responseElements?.errorCode || record.responseElements?.errorMessage) return;
  const key = 'trail:'+id;
  if (login) {
    if (record.responseElements?.ConsoleLogin!=='Success' || record.userIdentity?.type!=='Root') return;
    return {key,at,level:'warn',label:'루트 계정 콘솔 로그인',target:'AWS 콘솔',detail:'계정 소유자가 직접 로그인했는지 확인해 주세요.'};
  }
  const target = region===seoul ? 'AWS 서울' : 'AWS 미국 동부 · 버지니아';
  const change = name==='UpdateDetector' && record.requestParameters?.enable===false
    ? {label:'위협 탐지기 비활성화',level:'critical'} : rule;
  return {key,at,target,...change,detail:'변경 요청이 기록됐어요. 승인한 작업인지 확인해 주세요.'};
}

async function trail(run,region,start,end) {
  const events = [];
  try {
    const filter = signInRegions.includes(region) ? 'AttributeKey=EventName,AttributeValue=ConsoleLogin' :
      'AttributeKey=ReadOnly,AttributeValue=false';
    const page = await query(run,region,['cloudtrail','lookup-events','--lookup-attributes',filter,
      '--start-time',iso(start),'--end-time',iso(end),'--page-size','50','--max-items','100'],trailQuery);
    if (!Array.isArray(page.Events)) throw new Error();
    let partial = !!(page.Partial || page.NextToken);
    for (const item of page.Events) {
      try {
        const event = readEvent(item,region,start,end);
        if (event) events.push(event);
      } catch { partial=true; }
    }
    return {events,partial};
  } catch { return {events,failed:true}; }
}

function trailSource(name,results) {
  const failed = results.filter(result=>result.failed).length;
  const partial = results.some(result=>result.partial);
  const notes = ['최근 15분의 확인 신호이며 침입이 확정된 것은 아니에요.'];
  if (failed) notes.push(`${results.length}개 리전 중 ${failed}곳을 조회하지 못했어요. AWS 로그인과 조회 권한을 확인해 주세요.`);
  if (partial) notes.push('조회 한도 또는 기록 형식 때문에 일부 이벤트가 빠졌어요.');
  return {name,ok:!failed && !partial,detail:notes.join(' ')};
}

async function trails(run,start,end) {
  const results = [];
  const regions = [seoul,global,...signInRegions];
  // Limit local CLI processes, especially while other monitoring collectors run.
  for (let i=0;i<regions.length;i+=2) {
    results.push(...await Promise.all(regions.slice(i,i+2).map(region=>trail(run,region,start,end))));
  }
  const sources = [trailSource('CloudTrail · 서울',results.slice(0,1)),trailSource('CloudTrail · 글로벌',results.slice(1))];
  const unique = new Map(), failures = new Map();
  for (const {events} of results) for (const event of events) {
    if (event.failure) failures.set(event.id,event);
    else unique.set(event.key,event);
  }
  const findings = [...unique.values()];
  if (failures.size>=3) {
    const latest = [...failures.values()].sort((a,b)=>b.at.localeCompare(a.at)||a.id.localeCompare(b.id))[0];
    findings.push({key:'login:'+latest.id,at:latest.at,label:'콘솔 로그인 실패 반복',target:'AWS 콘솔',level:'warn',
      detail:`최근 15분간 로그인 실패가 ${failures.size}건 기록됐어요. 여러 사용자의 시도가 포함될 수 있어요.`});
  }
  return {sources,findings};
}

async function guardDuty(run,start,end) {
  const guard = (op,args,fields) => query(run,seoul,['guardduty',op,...args],fields);
  const result = (ok,detail,findings=[]) => ({sources:[{name:guardName,ok,detail}],findings});
  try {
    const {DetectorIds} = await guard('list-detectors',['--no-paginate'],'{DetectorIds:DetectorIds}');
    if (!Array.isArray(DetectorIds)) throw new Error();
    if (!DetectorIds.length) return result(false,'서울에 기존 탐지기가 없어 탐지 결과를 조회하지 않았어요.');
    const id = DetectorIds[0];
    if (typeof id!=='string' || !guardId.test(id)) throw new Error();
    const args = ['--detector-id',id];
    const {Status} = await guard('get-detector',args,'{Status:Status}');
    if (Status==='DISABLED') return result(false,'기존 탐지기가 꺼져 있어 탐지 결과를 조회하지 않았어요.');
    if (Status!=='ENABLED') throw new Error();
    const criteria = {Criterion:{'service.archived':{Equals:['false']},severity:{GreaterThanOrEqual:4},
      updatedAt:{GreaterThanOrEqual:start,LessThanOrEqual:end}}};
    const {FindingIds} = await guard('list-findings',[...args,'--finding-criteria',JSON.stringify(criteria),
      '--sort-criteria',JSON.stringify({AttributeName:'severity',OrderBy:'DESC'}),'--page-size','10','--max-items','10'],
      '{FindingIds:FindingIds}');
    if (!Array.isArray(FindingIds)) throw new Error();
    const ids = new Set(FindingIds.slice(0,10));
    if ([...ids].some(value=>typeof value!=='string' || !guardId.test(value))) throw new Error();
    const findings = [];
    let partial = FindingIds.length>10;
    if (ids.size) {
      const {Findings} = await guard('get-findings',[...args,'--finding-ids',...ids],
        '{Findings:Findings[].{Id:Id,Severity:Severity,UpdatedAt:UpdatedAt,Archived:Service.Archived}}');
      if (!Array.isArray(Findings)) throw new Error();
      for (const item of Findings) {
        const {Id,Severity:score,UpdatedAt,Archived} = item;
        if (!ids.delete(Id) || Archived===true) continue;
        const ms = typeof UpdatedAt==='string' ? Date.parse(UpdatedAt) : NaN;
        if (Archived!==false || !Number.isFinite(score) || score<1 || score>10 || !Number.isFinite(ms)) {
          partial=true;
          continue;
        }
        if (score<4 || ms<start || ms>end) continue;
        const severity = score>=9?'심각':score>=7?'높음':'중간';
        findings.push({key:'guard:'+Id,at:iso(ms),label:'GuardDuty 위험도 '+severity,target:guardName,
          level:score>=9?'critical':'warn',detail:`위험도 ${score.toFixed(1)}점의 탐지 신호예요. AWS에서 발생 경위를 확인해 주세요.`});
      }
    }
    if (partial || ids.size) return result(false,'일부 탐지 결과를 확인하지 못했어요. AWS에서 전체 목록을 확인해 주세요.',findings);
    return result(true,'최근 15분간 갱신된 미보관 항목 중 위험도 4점 이상을 최대 10건 확인해요. 탐지 결과만으로 침입을 확정할 수 없어요.',findings);
  } catch (error) {
    const subscription = [error?.code,error?.stderr,error?.message].some(value =>
      typeof value==='string' && /\bSubscriptionRequiredException\b/.test(value));
    return result(false,subscription ? 'GuardDuty 구독이 필요해 탐지 결과를 조회할 수 없어요.' : unavailable);
  }
}

export function createMonitorSecurity({getProfile,profile,run=execute,now=Date.now}) {
  let pending;
  async function collect() {
    if (!matchesProfile(await getProfile(),profile)) return {sources:[{name:'AWS 보안',ok:false,detail:profileHint}],findings:[]};
    const end = now(), start = end-15*60000;
    const client = {run,profile};
    const [trail,duty] = await Promise.all([trails(client,start,end),guardDuty(client,start,end)]);
    const sources = [...trail.sources,...duty.sources];
    const findings = [...trail.findings,...duty.findings]
      .sort((a,b)=>Number(b.level==='critical')-Number(a.level==='critical') || b.at.localeCompare(a.at));
    if (findings.length>50) sources.push({name:'보안 알림 한도',ok:false,
      detail:'알림이 많아 위험도와 발생 시각을 기준으로 50건만 표시해요. AWS에서 전체 기록을 확인해 주세요.'});
    return {sources,findings:findings.slice(0,50)};
  }
  return async () => pending ??= collect().finally(()=>{pending=undefined;});
}
