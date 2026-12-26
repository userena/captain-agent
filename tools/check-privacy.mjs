import {fileURLToPath} from 'node:url';
import {requirePrivateScan} from '../server/git-privacy.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const args=process.argv.slice(2);
const history=args[0]==='--history';
if(history)args.shift();
try{
  if(args.length>1)throw Error('검사할 커밋 하나만 지정하세요.');
  const result=await requirePrivateScan(root,args[0]??'HEAD',{history});
  console.log('민감 정보 검사 통과 · 커밋 '+result.commits+'개 · 파일 이름 '+result.files+'개 · 고유 내용 '+result.blobs+'개');
}catch(error){
  console.error(error.message);
  process.exitCode=1;
}
