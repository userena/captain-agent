import {randomBytes} from 'node:crypto';

const purposes={hours:'영업시간 문의',ask:'업체 문의',availability:'예약 가능 여부만 문의',book:'지정한 조건으로 예약 1건'};
const unavailable='전화 회선이 준비되지 않았어요. 노트북에서 한국 발신 설정을 확인해 주세요.';
const invalid='업체명과 한국 지역번호가 있는 공개 대표번호, 요청 내용을 다시 확인해 주세요.';
const minute=60000;
function field(value){
  if(typeof value!=='string'||!value.trim()||value.length>80||!value.isWellFormed()||
    /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}<>@{}\\/:;&=·]|(?:\d[ ()-]*){7}|카드번호|계좌|비밀|인증\s*(?:코드|번호)|password|token|api[ _-]?key|www\./iu.test(value))
    throw new Error(invalid);
  return value.trim().replace(/ +/g,' ');
}
export function businessCall(data,now=Date.now()){
  if(!data||typeof data!=='object'||Array.isArray(data)||typeof data.purpose!=='string'||!Object.hasOwn(purposes,data.purpose))throw new Error(invalid);
  const place=field(data.place);
  if(!/[\p{L}]/u.test(place)||typeof data.number!=='string')throw new Error(invalid);
  const domestic=data.number.replace(/^\+82/,'0');
  if(!/^0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4])[2-9]\d{6,7}$/.test(domestic))throw new Error(invalid);
  const call={place,number:'+82'+domestic.slice(1),purpose:data.purpose};
  if(call.purpose==='ask')call.ask=field(data.ask);
  if(['availability','book'].includes(call.purpose)){
    const {date,time,people}=data;
    if(typeof date!=='string'||!/^20\d\d-\d\d-\d\d$/.test(date)||typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
      throw new Error('예약 날짜와 시간을 확인해 주세요.');
    const at=Date.parse(date+'T'+time+':00+09:00');
    if(!Number.isFinite(at)||new Date(at+9*60*minute).toISOString().slice(0,10)!==date||at<=now)
      throw new Error('한국 시간으로 앞으로 다가올 예약 시간을 입력해 주세요.');
    Object.assign(call,{date,time});
    if(people!==undefined||call.purpose==='book'){
      if(!Number.isInteger(people)||people<1||people>99)throw new Error('예약 인원을 확인해 주세요.');
      call.people=people;
    }
  }
  if(Object.keys(data).some(k=>!Object.hasOwn(call,k)))throw new Error(invalid);
  return call;
}
function describe(c){
  return ['업체 '+c.place,'공개 대표번호 '+c.number,purposes[c.purpose],c.ask,c.date&&c.date+' '+c.time+' 한국 시간',
    c.people&&c.people+'명','최대 3분 · 유료 발신 1회 · 결제 및 조건 변경 금지'].filter(Boolean).join(' · ');
}
function summary(value){
  if(typeof value!=='string')return '';
  return value.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|(?:\+?\d[\s().-]*){7,}/giu,'[비공개]')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu,' ').trim().slice(0,450);
}

// The tablet gets an opaque local receipt. Provider IDs, phone numbers and
// credentials never enter the poll URL, conversation prompt or reply files.
export function createCalls({provider,enabled=false,review,now=Date.now}){
  const jobs=new Map();
  let reviewing=false,lastStart=-Infinity;
  const ready=()=>enabled===true&&provider?.ready===true;
  function prune(){
    for(const [key,j] of jobs)if(j.at<=now()-15*minute)jobs.delete(key);
  }
  async function result(job){
    if(job.final)return job.final;
    if(job.pending)return job.pending;
    if(job.last&&now()-job.last.at<5000)return job.last.value;
    const read=async()=>{
      let status;
      try{status=await provider.status(job.providerId)}catch{return {state:'calling',reply:'통화 결과를 다시 확인하고 있어요.'}}
      if(status.state==='failed')return job.final={state:'failed',reply:'통화가 성사되지 않았어요. 예약 확정 여부는 확인되지 않았어요.'};
      if(status.state==='ended'){
        const report=summary(status.summary);
        if(report)return job.final={state:'ended',reply:'통화가 끝났어요. 통화 요약입니다. '+report};
        job.ended??=now();
        if(now()-job.ended>=45000)return job.final={state:'ended',reply:'통화가 종료됐지만 요약을 받지 못했어요. 예약 여부는 확인되지 않았어요.'};
        return {state:'calling',reply:'통화가 끝나서 요약을 기다리고 있어요.'};
      }
      return {state:'calling',reply:'발신 요청의 결과를 확인하고 있어요.'};
    };
    job.pending=read().then(value=>{job.last={value,at:now()};return value}).finally(()=>{delete job.pending});
    return job.pending;
  }
  return async function calls(data,{caller,secure,authorized,signal}){
    if(data.op==='status')return {ready:ready(),secure};
    if(!secure||!caller||signal.aborted||!await authorized())throw new Error('노트북 또는 집 Wi-Fi의 HTTPS 연결을 확인해 주세요.');
    prune();
    if(data.op==='result'){
      const job=jobs.get(data.id);
      if(!job||job.caller!==caller)throw new Error('이 기기에서 요청한 통화 기록을 찾을 수 없어요.');
      return result(job);
    }
    if(data.op!=='start'||!ready())throw new Error(unavailable);
    const call=businessCall(data.call,now());
    if(reviewing||now()-lastStart<4*minute)throw new Error('최근 전화 요청이 있어요. 중복 발신을 막기 위해 4분간 기다려 주세요.');
    reviewing=true;
    try{
      if(!await review({target:'call',caller,text:describe(call),signal}))throw new Error('노트북에서 통화가 승인되지 않아 발신하지 않았어요.');
      if(signal.aborted||!await authorized()||signal.aborted||!ready())throw new Error('연결이 끊겨 발신을 중단했어요.');
      businessCall(call,now());
      const id=randomBytes(16).toString('hex');
      const key=randomBytes(20).toString('hex');
      lastStart=now();
      let providerId;
      try{providerId=await provider.start(call,key)}catch{/* A transport failure can follow a successful dial. */}
      if(!providerId)throw new Error('발신 여부를 확인할 수 없어요. 다시 요청하지 말고 노트북에서 통화 내역을 확인해 주세요.');
      jobs.set(id,{caller,at:now(),providerId});
      return {id,state:'calling',reply:'업체에 전화하도록 요청했어요. 통화 결과를 확인할게요.'};
    }finally{reviewing=false}
  };
}
