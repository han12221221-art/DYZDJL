'use strict';
// Full generated worker/coordinator/reception/collector control flow. Every
// platform, backend and send acknowledgement is mocked; no external traffic.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {prepare}=require('./build-agent-plugin.cjs');
const {makeRuntime,until,pause,clone}=require('./tests/agent-plugin/mock-runtime.cjs');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'rx-qualification-fairness-'));prepare({outDir:output});
const envelope=(module,message)=>({rxAgent:1,module,message}),alarm={name:'reception:rx-followup-loop'};
const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}};
const api=(r,endpoint)=>r.calls.filter(c=>c.endpoint===endpoint),owner=r=>vm.runInContext('RXCoordinator.snapshot().owner',r.context);
async function command(r,module,message){const response=await r.message(envelope(module,message));assert.equal(response.responses.length,1);return response.value}
const success=value=>{assert(!value?.error,JSON.stringify(value));return value.data??value};
async function ready(r){await vm.runInContext('RXAgentReady',r.context);await vm.runInContext('RXAgent.boot',r.context);await pause(5)}
async function dispose(r){await command(r,'control',{type:'pause-all'});await pause(40)}
async function fixture({captcha=false,receiptStatus='sent'}={}){
 const r=makeRuntime(output),first=gate(),opened=new Map();await ready(r);r.priorReceptionGeneration=vm.runInContext("RXAgent.stamp('reception')",r.context);
 success(await command(r,'control',{type:'pair',base:'http://127.0.0.1:18991',code:'123456789012',deviceMark:'离线公平调度'}));
 let number=0,claimed=false;const profiles=[1,2].map(n=>({userKey:'fair-user-'+n,commenterName:'离线主页客户'+n,commenterProfileUrl:'https://www.douyin.com/user/fair_user_'+n,checkId:'fair-check-'+n}));
 r.setEndpointHandler((endpoint,body)=>{
  if(endpoint==='/cwApi/douyin/jieliu/peer/users'){number++;const user=profiles.shift();return {data:{users:user?[user]:[],pending:profiles.length+(user?1:0),reason:user?'ready':'none',retryAt:null}}}
  if(endpoint==='/cwApi/douyin/jieliu/peer/report')return {data:{saved:true,qualification:{status:body.result==='profile'?'normal':'error'},pending:profiles.length,reason:profiles.length?'ready':'none',retryAt:null}};
  if(endpoint==='/api/outreach/queue')return {data:{items:claimed?[]:[clone(r.task)],policy:{enabled:true}}};
  if(endpoint==='/api/outreach/claim'){const task=claimed?null:clone(r.task);claimed=true;return {data:{task,policy:{enabled:true}}}}
  if(endpoint==='/api/outreach/preflight')return {data:{task:clone(r.task)}};
 });
 r.setDomHandler(async(tabId,message)=>{
  if(message.type==='PEER_CHECK_RUN'){const count=r.calls.filter(c=>c.kind==='dom'&&c.message.type==='PEER_CHECK_RUN').length;if(count===1){await first.promise;if(captcha)return {result:'skip',reason:'captcha'}}return {result:'profile',profile:{name:'离线主页客户',bio:'',works:[]}}}
  if(message.type==='RX_OPEN_CHAT'){opened.set(tabId,clone(message.task));return {data:{opened:true}}}
  if(message.type==='RX_READ_CONVERSATION'){const task=opened.get(tabId)||r.task;return {data:{profileUrl:task.profileUrl,name:task.name,messages:[{id:'customer-1',role:'客户',text:'想了解雨棚安装'}],orderVerified:true,directionVerified:true}}}
  if(message.type==='RX_SEND'){assert.equal(message.task.id,r.task.id);assert.equal(opened.get(tabId)?.profileUrl,r.task.profileUrl);return {data:{status:receiptStatus,attempted:receiptStatus!=='failed',messageId:receiptStatus==='sent'?'offline-fairness-receipt':'',error:receiptStatus==='sent'?'':'离线模拟回执不成功'}}}
  if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
  return {data:{}};
 });
 vm.runInContext("globalThis.fairDeferred=0;globalThis.fairDeferredGenerations=[];const realDefer=RXAgent.hooks.scheduler.deferReception;RXAgent.hooks.scheduler.deferReception=(...args)=>{fairDeferred++;fairDeferredGenerations.push(args[0]);return realDefer(...args)}",r.context);
 success(await command(r,'reception',{type:'save',config:{...r.stored['reception:config'],mode:'auto',monitor:true}}));
 success(await command(r,'reception',{type:'start'}));await until(()=>r.calls.some(c=>c.kind==='dom'&&c.message.type==='PEER_CHECK_RUN'),'first profile enters DOM');assert.equal(owner(r)?.kind,'peer');
 return {r,release:first.resolve,getUserRequests:()=>number};
}
const passed=[];async function test(name,fn){await fn();passed.push(name);console.log('PASS '+name)}
(async()=>{
 await test('a real automatic alarm blocked by one profile executes before the next profile',async()=>{
  const {r,release}=await fixture();try{
   await r.fire('alarm',alarm);await until(()=>vm.runInContext('fairDeferred',r.context)===1,'automatic execution deferred by peer lock');assert.equal(api(r,'/api/outreach/claim').length,0);
   release();await until(()=>api(r,'/api/outreach/result').length===1,'deferred automatic receipt');await until(()=>api(r,'/cwApi/douyin/jieliu/peer/users').length>=2,'second profile considered');
   const claim=r.calls.findIndex(c=>c.endpoint==='/api/outreach/claim'),users=r.calls.map((c,i)=>c.endpoint==='/cwApi/douyin/jieliu/peer/users'?i:-1).filter(i=>i>=0);assert(claim>users[0]&&claim<users[1],'the already requested automatic execution precedes the next profile');assert.equal(api(r,'/api/outreach/result')[0].body.status,'sent');assert.equal(api(r,'/api/outreach/claim').length,1);assert.equal(r.stored['reception:running'],true);
   await until(()=>r.session['rxAgent.qualification']?.status==='complete','empty backlog settles');const count=api(r,'/cwApi/douyin/jieliu/peer/users').length;await pause(150);assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,count,'an empty queue cannot self-wake indefinitely');
  }finally{release();await dispose(r)}
 });
 await test('a stopped queue drops the already-deferred automatic attempt',async()=>{
  const {r,release}=await fixture();try{
   await r.fire('alarm',alarm);await until(()=>vm.runInContext('fairDeferred',r.context)===1,'deferred attempt registered');success(await command(r,'reception',{type:'stop'}));release();await until(()=>!owner(r),'old peer operation releases after stop');await r.fire('alarm',alarm);await pause(120);
   assert.equal(r.stored['reception:running'],false);assert.equal(api(r,'/api/outreach/claim').length,0);assert(!r.calls.some(c=>c.message?.type==='RX_SEND'));assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,1);
  }finally{release();await dispose(r)}
 });
 await test('a manual execution collision is never replayed without a later real automatic alarm',async()=>{
  const {r,release}=await fixture();try{
   const manual=await command(r,'reception',{type:'execute',taskId:r.task.id});assert(manual.error);assert.equal(vm.runInContext('fairDeferred',r.context),0);release();await until(()=>r.session['rxAgent.qualification']?.status==='complete','manual collision backlog completes');await pause(100);assert.equal(api(r,'/api/outreach/claim').length,0);assert(!r.calls.some(c=>c.message?.type==='RX_SEND'));
   await r.fire('alarm',alarm);await until(()=>api(r,'/api/outreach/result').length===1,'a new actual automatic alarm may execute');assert.equal(api(r,'/api/outreach/claim').length,1);
  }finally{release();await dispose(r)}
 });
 await test('a stale generation passed through the real coordinator cannot defer an automatic attempt',async()=>{
  const {r,release}=await fixture();try{
   const stale=r.priorReceptionGeneration;assert.notEqual(stale,vm.runInContext("RXAgent.stamp('reception')",r.context));
   const acquired=await vm.runInContext("RXCoordinator.acquire('reception',{kind:'execute',manual:false,generation:"+JSON.stringify(stale)+"})",r.context);assert.equal(acquired,false);assert.equal(vm.runInContext('fairDeferredGenerations.at(-1)',r.context),stale,'the coordinator must forward the captured stamp to the scheduler');
   release();await until(()=>r.session['rxAgent.qualification']?.status==='complete','stale request is ignored while profiles finish');await pause(100);assert.equal(api(r,'/api/outreach/claim').length,0);assert(!r.calls.some(c=>c.message?.type==='RX_SEND'));
  }finally{release();await dispose(r)}
 });
 for(const receiptStatus of ['failed','unknown'])await test('a deferred automatic '+receiptStatus+' receipt still pauses its original queue without replay',async()=>{
  const {r,release}=await fixture({receiptStatus});try{
   await r.fire('alarm',alarm);await until(()=>vm.runInContext('fairDeferred',r.context)===1,'automatic execution deferred');release();await until(()=>api(r,'/api/outreach/result').length===1&&r.stored['reception:running']===false,'failed/unknown deferred attempt stops queue');assert.equal(api(r,'/api/outreach/result')[0].body.status,receiptStatus);await until(()=>!owner(r),'failed deferred task settles owner');
   await r.fire('alarm',alarm);await pause(120);assert.equal(api(r,'/api/outreach/claim').length,1);assert.equal(r.calls.filter(c=>c.message?.type==='RX_SEND').length,1);assert.equal(r.stored['reception:running'],false);assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,1);
  }finally{release();await dispose(r)}
 });
 for(const pauseAll of [false,true])await test('slow '+(pauseAll?'pause-all':'stop')+' persistence cannot revive qualification or delayed automatic execution',async()=>{
  const {r,release}=await fixture(),write=gate(),entered=gate();let intercept=true;
  const set=r.chrome.storage.local.set;r.chrome.storage.local.set=async values=>{if(intercept&&values['reception:running']===false){intercept=false;entered.resolve();await write.promise}return set(values)};
  try{
   await r.fire('alarm',alarm);await until(()=>vm.runInContext('fairDeferred',r.context)===1,'deferred attempt before slow stop');const pending=command(r,pauseAll?'control':'reception',{type:pauseAll?'pause-all':'stop'});await entered.promise;release();await until(()=>!owner(r),'cancelled in-flight profile releases while persistence is delayed');
   await r.fire('alarm',alarm);await r.fire('alarm',{name:'rxAgent.qualificationWake'});await pause(100);assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,1);assert.equal(api(r,'/api/outreach/claim').length,0);assert(!r.calls.some(c=>c.message?.type==='RX_SEND'));
   write.resolve();success(await pending);assert.equal(r.stored['reception:running'],false);
  }finally{intercept=false;write.resolve();release();await dispose(r)}
 });
 for(const pauseAll of [false,true])await test('an alarm arriving during slow '+(pauseAll?'pause-all':'stop')+' cannot survive into a later explicit restart',async()=>{
  const {r,release}=await fixture(),write=gate(),entered=gate();let intercept=true;
  const set=r.chrome.storage.local.set;r.chrome.storage.local.set=async values=>{if(intercept&&values['reception:running']===false){intercept=false;entered.resolve();await write.promise}return set(values)};
  try{
   const pending=command(r,pauseAll?'control':'reception',{type:pauseAll?'pause-all':'stop'});await entered.promise;await r.fire('alarm',alarm);release();await until(()=>!owner(r),'stale peer releases during slow stop');write.resolve();success(await pending);
   success(await command(r,'reception',{type:'start'}));await until(()=>r.session['rxAgent.qualification']?.status==='complete'||api(r,'/api/outreach/result').length>0,'restart finishes backlog without a fresh send alarm');await pause(100);assert.equal(api(r,'/api/outreach/claim').length,0,'stop must revoke old alarm intent even when it arrived during the delayed persistence');assert(!r.calls.some(c=>c.message?.type==='RX_SEND'));
  }finally{intercept=false;write.resolve();release();await dispose(r)}
 });
 await test('captcha fault survives stop and ordinary worker wake until an explicit successful start',async()=>{
  const {r,release}=await fixture({captcha:true});try{
   await r.chrome.storage.local.set({'collect:agentManualPaused':false,'collect:douyinJieliuTaskState':{phase:'completed',autoResumePending:false}});release();await until(()=>r.session['rxAgent.qualification']?.fault?.includes('验证码'),'captcha fault saved');assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,1);assert.equal(vm.runInContext('RXCoordinator.snapshot().blockedReason',r.context),'','captcha blocks qualification, not unrelated manual operations');
   success(await command(r,'reception',{type:'stop'}));await r.fire('alarm',{name:'rxAgent.qualificationWake'});await pause(100);assert(r.session['rxAgent.qualification'].fault.includes('验证码'));assert.equal(api(r,'/cwApi/douyin/jieliu/peer/users').length,1);
   const wake=makeRuntime(output,{stored:clone(r.stored),session:clone(r.session)});await ready(wake);await pause(100);assert.equal(api(wake,'/cwApi/douyin/jieliu/peer/users').length,0);assert(wake.session['rxAgent.qualification'].fault.includes('验证码'));await dispose(wake);
   success(await command(r,'reception',{type:'start'}));await until(()=>api(r,'/cwApi/douyin/jieliu/peer/users').length>=2,'explicit start clears captcha block');await until(()=>r.session['rxAgent.qualification']?.status==='complete','remaining profiles finish after manual restart');assert.equal(r.session['rxAgent.qualification'].fault,'');assert.equal(api(r,'/api/outreach/claim').length,0,'restarting qualification alone is not a send alarm');
  }finally{release();await dispose(r)}
 });
 console.log(JSON.stringify({ok:true,checks:passed.length,network:false,realCustomersContacted:0,extension:output}));
})().catch(error=>{console.error(error);process.exitCode=1});
