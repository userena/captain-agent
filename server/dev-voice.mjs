import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';

const root=dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const modes=new Map([
  ['check','개발 환경 점검'],['privacy','깃 기록의 민감 정보 검사'],['test','전체 테스트'],
  ['windows','윈도우 테스트'],['linux','우분투 테스트'],['docker','도커 테스트'],
]);
const answer=reply=>({type:'answer',reply});
const guidance='정해진 개발 명령만 실행해요. “개발 환경 점검해 줘”, “터미널에서 전체 테스트 돌려 줘”처럼 말해 주세요.';
const restricted='노트북 또는 집에서 직접 등록한 기기의 HTTPS 화면에서 요청해 주세요.';
const agents=new Map([['codexCli','코덱스'],['geminiCli','제미나이'],['agyCli','안티그래비티']]);

function summary(mode,output){
  const counts=[];
  for(const line of output.split(/\r?\n/)){
    const match=/^(Windows|Ubuntu|Docker) · (\d{1,7})개 통과(?: · (\d{1,7})개 제외 · 0개 실패)?$/.exec(line);
    if(!match)continue;
    const name={Windows:'윈도우',Ubuntu:'우분투',Docker:'도커'}[match[1]];
    counts.push(name+' '+match[2]+'개 통과'+(Number(match[3])?' · '+match[3]+'개 제외':''));
  }
  if(mode==='check'){
    const https=output.includes('HTTPS 승인 필요')?' 외부 접속용 HTTPS는 아직 승인이 필요해요.':'';
    return '개발 환경 점검을 통과했어요.'+https;
  }
  return modes.get(mode)+'를 통과했어요.'+(counts.length?' '+counts.join(', ')+'.':'');
}

export function createDevVoice({dev,openCli,execute=promisify(execFile),now=Date.now}){
  let active,last,lastTest,opened;
  return async function command(mode,{local,pairedSecure,allowed,defer}){
    if(mode==='help')return answer(guidance);
    if((!local&&!pairedSecure)||!await allowed())return answer(restricted);
    if(agents.has(mode)||mode==='terminal'||mode==='ubuntu'){
      if(!local&&agents.has(mode))return answer('에이전트 터미널은 노트북에서 직접 열어 주세요.');
      if(!local)return {type:'panel',panel:'dev',task:{op:mode}};
      if(opened?.mode===mode&&now()-opened.at<4000)return answer('이미 터미널 열기를 요청했어요.');
      opened={mode,at:now()};
      try{
        if(!agents.has(mode))return {type:'action',reply:(await dev({op:mode})).reply};
        await openCli(mode);
        return {type:'action',reply:agents.get(mode)+' 터미널 열기를 요청했어요. 로그인 안내가 뜨면 직접 확인해 주세요.'};
      }
      catch{return answer('터미널을 열지 못했어요. 개발 도구와 등록한 프로젝트 폴더를 확인해 주세요.')}
    }
    if(active)return answer('지금 팡팡이 '+modes.get(active.mode)+' 진행 중이에요. '+Math.floor((now()-active.at)/1000)+'초 지났어요.');
    if(mode==='status')return answer(lastTest?.reply??'아직 음성이나 채팅으로 시작한 테스트가 없어요.');
    if(!modes.has(mode))return answer(guidance);
    if(last?.mode===mode&&now()-last.at<4000)return answer(last.reply);
    const test=mode!=='check'&&mode!=='privacy';
    active={mode,at:now()};
    const run=async()=>{
      let reply;
      try{
        const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
          /^(?:PATH|PATHEXT|COMSPEC|SystemRoot|windir|SystemDrive|ProgramFiles(?:\(x86\))?|ProgramData|TEMP|TMP|TMPDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|LANG|LC_ALL|CODEX_APP_RUNTIME_CLI_PATH)$/i.test(key)));
        const {stdout}=await execute(process.execPath,[join(root,'tools','dev.mjs'),mode],{
          cwd:root,shell:false,windowsHide:true,env,maxBuffer:128*1024,timeout:35*60*1000,
        });
        reply=summary(mode,stdout);
      }catch{
        reply=modes.get(mode)+'에 실패했어요. 노트북에서 pang '+mode+' 명령으로 확인해 주세요.';
      }finally{
        last={mode,reply,at:now()};
        if(test)lastTest=last;
        active=null;
      }
      return answer(reply);
    };
    if(!test)return run();
    if(!defer){
      void run();
      return answer('팡팡이 '+modes.get(mode)+'를 시작했어요. “테스트 진행 상황 알려줘”로 결과를 확인할 수 있어요.');
    }
    try{
      const receipt=defer(run,'dev-test');
      return {...receipt,reply:'팡팡이 '+modes.get(mode)+'를 시작했어요. 끝나면 결과를 알려 드릴게요.'};
    }catch(error){
      active=null;
      throw error;
    }
  };
}
