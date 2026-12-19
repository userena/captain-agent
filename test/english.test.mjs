import test from 'node:test';
import assert from 'node:assert/strict';
import {selfCheck,routineHandlers} from '../server/routine-handlers.mjs';
import {englishCommand,englishReply} from '../server/english.mjs';
import {parseKorean,stripWakeWord} from '../server/korean.mjs';
import {parseYoutube} from '../server/youtube.mjs';
import {createSpeech,createConversation} from '../public/speech.js';
const pc={id:'pc',name:'Office',kind:'pc'};
const lamp={id:'lamp',name:'Reading light',kind:'light'};

test('Both languages use the same actions and explicit shutdown confirmation path',()=>{
  for(const [phrase,action] of [
    ['Captain Agent, please open Notepad.','notepad'],['컴퓨터 상태 알려 줘','status'],
    ['Hey Captain, check my PC status','status'],['Turn the volume up','louder'],
    ['Shut down my computer','shutdown'],['Open file explorer','explorer'],
  ])assert.deepEqual(parseKorean(englishCommand(stripWakeWord(phrase)),[pc]),{id:'pc',action});
  assert.equal(parseYoutube(englishCommand('Pause YouTube')).action,'pause');
  assert.deepEqual(parseYoutube(englishCommand('Play Soft Jazz on YouTube')),{action:'watch',query:'Soft Jazz'});
  assert.equal(englishCommand('Do not shut down my computer'),'Do not shut down my computer');
  assert.equal(englishCommand('Dot: please open calculator'),'Dot: please open calculator');
  assert.equal(englishCommand('Open Calculator and lock my PC'),'Open Calculator and lock my PC');
  assert.equal(englishReply('Turn the reading light on',[lamp]).action,'on');
  assert.equal(englishReply('Set Reading Light to 35 percent',[lamp]).value,35);
  assert.ok(!englishReply('Turn on the reading light',[lamp,lamp]).action);
  assert.ok(!englishReply('Set reading light to 105%',[lamp]).action);
  assert.equal(englishReply('Please do not turn off reading light',[lamp]),null);
});

test('Language is read for each new session. A cancelled mic cannot dispatch late results',()=>{
  const mics=[],received=[];
  class Mic{start(){mics.push(this)} abort(){} say(transcript){this.onresult({results:[{0:{transcript},isFinal:true}]})}}
  const windowRef={SpeechRecognition:Mic,isSecureContext:true,Event};
  let current='en-US';
  const language=()=>current;
  const input=Object.assign(new EventTarget(),{value:'',maxLength:1400});
  const speech=createSpeech({language,input,onListening(){},notify:assert.fail,windowRef});
  speech.toggle();assert.equal(mics[0].lang,'en-US');mics[0].say('Hello');assert.equal(input.value,'Hello');
  const talk=createConversation({language,onState(){},onFallback:assert.fail,onText:t=>received.push(t),windowRef});
  talk.start();assert.equal(mics[1].lang,'en-US');talk.stop();mics[1].say('shut down my PC');
  current='ko-KR';talk.start();assert.equal(mics[2].lang,'ko-KR');mics[2].say('안녕');
  current='en-US';talk.start();mics[3].say('Captain, stop listening.');
  assert.equal(talk.active,false);assert.deepEqual(received,['안녕']);
});

test('scheduled reports use fixed checks and exclude raw agent or monitor records',async()=>{
  await selfCheck(async(file,args,options)=>{
    assert.equal(file,process.execPath);
    assert.equal(options.shell,false);
    assert.equal(args[0],'--test');
    assert.ok(args.slice(2).every(arg=>/^test\/[a-z]+\.test\.mjs$/.test(arg)));
  });
  const handlers=routineHandlers({list:async()=>({items:[{name:'private',status:'failed'}]}),
    storage:{maintain:async()=>({free:2**30,count:1})},
    monitor:{request:async()=>({enabled:true,last:Date.now(),sources:[{ok:true}],events:[{detail:'private'}]})}});
  assert.match(await handlers.storage(),/1.0 GiB/);
  assert.doesNotMatch(await handlers.agents(),/private/);
  assert.doesNotMatch(await handlers.monitor(),/private/);
});
