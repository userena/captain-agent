import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {createDiscussion} from '../server/discussion.mjs';
import {handler} from '../server/http.mjs';

const errors=[];
const fail=message=>{
  errors.push(message);
  throw new Error(message);
};
function fixture(devCalls){
  const agents=[
    {id:'device',name:'devices',status:'active',profile:{name:'모모',role:'기기 연결 확인',color:'rose'}},
    {id:'desktop',name:'pc',status:'completed',profile:{name:'구름',role:'PC 작업과 테스트',color:'lilac'}},
    {id:'service',name:'dot_check',status:'idle',profile:{name:'별이',role:'서비스 상태 점검',color:'sky'}},
  ];
  const models=()=>({codex:{ready:true},account:{ready:false},pang:{ready:true},
    gemini:{ready:false,model:'gemini-demo'},claude:{ready:false,model:'claude-demo'}});
  const jobs=[];
  const discuss=createDiscussion({models,ask:()=>fail('model request blocked')});
  const service={
    snapshot(owner){
      assert.equal(owner,true);
      return {owner,codex:true,paired:true,admin:{pcName:'내 노트북',cli:true},
        devices:[{id:'pc',name:'내 노트북',kind:'pc',online:true,actions:['status','lock','notepad','calculator','quieter','louder']}]};
    },
    team({op,id,confirm,profile}){
      if(op==='list')return {items:agents,live:true,reply:'카드를 눌러 이름과 담당 역할을 바꿔 보세요.'};
      if(op==='edit'&&confirm===true&&id===agents[0].id){
        agents[0].profile=profile;
        return {profile};
      }
      fail('agent operation blocked: '+op);
    },
    studio:{
      database({op,id}){
        if(op==='status')return {profile:'demo',instances:[
          {id:'sample-database',name:'예제 상점',state:'available',engine:'postgres'},
          {id:'sample-aurora',name:'샘플 저장소',state:'available',engine:'aurora-postgresql'},
        ]};
        if(op==='metrics'&&id==='sample-aurora')return {metrics:{cpu:4,connections:2,freeGiB:1.5,at:new Date().toISOString()}};
        fail('database operation blocked: '+op);
      },
      discuss(data){
        if(!['status','start','answer'].includes(data.op))fail('discussion operation blocked: '+data.op);
        if(data.op==='start'&&Object.values(data.modes).some(mode=>mode!=='manual'))fail('non-manual mode blocked');
        return discuss(data);
      },
      lab(data){
        if(data.op==='start'){
          assert.deepEqual(data,{op:'start',confirm:true,distro:'Ubuntu',suite:'smoke',provider:'pang'});
          const ended=Date.now();
          jobs.unshift({id:'local-test',started:ended-1234,ended,provider:'pang',suite:'smoke',distro:'Ubuntu',
            state:'success',reply:'기본 점검을 마쳤어요.',logs:'Python · 프로젝트 폴더 읽기 확인 완료'});
        }else if(data.op!=='status')fail('lab operation blocked: '+data.op);
        return {distros:['Ubuntu'],repo:'sample-app',models:models(),jobs};
      },
      dev({op}){
        devCalls.push(op);
        if(op==='dockerList')return {containers:[],reply:'이 Git 폴더의 Compose 컨테이너는 0개예요.'};
        if(op!=='status')fail('developer operation blocked: '+op);
        return {terminal:true,ubuntu:true,vscode:true,engine:false,reply:'컨테이너 서비스가 꺼져 있어요.'};
      },
      reports:()=>({reports:[]}),
    },
  };
  // The static files and manual discussion use the app's real HTTP code. No
  // runtime, account, CLI client, queue or saved settings are constructed here.
  return handler({getService:()=>service,wifiStatus:()=>({url:'',count:0}),
    avatar:()=>readFile(new URL('../public/icon.png',import.meta.url))});
}

