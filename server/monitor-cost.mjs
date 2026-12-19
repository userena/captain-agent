import {matchesProfile,profileHint} from './aws-targets.mjs';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const period = 6 * 3600 * 1000;
const day = 4 * period;
const iso = ms => new Date(ms).toISOString();
const date = ms => iso(ms).slice(0, 10);
const dollars = cents => '$' + (cents / 100).toFixed(2);
const valid = value => Number.isFinite(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER / 100;
const level = cents => cents >= 2500 ? 'critical' : 'warn';
const cadence = '기존 AWS 감시 범위만 하루 약 3회 분석하며 최대 24시간 늦을 수 있어요.';
const rule = '하루 수차례 갱신해요. 6시간 증가액이 $5 초과이고 이전 7일 중앙값의 3배 이상이면 경고해요.';
const anomalyName = 'AWS 비용 이상 탐지';
const billingName = '이번 달 예상 누적 요금';

// Restrict both the projection and the response. Never include CLI errors, ARNs,
// account IDs, resource names, monitor descriptions or credentials in a report.
async function query({run,profile}, args) {
  const {stdout} = await run('aws', [...args, '--region', 'us-east-1', '--profile', profile,
    '--output', 'json', '--no-cli-pager', '--no-cli-auto-prompt'], {
    cwd:process.platform === 'win32' ? process.env.SystemRoot : '/',
    shell:false, windowsHide:true, encoding:'utf8', timeout:10000, maxBuffer:256*1024,
    env:{...process.env, AWS_PAGER:'', AWS_CLI_AUTO_PROMPT:'off', AWS_IGNORE_CONFIGURED_ENDPOINT_URLS:'true',
      AWS_EC2_METADATA_DISABLED:'true', AWS_MAX_ATTEMPTS:'2'},
  });
  return JSON.parse(stdout);
}

async function anomalies(run, now) {
  const start = Math.floor(now / day) * day - 2 * day;
  const rows = await query(run, ['ce', 'get-anomalies', '--date-interval',
    'StartDate=' + date(start) + ',EndDate=' + date(now), '--max-items', '100',
    '--query', '{Anomalies:Anomalies[].{AnomalyId:AnomalyId,AnomalyEndDate:AnomalyEndDate,Feedback:Feedback,' +
      "Impact:{TotalImpact:Impact.TotalImpact,MaxImpact:Impact.MaxImpact}},More:contains(keys(@), 'NextToken')}"]);
  if (!Array.isArray(rows?.Anomalies)) throw new Error();
  const alerts = new Map();
  for (const item of rows.Anomalies) {
    if (!item || ['NO','PLANNED_ACTIVITY'].includes(item.Feedback)) continue;
    const ms = typeof item.AnomalyEndDate === 'string' ? Date.parse(item.AnomalyEndDate) : NaN;
    const total = item.Impact?.TotalImpact;
    const impact = total ?? item.Impact?.MaxImpact;
    if (!valid(impact) || !Number.isFinite(ms) || ms < start || ms > now) continue;
    const cents = Math.round(impact * 100);
    if (!cents) continue;
    const id = typeof item.AnomalyId === 'string' && item.AnomalyId ? item.AnomalyId : date(ms) + '/' + cents;
    const key = 'cost-anomaly-' + createHash('sha256').update(id).digest('hex').slice(0, 16);
    alerts.set(key, {key, label:'AWS 예상 요금 초과', target:anomalyName, at:iso(ms), level:level(cents),
      detail:date(ms) + ' UTC 기준 ' + (total == null ? '최대 초과액 ' : '예상 대비 누적 초과액 ') + dollars(cents) + '.'});
  }
  const findings = [...alerts.values()];
  const detail = '최근 3일 요금 초과 ' + findings.length + '건' + (rows.More ? ' · 일부 결과만 확인했어요. ' : '. ') +
    cadence + ' 초과액 $25 이상은 심각으로 표시해요.';
  return {source:{name:anomalyName, ok:!rows.More, detail}, findings};
}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

async function billing(run, now) {
  const month = Date.parse(date(now).slice(0, 7) + '-01T00:00:00Z');
  const start = Math.max(month, Math.floor(now / period) * period - 7 * day - period);
  // The total metric has Currency as its only dimension. No billing preferences
  // are changed, even if CloudWatch has never received any billing data.
  const rows = await query(run, ['cloudwatch', 'get-metric-statistics',
    '--namespace', 'AWS/Billing', '--metric-name', 'EstimatedCharges', '--dimensions', 'Name=Currency,Value=USD',
    '--start-time', iso(Math.min(start, now - 60000)), '--end-time', iso(now), '--period', '21600',
    '--statistics', 'Maximum', '--no-paginate', '--query', 'Datapoints[].{Timestamp:Timestamp,Maximum:Maximum}']);
  if (!Array.isArray(rows)) throw new Error();
  // CloudWatch returns unordered buckets. Gaps, corrections and monthly resets
  // must not be interpreted as six hours of spend.
  const points = new Map();
  for (const row of rows) {
    const ms = typeof row?.Timestamp === 'string' ? Date.parse(row.Timestamp) : NaN;
    if (!Number.isFinite(ms) || ms < start || ms > now || !valid(row.Maximum)) continue;
    points.set(ms, Math.max(points.get(ms) ?? 0, Math.round(row.Maximum * 100)));
  }
  const last = Math.max(...points.keys());
  if (!points.size || now - last > day) {
    const message = points.size ? '최근 24시간에 갱신된 자료가 없어요.' : '이번 달 자료가 없어요. 기존 CloudWatch 청구 지표가 필요해요.';
    return {source:{name:billingName, ok:false, detail:message + ' ' + rule}};
  }
  const amount = points.get(last), target = 'AWS 전체', at = iso(last);
  const signals = [{key:'cost', label:billingName, target, value:amount / 100, unit:'USD', at}];
  const findings = [];
  let trend = '직전 구간 자료가 없어요.';
  if (points.has(last - period)) {
    const delta = amount - points.get(last - period);
    trend = '직전 6시간 구간 대비 ' + (delta >= 0 ? '+' : '−') + dollars(Math.abs(delta)) + '.';
    const previous = [];
    for (let i = 1; i <= 28; i++) {
      const t = last - i * period;
      if (!points.has(t) || !points.has(t - period)) continue;
      const change = points.get(t) - points.get(t - period);
      if (change < 0) break;
      previous.push(change);
    }
    if (delta < 0) {
      trend += ' 누적액이 줄어 비교 기준을 다시 모아요.';
    } else if (previous.length < 4) {
      trend += ' 같은 달의 비교 구간 4개 이상이 필요해요.';
    } else {
      const baseline = median(previous);
      trend += ' 이전 ' + previous.length + '개 구간 중앙값 ' + dollars(baseline) + '.';
      if (delta > 500 && delta >= 3 * baseline) {
        findings.push({key:'cost-spike', label:'AWS 요금 급증', target, at,
          detail:trend + ' 이번 달 예상 누적 ' + dollars(amount) + '.', level:level(delta)});
      }
    }
  }
  return {source:{name:billingName, ok:true, detail:trend + ' ' + rule + ' 급증액 $25 이상은 심각해요.'}, signals, findings};
}

export function createMonitorCost({getProfile, profile, run = execute, now = Date.now}) {
  return async function collect() {
    const result = {sources:[], signals:[], findings:[]};
    const enabled = matchesProfile(await Promise.resolve().then(getProfile).catch(() => ''),profile);
    const time = now();
    const checks = [[anomalyName, anomalies, cadence], [billingName, billing, rule]];
    const entries = await Promise.all(checks.map(async ([name, read, guide]) => {
      if (!enabled) return {source:{name, ok:false, detail:profileHint}};
      try { return await read({run,profile}, time); }
      catch (error) {
        const issue = error?.code === 'ENOENT' ? 'PC에 AWS CLI가 필요해요.' : 'AWS 연결과 조회 권한을 확인해 주세요.';
        return {source:{name, ok:false, detail:issue + ' ' + guide}};
      }
    }));
    for (const {source, signals = [], findings = []} of entries) {
      result.sources.push(source);
      result.signals.push(...signals);
      result.findings.push(...findings);
    }
    result.findings.sort((a,b) => Number(b.level==='critical') - Number(a.level==='critical') || b.at.localeCompare(a.at));
    return result;
  };
}
