import {execFile} from 'node:child_process';
import {readFile,stat} from 'node:fs/promises';
import {basename,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const worker=fileURLToPath(new URL('./screen-transcribe.py',import.meta.url));
const maxBytes=16000*2*20;

function decode(audio){
  const invalid=new Error('음성은 20초 이내의 16kHz 모노 PCM16 형식이어야 해요.');
  if(typeof audio!=='string'||!audio.length||audio.length>4*Math.ceil(maxBytes/3)||audio.length%4)throw invalid;
  const pcm=Buffer.from(audio,'base64');
  if(pcm.length>maxBytes||pcm.length%2||pcm.toString('base64')!==audio)throw invalid;
  return pcm;
}

// Count 20 ms frames with audible variation. Ignore DC bias and isolated clicks.
function audible(pcm){
  let voiced=0;
  for(let frame=0;frame+640<=pcm.length;frame+=640){
    let sum=0,squares=0;
    for(let i=frame;i<frame+640;i+=2){
      const sample=pcm.readInt16LE(i);
      sum+=sample;
      squares+=sample*sample;
    }
    if(squares/320-(sum/320)**2>=64**2&&++voiced>=6)return true;
  }
  return false;
}

export function createScreenSpeech({directory,read=readFile,inspect=stat,run=execFile,now=Date.now}){
  const cwd=resolve(directory,'screen-speech');
  let busy=false,starts=[];
  async function interpreter(){
    try{
      const {python}=JSON.parse((await read(join(cwd,'python.json'),'utf8')).replace(/^\uFEFF/,''));
      if(!isAbsolute(python)||!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(basename(python)))return null;
      const [model,...files]=await Promise.all([join(cwd,'ggml-small-q5_1.bin'),python,worker,
        join(cwd,'deps/numpy/__init__.py'),join(cwd,'deps/pywhispercpp/model.py'),
        join(cwd,'deps/pywhispercpp-1.5.1.dist-info/METADATA')].map(file=>inspect(file)));
      return model.isFile()&&model.size===190085487&&files.every(file=>file.isFile()&&file.size>0)?python:null;
    }catch{return null}
  }
  return async function screenSpeech(data,{signal}={}){
    signal?.throwIfAborted();
    if(data?.op==='status')return {ready:!!await interpreter()};
    if(data?.op!=='transcribe'||!['ko-KR','en-US'].includes(data.lang))throw new Error('지원하지 않는 음성 인식 요청이에요.');
    if(busy)throw new Error('이전 음성을 인식하고 있어요. 잠시 후 다시 시도해 주세요.');
    const time=now();
    starts=starts.filter(start=>time-start<60000);
    if(starts.length>=10)throw new Error('음성 인식 요청이 많아요. 잠시 후 다시 시도해 주세요.');
    const pcm=decode(data.audio);
    if(!audible(pcm))return {text:''};
    busy=true;
    try{
      const python=await interpreter();
      signal?.throwIfAborted();
      if(!python)throw new Error('노트북의 로컬 음성 인식 설정을 확인해 주세요.');
      starts.push(time);
      const args=['-I','-B','-X','utf8',worker,data.lang==='ko-KR'?'ko':'en'];
      try{
        const raw=await new Promise((resolve,reject)=>{
          const child=run(python,args,{cwd,signal,shell:false,windowsHide:true,timeout:45000,
            killSignal:'SIGKILL',maxBuffer:65536,encoding:'utf8'},(err,out)=>err?reject(err):resolve(out));
          child.stdin.on('error',()=>child.kill('SIGKILL'));
          child.stdin.end(pcm);
        });
        signal?.throwIfAborted();
        const {text,confidence}=JSON.parse(raw);
        if(typeof text!=='string'||text.length>500||/[\p{Cc}\uFFFD]/u.test(text)||
          !Number.isFinite(confidence)||confidence<0.45||confidence>1)return {text:''};
        return {text:text.trim()};
      }catch{
        signal?.throwIfAborted();
        throw new Error('노트북에서 음성을 인식하지 못했어요. 다시 말해 주세요.');
      }
    }finally{busy=false}
  };
}