let serve;
const mock={
  '/api/monitor':{enabled:true,last:Date.now(),events:[{id:'test',at:Date.now(),detected:Date.now(),label:'CPU 과부하',
    level:'warn',target:'모의 서버',detail:'5분 평균이 85% 이상이에요.',sha256:'a'.repeat(64)}],
    sources:[{name:'가상 수집기',ok:false,detail:'지표가 없어요.'}],signals:[]},
  '/api/calendar':{due:[]},'/api/storage':{low:false},'/api/replies':{replies:{}},
};
const allowed=new Set(['/api/state','/api/agents','/api/discuss','/api/dev','/api/lab','/api/database','/api/reports','/api/avatar','/api/avatar-classic']);
const server=createServer((req,res)=>{
  if(Object.hasOwn(mock,req.url)){
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify(mock[req.url]));
  }
  if((req.method!=='GET'||req.url.startsWith('/api/'))&&!allowed.has(req.url)){
    errors.push('request blocked: '+req.url);
    res.writeHead(403);
    return res.end();
  }
  return serve(req,res);
});

async function check(browser,origin,width,height){
  const devCalls=[];
  serve=fixture(devCalls);
  const context=await browser.newContext({viewport:{width,height},locale:'ko-KR',hasTouch:true,isMobile:true,
    serviceWorkers:'block',permissions:[]});
  try{
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      errors.push('external request blocked');
      return route.abort();
    });
    await context.addInitScript(()=>{
      window.SpeechRecognition=window.webkitSpeechRecognition=class {start(){}stop(){}abort(){}};
      window.speechSynthesis.getVoices=()=>[];
      window.speechSynthesis.speak=()=>{};
      localStorage.setItem('pang.voice','false');
    });
    const page=await context.newPage();
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',res=>{if(res.status()>=400)errors.push(res.status()+' '+new URL(res.url()).pathname)});
    const $=selector=>page.locator(selector);
    const click=selector=>$(selector).click();
    const panel=name=>click('#sheet [data-do="'+name+'"]');
    const back=()=>panel('studio');
    const fits=async title=>{
      await $('#sheet[open]').waitFor();
      assert.equal(await $('#sheetTitle').textContent(),title);
      assert.equal(await $('#sheetError').isVisible(),false);
      const excess=await $('#sheet').evaluate(sheet=>Math.max(sheet.scrollWidth-sheet.clientWidth,
        Math.ceil(sheet.getBoundingClientRect().right-innerWidth),document.documentElement.scrollWidth-innerWidth));
      assert.ok(excess<=1,width+'px '+title+' overflow '+excess+'px');
    };
    const capture=async name=>{
      if(process.env.CAPTAIN_NO_SCREENSHOTS==='1')return;
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:'test-results/'+name+'.png',animations:'disabled'});
    };

    await page.goto(origin);
    await $('.avatar canvas').waitFor();
    await page.mouse.click(6,6);
    await click('#view');
    await click('main [data-do="studio"]');
    await fits('Captain Agent 개발실');
    if(width===390)await capture('studio-phone');
    await panel('database');
    await $('#databasePanel [data-metrics="sample-aurora"]').waitFor();
    await fits('데이터베이스');
    assert.match(await $('#databasePanel').innerText(),/예제 상점/);
    await click('[data-metrics="sample-aurora"]');
    await $('#databasePanel').getByText(/로컬 임시 여유 공간/).waitFor();
    await fits('데이터베이스');
    await back();
    await panel('monitor');
    await $('#monitorPanel').waitFor();
    await fits('서비스 감시');
    assert.match(await $('#monitorPanel').innerText(),/CPU 과부하/);
    await $('#monitorPanel details:first-of-type summary').first().click();
    await fits('서비스 감시');
    await back();

    await panel('models');
    await $('#settings-gemini').waitFor();
    await fits('AI 연결 설정');
    for(const provider of ['gemini','claude']){
      const form=$('#settings-'+provider);
      assert.equal(await form.locator('[name=model]').inputValue(),provider+'-demo');
      assert.equal(await form.locator('[name=key]').inputValue(),'');
      assert.equal(await form.locator('[name=key]').getAttribute('type'),'password');
    }
    await back();
    await panel('dev');
    await $('#sheet').getByText('VS Code 열기').waitFor();
    await fits('PC 개발 도구');
    assert.deepEqual(devCalls,['status']);
    await $('#sheet').getByText('컨테이너 목록 보기').click();
    await $('#sheet').getByText('목록 새로고침').waitFor();
    await fits('Docker 컨테이너');
    assert.deepEqual(devCalls,['status','dockerList']);
    await back();
    await panel('lab');
    await $('#labStart:enabled').waitFor();
    await fits('Linux 테스트');
    await $('#labPanel select[name=suite]').selectOption('pytest');
    await click('#labStart');
    assert.match(await $('#labReview').innerText(),/pytest/);
    await click('#labBack');
    await $('#labPanel select[name=suite]').selectOption('smoke');
    await click('#labStart');
    await click('#labAccept');
    await $('#labLog:visible').waitFor();
    assert.match(await $('#labLog').innerText(),/폴더 읽기/);
    assert.match(await $('#labMessage').innerText(),/통과/);
    await fits('Linux 테스트');

    await back();
    await panel('debate');
    await $('#meeting').waitFor();
    await fits('AI 토론방');
    const topic='예제 첫 화면에서 무엇을 먼저 보여줄까?';
    await $('#meeting textarea').fill(topic);
    for(const name of ['pang','gemini','claude'])await $('#meeting [name='+name+']').selectOption('manual');
    await $('#meeting [name=rounds]').selectOption('1');
    await click('#meeting button[type=submit]');
    await click('#editDiscussion');
    assert.equal(await $('#meeting textarea').inputValue(),topic);
    await click('#meeting button[type=submit]');
    await click('#startDiscussion');
    const answers=[
      '첫 방문에는 오늘의 운세 한 장과 짧은 인사를 보여줘요.',
      '기록이 있는 날에는 어제 남긴 질문을 이어서 볼 수 있게 해요.',
      '첫 화면 아래에는 일기 쓰기와 지난 기록 두 가지만 두면 좋겠어요.',
      '오늘의 운세를 먼저 보여주고, 기록이 있으면 이어보기 버튼을 붙여요.',
    ];
    for(const [i,text] of answers.entries()){
      await $('#liveRoom [aria-valuenow="'+i+'"]').waitFor();
      await $('#answerTurn textarea').fill(text);
      await click('#answerTurn button');
    }
    await $('#newRoom').waitFor();
    assert.equal(await $('.discussionLog article').count(),4);
    assert.match(await $('#liveRoom').innerText(),/토론을 정리했어요/);
    await fits('AI 토론방');
    if(width>=768)await capture('room-ipad');

    await back();
    await panel('team');
    await $('#agentList article:nth-child(3)').waitFor();
    await $('#agentBoard img').evaluate(img=>img.decode());
    await fits('에이전트 관리');
    if(width===390||width>=768)await capture(width===390?'crew-phone':'crew-ipad');
    for(const [group,count] of [['active',1],['completed',1],['all',3]]){
      await click('#agentBoard [data-group='+group+']');
      assert.equal(await $('#agentList article').count(),count);
    }
    await click('#agentList article:first-child .editAgent');
    await fits('에이전트 편집');
    await $('#agentEdit [name=name]').fill('수리');
    await $('#agentEdit [name=role]').fill('기기 연결과 진단');
    await $('#agentEdit [name=draft]').fill('연결 상태를 점검해 줘');
    await click('#agentEdit [data-tone=mint]');
    assert.equal(await $('#agentEdit [data-tone=mint]').getAttribute('aria-pressed'),'true');
    await click('#agentEdit [type=submit]');
    await $('#agentList .agentCard.mint').waitFor();
    await click('#refreshAgents');
    await $('#refreshAgents:enabled').waitFor();
    assert.match(await $('#agentList article:first-child').innerText(),/수리/);
    await click('#agentList article:first-child .directTask');
    assert.equal(await $('#assign [name=target]').inputValue(),'device');
    assert.match(await $('#assign textarea').inputValue(),/연결 상태를 점검해 줘/);
    await click('#assign button');
    await $('#teamConfirm').waitFor();
    await click('#teamBack');
    await $('#assign').waitFor();
    assert.equal(await $('#assign [name=target]').inputValue(),'device');
    assert.deepEqual(errors,[]);
    console.log(width+'×'+height+' studio, manual discussion, models, Linux and agent editing passed');
  }finally{
    await context.close();
  }
}

let browser;
try{
  if(process.env.CAPTAIN_NO_SCREENSHOTS!=='1')await mkdir('test-results',{recursive:true});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({channel:process.env.TEST_CHANNEL||'msedge',headless:true});
  for(const [width,height] of [[390,844],[820,1180],[320,630]])await check(browser,origin,width,height);
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  server.close();
}
