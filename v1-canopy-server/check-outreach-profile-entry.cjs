'use strict';
// Isolated unified-worker fixtures only. No network, account, credential or real
// platform is used: makeRuntime supplies mock API, tabs, debugger and DOM replies.
const assert=require('node:assert/strict');
const path=require('node:path');
const vm=require('node:vm');
const {makeRuntime,until}=require('./tests/agent-plugin/mock-runtime.cjs');
const extension=path.resolve(process.env.RX_AGENT_EXTENSION||process.argv[2]||path.join(__dirname,'dist/canopy-agent'));
const envelope=(module,message)=>({rxAgent:1,module,message});
const checks=[];
const point={x:165.5,y:87.25};
const parkingPoint={x:410.25,y:52.5};
function deferred(){let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}}
async function bounded(promise,description){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timed out: '+description)),1500)})])}finally{clearTimeout(timer)}}
function passed(name){checks.push(name);console.log('PASS '+name)}
function successful(value){assert(!value?.error,JSON.stringify(value));return value?.data??value}
async function command(runtime,module,message){
  const response=await runtime.message(envelope(module,message));
  assert.equal(response.responses.length,1,'One unified responder: '+module+'/'+message.type);
  return response.value;
}
async function fixture(){
  const r=makeRuntime(extension);
  await until(()=>vm.runInContext('!!globalThis.RXAgentReady',r.context),'unified worker readiness');
  await vm.runInContext('globalThis.RXAgentReady',r.context);
  await vm.runInContext('globalThis.RXAgent.boot',r.context);
  successful(await command(r,'control',{type:'pair',base:'http://127.0.0.1:18991',code:'123456789012',deviceMark:'离线点击回归设备'}));
  return r;
}
function sender(r,tabId){return {id:r.chrome.runtime.id,tab:{id:tabId,url:r.task.profileUrl},url:r.task.profileUrl,frameId:0}}
async function entry(r,task,tabId,options={}){
  const payload={type:'RX_CLICK_PROFILE_ENTRY',taskId:task.id,operationId:task.operationId,...options.message};
  const response=await r.message(envelope(options.module||'reception',payload),{...sender(r,tabId),...options.sender},options.timeout||3000);
  assert.equal(response.responses.length,1,'Profile entry has one responder');
  return response.value;
}
function conversationEntry(r,task,tabId,options={}){
  return entry(r,task,tabId,{...options,message:{...options.message,type:'RX_CLICK_CONVERSATION_ENTRY'}});
}
function imClose(r,task,tabId,options={}){
  return entry(r,task,tabId,{...options,message:{...options.message,type:'RX_CLICK_IM_CLOSE'}});
}
function taskSend(r,task,tabId,options={}){
  return entry(r,task,tabId,{...options,message:{...options.message,type:'RX_CLICK_TASK_SEND'}});
}
function sendOutcome(response){
  if(response?.error)return {clicked:false,attempted:false,error:response.error};
  assert(response?.data);return response.data;
}
function sendReceipt(outcome){
  return {data:{status:outcome.clicked?'sent':outcome.attempted?'unknown':'failed',attempted:outcome.attempted,
    ...(outcome.clicked?{messageId:'offline-trusted-send-receipt'}:{}),error:outcome.error||''}};
}
function mouseCalls(r){return r.calls.filter(call=>call.kind==='debugger-command'&&call.method==='Input.dispatchMouseEvent')}
function parkingCalls(r){return mouseCalls(r).filter(call=>call.params.type==='mouseMoved'&&call.params.buttons===0)}
function pressed(r){return mouseCalls(r).filter(call=>call.params.type==='mousePressed')}
function verifyCalls(r,type='RX_VERIFY_PROFILE_ENTRY'){return r.calls.filter(call=>call.kind==='dom'&&call.message.type===type)}
function attachmentCalls(r){return r.calls.filter(call=>call.kind==='debugger-attach')}
function detachmentCalls(r){return r.calls.filter(call=>call.kind==='debugger-detach')}
function attachDom(r,{onOpen,onVerify,onVerifyConversation,onVerifyClose,onVerifyCloseSettle,onVerifyEditor,onVerifyTaskSend,onRead,onSend}={}){
  let checks=0,listChecks=0,closeChecks=0,settleChecks=0,sendChecks=0;
  r.setDomHandler(async(tabId,message)=>{
    if(message.type==='RX_OPEN_CHAT')return onOpen?onOpen(message.task,tabId):{data:{opened:true}};
    if(message.type==='RX_VERIFY_PROFILE_ENTRY'){
      checks++;
      return onVerify?onVerify(message.task,tabId,checks):{data:{ready:true,...point,profileUrl:message.task.profileUrl}};
    }
    if(message.type==='RX_VERIFY_CONVERSATION_ENTRY'){
      listChecks++;
      return onVerifyConversation?onVerifyConversation(message.task,tabId,listChecks):{data:{ready:true,...point,profileUrl:message.task.profileUrl,identitySource:'rowProfileLink'}};
    }
    if(message.type==='RX_VERIFY_IM_CLOSE'){
      closeChecks++;
      return onVerifyClose?onVerifyClose(message.task,tabId,closeChecks):{data:{ready:true,...point,profileUrl:message.task.profileUrl,identitySource:'imCloseControl'}};
    }
    if(message.type==='RX_VERIFY_IM_CLOSE_SETTLE'){
      settleChecks++;
      return onVerifyCloseSettle?onVerifyCloseSettle(message.task,tabId,settleChecks):{data:{ready:true,pending:false,skip:true,profileUrl:message.task.profileUrl,identitySource:'targetConversationReady'}};
    }
    if(message.type==='RX_VERIFY_EDITOR')return onVerifyEditor?onVerifyEditor(message,tabId):{data:{ready:true}};
    if(message.type==='RX_VERIFY_TASK_SEND'){
      sendChecks++;
      return onVerifyTaskSend?onVerifyTaskSend(message.task,tabId,sendChecks):{data:{ready:true,...point,profileUrl:message.task.profileUrl,identitySource:'taskSendControl'}};
    }
    if(message.type==='RX_READ_CONVERSATION')return onRead?onRead(message,tabId):{data:{profileUrl:r.task.profileUrl,name:r.task.name,messages:[],orderVerified:true,directionVerified:true}};
    if(message.type==='RX_SEND')return onSend?onSend(message.task,tabId):{data:{status:'sent',attempted:true,messageId:'offline-profile-entry-receipt'}};
    if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
    return {data:{}};
  });
}
async function execute(r){return command(r,'reception',{type:'execute',taskId:r.task.id})}
function failedWithoutMessage(r,result){
  assert(result?.error,'The simulated open failure stops task execution');
  assert(!r.calls.some(call=>call.kind==='dom'&&call.message.type==='RX_SEND'),'No message send after failed profile opening');
  const receipt=r.calls.find(call=>call.endpoint==='/api/outreach/result');
  assert(receipt,'The failed opening is settled');
  assert.equal(receipt.body.status,'failed');assert.equal(receipt.body.attempted,false);
}

async function successfulClick(){
  const r=await fixture();let openedTask,openedTab;
  attachDom(r,{onOpen:async(task,tabId)=>{
    openedTask=task;openedTab=tabId;
    successful(await entry(r,task,tabId,{message:{x:99999,y:-1,action:'doubleClick',button:'right'}}));
    return {data:{opened:true}};
  }});
  successful(await execute(r));
  assert.equal(verifyCalls(r).length,2,'Two content verifications surround mouse movement');
  assert(verifyCalls(r).every(call=>call.id===openedTab&&call.module==='reception'));
  for(const call of verifyCalls(r))assert.deepEqual(call.message.task,JSON.parse(JSON.stringify(openedTask)),'Only the granted task is sent to the content verifier');
  const mouse=mouseCalls(r);
  assert.deepEqual(mouse.map(call=>call.params.type),['mouseMoved','mousePressed','mouseReleased']);
  assert(mouse.every(call=>call.target.tabId===openedTab&&call.params.x===point.x&&call.params.y===point.y),'Caller coordinates cannot change the verified click');
  assert.equal(mouse[0].params.button,'none');
  for(const call of mouse.slice(1)){assert.equal(call.params.button,'left');assert.equal(call.params.clickCount,1)}
  const sequence=r.calls.filter(call=>call.kind==='dom'&&call.message.type==='RX_VERIFY_PROFILE_ENTRY'||call.kind==='debugger-command'||call.kind==='debugger-detach').map(call=>call.kind==='dom'?'verify':call.kind==='debugger-detach'?'detach':call.params.type);
  assert.deepEqual(sequence,['verify','mouseMoved','verify','mousePressed','mouseReleased','detach']);
  assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  assert(r.calls.findIndex(call=>call.kind==='dom'&&call.message.type==='RX_SEND')>r.calls.findIndex(call=>call.kind==='debugger-detach'),'Opening finishes before message execution');
  const completedCalls=r.calls.length;
  const after=await entry(r,openedTask,openedTab);assert(after.error,'Opening authorization is cleared after completion');
  assert(!r.calls.slice(completedCalls).some(call=>call.kind==='debugger-command'||call.kind==='debugger-attach'||call.kind==='dom'&&call.message.type==='RX_VERIFY_PROFILE_ENTRY'));
  passed('unified routing: trusted profile click, two verifications, exact coordinates, cleanup and revoked completion grant');
}

async function scopeAndLimit(){
  const r=await fixture();
  const missing=await entry(r,{id:r.task.id,operationId:'no-active-grant'},1);assert(missing.error);assert.equal(attachmentCalls(r).length,0);
  attachDom(r,{onOpen:async(task,tabId)=>{
    const invalids=[
      ['task id',{message:{taskId:'other-task'}}],
      ['operation',{message:{operationId:'other-operation'}}],
      ['frame',{sender:{frameId:1}}],
      ['tab',{sender:{tab:{id:tabId+1,url:r.task.profileUrl}}}],
      ['profile path',{sender:{url:'https://www.douyin.com/user/other-customer'}}],
      ['origin',{sender:{url:'https://www.douyin.com.evil.invalid/user/offline_agent_target'}}],
      ['non-platform UI',{sender:{url:r.chrome.runtime.getURL('panel.html')}}]
    ];
    for(const [name,options]of invalids){const result=await entry(r,task,tabId,options);assert(result.error,name+' is rejected')}
    assert.equal(attachmentCalls(r).length,0,'Rejected callers cannot attach the debugger');assert.equal(verifyCalls(r).length,0);
    successful(await entry(r,task,tabId));successful(await entry(r,task,tabId));
    const before=r.calls.length;const third=await entry(r,task,tabId);assert.match(third.error,/上限|执行/);
    assert(!r.calls.slice(before).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'||call.kind==='dom'&&call.message.type==='RX_VERIFY_PROFILE_ENTRY'),'Third click does not reach content or debugger');
    return {error:'离线测试在打开步骤结束'};
  }});
  failedWithoutMessage(r,await execute(r));
  assert.equal(pressed(r).length,2);assert.equal(verifyCalls(r).length,4);
  assert.equal(attachmentCalls(r).length,2);assert.equal(detachmentCalls(r).length,2);
  passed('opening grant scopes task, operation, top frame, exact origin/profile and tab; maximum two clicks');
}

async function verificationFailures(){
  const cases=[
    ['first verification rejected',(_task,_tabId,index)=>index===1?{error:'离线入口核验失败'}:undefined,0],
    ['second verification rejected',(_task,_tabId,index)=>index===2?{error:'离线二次核验失败'}:undefined,1],
    ['button moved between verifications',(task,_tabId,index)=>({data:{ready:true,...point,x:point.x+(index===2?5:0),profileUrl:task.profileUrl}}),1],
    ['content reports wrong profile',(task)=>({data:{ready:true,...point,profileUrl:task.profileUrl+'-wrong'}}),0],
    ['non-finite coordinate',(task)=>({data:{ready:true,x:NaN,y:point.y,profileUrl:task.profileUrl}}),0],
    ['negative coordinate',(task)=>({data:{ready:true,x:-1,y:point.y,profileUrl:task.profileUrl}}),0],
    ['not-ready verifier',(task)=>({data:{ready:false,...point,profileUrl:task.profileUrl}}),0]
  ];
  for(const [name,onVerify,movementCount]of cases){
    const r=await fixture();
    attachDom(r,{onVerify:async(task,tabId,index)=>(await onVerify(task,tabId,index))??{data:{ready:true,...point,profileUrl:task.profileUrl}},onOpen:async(task,tabId)=>{
      const response=await entry(r,task,tabId);assert(response.error,name+' must not click');return {error:response.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(pressed(r).length,0,name);
    assert.equal(mouseCalls(r).length,movementCount,name);
    assert.equal(attachmentCalls(r).length,1,name);assert.equal(detachmentCalls(r).length,1,name+' detaches in finally');
  }
  passed('failed verification, moving button, identity mismatch and invalid coordinates never press and always detach');
}

async function pendingVerificationPause(){
  for(const heldVerification of [1,2]){
    const r=await fixture(),entered=deferred(),gate=deferred();let clickResult;
    attachDom(r,{onVerify:async(task,_tabId,index)=>{
      if(index===heldVerification){entered.resolve();await gate.promise}
      return {data:{ready:true,...point,profileUrl:task.profileUrl}};
    },onOpen:async(task,tabId)=>{
      clickResult=await entry(r,task,tabId);return {error:clickResult.error||'离线暂停测试结束'};
    }});
    const running=execute(r);await bounded(entered.promise,'held profile verification '+heldVerification);
    assert.equal(pressed(r).length,0);
    const paused=successful(await command(r,'control',{type:'pause-all'}));assert.equal(paused.paused,true);
    const pausedAt=r.calls.length;gate.resolve();const result=await running;
    assert(clickResult.error,'Pending verification is cancelled');failedWithoutMessage(r,result);
    assert.equal(pressed(r).length,0,'Pause wins before mousePressed at verification '+heldVerification);
    assert(!r.calls.slice(pausedAt).some(call=>call.kind==='debugger-command'),'Paused operation dispatches no late mouse events');
    assert.equal(detachmentCalls(r).length,1,'Cancelled opening detaches');assert.equal(r.stored['reception:running'],false);
  }
  passed('pause while either verification is pending prevents mouse press and late events, then detaches');
}

async function concurrentClick(){
  const r=await fixture(),entered=deferred(),gate=deferred();let count=0;
  attachDom(r,{onVerify:async(task)=>{
    if(++count===1){entered.resolve();await gate.promise}
    return {data:{ready:true,...point,profileUrl:task.profileUrl}};
  },onOpen:async(task,tabId)=>{
    const first=entry(r,task,tabId);await bounded(entered.promise,'concurrent click verification');
    const duplicate=await entry(r,task,tabId);assert.match(duplicate.error,/执行|上限/);
    gate.resolve();successful(await first);return {data:{opened:true}};
  }});
  successful(await execute(r));assert.equal(pressed(r).length,1);assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  passed('concurrent same-operation click is rejected without another attachment or mouse press');
}

async function successfulConversationClick(){
  for(const identitySource of ['rowProfileLink','profileNameAvatar']){
    const r=await fixture();let taskUsed,tabUsed;
    attachDom(r,{onVerifyConversation:async task=>({data:{ready:true,...point,profileUrl:task.profileUrl,identitySource}}),onOpen:async(task,tabId)=>{
      taskUsed=task;tabUsed=tabId;
      successful(await conversationEntry(r,task,tabId,{message:{x:99999,y:-1,action:'doubleClick',button:'right'}}));
      return {data:{opened:true}};
    }});
    successful(await execute(r));
    const checks=verifyCalls(r,'RX_VERIFY_CONVERSATION_ENTRY');assert.equal(checks.length,2);
    assert(checks.every(call=>call.id===tabUsed&&call.module==='reception'));
    for(const call of checks)assert.deepEqual(call.message.task,JSON.parse(JSON.stringify(taskUsed)));
    assert.equal(verifyCalls(r).length,0,'List navigation does not silently ask the profile verifier');
    const mouse=mouseCalls(r);assert.deepEqual(mouse.map(call=>call.params.type),['mouseMoved','mousePressed','mouseReleased']);
    assert(mouse.every(call=>call.target.tabId===tabUsed&&call.params.x===point.x&&call.params.y===point.y),'List caller cannot supply coordinates');
    assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
    const before=r.calls.length;assert((await conversationEntry(r,taskUsed,tabUsed)).error,'Finished grant cannot navigate a list');
    assert(!r.calls.slice(before).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'));
  }
  passed('list navigation uses exactly two target verifications, accepted identity sources and granted coordinates');
}

async function conversationScopeAndLimit(){
  const r=await fixture();
  assert((await conversationEntry(r,{id:r.task.id,operationId:'not-active'},1)).error);assert.equal(attachmentCalls(r).length,0);
  attachDom(r,{onOpen:async(task,tabId)=>{
    for(const options of [
      {message:{taskId:'another-task'}},{message:{operationId:'another-operation'}},
      {sender:{frameId:1}},{sender:{tab:{id:tabId+1,url:r.task.profileUrl}}},
      {sender:{url:'https://www.douyin.com/user/another-user'}},
      {sender:{url:'https://www.douyin.com.evil.invalid/user/offline_agent_target'}},
      {sender:{url:r.chrome.runtime.getURL('panel.html')}}
    ])assert((await conversationEntry(r,task,tabId,options)).error,'List click obeys the same task and sender grant');
    assert.equal(attachmentCalls(r).length,0);
    successful(await entry(r,task,tabId));
    successful(await conversationEntry(r,task,tabId));
    const afterList=r.calls.length;
    assert.match((await conversationEntry(r,task,tabId)).error,/上限|执行/);
    assert(!r.calls.slice(afterList).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'),'Second list click is rejected before attachment');
    successful(await entry(r,task,tabId));
    const afterProfiles=r.calls.length;
    assert.match((await entry(r,task,tabId)).error,/上限|执行/);
    assert.match((await conversationEntry(r,task,tabId)).error,/上限|执行/);
    assert(!r.calls.slice(afterProfiles).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'),'Neither API resets the other budget');
    return {data:{opened:true}};
  }});
  successful(await execute(r));assert.equal(pressed(r).length,3);
  assert.equal(verifyCalls(r,'RX_VERIFY_CONVERSATION_ENTRY').length,2);
  assert.equal(verifyCalls(r).length,4);
  passed('list grant scopes caller and permits one row click without changing the two-click profile budget');
}

async function conversationVerificationFailures(){
  const cases=[
    ['rejected list verifier',(_task,_index)=>({error:'行核验失败'}),0],
    ['unknown identity source',(task)=>({data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'nicknameOnly'}}),0],
    ['missing identity source',(task)=>({data:{ready:true,...point,profileUrl:task.profileUrl}}),0],
    ['identity source changes',(task,index)=>({data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:index===1?'rowProfileLink':'profileNameAvatar'}}),1],
    ['list point moves',(task,index)=>({data:{ready:true,...point,x:point.x+(index===2?4:0),profileUrl:task.profileUrl,identitySource:'rowProfileLink'}}),1],
    ['list reports another profile',(task)=>({data:{ready:true,...point,profileUrl:task.profileUrl+'-other',identitySource:'rowProfileLink'}}),0],
    ['list point is not finite',(task)=>({data:{ready:true,x:Infinity,y:point.y,profileUrl:task.profileUrl,identitySource:'rowProfileLink'}}),0]
  ];
  for(const [name,verify,moves]of cases){
    const r=await fixture();
    attachDom(r,{onVerifyConversation:async(task,_tabId,index)=>verify(task,index),onOpen:async(task,tabId)=>{
      const result=await conversationEntry(r,task,tabId);assert(result.error,name);return {error:result.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(pressed(r).length,0,name);assert.equal(mouseCalls(r).length,moves,name);
    assert.equal(attachmentCalls(r).length,1,name);assert.equal(detachmentCalls(r).length,1,name+' detaches');
  }
  passed('unknown or changed list identity source, invalid profile and moving row never press and always detach');
}

async function pendingConversationPause(){
  for(const held of [1,2]){
    const r=await fixture(),entered=deferred(),gate=deferred();let result;
    attachDom(r,{onVerifyConversation:async(task,_tabId,index)=>{
      if(index===held){entered.resolve();await gate.promise}
      return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'rowProfileLink'}};
    },onOpen:async(task,tabId)=>{
      result=await conversationEntry(r,task,tabId);return {error:result.error||'列表取消测试终止'};
    }});
    const running=execute(r);await bounded(entered.promise,'held list verification '+held);
    successful(await command(r,'control',{type:'pause-all'}));
    const pausedAt=r.calls.length;gate.resolve();failedWithoutMessage(r,await running);
    assert(result.error);assert.equal(pressed(r).length,0);
    assert(!r.calls.slice(pausedAt).some(call=>call.kind==='debugger-command'),'Cancelled list selection has no late mouse event');
    assert.equal(detachmentCalls(r).length,1);
  }
  passed('pause at either list verification stops mouse press and later mouse events');
}

async function mixedConcurrentClicks(){
  for(const heldKind of ['profile','conversation','close']){
    const r=await fixture(),entered=deferred(),gate=deferred();let count=0;
    const verify=async task=>{
      if(++count===1){entered.resolve();await gate.promise}
      return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'rowProfileLink'}};
    };
    attachDom(r,{onVerify:verify,onVerifyConversation:verify,onVerifyClose:async task=>{
      await verify(task);return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'imCloseControl'}};
    },onOpen:async(task,tabId)=>{
      const initial=heldKind==='profile'?entry(r,task,tabId):heldKind==='conversation'?conversationEntry(r,task,tabId):imClose(r,task,tabId);
      await bounded(entered.promise,'shared opening click lock');
      assert.match((await entry(r,task,tabId)).error,/执行|上限/);
      assert.match((await conversationEntry(r,task,tabId)).error,/执行|上限/);
      assert.match((await imClose(r,task,tabId)).error,/执行|上限/);
      gate.resolve();successful(await initial);return {data:{opened:true}};
    }});
    successful(await execute(r));assert.equal(attachmentCalls(r).length,1);assert.equal(pressed(r).length,1);assert.equal(detachmentCalls(r).length,1);
  }
  passed('profile, list and IM close APIs share one in-flight click lock and debugger ownership');
}

async function successfulImClose(){
  const r=await fixture();let grantedTask,grantedTab;
  attachDom(r,{onOpen:async(task,tabId)=>{
    grantedTask=task;grantedTab=tabId;
    successful(await imClose(r,task,tabId,{message:{x:999999,y:-1,action:'doubleClick',button:'right'}}));
    return {data:{opened:true}};
  }});
  successful(await execute(r));
  const checked=verifyCalls(r,'RX_VERIFY_IM_CLOSE');assert.equal(checked.length,2);
  for(const call of checked){assert.equal(call.id,grantedTab);assert.equal(call.module,'reception');assert.deepEqual(call.message.task,JSON.parse(JSON.stringify(grantedTask)))}
  assert.equal(verifyCalls(r).length,0);assert.equal(verifyCalls(r,'RX_VERIFY_CONVERSATION_ENTRY').length,0);
  const mouse=mouseCalls(r);assert.deepEqual(mouse.map(call=>call.params.type),['mouseMoved','mousePressed','mouseReleased']);
  assert(mouse.every(call=>call.target.tabId===grantedTab&&call.params.x===point.x&&call.params.y===point.y),'Close caller cannot choose coordinates');
  assert.equal(mouse[0].params.button,'none');
  for(const call of mouse.slice(1)){assert.equal(call.params.button,'left');assert.equal(call.params.clickCount,1)}
  assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  const before=r.calls.length;assert((await imClose(r,grantedTask,grantedTab)).error);
  assert(!r.calls.slice(before).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'),'Completed task revokes close authorization');
  passed('IM close uses exactly two granted-task verifications, exact content coordinates and cleanup');
}

async function imCloseScopeAndLimit(){
  const r=await fixture();
  assert((await imClose(r,{id:r.task.id,operationId:'inactive'},1)).error);assert.equal(attachmentCalls(r).length,0);
  attachDom(r,{onOpen:async(task,tabId)=>{
    for(const options of [
      {message:{taskId:'another-task'}},{message:{operationId:'another-operation'}},
      {sender:{frameId:1}},{sender:{tab:{id:tabId+1,url:r.task.profileUrl}}},
      {sender:{url:'https://www.douyin.com/user/another-user'}},
      {sender:{url:'https://www.douyin.com.evil.invalid/user/offline_agent_target'}},
      {sender:{url:r.chrome.runtime.getURL('panel.html')}}
    ])assert((await imClose(r,task,tabId,options)).error,'Close obeys task, operation, frame, tab and route scope');
    assert.equal(attachmentCalls(r).length,0);assert.equal(verifyCalls(r,'RX_VERIFY_IM_CLOSE').length,0);
    successful(await imClose(r,task,tabId));successful(await entry(r,task,tabId));successful(await conversationEntry(r,task,tabId));
    successful(await imClose(r,task,tabId));
    let before=r.calls.length;assert.match((await imClose(r,task,tabId)).error,/执行|上限/);
    assert(!r.calls.slice(before).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'),'Third close is rejected before attachment');
    successful(await entry(r,task,tabId));before=r.calls.length;
    for(const click of [entry,conversationEntry,imClose])assert.match((await click(r,task,tabId)).error,/执行|上限/);
    assert(!r.calls.slice(before).some(call=>call.kind==='debugger-attach'||call.kind==='debugger-command'),'No opening API resets another budget');
    return {data:{opened:true}};
  }});
  successful(await execute(r));assert.equal(pressed(r).length,5);
  assert.equal(verifyCalls(r,'RX_VERIFY_IM_CLOSE').length,4);assert.equal(verifyCalls(r).length,4);assert.equal(verifyCalls(r,'RX_VERIFY_CONVERSATION_ENTRY').length,2);
  assert.equal(attachmentCalls(r).length,5);assert.equal(detachmentCalls(r).length,5);
  passed('IM close scope and two-close budget are independent of two profile and one row clicks');
}

async function imCloseVerificationFailures(){
  const reply=(task,extra={})=>({data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'imCloseControl',...extra}});
  const cases=[
    ['first verifier rejects',(_task,index)=>index===1?{error:'真实草稿存在，不可关闭'}:undefined,0],
    ['second verifier rejects',(_task,index)=>index===2?{error:'关闭控件已变化'}:undefined,1],
    ['first verifier transport rejects',()=>{throw Error('offline transport rejected')},0],
    ['second verifier transport rejects',(_task,index)=>{if(index===2)throw Error('offline transport rejected')},1],
    ['unknown close source',task=>reply(task,{identitySource:'arbitraryButton'}),0],
    ['missing close source',task=>reply(task,{identitySource:undefined}),0],
    ['close source changes', (task,index)=>reply(task,{identitySource:index===1?'imCloseControl':'rowProfileLink'}),1],
    ['wrong target profile',task=>reply(task,{profileUrl:task.profileUrl+'-wrong'}),0],
    ['close position moves',(task,index)=>reply(task,{x:point.x+(index===2?4:0)}),1],
    ['invalid close coordinate',task=>reply(task,{x:Infinity}),0],
    ['negative close coordinate',task=>reply(task,{y:-1}),0],
    ['close not ready',task=>reply(task,{ready:false}),0]
  ];
  for(const [name,verify,moves]of cases){
    const r=await fixture();
    attachDom(r,{onVerifyClose:async(task,_tabId,index)=>(await verify(task,index))??reply(task),onOpen:async(task,tabId)=>{
      const result=await imClose(r,task,tabId);assert(result.error,name);return {error:result.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(pressed(r).length,0,name);assert.equal(mouseCalls(r).length,moves,name);
    assert.equal(attachmentCalls(r).length,1,name);assert.equal(detachmentCalls(r).length,1,name+' detaches');
  }
  passed('IM close rejects drafts, changing controls, wrong source or profile and failed verifications before pressing');
}

async function pendingImClosePause(){
  for(const held of [1,2]){
    const r=await fixture(),entered=deferred(),gate=deferred();let closeResult;
    attachDom(r,{onVerifyClose:async(task,_tabId,index)=>{
      if(index===held){entered.resolve();await gate.promise}
      return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'imCloseControl'}};
    },onOpen:async(task,tabId)=>{closeResult=await imClose(r,task,tabId);return {error:closeResult.error||'关闭取消测试终止'}}});
    const running=execute(r);await bounded(entered.promise,'pending close verification '+held);
    successful(await command(r,'control',{type:'pause-all'}));const pausedAt=r.calls.length;gate.resolve();
    failedWithoutMessage(r,await running);assert(closeResult.error);assert.equal(pressed(r).length,0);
    assert(!r.calls.slice(pausedAt).some(call=>call.kind==='debugger-command'),'Cancelled close has no late mouse action');
    assert.equal(detachmentCalls(r).length,1);
  }
  passed('pause during either pending close verification prevents mouse press and all late mouse actions');
}

async function imCloseTabStability(){
  for(const [name,patch,held]of [
    ['initial loading',{status:'loading'},0],['initial pending route',{pendingUrl:'https://www.douyin.com/user/pending'},0],
    ['initial wrong route',{url:'https://www.douyin.com/user/other'},0],
    ['pending route after first verification',{pendingUrl:'https://www.douyin.com/user/pending'},1],
    ['pending route after second verification',{pendingUrl:'https://www.douyin.com/user/pending'},2],
    ['loading after second verification',{status:'loading'},2],
    ['route changed after second verification',{url:'https://www.douyin.com/user/other'},2]
  ]){
    const r=await fixture();
    attachDom(r,{onVerifyClose:async(task,tabId,index)=>{
      if(index===held)Object.assign(r.tabs.get(tabId),patch);
      return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'imCloseControl'}};
    },onOpen:async(task,tabId)=>{
      if(!held)Object.assign(r.tabs.get(tabId),patch);
      const result=await imClose(r,task,tabId);assert(result.error,name);return {error:result.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(pressed(r).length,0,name);
    assert.equal(mouseCalls(r).length,held===2?1:0,name);
    assert.equal(attachmentCalls(r).length,held?1:0,name);assert.equal(detachmentCalls(r).length,held?1:0,name);
  }
  passed('IM close rejects loading, pending navigation and changed routes before attachment or after either verifier');
}

function postClosePark(task,extra={}){return {data:{ready:true,pending:false,skip:false,profileUrl:task.profileUrl,identitySource:'postCloseStaticProfile',...parkingPoint,...extra}}}
function postCloseSkip(task){return {data:{ready:true,pending:false,skip:true,profileUrl:task.profileUrl,identitySource:'targetConversationReady'}}}
function postClosePending(task){return {data:{ready:false,pending:true,profileUrl:task.profileUrl}}}

async function successfulPostCloseParking(){
  for(const pendingReads of [0,2]){
    const r=await fixture();let grantedTask,grantedTab;
    attachDom(r,{onVerifyCloseSettle:async(task,_tabId,index)=>index<=pendingReads?postClosePending(task):postClosePark(task),onOpen:async(task,tabId)=>{
      grantedTask=task;grantedTab=tabId;
      const result=successful(await imClose(r,task,tabId,{message:{x:999999,y:-1,parkX:999999,parkY:-1,action:'click',button:'right'}}));
      assert.equal(result.postCloseMouseMoved,true);assert.equal(result.parkSource,'postCloseStaticProfile');return {data:{opened:true}};
    }});
    successful(await execute(r));
    const verified=verifyCalls(r,'RX_VERIFY_IM_CLOSE_SETTLE');assert.equal(verified.length,pendingReads+2);
    for(const call of verified){assert.equal(call.id,grantedTab);assert.equal(call.module,'reception');assert.deepEqual(call.message.task,JSON.parse(JSON.stringify(grantedTask)))}
    const parked=parkingCalls(r);assert.equal(parked.length,1);assert.equal(parked[0].params.x,parkingPoint.x);assert.equal(parked[0].params.y,parkingPoint.y);assert.equal(parked[0].params.button,'none');
    assert.equal(pressed(r).length,1);assert.equal(mouseCalls(r).length,4);
    const releasedAt=r.calls.findIndex(call=>call.kind==='debugger-command'&&call.params.type==='mouseReleased');
    assert(verified.every(call=>r.calls.indexOf(call)>releasedAt),'No settle probe before the authorized close release');
    assert(r.calls.indexOf(parked[0])>r.calls.indexOf(verified[verified.length-1]),'Static move follows both ready probes');
    assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1,'One debugger session covers close and parking');
  }
  passed('post-close parking waits read-only then uses two granted static-point probes and one move without another click');
}

async function postCloseTargetReadySkips(){
  for(const readyAt of [1,2]){
    const r=await fixture();
    attachDom(r,{onVerifyCloseSettle:async(task,_tabId,index)=>index===readyAt?postCloseSkip(task):postClosePark(task),onOpen:async(task,tabId)=>{
      const result=successful(await imClose(r,task,tabId));assert.equal(result.postCloseMouseMoved,false);assert.equal(result.parkSource,'targetConversationReady');return {data:{opened:true}};
    }});
    successful(await execute(r));assert.equal(parkingCalls(r).length,0);assert.equal(pressed(r).length,1);assert.equal(mouseCalls(r).length,3);
    assert.equal(verifyCalls(r,'RX_VERIFY_IM_CLOSE_SETTLE').length,readyAt);assert.equal(detachmentCalls(r).length,1);
  }
  passed('target conversation ready at either post-close probe skips parking entirely');
}

async function postCloseVerificationFailures(){
  const cases=[
    ['rejected post-close probe',()=>({error:'新面板未核对'} )],
    ['missing post-close identity',task=>({data:{ready:true,pending:false,skip:false,...parkingPoint,profileUrl:task.profileUrl}})],
    ['wrong post-close route',task=>postClosePark(task,{profileUrl:task.profileUrl+'-wrong'})],
    ['unknown static source',task=>postClosePark(task,{identitySource:'arbitraryElement'})],
    ['wrong skip source',task=>postClosePark(task,{skip:true})],
    ['contradictory ready and pending',task=>postClosePark(task,{pending:true})],
    ['contradictory pending and skip',task=>({data:{ready:false,pending:true,skip:true,profileUrl:task.profileUrl}})],
    ['nonfinite static coordinate',task=>postClosePark(task,{x:Infinity})],
    ['negative static coordinate',task=>postClosePark(task,{y:-1})],
    ['static point changes',(task,index)=>postClosePark(task,{x:parkingPoint.x+(index===2?4:0)})],
    ['second probe becomes pending',(task,index)=>index===2?postClosePending(task):postClosePark(task)],
    ['second probe loses source',(task,index)=>postClosePark(task,index===2?{identitySource:'rowProfileLink'}:{})],
    ['second probe reports DOM change',(task,index)=>index===2?{error:'静态标题DOM已变化'}:postClosePark(task)],
    ['post-close transport rejects',()=>{throw Error('offline post-close transport rejected')}]
  ];
  for(const [name,verify]of cases){
    const r=await fixture();
    attachDom(r,{onVerifyCloseSettle:async(task,_tabId,index)=>verify(task,index),onOpen:async(task,tabId)=>{
      const result=await imClose(r,task,tabId);assert(result.error,name);return {error:result.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(parkingCalls(r).length,0,name);assert.equal(mouseCalls(r).length,3,name);
    assert.equal(pressed(r).length,1,name+' never adds a click');assert.equal(detachmentCalls(r).length,1,name+' detaches');
  }
  passed('invalid post-close identity, point, state or DOM proof never causes a parking move or extra click');
}

async function pendingPostClosePause(){
  for(const held of [1,2]){
    const r=await fixture(),entered=deferred(),gate=deferred();let closeResult;
    attachDom(r,{onVerifyCloseSettle:async(task,_tabId,index)=>{if(index===held){entered.resolve();await gate.promise}return postClosePark(task)},onOpen:async(task,tabId)=>{
      closeResult=await imClose(r,task,tabId);return {error:closeResult.error||'post-close pause test ends'};
    }});
    const running=execute(r);await bounded(entered.promise,'held post-close probe '+held);assert.equal(pressed(r).length,1);
    successful(await command(r,'control',{type:'pause-all'}));const pausedAt=r.calls.length;gate.resolve();failedWithoutMessage(r,await running);
    assert(closeResult.error);assert.equal(parkingCalls(r).length,0);
    assert(!r.calls.slice(pausedAt).some(call=>call.kind==='debugger-command'),'Cancel wins before any late hover move');assert.equal(detachmentCalls(r).length,1);
  }
  passed('pause during either post-close probe prevents late parking while preserving the single completed close');
}

async function postCloseBusyLock(){
  const r=await fixture(),entered=deferred(),gate=deferred();
  attachDom(r,{onVerifyCloseSettle:async(task,_tabId,index)=>{if(index===1){entered.resolve();await gate.promise}return postClosePark(task)},onOpen:async(task,tabId)=>{
    const closing=imClose(r,task,tabId);await bounded(entered.promise,'post-close shared busy lock');
    for(const click of [entry,conversationEntry,imClose])assert.match((await click(r,task,tabId)).error,/执行|上限/);
    assert.equal(attachmentCalls(r).length,1);assert.equal(pressed(r).length,1);gate.resolve();successful(await closing);return {data:{opened:true}};
  }});
  successful(await execute(r));assert.equal(parkingCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  passed('close retains shared busy lock and debugger ownership until post-close parking finishes');
}

async function postCloseTabChanges(){
  for(const [name,patch,indexToChange]of [
    ['pending route after first probe',{pendingUrl:'https://www.douyin.com/user/pending'},1],
    ['pending route after second probe',{pendingUrl:'https://www.douyin.com/user/pending'},2],
    ['new route after first probe',{url:'https://www.douyin.com/user/another'},1],
    ['new route after second probe',{url:'https://www.douyin.com/user/another'},2],
    ['loading after second probe',{status:'loading'},2]
  ]){
    const r=await fixture();
    attachDom(r,{onVerifyCloseSettle:async(task,tabId,index)=>{if(index===indexToChange)Object.assign(r.tabs.get(tabId),patch);return postClosePark(task)},onOpen:async(task,tabId)=>{
      const result=await imClose(r,task,tabId);assert(result.error,name);return {error:result.error};
    }});
    failedWithoutMessage(r,await execute(r));assert.equal(parkingCalls(r).length,0,name);assert.equal(pressed(r).length,1,name);assert.equal(detachmentCalls(r).length,1,name);
  }
  passed('tab route, loading and pending navigation changes at either post-close probe stop parking');
}

async function postCloseBudget(){
  const r=await fixture();
  attachDom(r,{onVerifyCloseSettle:async task=>postClosePark(task),onOpen:async(task,tabId)=>{
    successful(await imClose(r,task,tabId));successful(await entry(r,task,tabId));successful(await conversationEntry(r,task,tabId));
    successful(await imClose(r,task,tabId));successful(await entry(r,task,tabId));const before=r.calls.length;
    for(const click of [imClose,entry,conversationEntry])assert.match((await click(r,task,tabId)).error,/执行|上限/);
    assert(!r.calls.slice(before).some(call=>call.kind==='debugger-command'||call.kind==='debugger-attach'),'Budgets cannot be extended through parking');return {data:{opened:true}};
  }});
  successful(await execute(r));assert.equal(parkingCalls(r).length,2);assert.equal(pressed(r).length,5);
  assert.equal(verifyCalls(r,'RX_VERIFY_IM_CLOSE_SETTLE').length,4);assert.equal(attachmentCalls(r).length,5);assert.equal(detachmentCalls(r).length,5);
  passed('two-close limit permits at most two parking moves without changing profile or row budgets');
}

async function postClosePendingTimeout(){
  const r=await fixture(),gate=deferred();let closeResult;
  attachDom(r,{onVerifyCloseSettle:async()=>gate.promise,onOpen:async(task,tabId)=>{
    closeResult=await imClose(r,task,tabId,{timeout:6500});return {error:closeResult.error||'post-close timeout test ends'};
  }});
  const started=Date.now(),response=await r.message(envelope('reception',{type:'execute',taskId:r.task.id}),undefined,7500);
  assert.equal(response.responses.length,1);failedWithoutMessage(r,response.value);assert.match(closeResult.error,/超时/);
  assert(Date.now()-started<6500,'Hung read-only probe is bounded by its four-second settle timeout');
  const stoppedAt=r.calls.length;gate.resolve(postClosePark(r.task));await r.pause(40);
  assert.equal(parkingCalls(r).length,0);assert(!r.calls.slice(stoppedAt).some(call=>call.kind==='debugger-command'),'A late verifier response cannot revive parking');
  assert.equal(pressed(r).length,1);assert.equal(detachmentCalls(r).length,1);
  passed('hung post-close verifier times out, detaches and ignores its late ready response');
}

async function openingDiagnostics(){
  const r=await fixture(),diagnostic={buttonCandidates:0,listItems:2,candidateCount:0,stage:'conversation_entry'};
  attachDom(r,{onOpen:async()=>({error:'未找到可信目标会话',stage:'conversation_entry',diagnostic})});
  failedWithoutMessage(r,await execute(r));
  const saved=r.stored['reception:lastDiagnostic'];assert(saved);
  assert.equal(saved.stage,'打开私信会话');assert.equal(saved.openStage,'conversation_entry');assert.deepEqual(saved.details,diagnostic);assert(saved.at);
  assert(!JSON.stringify(saved).includes('TOKEN'));assert(!JSON.stringify(saved).includes(r.task.text));
  passed('opening failure retains sanitized stage and DOM counts for local diagnostics');
}

async function typingFailureDiagnostics(){
  const r=await fixture();let typedResponse;
  const unsafe={expectedLength:2,previousLength:0,currentLength:1,confirmedLength:0,isPrevious:false,isExpected:false,
    hasAttachment:false,multipleBlocks:false,unmarkedZeroWidth:0,markedFillerCount:1,focusMatches:true,selectionInEditor:true,
    baselineLength:1,baselineCodePoint:0x200B,unmarkedU200B:1,unmarkedU200C:0,unmarkedU200D:0,unmarkedFEFF:0,unmarkedLeadingCount:0,unmarkedTrailingCount:1,
    baselineApplied:true,baselineRetired:false,baselineNodeMatches:true,
    baselineRejectReason:0,editorDescendantRebuilds:2,initialCaretBoundary:1,editorHasSlateRoot:false,editorRootMatches:true,
    baselineEdgeLocked:true,renderedCaretBoundary:1,
    taskText:r.task.text,token:'TOKEN_SHOULD_NOT_ESCAPE',profileUrl:r.task.profileUrl,nested:{text:r.task.text},badNumber:4,
    characterElapsedMs:'not-a-number',timedOut:'not-a-boolean'};
  attachDom(r,{onVerifyEditor:async()=>({error:'离线编辑器进度不一致',diagnostic:unsafe}),onSend:async(task,tabId)=>{
    const response=await r.message(envelope('reception',{type:'RX_TYPE_TASK_EDITOR',taskId:task.id,operationId:task.operationId}),sender(r,tabId));
    assert.equal(response.responses.length,1);typedResponse=response.value;assert(typedResponse.error);
    return {data:{status:'failed',attempted:false,error:typedResponse.error,diagnostic:typedResponse.diagnostic}};
  }});
  const result=successful(await execute(r));assert.equal(result.status,'failed');
  assert(typedResponse.diagnostic);assert.equal(typedResponse.diagnostic.phase,1);assert.equal(typedResponse.diagnostic.characterIndex,1);
  assert.equal(typedResponse.diagnostic.expectedLength,2);assert.equal(typedResponse.diagnostic.focusMatches,true);
  for(const key of ['baselineLength','baselineCodePoint','unmarkedU200B','unmarkedU200C','unmarkedU200D','unmarkedFEFF','unmarkedLeadingCount','unmarkedTrailingCount','baselineApplied','baselineRetired','baselineNodeMatches','baselineRejectReason','editorDescendantRebuilds','initialCaretBoundary','editorHasSlateRoot','editorRootMatches','baselineEdgeLocked','renderedCaretBoundary'])assert.equal(typedResponse.diagnostic[key],unsafe[key],key+' survives the safe diagnostic path');
  assert.equal(typedResponse.diagnostic.timedOut,false);assert(Number.isSafeInteger(typedResponse.diagnostic.characterElapsedMs));
  assert.equal(r.calls.filter(call=>call.kind==='debugger-command'&&call.method==='Input.dispatchKeyEvent').length,0);
  assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  const saved=r.stored['reception:lastDiagnostic'];assert(saved);assert.equal(saved.stage,'发送并核对回执');assert.equal(saved.openStage,'editor_input');
  assert.deepEqual(saved.details,typedResponse.diagnostic);assert(saved.at);
  for(const secret of [r.task.text,'TOKEN_SHOULD_NOT_ESCAPE',r.task.profileUrl,'taskText','nested','badNumber'])assert(!JSON.stringify(saved).includes(secret));
  const receipt=r.calls.find(call=>call.endpoint==='/api/outreach/result');assert.equal(receipt.body.status,'failed');assert.equal(receipt.body.attempted,false);
  passed('typing error diagnostics cross worker reply and failed receipt into lastDiagnostic with only safe fields');
}

async function failedReceiptDiagnosticWhitelist(){
  const r=await fixture();
  attachDom(r,{onSend:async()=>({data:{status:'failed',attempted:false,error:'离线输入确认超时',diagnostic:{
    expectedLength:2,currentLength:1,previousLength:0,confirmedLength:0,isPrevious:true,isExpected:false,timedOut:true,
    hasAttachment:'false',multipleBlocks:0,unmarkedZeroWidth:-1,markedFillerCount:Infinity,pollCount:4,elapsedMs:1500,
    baselineLength:1.5,baselineCodePoint:-1,unmarkedU200B:NaN,unmarkedU200C:Infinity,unmarkedU200D:1000001,unmarkedFEFF:'65279',unmarkedLeadingCount:{count:1},unmarkedTrailingCount:null,
    baselineApplied:'true',baselineRetired:1,baselineNodeMatches:null,
    baselineRejectReason:1.5,editorDescendantRebuilds:-1,initialCaretBoundary:'before',editorHasSlateRoot:'false',editorRootMatches:null,
    baselineEdgeLocked:'true',renderedCaretBoundary:1.5,
    characterIndex:NaN,characterElapsedMs:1000001,selectionInEditor:true,task:r.task,text:r.task.text,token:'TOKEN_MUST_NOT_BE_STORED'
  }}})});
  assert.equal(successful(await execute(r)).status,'failed');
  const saved=r.stored['reception:lastDiagnostic'];assert(saved);assert.equal(saved.openStage,'editor_input');
  assert.deepEqual(saved.details,{expectedLength:2,previousLength:0,currentLength:1,confirmedLength:0,pollCount:4,elapsedMs:1500,isPrevious:true,isExpected:false,selectionInEditor:true,timedOut:true});
  assert(!JSON.stringify(saved).includes(r.task.text));assert(!JSON.stringify(saved).includes('TOKEN'));
  passed('failed receipt diagnostics reject arbitrary, nested, nonfinite, negative and wrong-type values');
}

async function successfulTaskSend(){
  const r=await fixture();let activeTask,activeTab,first,duplicate;r.task.profileUrl+='/';
  const missing=sendOutcome(await taskSend(r,{id:r.task.id,operationId:'missing-send-grant'},1));
  assert.equal(missing.clicked,false);assert.equal(missing.attempted,false);assert(missing.error);
  attachDom(r,{onVerifyTaskSend:async task=>({data:{ready:true,...point,profileUrl:task.profileUrl.replace(/\/$/,''),identitySource:'taskSendControl'}}),onSend:async(task,tabId)=>{
    activeTask=task;activeTab=tabId;
    first=sendOutcome(await taskSend(r,task,tabId));
    duplicate=sendOutcome(await taskSend(r,task,tabId));
    return sendReceipt(first);
  }});
  assert.equal(successful(await execute(r)).status,'sent');
  assert.deepEqual(first,{clicked:true,attempted:true});assert.equal(duplicate.clicked,false);assert.equal(duplicate.attempted,true);
  const proofs=verifyCalls(r,'RX_VERIFY_TASK_SEND');assert.equal(proofs.length,2);
  assert(proofs.every(call=>call.id===activeTab&&call.module==='reception'));
  assert(proofs.every(call=>JSON.stringify(call.message.task)===JSON.stringify(activeTask)));
  assert.deepEqual(mouseCalls(r).map(call=>call.params.type),['mouseMoved','mousePressed','mouseReleased']);
  assert(mouseCalls(r).every(call=>call.params.x===point.x&&call.params.y===point.y));
  assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  const ended=r.calls.length,revoked=sendOutcome(await taskSend(r,activeTask,activeTab));
  assert.equal(revoked.clicked,false);assert.equal(revoked.attempted,false);assert(revoked.error);
  assert(!r.calls.slice(ended).some(call=>call.kind==='debugger-command'||call.kind==='debugger-attach'));
  passed('approved send grant is independent of typing use, double-verifies one exact point and allows one press before revocation');
}
async function taskSendScope(){
  const r=await fixture();
  attachDom(r,{onSend:async(task,tabId)=>{
    const invalids=[{message:{taskId:'wrong-task'}},{message:{operationId:'wrong-op'}},{sender:{frameId:1}},
      {sender:{tab:{id:tabId+20,url:task.profileUrl}}},{sender:{url:'https://other.example/user/a'}},
      {sender:{url:'https://www.douyin.com/user/wrong-customer'}},{message:{x:point.x,y:point.y}},{message:{action:'press'}}];
    for(const options of invalids){const result=sendOutcome(await taskSend(r,task,tabId,options));assert.equal(result.clicked,false);assert.equal(result.attempted,false);assert(result.error)}
    assert.equal(attachmentCalls(r).length,0);assert.equal(verifyCalls(r,'RX_VERIFY_TASK_SEND').length,0);
    return sendReceipt(sendOutcome(await taskSend(r,task,tabId)));
  }});
  assert.equal(successful(await execute(r)).status,'sent');assert.equal(pressed(r).length,1);
  passed('send scope rejects wrong task, operation, frame, tab, origin, profile and caller-supplied coordinates or actions without pressing');
}
async function taskSendVerificationFailures(){
  const cases=[
    {at:1,reply:()=>({error:'草稿未确认'})},
    {at:2,reply:task=>({data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'unexpectedControl'}})},
    {at:2,reply:task=>({data:{ready:true,x:point.x+1,y:point.y,profileUrl:task.profileUrl,identitySource:'taskSendControl'}})},
    {at:2,reply:()=>({error:'发送控件已被替换或草稿已变化'})}
  ];
  for(const item of cases){
    const r=await fixture();let outcome;
    attachDom(r,{onVerifyTaskSend:async(task,_tab,index)=>index===item.at?item.reply(task):{data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'taskSendControl'}},
      onSend:async(task,tabId)=>{outcome=sendOutcome(await taskSend(r,task,tabId));return sendReceipt(outcome)}});
    assert.equal(successful(await execute(r)).status,'failed');assert.equal(outcome.attempted,false);assert.equal(outcome.clicked,false);assert(outcome.error);
    assert.equal(pressed(r).length,0);assert.equal(attachmentCalls(r).length,item.at===1?0:1);assert.equal(detachmentCalls(r).length,item.at===1?0:1);
  }
  passed('send verifier error, changed identity source, moved control or changed draft before pressing returns explicit failed with zero press');
}
async function pendingTaskSendPause(){
  for(const held of [1,2]){
    const r=await fixture(),gate=deferred();let waiting=false,outcome;
    attachDom(r,{onVerifyTaskSend:async(task,_tab,index)=>{if(index===held){waiting=true;await gate.promise}return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'taskSendControl'}}},
      onSend:async(task,tabId)=>{outcome=sendOutcome(await taskSend(r,task,tabId));return sendReceipt(outcome)}});
    const pending=execute(r);await until(()=>waiting,'send verification waiting');
    successful(await command(r,'reception',{type:'stop'}));gate.resolve();
    assert.equal(successful(await pending).status,'failed');assert.equal(outcome.attempted,false);assert.equal(pressed(r).length,0);
    assert.equal(detachmentCalls(r).length,held===1?0:1);
  }
  passed('cancel while either send verification is pending prevents all late mouse presses and returns a known zero-attempt failure');
}
async function concurrentTaskSend(){
  const r=await fixture(),gate=deferred();let waiting=false,first,duplicate;
  attachDom(r,{onVerifyTaskSend:async(task,_tab,index)=>{if(index===1){waiting=true;await gate.promise}return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'taskSendControl'}}},
    onSend:async(task,tabId)=>{const pending=taskSend(r,task,tabId);await until(()=>waiting,'send lock acquired');duplicate=sendOutcome(await taskSend(r,task,tabId));gate.resolve();first=sendOutcome(await pending);return sendReceipt(first)}});
  assert.equal(successful(await execute(r)).status,'sent');assert.equal(duplicate.clicked,false);assert.equal(duplicate.attempted,true);
  assert.equal(pressed(r).length,1);assert.equal(attachmentCalls(r).length,1);assert.equal(detachmentCalls(r).length,1);
  passed('in-flight send claim is exclusive and duplicate requests conservatively remain unknown without another debugger or press');
}
async function taskSendTabChanges(){
  for(const patch of [{status:'loading'},{pendingUrl:'https://www.douyin.com/user/navigating'},{url:'https://www.douyin.com/user/different'}]){
    const r=await fixture();let outcome;
    attachDom(r,{onVerifyTaskSend:async(task,tabId,index)=>{if(index===2)Object.assign(r.tabs.get(tabId),patch);return {data:{ready:true,...point,profileUrl:task.profileUrl,identitySource:'taskSendControl'}}},
      onSend:async(task,tabId)=>{outcome=sendOutcome(await taskSend(r,task,tabId));return sendReceipt(outcome)}});
    assert.equal(successful(await execute(r)).status,'failed');assert.equal(outcome.attempted,false);assert.equal(pressed(r).length,0);assert.equal(detachmentCalls(r).length,1);
  }
  passed('send second-proof loading, pending navigation or changed route stops before press and detaches its own debugger');
}
async function taskSendPressFailure(){
  for(const mode of ['error','cancel']){
    const r=await fixture();let outcome,duplicate;const original=r.chrome.debugger.sendCommand;
    r.chrome.debugger.sendCommand=(target,method,params,callback)=>original(target,method,params,result=>{
      if(params.type!=='mousePressed'){callback(result);return}
      if(mode==='cancel'){command(r,'reception',{type:'stop'}).then(()=>{
        const before=mouseCalls(r).length;
        const errors=vm.runInContext(`(()=>{
          const scoped=RXAgent.moduleChrome('reception','worker'),target=${JSON.stringify(target)};
          return [
            ['Input.dispatchMouseEvent',{type:'mouseMoved',x:12,y:12,button:'none'}],
            ['Input.dispatchKeyEvent',{type:'keyDown',key:'x',text:'x'}],
            ['Input.dispatchMouseEvent',{type:'mouseMoved',x:-1,y:-1,button:'none',buttons:1}]
          ].map(([method,params])=>{let error='';scoped.debugger.sendCommand(target,method,params,()=>{error=scoped.runtime.lastError?.message||''});return error});
        })()`,r.context);
        assert(errors.every(Boolean),'After stop, ordinary movement/input and cleanup without an observed press remain forbidden');
        assert.equal(mouseCalls(r).length,before,'Rejected commands never reach native debugger');callback(result);
      });return}
      r.chrome.runtime.lastError={message:'离线模拟press响应丢失'};
      try{callback(result)}finally{delete r.chrome.runtime.lastError}
    });
    attachDom(r,{onSend:async(task,tabId)=>{outcome=sendOutcome(await taskSend(r,task,tabId));duplicate=sendOutcome(await taskSend(r,task,tabId));return sendReceipt(outcome)}});
    assert.equal(successful(await execute(r)).status,'unknown');assert.equal(outcome.clicked,false);assert.equal(outcome.attempted,true);assert(outcome.error);
    assert.equal(duplicate.attempted,true);assert.equal(pressed(r).length,1);assert.equal(detachmentCalls(r).length,1);
    const mouse=mouseCalls(r);assert.deepEqual(mouse.map(call=>call.params.type),['mouseMoved','mousePressed','mouseMoved','mouseReleased']);
    assert.deepEqual(mouse[2].params,{type:'mouseMoved',x:-1,y:-1,button:'none',buttons:1});
    assert.deepEqual(mouse[3].params,{type:'mouseReleased',x:-1,y:-1,button:'left',buttons:0,clickCount:0});
    const receipt=r.calls.find(call=>call.endpoint==='/api/outreach/result');assert.equal(receipt.body.status,'unknown');assert.equal(receipt.body.attempted,true);
  }
  passed('press errors or post-press cancellation remain unknown without retry and release only after moving outside the viewport');
}
async function taskSendLateAttachment(){
  const r=await fixture();let callback,outcome;
  r.chrome.debugger.attach=(target,_version,done)=>{r.calls.push({kind:'debugger-attach',target});callback=done};
  attachDom(r,{onSend:async(task,tabId)=>{outcome=sendOutcome(await taskSend(r,task,tabId));return sendReceipt(outcome)}});
  const pending=execute(r);await until(()=>callback,'pending send debugger attach');
  successful(await command(r,'reception',{type:'stop'}));callback();
  assert.equal(successful(await pending).status,'failed');assert.equal(outcome.attempted,false);assert.equal(mouseCalls(r).length,0);assert.equal(detachmentCalls(r).length,1);
  passed('a send debugger attach that resolves after cancellation is cleaned up without any mouse action');
}
async function taskSendVerifierTimeout(){
  const r=await fixture(),gate=deferred();let waiting=false,outcome;
  attachDom(r,{onVerifyTaskSend:async()=>{waiting=true;return gate.promise},onSend:async(task,tabId)=>{
    outcome=sendOutcome(await taskSend(r,task,tabId,{timeout:10000}));return sendReceipt(outcome);
  }});
  const pending=r.message(envelope('reception',{type:'execute',taskId:r.task.id}),undefined,12000);await until(()=>waiting,'hung send verifier');
  assert.equal(successful((await pending).value).status,'failed');assert.equal(outcome.attempted,false);assert.match(outcome.error,/8秒/);
  const end=r.calls.length;gate.resolve({data:{ready:true,...point,profileUrl:r.task.profileUrl,identitySource:'taskSendControl'}});await r.pause(40);
  assert.equal(pressed(r).length,0);assert.equal(attachmentCalls(r).length,0);assert(!r.calls.slice(end).some(call=>call.kind==='debugger-command'));
  passed('send verifier has one fixed eight-second deadline and a late ready reply cannot trigger a click');
}

async function automaticFixture(){
  const r=await fixture();
  successful(await command(r,'reception',{type:'save',config:{...r.stored['reception:config'],mode:'auto',monitor:true}}));
  successful(await command(r,'reception',{type:'start'}));assert.equal(r.stored['reception:running'],true);return r;
}
const conversationReply=r=>({data:{profileUrl:r.task.profileUrl,name:r.task.name,messages:[],orderVerified:true,directionVerified:true}});
async function automaticTick(r,description){
  await r.fire('alarm',{name:'reception:rx-followup-loop'});
  await until(()=>r.stored['reception:running']===false||r.calls.some(call=>call.endpoint==='/api/outreach/result'),description);
  await until(()=>vm.runInContext('RXCoordinator.snapshot().owner===null',r.context),'automatic operation lock released');
}
async function automaticUnavailableReceiver(){
  for(const message of ['Could not establish connection. Receiving end does not exist.','Receiving end does not exist.','No tab with id: 1.','The tab was closed.']){
    const r=await automaticFixture();
    attachDom(r,{onRead:async(_message,tabId)=>{
      if(tabId===1){if(/No tab|closed/.test(message))r.tabs.delete(1);throw Error(message)}return conversationReply(r);
    },onSend:async(task,tabId)=>sendReceipt(sendOutcome(await taskSend(r,task,tabId)))});
    await automaticTick(r,'automatic queue continues after an unavailable old receiver');
    const claims=r.calls.filter(call=>call.endpoint==='/api/outreach/claim');assert.equal(claims.length,1);assert(!Object.hasOwn(claims[0].body,'taskId'),'Actual alarm claims the next task, rather than executing a supplied id');
    assert.equal(r.calls.filter(call=>call.kind==='dom'&&call.id===1&&call.message.type==='RX_READ_CONVERSATION').length,1);
    assert.equal(r.calls.find(call=>call.endpoint==='/api/outreach/result').body.status,'sent');assert.equal(r.stored['reception:running'],true);
    assert.equal(pressed(r).length,1);assert.equal(verifyCalls(r,'RX_VERIFY_TASK_SEND').length,2);
  }
  passed('real auto alarm skips only unavailable old-tab receivers after one read and still claims, opens, double-verifies and sends a new task');
}
async function automaticFatalReadFailures(){
  const cases=[
    ()=>({error:'请完成验证码后再继续',paused:true}),
    ()=>({error:'Could not establish connection. Receiving end does not exist.',paused:true}),
    ()=>{const error=Error('Receiving end does not exist.');error.paused=true;throw error},
    ()=>{throw Error('Receiving end does not exist. Permission denied')},
    ()=>({data:{profileUrl:'',messages:[],orderVerified:false,directionVerified:false}})
  ];
  for(const reply of cases){
    const r=await automaticFixture();attachDom(r,{onRead:async()=>reply()});await automaticTick(r,'unsafe read stops automatic queue');
    assert.equal(r.stored['reception:running'],false);assert.match(r.stored['reception:status'],/会话同步暂停/);
    assert(!r.calls.some(call=>call.endpoint==='/api/outreach/claim'||call.kind==='dom'&&call.message.type==='RX_SEND'));assert.equal(mouseCalls(r).length,0);
  }
  passed('auto pre-sync preserves captcha/paused priority, rejects unknown native errors and missing stable identity, and never claims or sends');
}
async function automaticImportFailures(){
  for(const status of [401,403,500]){
    const r=await automaticFixture();attachDom(r);
    r.setEndpointHandler(async endpoint=>endpoint==='/api/conversation/import'?{status,message:'Could not establish connection. Receiving end does not exist.'}:undefined);
    await automaticTick(r,'conversation import error remains fatal');
    assert.equal(r.stored['reception:running'],false);assert.match(r.stored['reception:status'],/会话同步暂停/);
    assert(!r.calls.some(call=>call.endpoint==='/api/outreach/claim'||call.kind==='dom'&&call.message.type==='RX_SEND'));
  }
  passed('API permission/import failures never acquire the receiver-unavailable classification, even when an API error imitates Chrome wording');
}
async function automaticManyUnavailableTabs(){
  const r=await automaticFixture(),ids=[1,...Array.from({length:19},(_,i)=>101+i)],c=r.stored['reception:config'];
  for(const id of ids.slice(1))r.tabs.set(id,{id,url:r.task.profileUrl,status:'complete',active:false});
  await r.chrome.storage.local.set({'reception:trackedTabs':ids.map(tabId=>({tabId,account:c.account,base:c.base}))});
  attachDom(r,{onRead:async(_message,tabId)=>{if(ids.includes(tabId))throw Error('Receiving end does not exist.');return conversationReply(r)}});
  await automaticTick(r,'twenty unavailable old tabs do not starve automatic task');
  for(const id of ids)assert.equal(r.calls.filter(call=>call.kind==='dom'&&call.id===id&&call.message.type==='RX_READ_CONVERSATION').length,1);
  assert.equal(r.calls.filter(call=>call.endpoint==='/api/outreach/claim').length,1);assert.equal(r.calls.find(call=>call.endpoint==='/api/outreach/result').body.status,'sent');
  assert.equal(r.stored['reception:running'],true);
  passed('twenty unavailable tracked/active tabs receive one read each instead of fifteen retries before the same alarm executes its task');
}
async function automaticNewTargetIdentityFailure(){
  const r=await automaticFixture();
  attachDom(r,{onRead:async(_message,tabId)=>{if(tabId===1)throw Error('Receiving end does not exist.');return conversationReply(r)},
    onOpen:async()=>({error:'未识别到目标客户聊天窗口',stage:'conversation_identity'})});
  await automaticTick(r,'fresh target still requires verified identity');
  const receipt=r.calls.find(call=>call.endpoint==='/api/outreach/result');assert.equal(receipt.body.status,'failed');assert.equal(receipt.body.attempted,false);
  assert.equal(r.stored['reception:running'],false);assert.equal(r.calls.filter(call=>call.endpoint==='/api/outreach/claim').length,1);
  assert(!r.calls.some(call=>call.kind==='dom'&&call.message.type==='RX_SEND'));assert.equal(mouseCalls(r).length,0);
  passed('skipping an unavailable old receiver never bypasses the new target conversation identity or permits a message after opening fails');
}
async function manualReadRetryIsolation(){
  const r=await fixture();let reads=0;
  attachDom(r,{onRead:async()=>{reads++;if(reads<15)throw Error('Receiving end does not exist.');return conversationReply(r)}});
  successful((await r.message(envelope('reception',{type:'sync'}),undefined,10000)).value);
  assert.equal(reads,15);assert(!r.calls.some(call=>call.endpoint==='/api/outreach/claim'));assert.equal(mouseCalls(r).length,0);
  passed('manual current-conversation synchronization retains its original fifteen read attempts');
}
async function sendTransportRetryIsolation(){
  const r=await fixture();let sends=0;
  attachDom(r,{onSend:async()=>{sends++;throw Error('Receiving end does not exist.')}});
  const result=await execute(r);assert(result.error);assert.equal(sends,1);
  const receipt=r.calls.find(call=>call.endpoint==='/api/outreach/result');assert.equal(receipt.body.status,'unknown');assert.equal(receipt.body.attempted,true);
  assert.equal(r.stored['reception:running'],false);
  passed('RX_SEND transport failure remains one attempt with an unknown result and is never downgraded to an ignorable read failure');
}

(async()=>{
  await successfulClick();await scopeAndLimit();await verificationFailures();await pendingVerificationPause();await concurrentClick();
  await successfulConversationClick();await conversationScopeAndLimit();await conversationVerificationFailures();await pendingConversationPause();await mixedConcurrentClicks();await openingDiagnostics();
  await successfulImClose();await imCloseScopeAndLimit();await imCloseVerificationFailures();await pendingImClosePause();await imCloseTabStability();
  await typingFailureDiagnostics();await failedReceiptDiagnosticWhitelist();
  await successfulPostCloseParking();await postCloseTargetReadySkips();await postCloseVerificationFailures();await pendingPostClosePause();
  await postCloseBusyLock();await postCloseTabChanges();await postCloseBudget();await postClosePendingTimeout();
  await successfulTaskSend();await taskSendScope();await taskSendVerificationFailures();await pendingTaskSendPause();await concurrentTaskSend();
  await taskSendTabChanges();await taskSendPressFailure();await taskSendLateAttachment();await taskSendVerifierTimeout();
  await automaticUnavailableReceiver();await automaticFatalReadFailures();await automaticImportFailures();await automaticManyUnavailableTabs();
  await automaticNewTargetIdentityFailure();await manualReadRetryIsolation();await sendTransportRetryIsolation();
  console.log(JSON.stringify({result:'PASS',checks:checks.length,extension,offline:true,realCustomersContacted:0,details:checks}));
})().catch(error=>{console.error(error);process.exitCode=1});
