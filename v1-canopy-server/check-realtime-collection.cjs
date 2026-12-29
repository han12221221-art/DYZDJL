'use strict';
// Real generated router, coordinator and both workers. Backend/platform replies
// are offline fixtures; RX_SEND is only a local receipt mock, never a real send.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {prepare,VERSION}=require('./build-agent-plugin.cjs');
const {makeRuntime,until,pause}=require('./tests/agent-plugin/mock-runtime.cjs');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'rx-realtime-'));prepare({outDir:output});
const checks=[],packet=(module,message)=>({rxAgent:1,module,message}),count=(r,endpoint)=>r.calls.filter(c=>c.endpoint===endpoint).length;
const gate=()=>{let release;const promise=new Promise(resolve=>release=resolve);return {promise,release}};
const owner=r=>vm.runInContext('RXCoordinator.snapshot().owner',r.context);
function clock(r){vm.runInContext(`{const D=Date,S=setTimeout,C=clearTimeout,timers=new Map();let offset=0;globalThis.Date=class extends D{constructor(...a){super(...(a.length?a:[D.now()+offset]))}static now(){return D.now()+offset}};globalThis.setTimeout=(fn,ms,...args)=>{let id;id=S(()=>{timers.delete(id);fn(...args)},ms);timers.set(id,{at:Date.now()+Number(ms||0),fn,args});return id};globalThis.clearTimeout=id=>{timers.delete(id);C(id)};globalThis.__suspendTimers=()=>{for(const id of timers.keys())C(id);timers.clear()};globalThis.__advance=ms=>{offset+=ms;for(const[id,t]of[...timers].sort((a,b)=>a[1].at-b[1].at))if(t.at<=Date.now()){C(id);timers.delete(id);S(()=>t.fn(...t.args),0)}}}`,r.context)}
async function fixture(options={}){
 let r,account='离线账号A',counter=0,claimed=null,cooldown=0,replyCooldown=0,replyPending=false,claimDelayed=false,preflightDelayed=false,accountPaused=false;const tasks=[],reports=[],opened=new Map(),profiles=new Map();
 const now=()=>vm.runInContext('Date.now()',r.context),deadline=task=>options.firstOnlyCooldown&&task.kind==='reply'?replyCooldown:cooldown;
 const readyTask=()=>tasks.find(t=>t.status==='queued'&&now()>=deadline(t));
 const nextDeadline=()=>Math.min(...tasks.filter(t=>t.status==='queued'&&deadline(t)>now()).map(deadline));
 const endpoint=async(route,body)=>{
  if(route==='/api/plugin/pairing/redeem')return {data:{account,collectorToken:'OFFLINE_COLLECTOR',sixinToken:'OFFLINE_RECEPTION',deviceId:body.deviceId,expiresAt:new Date(Date.now()+3600000).toISOString()}};
  if(route==='/cwApi/douyin/jieliu/comment/batch'){
   const id='rt_'+(++counter),status=options.normal?'queued':'review',task={id,kind:'first',status,profileUrl:'https://www.douyin.com/user/'+id,name:'离线客户'+id,text:'您好，看到您咨询雨棚安装。',leaseToken:'offline-lease-'+id,sendContextCheck:true,expectedIncomingId:'customer-1'};tasks.push(task);profiles.set(task.profileUrl,task);
   if(options.cooldown&&!cooldown)cooldown=now()+options.cooldown;
   return {data:{inserted:1,realtime:{enabled:options.realtime!==false,created:1,queued:status==='queued'?1:0,qualificationPending:status==='review'?1:0}}};
  }
  if(route==='/cwApi/douyin/jieliu/peer/users'){
   assert.equal(body.account,account);assert.equal(body.limit,1);const task=tasks.find(t=>t.status==='review');return {data:{users:task?[{userKey:task.id,checkId:'check-'+task.id,commenterName:task.name,commenterProfileUrl:task.profileUrl}]:[],pending:tasks.filter(t=>t.status==='review').length}};
  }
  if(route==='/cwApi/douyin/jieliu/peer/report'){
   const task=tasks.find(t=>t.id===body.userKey);assert(task);assert.equal(body.account,account);assert.equal(body.profileUrl,task.profileUrl);assert.equal(body.checkId,'check-'+task.id);task.status=body.result==='profile'?'queued':'held';reports.push(body);return {data:{qualification:{status:body.result==='profile'?'normal':'error',reason:body.result==='profile'?'本人主页核验正常':'主页出现验证码'},pending:tasks.filter(t=>t.status==='review').length}};
  }
  if(route==='/api/outreach/queue')return {data:{items:tasks.map(t=>({...t})),policy:{enabled:true,realtimeFirstEnabled:options.realtime!==false},summary:{total:tasks.length},dispatch:{ready:!accountPaused&&!!readyTask(),retryAt:Number.isFinite(nextDeadline())?new Date(nextDeadline()).toISOString():'',reason:accountPaused?'account_paused':nextDeadline()>now()?'minimum_interval':''}}};
  if(route==='/api/outreach/claim'){
   assert.equal(body.account,account);if(options.claimDelay&&!claimDelayed){claimDelayed=true;cooldown=now()+5000;return {data:{task:null,retryAt:new Date(cooldown).toISOString(),reason:'minimum_interval'}}}
   if(accountPaused)return {data:{task:null,retryAt:'',reason:'account_paused'}};
   const task=readyTask();if(!task)return {data:{task:null,retryAt:Number.isFinite(nextDeadline())?new Date(nextDeadline()).toISOString():'',reason:Number.isFinite(nextDeadline())?'minimum_interval':'empty'}};task.status='leased';claimed=task;return {data:{task:{...task},policy:{enabled:true}}};
  }
  if(route==='/api/outreach/preflight'){
   assert.equal(body.id,claimed?.id);
   if(options.preflightDelay&&!preflightDelayed){preflightDelayed=true;claimed.status='queued';accountPaused=options.preflightDelay==='account_paused';cooldown=accountPaused?0:now()+5000;return {data:{deferred:true,task:null,retryAt:cooldown?new Date(cooldown).toISOString():'',reason:options.preflightDelay}}}
   return {data:{task:{...claimed}}};
  }
  if(route==='/api/outreach/result'){const task=tasks.find(t=>t.id===body.id);assert(task);task.status=body.status;return {data:{saved:true}}}
  if(route==='/api/conversation/import'){
   if(replyPending){replyPending=false;const original=tasks[0];assert(original);tasks.push({...original,id:'reply_'+original.id,kind:'reply',status:'queued',text:'可以的，请问安装地点在哪个城市。',leaseToken:'offline-reply-lease'})}
   return {data:{saved:true}};
  }
  if(route==='/cwApi/douyin/jieliu/round/status')return {data:{status:4,pendingUsers:[]}};
 };
 const dom=async(id,m)=>{
  if(m.type==='PEER_CHECK_RUN'){const task=profiles.get(m.payload.profileUrl);assert(task);await options.profileGate?.promise;return options.captcha?{result:'skip',reason:'captcha',profileUrl:task.profileUrl}:{result:'profile',profileUrl:task.profileUrl,profile:{name:task.name,bio:'',works:[]}}}
  if(m.type==='START_DOUYIN_JIELIU')return {started:true};if(m.type==='STOP_DOUYIN_JIELIU')return {matched:false};
  if(m.type==='RX_OPEN_CHAT'){opened.set(id,m.task);return {data:{opened:true}}}
  if(m.type==='RX_READ_CONVERSATION'){const task=opened.get(id)||claimed||tasks[0];assert(task);return {data:{profileUrl:task.profileUrl,name:task.name,messages:[{id:'customer-1',role:'客户',text:'想了解雨棚安装'}],orderVerified:true,directionVerified:true}}}
  if(m.type==='RX_SEND'){assert.equal(owner(r)?.module,'reception');assert.equal(m.task.id,claimed?.id);assert.equal(opened.get(id)?.profileUrl,m.task.profileUrl);return {data:{status:options.unknown?'unknown':'sent',attempted:true,messageId:options.unknown?'':'offline-'+m.task.id}}}
  if(m.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
  return {data:{}};
 };
 r=makeRuntime(output,{endpointHandler:endpoint,domHandler:dom});await vm.runInContext('RXAgentReady',r.context);await vm.runInContext('RXAgent.boot',r.context);clock(r);
 const send=async(module,message,sender)=>{const response=await r.message(packet(module,message),sender,5000);if(response.value?.error)throw Error(response.value.error);return response.value?.data??response.value};
 const pair=async(newAccount=account)=>{account=newAccount;return send('control',{type:'pair',base:'http://127.0.0.1:18991',code:'123456789012',deviceMark:'离线实时测试'})};
 await pair();await send('reception',{type:'save',config:{...r.stored['reception:config'],mode:options.manual?'manual':'auto',monitor:false}});if(!options.noStart&&!options.manual)await send('reception',{type:'start'});
 const run='rt-offline-run',url='https://www.douyin.com/search/offline_canopy?type=video',sender={tab:{id:1},frameId:0,url};r.tabs.get(1).url=url;
 await send('collect',{type:'START_DOUYIN_JIELIU',payload:{tabId:1,runId:run,searchKeywords:['铝合金雨棚'],autoLoop:false,workStartHour:0,workEndHour:24}});
 const wireRuntime=()=>{const original=r.chrome.runtime.sendMessage;r.chrome.runtime.sendMessage=async request=>request.module==='collect'&&['__yield','__resume'].includes(request.message?.type)?(await r.message(request,sender,5000)).value:original(request)};wireRuntime();
 const restart=async()=>{const stored=structuredClone(r.stored),session=structuredClone(r.session);vm.runInContext('__suspendTimers()',r.context);r=makeRuntime(output,{stored,session,endpointHandler:endpoint,domHandler:dom});await vm.runInContext('RXAgentReady',r.context);await vm.runInContext('RXAgent.boot',r.context);clock(r);wireRuntime()};
 const comment=async(n=1,s=sender)=>send('collect',{type:'DOUYIN_JIELIU_RECORD',payload:{runId:run,record:{videoId:'offline-video-'+n,commenterName:'离线评论者'+n,commentContent:'想装铝合金雨棚，大概12平方',commentTime:'2026-11-11 10:00:00',commenterProfileUrl:'https://www.douyin.com/user/offline_comment_'+n}}},s);
 const yieldPage=()=>vm.runInContext("RXAgent.collectYield({runId:'rt-offline-run',stopped:false},{realtime:true})",r.context);
 const incomingReply=async(minInterval=0)=>{replyPending=true;replyCooldown=now()+minInterval;return send('reception',{type:'sync'})};
 const close=async()=>{options.profileGate?.release();await send('control',{type:'pause-all'}).catch(()=>{});await pause(50)};
 return {get r(){return r},tasks,reports,send,pair,comment,yieldPage,incomingReply,close,sender,run,now,restart};
}
async function test(name,fn){await fn();checks.push(name);console.log('PASS '+name)}
(async()=>{
 assert(fs.readFileSync(path.join(output,'modules/collect/content.js'),'utf8').includes('await RXAgent.collectYield(task,{realtime:true})'),'Generated real comment checkpoint uses the runtime handoff');
 await test('comment intake yields a bound checkpoint, qualifies one homepage and immediately executes before collector resume',async()=>{
  const g=gate(),f=await fixture({profileGate:g});try{await f.comment();assert.equal(count(f.r,'/api/outreach/claim'),0);await f.yieldPage();await until(()=>owner(f.r)?.kind==='peer','qualification owns its page');const resumed=await f.send('collect',{type:'__resume',runId:f.run},f.sender);assert.equal(resumed.acquired,false);
   const lock=owner(f.r).runId;await f.yieldPage();assert.equal(owner(f.r).runId,lock,'Duplicate checkpoint cannot release a profile operation');g.release();await until(()=>count(f.r,'/api/outreach/result')===1,'immediate first result',6000);
   assert.equal(f.tasks[0].status,'sent');assert.equal(f.reports.length,1);assert.equal(count(f.r,'/api/outreach/claim'),1);const report=f.r.calls.findIndex(c=>c.endpoint==='/cwApi/douyin/jieliu/peer/report'),claim=f.r.calls.findIndex(c=>c.endpoint==='/api/outreach/claim');assert(report<claim);await until(()=>!owner(f.r),'send releases ownership');assert.equal((await f.send('collect',{type:'__resume',runId:f.run},f.sender)).acquired,true);
  }finally{g.release();await f.close()}
 });
 await test('already-normal realtime task executes directly without opening a qualification homepage',async()=>{const f=await fixture({normal:true});try{await f.comment();await f.yieldPage();await until(()=>count(f.r,'/api/outreach/result')===1,'normal task sent directly',6000);assert.equal(f.r.calls.filter(c=>c.message?.type==='PEER_CHECK_RUN').length,0);assert.equal(f.tasks[0].status,'sent')}finally{await f.close()}});
 for(const variant of [{noStart:true},{manual:true},{stop:true}])await test('collection cannot auto-start reception '+JSON.stringify(variant),async()=>{const f=await fixture({...variant,normal:true});try{if(variant.stop)await f.send('reception',{type:'stop'});await f.comment();await f.yieldPage();await pause(180);assert.equal(count(f.r,'/api/outreach/claim'),0);assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,0)}finally{await f.close()}});
 for(const options of [{cooldown:5000},{claimDelay:true}])await test('dispatch deadline and empty-claim retry survive wake pressure '+JSON.stringify(options),async()=>{const f=await fixture({...options,normal:true});try{await f.comment();await f.yieldPage();await until(()=>f.r.alarms.has('rxAgent.dispatchWake'),'native retry alarm');const expected=options.claimDelay?1:0;await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await f.r.fire('alarm',{name:'rxAgent.qualificationWake'});assert.equal(count(f.r,'/api/outreach/claim'),expected);assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,0);vm.runInContext('__advance(5100)',f.r.context);await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await until(()=>count(f.r,'/api/outreach/result')===1,'deadline dispatch',6000);assert.equal(f.tasks[0].status,'sent');assert.equal(count(f.r,'/api/outreach/claim'),expected+1)}finally{await f.close()}});
 for(const minInterval of [0,5000])await test('a new reply supersedes an old first-contact quota deadline while respecting its own minimum interval '+minInterval,async()=>{const f=await fixture({normal:true,cooldown:86400000,firstOnlyCooldown:true});try{
  await f.comment();await f.yieldPage();await until(()=>f.r.session['rxAgent.realtimeDispatch']?.notBefore>f.now()+3600000,'first quota sleeps until tomorrow');
  await f.incomingReply(minInterval);assert.equal(f.tasks[0].status,'queued');
  if(minInterval){await until(()=>f.r.session['rxAgent.realtimeDispatch']?.notBefore<f.now()+10000,'reply interval replaces old first quota');for(const name of ['rxAgent.dispatchWake','rxAgent.qualificationWake','reception:rx-followup-loop'])await f.r.fire('alarm',{name});assert.equal(count(f.r,'/api/outreach/claim'),0);assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,0);vm.runInContext('__advance(5100)',f.r.context);await f.r.fire('alarm',{name:'rxAgent.dispatchWake'})}
  await until(()=>count(f.r,'/api/outreach/result')===1,'eligible reply dispatches without waiting for first quota',6000);assert.equal(f.tasks[0].status,'queued');assert.equal(f.tasks[1].kind,'reply');assert.equal(f.tasks[1].status,'sent');assert.equal(count(f.r,'/api/outreach/claim'),1);assert.deepEqual(f.r.calls.filter(c=>c.message?.type==='RX_SEND').map(c=>c.message.task.kind),['reply']);
 }finally{await f.close()}});
 for(const reason of ['outside_window','first_quota','account_paused'])await test('preflight '+reason+' is a scheduling deferral, never a failed or unknown send',async()=>{const f=await fixture({normal:true,preflightDelay:reason});try{
  await f.comment();await f.yieldPage();await until(()=>count(f.r,'/api/outreach/preflight')===1&&!f.r.stored['reception:job']&&!owner(f.r),'deferred lease released',6000);
  assert.equal(f.tasks[0].status,'queued');assert.equal(f.r.stored['reception:running'],true);assert.equal(count(f.r,'/api/outreach/result'),0);assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,0);
  await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await f.r.fire('alarm',{name:'rxAgent.qualificationWake'});await pause(100);assert.equal(count(f.r,'/api/outreach/claim'),1,'No immediate re-claim loop after a deferred preflight');
  if(reason!=='account_paused'){assert(f.r.alarms.has('rxAgent.dispatchWake'));vm.runInContext('__advance(5100)',f.r.context);await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await until(()=>count(f.r,'/api/outreach/result')===1,'deferred preflight retries at its deadline',6000);assert.equal(f.tasks[0].status,'sent');assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,1)}
 }finally{await f.close()}});
 await test('MV3 worker wake preserves dispatch cooldown and lets collection resume between safe checkpoints',async()=>{const f=await fixture({normal:true,cooldown:5000});try{await f.comment();await f.yieldPage();await until(()=>f.r.alarms.has('rxAgent.dispatchWake'),'retry before worker suspension');await f.restart();await pause(100);assert.equal(count(f.r,'/api/outreach/claim'),0);assert(f.r.session['rxAgent.realtimeDispatch'].notBefore>f.now());const resume=await f.send('collect',{type:'__resume',runId:f.run},f.sender);assert.equal(resume.acquired,true);await f.yieldPage();vm.runInContext('__advance(5100)',f.r.context);await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await until(()=>count(f.r,'/api/outreach/result')===1,'retry after MV3 recovery',6000);assert.equal(f.tasks[0].status,'sent')}finally{await f.close()}});
 await test('pause cancels an in-flight qualification and revokes collector resume without any automatic send',async()=>{const g=gate(),f=await fixture({profileGate:g});try{await f.comment();await f.yieldPage();await until(()=>owner(f.r)?.kind==='peer','profile before pause');await f.send('control',{type:'pause-all'});g.release();await pause(120);const resume=await f.r.message(packet('collect',{type:'__resume',runId:f.run}),f.sender);assert(resume.value.error);await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});assert.equal(f.reports.length,0);assert.equal(count(f.r,'/api/outreach/claim'),0)}finally{g.release();await f.close()}});
 await test('several comment notifications coalesce and each task is qualified and sent once',async()=>{const g=gate(),f=await fixture({profileGate:g});try{const before=count(f.r,'/cwApi/douyin/jieliu/peer/users');await Promise.all([f.comment(1),f.comment(2),f.comment(3)]);await f.yieldPage();await until(()=>owner(f.r)?.kind==='peer','coalesced profile');await Promise.all([f.r.fire('alarm',{name:'rxAgent.dispatchWake'}),f.yieldPage()]);assert.equal(count(f.r,'/cwApi/douyin/jieliu/peer/users')-before,1);g.release();await until(()=>count(f.r,'/api/outreach/result')===3,'coalesced tasks execute',7000);assert.equal(f.reports.length,3);assert.equal(count(f.r,'/api/outreach/claim'),3);assert.equal(new Set(f.r.calls.filter(c=>c.message?.type==='RX_SEND').map(c=>c.message.task.id)).size,3)}finally{g.release();await f.close()}});
 await test('wrong tab/frame/origin and a previous account run cannot intake or dispatch comments',async()=>{const f=await fixture({normal:true});try{for(const sender of [{...f.sender,tab:{id:77}},{...f.sender,frameId:2},{...f.sender,url:'https://evil.invalid/'}])await assert.rejects(f.comment(1,sender));assert.equal(count(f.r,'/cwApi/douyin/jieliu/comment/batch'),0);await f.send('control',{type:'pause-all'});await f.pair('离线账号B');await assert.rejects(f.comment(2));await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});assert.equal(count(f.r,'/api/outreach/claim'),0);assert.equal(f.r.stored['rxAgent.binding'].account,'离线账号B')}finally{await f.close()}});
 await test('captcha blocks realtime automatic execution until a later explicit restart',async()=>{const f=await fixture({captcha:true});try{await f.comment();await f.yieldPage();await until(()=>f.r.session['rxAgent.qualification']?.fault,'captcha latch');await f.r.fire('alarm',{name:'rxAgent.dispatchWake'});await f.r.fire('alarm',{name:'reception:rx-followup-loop'});await pause(120);assert.equal(count(f.r,'/api/outreach/claim'),0);assert.match(f.r.session['rxAgent.qualification'].fault,/验证码/)}finally{await f.close()}});
 await test('unknown send receipt pauses reception and is never replayed by realtime or fallback wakes',async()=>{const f=await fixture({normal:true,unknown:true});try{await f.comment();await f.yieldPage();await until(()=>count(f.r,'/api/outreach/result')===1&&f.r.stored['reception:running']===false,'unknown receipt pauses');for(const name of ['rxAgent.dispatchWake','rxAgent.qualificationWake','reception:rx-followup-loop'])await f.r.fire('alarm',{name});await pause(120);assert.equal(f.tasks[0].status,'unknown');assert.equal(count(f.r,'/api/outreach/claim'),1);assert.equal(f.r.calls.filter(c=>c.message?.type==='RX_SEND').length,1)}finally{await f.close()}});
 console.log(JSON.stringify({result:'PASS',version:VERSION,checks:checks.length,offline:true,realCustomersContacted:0,details:checks}));
})().catch(error=>{console.error(error);process.exitCode=1});
