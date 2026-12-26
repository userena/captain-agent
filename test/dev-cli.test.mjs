import assert from 'node:assert/strict';
import test from 'node:test';
import {networkSummary,selectMode} from '../tools/dev.mjs';

test('the development entry point only accepts one known action and defaults to checks',()=>{
  assert.equal(selectMode([]),'check');
  for(const mode of ['check','test','windows','linux','docker','setup','connect','demo','privacy','shell','dusklet']){
    assert.equal(selectMode([mode]),mode);
    assert.throws(()=>selectMode([mode,'--send']));
  }
  for(const invalid of ['run','push','funnel','--yes','test && echo','docker run','__proto__']){
    assert.throws(()=>selectMode([invalid]));
  }
});

test('network summary omits all names and addresses, and identifies active public sharing',()=>{
  const host=['device','sample','ts','net'].join('.');
  const peer=(n,props)=>({ID:'peer'+n,Online:true,UserID:1,TailscaleIPs:[[100,67,1,n].join('.')],...props});
  const status={BackendState:'Running',CertDomains:[host],Self:{ID:'not-for-display',DNSName:host+'.',Online:true,UserID:1},
    User:{1:{LoginName:'test@example.invalid'}},Peer:[peer(1),peer(2,{ShareeNode:true}),peer(3,{UserID:2}),peer(4,{Expired:true})]};
  assert.deepEqual(networkSummary(status,{}),{peers:1,https:true,publicSharing:false,warned:false});
  assert.equal(networkSummary({...status,CertDomains:[]},{}).https,false);
  for(const key of ['Services','Foreground']){
    assert.equal(networkSummary(status,{[key]:{session:{AllowFunnel:{site:true}}}}).publicSharing,true);
  }
  assert.equal(networkSummary({...status,Health:['test']},{AllowFunnel:{site:false}}).warned,true);
  assert.throws(()=>networkSummary(status,null));
  assert.throws(()=>networkSummary({...status,BackendState:'Stopped'},{}));
});
