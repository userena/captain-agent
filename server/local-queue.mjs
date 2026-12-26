import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';

// Windows Store builds may have no daemon package. Use only the local
// per-profile socket. Never restart a process, requeue a message or enable remote access.
export function localQueue({run=promisify(execFile),launch=spawn,sleep=wait,occupied=()=>existsSync(join(
  process.env.CODEX_HOME||join(homedir(),'.codex'),'app-server-control','app-server-control.sock'))}={}){
  let starting;
  async function ready(cli){
    try{
      const {stdout}=await run(cli,['app-server','daemon','version'],{shell:false,windowsHide:true,timeout:6000,maxBuffer:32768});
      return JSON.parse(stdout).status==='running';
    }catch{return false}
  }
  async function start(cli){
    if(await ready(cli))return true;
    if(occupied())return false;
    const proc=launch(cli,['app-server','--listen','unix://'],{windowsHide:true,shell:false,stdio:'ignore'});
    let failed=false;
    proc.once('error',()=>{failed=true});
    proc.unref();
    for(const ms of [800,1500,3000]){
      await sleep(ms);
      if(failed)return false;
      if(await ready(cli))return true;
      if(proc.exitCode!==null)return false;
    }
    return false;
  }
  return cli=>starting??=start(cli).finally(()=>{starting=null});
}
