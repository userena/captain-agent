import {execFile} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {promisify} from 'node:util';

// One probe shared by loopback and Wi-Fi. The binary comes from locateCodex
// at startup. No request data, thread ID or message is passed to the CLI.
export function createControlStatus({cli,hasThread,run=promisify(execFile),now=Date.now}){
  let cache,pending;
  async function probe(){
    try{
      if(!isAbsolute(cli))return 'unknown';
      const {stdout}=await run(cli,['features','list'],{
        shell:false,windowsHide:true,timeout:4000,maxBuffer:64*1024,encoding:'utf8'
      });
      const rows=stdout.split(/\r?\n/).map(s=>s.trim().split(/\s+/)).filter(row=>row[0]==='computer_use');
      if(rows.length!==1||rows[0].length<3||rows[0].slice(1,-1).some(v=>v==='true'||v==='false'))return 'unknown';
      const flag=rows[0].at(-1);
      return flag==='true'?'enabled':flag==='false'?'disabled':'unknown';
    }catch{return 'unknown'}
  }
  return async function controlStatus(){
    if(!cli)return {configured:false,computerUse:'unknown'};
    if(!cache||now()>=cache.until){
      pending??=probe().then(value=>{cache={value,until:now()+60000}}).finally(()=>{pending=undefined});
      await pending;
    }
    return {configured:!!hasThread(),computerUse:cache.value};
  };
}
