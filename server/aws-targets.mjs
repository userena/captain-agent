import {join} from 'node:path';

const text = (value,limit) => typeof value==='string' && value.length<=limit &&
  value.trim()===value && /^[\p{L}\p{N}][\p{L}\p{N} ._·()\-]*$/u.test(value);
const fields = (object,allowed) => !!object && typeof object==='object' && !Array.isArray(object) &&
  Object.keys(object).every(key=>allowed.includes(key));

export const setupHint = '노트북에서 .local/aws-targets.json의 AWS 프로필과 조회 대상을 설정한 뒤 서버를 다시 시작해 주세요.';
export const profileHint = 'PC 설정에서 감시 대상과 같은 AWS 프로필을 선택해 주세요.';
export const validProfile = name => typeof name==='string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.@+-]{0,127}$/.test(name);
export const matchesProfile = (actual,expected) => validProfile(expected) && actual===expected;
export const voiceKey = text => text.toLowerCase().replace(/[\s,.!?~]/gu,'');

// The only authority for allowed AWS resources is the local operator's file.
// Reject malformed or ambiguous entries as a unit. Never select a CLI default.
export function validateAwsTargets(raw) {
  if (!fields(raw,['profile','databases','labels']) || !validProfile(raw.profile)) return null;
  const {profile,databases=[],labels={}}=raw;
  if (!Array.isArray(databases) || databases.length>16 ||
      !fields(labels,['ec2','distribution','api']) || Object.values(labels).some(name=>!text(name,80))) return null;
  const validated=[],ids=new Set(),spoken=new Map();
  for(const item of databases) {
    if(!fields(item,['id','engine','name','aliases']))return null;
    const {id,engine,name=id,aliases=[]}=item;
    if(typeof id!=='string' || !/^[a-z][a-z0-9-]{0,62}$/.test(id) || /--|-$/.test(id) || ids.has(id) ||
      !['postgres','aurora-postgresql'].includes(engine) || !text(name,80) ||
      !Array.isArray(aliases) || aliases.length>12 || aliases.some(alias=>!text(alias,48)))return null;
    ids.add(id);
    for(const value of [id,name,...aliases]){
      const key=voiceKey(value);
      if(spoken.has(key) && spoken.get(key)!==id)return null;
      spoken.set(key,id);
    }
    validated.push({id,engine,name,aliases:[...aliases]});
  }
  const names=[...ids,labels.ec2??'EC2',labels.distribution??'CloudFront',labels.api??'API Gateway'];
  if(new Set(names).size!==names.length)return null;
  return {profile,databases:validated,labels:{...labels}};
}

export function readAwsTargets(dataDir,readJSON) {
  try {return validateAwsTargets(readJSON(join(dataDir,'aws-targets.json'),null));}
  catch {return null;}
}
