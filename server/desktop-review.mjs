import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

const execute=promisify(execFile);
const powershell=win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const labels=new Map([['dot','ChatGPT Dot으로 보내기'],['computer','컴퓨터 유즈로 화면 조작하기'],['codex','Codex에 작업 맡기기'],
  ['dispatch','ChatGPT Dot에 아래 내용을 전달하고 접수되면 Codex가 실행합니다.'],
  ['operation','운영실 · 다음 작업 한 건을 실제로 실행합니다.'],
  ['call','Retell에 아래 정보를 보내 전화합니다. 발신 요금과 AI 사용료가 발생할 수 있습니다. 업체의 공개 번호와 요금을 확인하세요.']]);
// WScript uses Win32 MessageBox flags. Yes/No, question, second button
// (No) by default, topmost. Only the explicit Yes return value is accepted.
const script=[
  "$ErrorActionPreference='Stop'",
  '$reader=[IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.UTF8Encoding]::new($false,$true),$false)',
  '$message=$reader.ReadToEnd()',
  '$popup=New-Object -ComObject WScript.Shell',
  "$result=$popup.Popup($message,55,'Captain Agent | Wi-Fi',(4+32+256+4096))",
  '[Console]::Write($result)',
].join('\n');

function reviewText(text,caller,target){
  if(!labels.has(target)||typeof caller!=='string'||!caller.trim()||caller.length>160)return;
  if(typeof text!=='string'||!text.trim()||text.length>320||
    /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|\p{M}{3,}| {5,}/u.test(text))return;
  const ip=caller.startsWith('guest:')?caller.slice(6):'';
  const device=isIPv4(ip)?'이 기기 ('+ip+')':'이 Wi-Fi 기기';
  // Wrap long tokens ourselves so the operator can inspect the full request.
  const lines=text.match(/.{1,32}/gu);
  return [
    caller==='owner'?'노트북에서 요청했어요.':device+'에서 요청했어요.',
    labels.get(target),
    '',
    ...lines.map(line=>'    │ '+line),
    '',
    '이 작업 한 건을 허용하고 결과를 요청한 기기로 보낼까요?',
    '직접 요청한 내용만 승인하세요. 55초가 지나면 자동으로 거절돼요.',
  ].join('\r\n');
}

export function createDesktopReview({run=execute,now=Date.now}={}){
  let busy=false,recent=[];
  return async function review({target,text,caller,signal}={}){
    if(busy||signal?.aborted||(run===execute&&process.platform!=='win32'))return false;
    const message=reviewText(text,caller,target);
    if(!message)return false;
    const start=now();
    recent=recent.filter(item=>start-item.at<60_000);
    if(recent.length>=6||recent.filter(item=>item.caller===caller).length>=3)return false;
    recent.push({caller,at:start});
    busy=true;
    try{
      const popup=run(powershell,['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],
        {windowsHide:true,shell:false,signal,timeout:60_000,maxBuffer:4096});
      popup.child.stdin.on('error',()=>{});
      popup.child.stdin.end(Buffer.from(message,'utf8'));
      const {stdout}=await popup;
      return !signal?.aborted&&now()-start<60_000&&stdout.trim()==='6';
    }catch{return false}
    finally{busy=false}
  };
}
