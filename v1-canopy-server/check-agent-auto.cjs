'use strict';
// Unified alarm/control-flow regression. Every API, tab and content reply comes
// from mock-runtime: no browser account, network or real customer is involved.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {makeRuntime,until,pause,clone,assertReceptionProbeOrder}=require('./tests/agent-plugin/mock-runtime.cjs');
const args=process.argv.slice(2),old510=args.includes('--expect-510');
const extension=path.resolve(process.env.RX_AGENT_EXTENSION||args.find(value=>!value.startsWith('--'))||path.join(__dirname,'dist/canopy-agent'));
const envelope=(module,message)=>({rxAgent:1,module,message});
const nativeError='Could not establish connection. Receiving end does not exist.';
const alarm={name:'reception:rx-followup-loop'},checks=[];
function successful(response){assert(!response?.error,JSON.stringify(response));return response?.data??response}
async function command(r,module,message){const response=await r.message(envelope(module,message));assert.equal(response.responses.length,1,'Exactly one unified responder');return response.value}
function api(r,endpoint){return r.calls.filter(call=>call.kind==='api'&&call.endpoint===endpoint)}
function dom(r,type,tabId){return r.calls.filter(call=>call.kind==='dom'&&call.message.type===type&&(tabId===undefined||call.id===tabId))}
function owner(r){return vm.runInContext('RXCoordinator.snapshot().owner',r.context)}
function passed(name,details={}){checks.push({name,...details});console.log('PASS '+name+' '+JSON.stringify(details))}
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
async function idle(r){await until(()=>!r.stored['reception:job']&&!owner(r),'settled task and released coordinator')}
async function fixture({staleRead}={}){
  const r=makeRuntime(extension),claimed=new Set(),opened=new Map();
  await until(()=>vm.runInContext('!!globalThis.RXAgentReady',r.context),'unified bootstrap');
  await vm.runInContext('globalThis.RXAgentReady',r.context);
  await vm.runInContext('globalThis.RXAgent.boot',r.context);
  successful(await command(r,'control',{type:'pair',base:'http://127.0.0.1:18991',code:'123456789012',deviceMark:'离线自动队列回归'}));
  r.tasks=['A','B'].map((suffix,index)=>({...clone(r.task),id:'offline-auto-'+suffix,name:'离线雨棚客户'+suffix,profileUrl:'https://www.douyin.com/user/offline_auto_'+suffix,leaseToken:'offline-lease-'+suffix,text:index?'方便说下安装城市吗？':'收到，先帮您确认现场需求。'}));
  r.setEndpointHandler((endpoint,body)=>{
    if(endpoint==='/api/outreach/queue')return {data:{items:r.tasks.filter(task=>!claimed.has(task.id)),policy:{enabled:true}}};
    if(endpoint==='/api/outreach/claim'){
      const task=r.tasks.find(task=>!claimed.has(task.id)&&(!body.taskId||body.taskId===task.id));
      if(task)claimed.add(task.id);
      return {data:{task:task?clone(task):null,policy:{enabled:true}}};
    }
    if(endpoint==='/api/outreach/preflight')return {data:{task:clone(r.tasks.find(task=>task.id===body.id))}};
  });
  // Match Chrome's active-tab transition rather than leaving every created tab
  // active, as the generic mock intentionally permits for unrelated fixtures.
  const create=r.chrome.tabs.create;
  r.chrome.tabs.create=async details=>{if(details.active)for(const tab of r.tabs.values())tab.active=false;return create(details)};
  r.tabs.set(1,{id:1,url:'https://www.douyin.com/user/offline_old_page',active:true,status:'complete'});
  r.setDomHandler(async(tabId,message)=>{
    if(message.type==='RX_READ_CONVERSATION'&&tabId===1){if(staleRead)return staleRead(r,message);throw Error(nativeError)}
    if(message.type==='RX_OPEN_CHAT'){opened.set(tabId,clone(message.task));return {data:{opened:true}}}
    if(message.type==='RX_READ_CONVERSATION'){
      const task=opened.get(tabId);assert(task,'Only a newly opened verified task tab may supply a conversation');
      return {data:{profileUrl:task.profileUrl,name:task.name,messages:[{id:'customer-1',role:'客户',text:'想了解雨棚安装。'}],orderVerified:true,directionVerified:true}};
    }
    if(message.type==='RX_SEND'){
      const approved=message.task,original=r.tasks.find(task=>task.id===approved.id);
      assert(original,'Only a claimed offline task can reach send');
      assert.equal(opened.get(tabId)?.id,approved.id);assert.equal(approved.text,original.text);assert.equal(approved.profileUrl,original.profileUrl);
      return {data:{status:'sent',attempted:true,messageId:'offline-alarm-receipt-'+approved.id}};
    }
    if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
    return {data:{}};
  });
  const c=r.stored['reception:config'];
  successful(await command(r,'reception',{type:'save',config:{...c,mode:'auto',monitor:true}}));
  await r.chrome.storage.local.set({'reception:trackedTabs':[{tabId:1,account:c.account,base:c.base}]});
  successful(await command(r,'reception',{type:'start'}));
  assert.equal(r.stored['reception:running'],true);assert(r.alarms.has(alarm.name));
  r.opened=opened;return r;
}
async function red510(){
  assert.equal(JSON.parse(fs.readFileSync(path.join(extension,'manifest.json'))).version,'5.0.10','Red evidence must use the preserved 510 distribution');
  const r=await fixture(),started=Date.now();
  await r.fire('alarm',alarm);
  await until(()=>r.stored['reception:running']===false&&String(r.stored['reception:status']).startsWith('会话同步暂停：'),'old alarm native transport failure',10000);
  await idle(r);await until(()=>api(r,'/api/outreach/queue').length>=4,'old alarm finishes queue refresh');
  const evidence={running:r.stored['reception:running'],status:r.stored['reception:status'],staleReads:dom(r,'RX_READ_CONVERSATION',1).length,claims:api(r,'/api/outreach/claim').length,opens:dom(r,'RX_OPEN_CHAT').length,elapsedMs:Date.now()-started};
  assert.equal(evidence.staleReads,15);assert.equal(evidence.claims,0);assert.equal(evidence.opens,0);assert.match(evidence.status,/Could not establish connection\. Receiving end does not exist\./);
  successful(await command(r,'reception',{type:'execute',taskId:r.tasks[0].id}));
  await idle(r);const result=api(r,'/api/outreach/result');
  assert.equal(result.length,1);assert.equal(result[0].body.status,'sent');assert.equal(result[0].body.id,r.tasks[0].id);assert.equal(dom(r,'RX_SEND').length,1);assert.equal(dom(r,'RX_READ_CONVERSATION',1).length,15,'Manual execution opens a new tab instead of reading the stale page');
  passed('510 reproduction: native old-page rejection pauses alarm before claim, while explicit manual task succeeds',{...evidence,manualStatus:result[0].body.status,manualTab:dom(r,'RX_SEND')[0].id});
}
async function sequentialTasks(){
  const r=await fixture();
  for(let index=0;index<2;index++){
    const started=Date.now(),from=r.calls.length;
    await r.fire('alarm',alarm);
    await until(()=>api(r,'/api/outreach/result').length===index+1,'alarm receipt for distinct task '+index);
    await idle(r);const calls=r.calls.slice(from),results=api(r,'/api/outreach/result'),result=results[index].body;
    assert.equal(result.id,r.tasks[index].id);assert.equal(result.leaseToken,r.tasks[index].leaseToken);assert.equal(result.status,'sent');assert.equal(result.attempted,true);
    assert.equal(r.stored['reception:running'],true,'Stale monitoring must not disable automatic execution');
    assert.equal(calls.filter(call=>call.kind==='dom'&&call.id===1&&call.message.type==='RX_READ_CONVERSATION').length,1,'Old receiver is probed exactly once per real alarm');
    assert.equal(calls.filter(call=>call.endpoint==='/api/outreach/claim').length,1);
    const send=calls.find(call=>call.kind==='dom'&&call.message.type==='RX_SEND');assert(send);assert(send.id!==1);assert.equal(send.message.task.id,r.tasks[index].id);
    assertReceptionProbeOrder(calls);
    assert(dom(r,'RX_RECEPTION_READY',send.id).length>=2,'Fresh task tab must be probed for both open and read');
    // On cycle 2 monitoring may import cycle 1's already-open customer first.
    // The task pipeline must use the import for this cycle's new target.
    const ordered=['/api/outreach/claim','RX_OPEN_CHAT','/api/conversation/import','/api/outreach/preflight','RX_SEND','/api/outreach/result'].map(key=>calls.findIndex(call=>key==='/api/conversation/import'?call.endpoint===key&&call.body.profileUrl===r.tasks[index].profileUrl:call.endpoint===key||call.kind==='dom'&&call.message.type===key));
    assert(ordered.every((value,pos)=>value>=0&&(!pos||value>ordered[pos-1])),'Claim, open, import, preflight, send and receipt remain ordered');
    passed('511 native stale receiver: actual alarm completes distinct task '+(index+1),{task:result.id,tab:send.id,staleReads:1,status:result.status,running:true,elapsedMs:Date.now()-started});
  }
  assert.equal(new Set(dom(r,'RX_SEND').map(call=>call.id)).size,2,'Two automatic cycles use different fresh task tabs');
  assert.equal(dom(r,'RX_SEND').length,2);assert.equal(api(r,'/api/outreach/claim').length,2);
}
async function stoppedQueue(){
  const r=await fixture();successful(await command(r,'reception',{type:'stop'}));const from=r.calls.length,queueCount=api(r,'/api/outreach/queue').length;
  await r.fire('alarm',alarm);await until(()=>api(r,'/api/outreach/queue').length>queueCount,'stopped alarm refresh');await idle(r);
  assert.equal(r.stored['reception:running'],false);assert.equal(api(r,'/api/outreach/claim').length,0);assert.equal(dom(r,'RX_SEND').length,0);assert(!r.calls.slice(from).some(call=>call.kind==='tab-create'));
  passed('511 stopped queue does not claim, open or send on a real alarm',{claims:0,sends:0});
}
async function collecting(){
  const r=await fixture();assert.equal(await vm.runInContext("RXCoordinator.acquire('collect',{kind:'offline-collection',runId:'offline-collection'})",r.context),true);
  const from=r.calls.length;await r.fire('alarm',alarm);await until(()=>String(r.stored['reception:status']).includes('采集模块正在操作页面'),'collector ownership warning');await pause(30);
  assert.equal(api(r,'/api/outreach/claim').length,0);assert.equal(dom(r,'RX_READ_CONVERSATION').length,0);assert.equal(dom(r,'RX_SEND').length,0);assert(!r.calls.slice(from).some(call=>call.kind==='tab-create'));
  assert.equal(owner(r)?.module,'collect');assert.equal(r.stored['reception:running'],true,'Waiting for collection must preserve started queue');
  await vm.runInContext("RXCoordinator.release('collect')",r.context);await r.fire('alarm',alarm);
  await until(()=>api(r,'/api/outreach/result').length===1,'automatic execution resumes after collection release');await idle(r);assert.equal(api(r,'/api/outreach/result')[0].body.status,'sent');
  passed('511 collector lock blocks monitoring/claim/send; released lock permits the next alarm',{blockedClaims:0,afterReleaseStatus:'sent'});
}
async function stopDuringRead(){
  const gate=deferred(),entered=deferred();
  const r=await fixture({staleRead:async()=>{entered.resolve();await gate.promise;throw Error(nativeError)}});
  await r.fire('alarm',alarm);await Promise.race([entered.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Pending old-page probe not entered')),1500))]);
  const queueCount=api(r,'/api/outreach/queue').length;successful(await command(r,'reception',{type:'stop'}));gate.resolve();
  await until(()=>api(r,'/api/outreach/queue').length>queueCount,'cancelled alarm refresh');await idle(r);
  assert.equal(r.stored['reception:running'],false);assert.equal(api(r,'/api/outreach/claim').length,0);assert.equal(dom(r,'RX_OPEN_CHAT').length,0);assert.equal(dom(r,'RX_SEND').length,0);assert.equal(dom(r,'RX_READ_CONVERSATION',1).length,1);
  passed('511 stop during pending stale-page probe prevents all late claims and sends',{claims:0,sends:0,staleReads:1});
}
async function taskFailureSurvivesSyncWarning(){
  const r=await fixture(),failure='客户标题含交互控件或媒体，未移动鼠标';
  let receiverAvailable=false;
  r.setDomHandler(async(tabId,message)=>{
    if(message.type==='RX_OPEN_CHAT')return {error:failure,stage:'im_close',diagnostic:{lastError:failure,parkPending:true}};
    if(message.type==='RX_READ_CONVERSATION'){
      if(!receiverAvailable)throw Error(nativeError);
      return {data:{profileUrl:r.tabs.get(tabId).url,name:'离线同步客户',messages:[],orderVerified:true,directionVerified:true}};
    }
    if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
    throw Error('Unexpected content action after failed open: '+message.type);
  });
  const response=await command(r,'reception',{type:'execute',taskId:r.tasks[0].id});
  assert.equal(response.error,'打开私信会话：'+failure);await idle(r);
  assert.equal(api(r,'/api/outreach/result').length,1);assert.equal(api(r,'/api/outreach/result')[0].body.status,'failed');
  assert.equal(dom(r,'RX_SEND').length,0);assert.equal(r.stored['reception:running'],false);
  assert.equal(r.stored['reception:lastDiagnostic'].openStage,'im_close');
  assert.equal(r.stored['reception:lastDiagnostic'].details.lastError,failure);
  const primary=clone(Object.fromEntries(['status','statusAt','lastDiagnostic','running'].map(key=>[key,r.stored['reception:'+key]])));
  const assertPrimary=()=>{for(const [key,value] of Object.entries(primary))assert.deepEqual(r.stored['reception:'+key],value,'Read-only synchronization must preserve primary '+key)};
  const claimCount=api(r,'/api/outreach/claim').length,openCount=dom(r,'RX_OPEN_CHAT').length;
  let queueCount=api(r,'/api/outreach/queue').length;
  await r.fire('alarm',alarm);
  await until(()=>String(r.stored['reception:syncStatus']).includes(nativeError)&&api(r,'/api/outreach/queue').length>queueCount,'nonfatal warning after stopped im_close task');await idle(r);
  assertPrimary();assert.match(r.stored['reception:syncStatus'],/刷新该抖音页面/);assert(!Number.isNaN(Date.parse(r.stored['reception:syncStatusAt'])));
  assert.equal(api(r,'/api/outreach/claim').length,claimCount);assert.equal(dom(r,'RX_OPEN_CHAT').length,openCount);assert.equal(dom(r,'RX_SEND').length,0);
  passed('513 old receiver warning preserves actual im_close failure, diagnostic and stopped queue',{openStage:'im_close',running:false,additionalClaims:0,sends:0});
  receiverAvailable=true;queueCount=api(r,'/api/outreach/queue').length;
  await r.fire('alarm',alarm);
  await until(()=>r.stored['reception:syncStatus']===''&&api(r,'/api/outreach/queue').length>queueCount,'healthy monitoring cycle clears secondary warning');await idle(r);
  assertPrimary();assert.equal(r.stored['reception:syncStatusAt'],'');assert.equal(api(r,'/api/outreach/claim').length,claimCount);assert.equal(dom(r,'RX_SEND').length,0);
  passed('513 healthy monitoring clears only sync warning and timestamp',{primaryErrorPreserved:true,diagnosticPreserved:true,running:false,sends:0});
}
(async()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(extension,'manifest.json'),'utf8'));
  if(old510)await red510();else{await sequentialTasks();await stoppedQueue();await collecting();await stopDuringRead();await taskFailureSurvivesSyncWarning()}
  const sha=crypto.createHash('sha256').update(fs.readFileSync(path.join(extension,'modules/reception/worker.js'))).digest('hex');
  console.log(JSON.stringify({result:'PASS',version:manifest.version,extension,receptionWorkerSHA256:sha,checks:checks.length,offline:true,actualAlarmEvents:true,contentReplies:'controlled mock-runtime',realCustomersContacted:0,details:checks}));
})().catch(error=>{console.error(error);process.exitCode=1});
