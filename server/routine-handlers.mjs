import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

// This suite is part of the installed app. No path, command or arguments come from the client.
export async function selfCheck(run=promisify(execFile)) {
  await run(process.execPath,['--test','--test-concurrency=1',
    'test/korean.test.mjs','test/speech.test.mjs','test/english.test.mjs','test/routines.test.mjs',
    'test/eyes.test.mjs','test/conversation.test.mjs'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),shell:false,windowsHide:true,
    timeout:60_000,maxBuffer:256*1024,
    env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,PATH:process.env.PATH},
  });
  return '한국어·영어 명령, 카메라, 음성 인식과 반복 작업 단위 테스트를 통과했어요.';
}

export function routineHandlers({monitor,storage,list}){
  return {
    test:()=>selfCheck(),
    async storage(){
      const result=await storage.maintain();
      return '여유 공간 '+(result.free/1024**3).toFixed(1)+' GiB · 정리 '+(result.count??0)+'개';
    },
    async agents(){
      const {items,live}=await list();
      const visible=items.filter(item=>!item.archived);
      const active=visible.filter(item=>item.status==='active').length;
      const failed=visible.filter(item=>item.status==='failed').length;
      return (live?'실시간':'저장된 상태')+' · 에이전트 '+visible.length+'개 · 활동 '+active+'개 · 실패 '+failed+'개';
    },
    async monitor(){
      let snapshot=await monitor.request({op:'status'});
      if(!snapshot.enabled)throw new Error('감시를 먼저 켜 주세요.');
      if(!snapshot.last||Date.now()-snapshot.last>60_000)await monitor.check();
      snapshot=await monitor.request({op:'status'});
      if(!snapshot.last||snapshot.partial||!snapshot.enabled)throw new Error('감시 결과를 확인해 주세요.');
      return '확인한 항목 '+snapshot.sources.filter(x=>x.ok).length+'/'+snapshot.sources.length+' · 최근 미확인 알림 '+snapshot.events.filter(x=>!x.ack).length+'건';
    },
  };
}
