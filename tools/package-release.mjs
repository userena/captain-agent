// Package the verified commit, never the running server's files or credentials.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
import {requirePrivateScan} from '../server/git-privacy.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
if(git('status','--porcelain','--untracked-files=normal'))throw new Error('Commit and verify the working tree before packaging.');
const revision=git('rev-parse','--verify','HEAD');
await requirePrivateScan(root,revision);
const files=['.gitignore','Captain Agent.cmd','GUIDE.ko.md','LICENSE','README.md','SECURITY.md','TESTING.md',
  'THIRD_PARTY_NOTICES.md','notices','package-lock.json','package.json','public','server','test','tools'];
const contents=git('ls-tree','-r','--name-only',revision,'--',...files).split('\n');
for(const file of files)if(!contents.some(f=>f===file||f.startsWith(file+'/')))throw new Error('Missing '+file);
if(contents.some(f=>f!=='.gitignore'&&(
    !/\.(?:m?js|css|html|webmanifest|json|md|txt|cmd|ps1|py|png)$/.test(f)&&f!=='LICENSE'||
    /(?:^|\/)\.|\/(?:preferences|access|push|monitor-targets|aws-targets)\.json$/.test(f))))throw new Error('Review unexpected files before packaging.');
if(!/^const bundledConfig = null;$/m.test(git('show',revision+':tools/home-computer.mjs')))
  throw new Error('Cannot package a configured home computer.');
for(const dir of ['test-results','test-results/release']){
  const path=resolve(root,dir);
  try{mkdirSync(path)}catch(e){if(e.code!=='EEXIST')throw e}
  if(!lstatSync(path).isDirectory())throw new Error('Unexpected release directory.');
}
const name='captain-agent-'+revision.slice(0,12)+'.zip';
const path=join(root,'test-results','release',name);
const archive=execFileSync('git',['archive','--format=zip','--prefix=captain-agent/',revision,'--',...files],
  {cwd:root,windowsHide:true,maxBuffer:32*1024*1024});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function save(target,data){
  try{writeFileSync(target,data,{flag:'wx'})}
  catch(e){if(e.code!=='EEXIST'||!lstatSync(target).isFile()||hash(readFileSync(target))!==hash(data))throw e}
}
save(path,archive);
save(path+'.sha256',hash(archive)+'  '+name+'\n');
console.log(name,contents.length,'files',hash(archive));
