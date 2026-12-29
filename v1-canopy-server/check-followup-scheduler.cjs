'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const createOutreach=require('./backend/outreach-service.cjs');
const {identityHash}=require('./backend/outreach.cjs');
const {VERSION:QUALIFICATION_VERSION}=require('./backend/qualification.cjs');

// All receipts below are simulated in a fresh in-memory database. There is no
// HTTP server, browser, platform account, persisted production data or sending.
const HOUR=3600000,START='2026-11-03T13:00:00.000Z'; // Beijing 21:00; inbound replies are allowed.
const passed=[],failed=[];
function check(name,run){try{run();passed.push(name)}catch(error){failed.push({name,error});console.error('FAIL '+name+'\n'+error.stack)}}
function harness({at=START,followup=true,mode='auto'}={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 let time=Date.parse(at),sequence=0,service,knowledgeHook=()=>{};
 const account='离线调度测试账号',profileUrl='https://www.douyin.com/user/offline-followup-clock',userKey=identityHash(profileUrl),clientId=account+'|'+userKey;
 const get=(kind,id)=>{const row=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
 const rows=kind=>db.prepare('SELECT value FROM records WHERE kind=? ORDER BY rowid').all(kind).map(row=>JSON.parse(row.value));
 const now=()=>new Date(time).toISOString();
 const restart=()=>{service=createOutreach({db,get,put,now,id:()=>crypto.randomUUID(),event:()=>{},candidate:()=>({eligible:true}),knowledgePath:path.join(__dirname,'dist','data.js'),knowledgeProvider:()=>{knowledgeHook();return []}});return service};
 put('outreach_policy','main',{enabled:true,mode,dailyLimit:200,minIntervalSeconds:60,maxTurns:20,...(followup===undefined?{}:{followupEnabled:followup})});restart();
 const call=(route,body={},role='admin')=>service.handle('/api/outreach/'+route,body,role);
 const sync=messages=>service.importConversation({account,profileUrl,name:'离线雨棚咨询客户',messages,orderVerified:true});
 const receive=(text='我在广州，12平，需要包安装')=>{const message={id:'customer-'+(++sequence),role:'客户',text};sync([message]);return message};
 const tasks=()=>rows('outreach_tasks'),reminders=()=>tasks().filter(task=>task.kind==='reminder');
 const claim=task=>{const result=call('claim',{account,workerId:'offline-worker',...(task?{taskId:task.id}: {})},'sixin');assert(result.task,'expected a claimable task: '+result.reason);return {account,workerId:'offline-worker',id:result.task.id,leaseToken:result.task.leaseToken}};
 const receipt=(lease,status='sent',extra={})=>call('result',{...lease,status,messageId:'simulated-message-'+(++sequence),...extra},'sixin');
 const send=task=>{const lease=claim(task);call('preflight',lease,'sixin');assert.equal(receipt(lease).status,'sent');return get('outreach_tasks',lease.id)};
 const normalReply=(text)=>{const message=receive(text),task=tasks().find(task=>task.kind==='reply'&&task.customerMessageId===message.id);assert(task,'safe inbound message should have a normal reply task');return send(task)};
 // Eligibility is injected in this scheduler-only harness. Its first-message
 // fixture explicitly represents an already verified profile, not a bypass for
 // production pending qualifications (the HTTP lifecycle test covers that gate).
 const first=()=>{put('leads',userKey,{id:userKey,commenterName:'首信离线客户',commenterProfileUrl:profileUrl,latestComment:'想了解露台雨棚',analysis:{score:90},profileQualification:{status:'normal',blocked:false,source:'profile',profileUrl,observedName:'首信离线客户',ruleVersion:QUALIFICATION_VERSION,checkedAt:now()}});assert.equal(call('prepare',{account}).created,1);return tasks().find(task=>task.kind==='first')};
 const set=at=>{time=typeof at==='number'?at:Date.parse(at);assert(Number.isFinite(time))};
 const advance=ms=>{time+=ms};
 const due=()=>call('state').items.find(item=>item.id===clientId)?.followup?.dueAt;
 const editClient=patch=>put('outreach_clients',clientId,{...get('outreach_clients',clientId),...patch});
 return {db,get,put,rows,now,account,profileUrl,userKey,clientId,call,sync,receive,tasks,reminders,claim,receipt,send,normalReply,first,set,advance,due,editClient,restart,setKnowledgeHook:hook=>{knowledgeHook=hook},get service(){return service},close:()=>db.close()};
}
function withHarness(options,run){const h=harness(options);try{return run(h)}finally{h.close()}}
function assertDeferredLease(h,lease,{retryAt,reason}){
 const response=h.call('preflight',lease,'sixin');assert.equal(response.deferred,true);assert.equal(response.task,null);assert.equal(response.retryAt,retryAt);assert.match(response.reason,reason);
 const task=h.get('outreach_tasks',lease.id);assert.equal(task.status,'queued');assert.equal(task.reason,response.reason);
 for(const field of ['sendStartedAt','workerId','leaseToken','leaseUntil','claimedAt','sendContextCheck','expectedIncomingId'])assert.equal(task[field],undefined,'deferred task must clear '+field);
 assert.throws(()=>h.call('preflight',lease,'sixin'),/领取已失效/,'old lease cannot enter send after deferral');
 assert.throws(()=>h.receipt(lease,'failed',{attempted:false}),/领取已失效/,'old lease cannot turn the queued task into failed');
 assert.equal(h.get('outreach_tasks',lease.id).status,'queued');return response;
}

check('defaults preserve the existing account policy and leave followup disabled',()=>withHarness({followup:undefined},h=>{
 // Deliberately remove the new fields to model a real pre-upgrade policy.
 const old=h.get('outreach_policy','main');delete old.followupEnabled;delete old.followupHours;h.put('outreach_policy','main',old);
 const policy=h.service.policy();assert.equal(policy.followupEnabled,false);assert.equal(policy.followupHours,12);assert.equal(policy.enabled,true);assert.equal(policy.mode,'auto');assert.equal(policy.dailyLimit,200);
 h.normalReply();h.advance(12*HOUR);assert.equal(h.call('state').followup.enabled,false);assert.equal(h.reminders().length,0);
 h.call('policy',{followupEnabled:true,followupHours:12});assert.equal(h.service.policy().enabled,true);assert.equal(h.service.policy().mode,'auto');
 for(const followupHours of [0,169,1.5,NaN])assert.throws(()=>h.call('policy',{followupHours}),/followupHours/);
}));

check('a sent first message without any customer reply never starts the timer',()=>withHarness({at:'2026-11-03T01:00:00.000Z'},h=>{
 const first=h.send(h.first());h.sync([{id:'staff-first',role:'客服',text:first.text}]);
 for(const days of [1,2,10]){h.advance(days*24*HOUR);h.call('state');h.call('queue',{account:h.account},'sixin');assert.equal(h.reminders().length,0)}
}));

check('creation, review and an expired lease are not sent-clock anchors',()=>withHarness({},h=>{
 const message=h.receive(),task=h.tasks().find(task=>task.customerMessageId===message.id);assert.equal(task.status,'queued');
 h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
 const lease=h.claim(task);h.advance(181000);h.call('state');assert.equal(h.get('outreach_tasks',lease.id).status,'unknown');
 h.advance(24*HOUR);h.call('state');assert.equal(h.reminders().length,0);
 assert.throws(()=>h.call('task',{id:lease.id,action:'retry'}),/人工核对/);
}));

check('the inclusive 12h boundary is measured from the server successful receipt',()=>withHarness({at:'2026-11-03T12:50:00.000Z'},h=>{
 const incoming=h.receive(),queued=h.tasks().find(task=>task.customerMessageId===incoming.id);h.advance(10*60000);const reply=h.send(queued);
 assert.equal(reply.sentAt,START);assert.equal(h.due(),'2026-11-04T01:00:00.000Z');
 h.advance(12*HOUR-1);h.call('state');assert.equal(h.reminders().length,0);
 h.advance(1);const state=h.call('state');assert.equal(h.reminders().length,1);
 const reminder=h.reminders()[0];assert.equal(reminder.anchorReplyTaskId,reply.id);assert.equal(reminder.customerMessageId,incoming.id);assert.equal(reminder.dueAt,h.now());assert.equal(state.followup.created,1);
 assert.equal(reminder.kind,'reminder');assert.notEqual(reminder.text,reply.text);assert.doesNotMatch(reminder.text,/留.{0,4}(?:微信|电话)|加.{0,3}微信/);
}));

check('polling state, queue and tick plus a service restart remain idempotent',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);
 for(let i=0;i<6;i++){h.call('state');h.call('queue',{account:h.account},'sixin');h.service.tick()}
 assert.equal(h.reminders().length,1);const original=h.reminders()[0];h.restart();h.service.tick();h.call('state');assert.equal(h.reminders()[0].id,original.id);
 h.send(original);h.advance(10*24*HOUR);h.call('state');h.service.tick();assert.equal(h.reminders().length,1);assert.equal(h.reminders()[0].status,'sent');
}));

check('a new customer reply opens one new round only after its own normal reply is sent',()=>withHarness({},h=>{
 const firstReply=h.normalReply();h.advance(12*HOUR);h.call('state');h.send(h.reminders()[0]);h.advance(60000);
 const incoming=h.receive('我还想了解颜色'),task=h.tasks().find(task=>task.kind==='reply'&&task.customerMessageId===incoming.id);
 h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,1,'the unsent new normal reply is not a fresh timer');
 const reply=h.send(task);assert.notEqual(reply.id,firstReply.id);h.set(h.due());h.call('state');assert.equal(h.reminders().length,2);
 const round=h.reminders().find(task=>task.anchorReplyTaskId===reply.id);assert(round);assert.equal(round.customerMessageId,incoming.id);assert.notEqual(round.dedupeKey,h.reminders().find(task=>task.id!==round.id).dedupeKey);
}));

for(const status of ['queued','leased'])check('a new customer message cancels a stale '+status+' reminder before send starts',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=status==='leased'?h.claim(reminder):null;
 h.receive('我换个尺寸，再确认一下');assert.equal(h.get('outreach_tasks',reminder.id).status,'cancelled');assert.equal(h.get('outreach_tasks',reminder.id).sendStartedAt,undefined);
 if(lease)assert.throws(()=>h.call('preflight',lease,'sixin'),/领取已失效/);
 h.advance(24*HOUR);h.call('state');assert.equal(h.reminders().length,1,'new round still awaits its own sent reply');
}));

check('a batch with a new customer message then a staff message also invalidates the old reminder',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);
 h.sync([{id:'new-customer-in-batch',role:'客户',text:'再问一下颜色'},{id:'new-staff-in-batch',role:'客服',text:'我人工核实一下'}]);
 assert.equal(h.get('outreach_tasks',reminder.id).status,'cancelled');assert.throws(()=>h.call('preflight',lease,'sixin'),/领取已失效/);
}));

check('preflight independently checks both customer and normal-reply anchors',()=>withHarness({},h=>{
 const reply=h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);
 // Simulate a concurrent replacement bypassing the import cancellation path.
 const updated={...reply,id:'replacement-normal-reply',sentAt:h.now()};h.put('outreach_tasks',updated.id,updated);
 assert.throws(()=>h.call('preflight',lease,'sixin'),/已变化|尚未到期/);assert.equal(h.get('outreach_tasks',reminder.id).sendStartedAt,undefined);
}));

check('preflight catches an imported new customer anchor even if the queue was not ticked',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder),conv=h.get('conversations',h.clientId);
 conv.messages.push({id:'concurrent-new-customer',role:'客户',text:'我再问一个问题'});h.put('conversations',h.clientId,conv);
 assert.throws(()=>h.call('preflight',lease,'sixin'),/等待本轮|已变化/);assert.equal(h.get('outreach_tasks',reminder.id).sendStartedAt,undefined);
}));

check('the visible platform reply matches both ID and text and preflight returns complete anchors',()=>withHarness({},h=>{
 const reply=h.normalReply();h.sync([{id:reply.messageId,role:'客服',text:reply.text}]);h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0];assert(reminder);
 const ready=h.call('preflight',h.claim(reminder),'sixin').task;assert.equal(ready.anchorReplyTaskId,reply.id);assert.equal(ready.anchorReplyMessageId,reply.messageId);assert.equal(ready.anchorReplyText,reply.text);assert.equal(ready.anchorReplyFingerprint,crypto.createHash('sha256').update(reply.text.trim().replace(/\s+/g,' ')).digest('hex'));assert.equal(ready.expectedIncomingId,reply.customerMessageId);
}));

check('another platform reply with identical text is still a different staff message',()=>withHarness({},h=>{
 const reply=h.normalReply();h.sync([{id:'external-platform-staff',role:'客服',text:reply.text}]);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
}));

check('a synthetic observed receipt accepts one exact normalized visible staff reply',()=>withHarness({},h=>{
 const reply=h.normalReply();reply.messageId='observed:offline-anchor|123';h.put('outreach_tasks',reply.id,reply);h.sync([{id:'dom:offline-visible',role:'客服',text:'  '+reply.text+'  '}]);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,1);
}));

check('anchor whitespace normalization accepts spaces, tabs and line breaks and hashes their canonical text',()=>withHarness({},h=>{
 const reply=h.normalReply();reply.messageId='observed:whitespace-anchor|123';reply.text='雨棚  方案\t信息\n已记录。  可以继续在这里沟通。';h.put('outreach_tasks',reply.id,reply);
 h.sync([{id:'dom:whitespace-visible',role:'客服',text:'\t雨棚 \n方案 信息\t已记录。 \t可以继续在这里沟通。\r\n'}]);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,1);
 const ready=h.call('preflight',h.claim(h.reminders()[0]),'sixin').task;assert.equal(ready.anchorReplyFingerprint,crypto.createHash('sha256').update('雨棚 方案 信息 已记录。 可以继续在这里沟通。').digest('hex'));
}));

check('multiple same-text staff replies are ambiguous for a synthetic receipt',()=>withHarness({},h=>{
 const reply=h.normalReply();reply.messageId='observed:offline-anchor|123';h.put('outreach_tasks',reply.id,reply);h.sync([{id:'dom:same-1',role:'客服',text:reply.text},{id:'dom:same-2',role:'客服',text:reply.text}]);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
}));

check('an external staff reply after the Agent anchor invalidates a leased reminder before send',()=>withHarness({},h=>{
 const reply=h.normalReply();h.sync([{id:reply.messageId,role:'客服',text:reply.text}]);h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);
 h.sync([{id:'external-following-staff',role:'客服',text:'我已人工核实方案，稍后给您报价'}]);assert.throws(()=>h.call('preflight',lease,'sixin'),/锚点不一致|同文案歧义/);assert.equal(h.get('outreach_tasks',reminder.id).sendStartedAt,undefined);h.call('state');assert.equal(h.get('outreach_tasks',reminder.id).status,'cancelled');
}));

for(const [name,disable] of [
 ['explicit no-contact',h=>h.receive('不要再联系我')],
 ['contact-only refusal',h=>h.receive('不留微信，先在这里问')],
 ['manual takeover',h=>h.call('client',{account:h.account,userKey:h.userKey,action:'handoff'})],
 ['manual stop',h=>h.call('client',{account:h.account,userKey:h.userKey,action:'stop'})],
 ['closed customer',h=>h.editClient({closed:true})],
 ['confirmed contact',h=>h.put('outreach_contacts',h.userKey,{userKey:h.userKey,status:'confirmed',contacts:[]})],
 ['withdrawn contact consent',h=>h.put('outreach_contacts',h.userKey,{userKey:h.userKey,status:'pending',consentWithdrawn:true,contacts:[]})],
 ['closed contact',h=>h.put('outreach_contacts',h.userKey,{userKey:h.userKey,status:'pending',closed:true,contacts:[]})],
 ['account sending policy disabled',h=>h.call('policy',{enabled:false})],
 ['followup policy disabled',h=>h.call('policy',{followupEnabled:false})]
])check(name+' prevents reminder creation',()=>withHarness({},h=>{h.normalReply();disable(h);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0)}));

check('strong blocked risk suppresses reminders even with a historic sent reply anchor',()=>withHarness({},h=>{
 const reply=h.normalReply(),conv=h.get('conversations',h.clientId);conv.messages.at(-1).text='我要投诉，雨棚承重出现安全事故';h.put('conversations',h.clientId,conv);
 h.advance(12*HOUR);h.call('state');assert.equal(h.get('outreach_tasks',reply.id).status,'sent');assert.equal(h.reminders().length,0);
}));

check('a safe unresolved technical question with handoff but not blocked may still have one reminder',()=>withHarness({},h=>{
 const reply=h.normalReply('雨棚配件ZQ-47接头认证编号是什么？');assert.equal(reply.stage,'待人工核实');h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,1);
}));

check('confirmed not-sent failures retry the same reminder through review without creating another',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);h.call('preflight',lease,'sixin');
 assert.equal(h.receipt(lease,'failed',{attempted:false,error:'离线模拟未点击发送'}).status,'failed');h.call('state');assert.equal(h.reminders().length,1);
 assert.equal(h.call('task',{id:reminder.id,action:'retry'}).status,'review');h.call('review',{id:reminder.id,approve:true});assert.equal(h.reminders().length,1);h.send(h.get('outreach_tasks',reminder.id));h.advance(24*HOUR);h.call('state');assert.equal(h.reminders().length,1);
}));

check('unknown reminders require manual resolution and never duplicate after not-sent resolution',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);h.call('preflight',lease,'sixin');assert.equal(h.receipt(lease,'unknown').status,'unknown');
 h.advance(24*HOUR);h.call('state');assert.equal(h.reminders().length,1);assert.throws(()=>h.call('task',{id:reminder.id,action:'retry'}),/人工核对/);
 h.call('task',{id:reminder.id,action:'resolve-not-sent'});h.restart();h.service.tick();assert.equal(h.reminders().length,1);assert.equal(h.reminders()[0].status,'cancelled');
}));

check('an unknown normal reply has no clock until an administrator confirms sent',()=>withHarness({},h=>{
 h.receive();const reply=h.tasks().find(task=>task.kind==='reply'),lease=h.claim(reply);h.call('preflight',lease,'sixin');h.receipt(lease,'unknown');h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
 h.call('task',{id:reply.id,action:'resolve-sent'});assert.equal(h.get('outreach_tasks',reply.id).sentAt,h.now());assert.equal(h.reminders().length,0);
 h.set(h.due());h.call('state');assert.equal(h.reminders().length,1);
}));

check('a claimed but never preflighted sent report is unknown and cannot start a timer',()=>withHarness({},h=>{
 h.receive();const lease=h.claim(h.tasks()[0]);assert.equal(h.receipt(lease,'sent').status,'unknown');h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
}));

check('review mode produces one reviewable reminder without auto-approving it',()=>withHarness({mode:'review'},h=>{
 const incoming=h.receive(),reply=h.tasks().find(task=>task.customerMessageId===incoming.id);h.call('review',{id:reply.id,approve:true});h.send(reply);h.advance(12*HOUR);h.call('state');assert.equal(h.reminders()[0].status,'review');
 assert.equal(h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin').task,null);assert.equal(h.reminders().length,1);
}));

check('a due time at Beijing 21:00 moves to next day 09:00',()=>withHarness({at:'2026-11-03T01:00:00.000Z'},h=>{
 h.normalReply();assert.equal(h.due(),'2026-11-04T01:00:00.000Z');h.advance(12*HOUR);h.call('state');assert.equal(h.reminders().length,0);
 h.set('2026-11-04T00:59:59.999Z');h.call('state');assert.equal(h.reminders().length,0);h.advance(1);h.call('state');assert.equal(h.reminders().length,1);
}));

check('first messages remain queued outside the window and become claimable at 09:00',()=>withHarness({at:'2026-11-03T00:59:59.999Z'},h=>{
 const first=h.first();assert.equal(h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin').task,null);assert.equal(h.get('outreach_tasks',first.id).status,'queued');h.advance(1);const lease=h.claim(first);assert.equal(lease.id,first.id);
}));

check('preflight rechecks 21:00 after an in-window first-message lease',()=>withHarness({at:'2026-11-03T12:59:00.000Z'},h=>{
 const first=h.first(),lease=h.claim(first);h.advance(60000);assertDeferredLease(h,lease,{retryAt:'2026-11-04T01:00:00.000Z',reason:/09:00-21:00/});
 h.set('2026-11-04T01:00:00.000Z');const resumed=h.claim(first);assert.equal(resumed.id,first.id);assert.notEqual(resumed.leaseToken,lease.leaseToken);assert.equal(h.call('preflight',resumed,'sixin').task.id,first.id);
}));

check('a claim crossing 21:00 during validation defers rather than cancels the queued task',()=>withHarness({at:'2026-11-03T12:59:00.000Z'},h=>{
 const first=h.first();let crossed=false;h.setKnowledgeHook(()=>{if(!crossed){crossed=true;h.advance(60000)}});
 const deferred=h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin');assert.equal(deferred.task,null);assert.equal(deferred.retryAt,'2026-11-04T01:00:00.000Z');assert.match(deferred.reason,/09:00-21:00/);
 const queued=h.get('outreach_tasks',first.id);assert.equal(queued.status,'queued');assert.equal(queued.sendStartedAt,undefined);assert.equal(queued.leaseToken,undefined);assert.equal(queued.workerId,undefined);h.setKnowledgeHook(()=>{});h.set('2026-11-04T01:00:00.000Z');assert.equal(h.claim(first).id,first.id);
}));

check('preflight rechecks disabled followup policy after a reminder lease',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);h.call('policy',{followupEnabled:false});assertDeferredLease(h,lease,{retryAt:'',reason:/跟进提醒已暂停/});
 assert.equal(h.call('queue',{account:h.account},'sixin').dispatch.ready,false);h.call('policy',{followupEnabled:true});const resumed=h.claim(reminder);assert.equal(resumed.id,reminder.id);assert.notEqual(resumed.leaseToken,lease.leaseToken);assert.equal(h.reminders().length,1);
}));

check('a queued reminder remains paused while disabled and resumes without duplication',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0];h.call('policy',{followupEnabled:false});assert.equal(h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin').task,null);assert.equal(h.get('outreach_tasks',reminder.id).status,'queued');
 h.call('policy',{followupEnabled:true});assert.equal(h.claim(reminder).id,reminder.id);assert.equal(h.reminders().length,1);
}));

check('preflight also rechecks 21:00 after an in-window reminder lease',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0];h.set('2026-11-04T12:59:00.000Z');const lease=h.claim(reminder);h.advance(60000);assertDeferredLease(h,lease,{retryAt:'2026-11-05T01:00:00.000Z',reason:/09:00-21:00/});assert.equal(h.reminders().length,1);
 h.set('2026-11-05T01:00:00.000Z');const resumed=h.claim(reminder);assert.equal(resumed.id,reminder.id);assert.notEqual(resumed.leaseToken,lease.leaseToken);assert.equal(h.call('preflight',resumed,'sixin').task.kind,'reminder');
}));

check('a configured account window replaces the legacy hours and defers to its own next opening',()=>withHarness({at:'2026-11-03T13:59:00.000Z'},h=>{
 h.call('policy',{accountRules:[{account:h.account,enabled:true,dailyLimit:2,minIntervalSeconds:60,slots:[{id:'late',start:'21:00',end:'22:00',limit:2}]}]});
 const first=h.first(),lease=h.claim(first);h.advance(60000);assertDeferredLease(h,lease,{retryAt:'2026-11-04T13:00:00.000Z',reason:/账号发送时段/});
 h.set('2026-11-04T01:00:00.000Z');const quiet=h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin');assert.equal(quiet.task,null);assert.equal(quiet.retryAt,'2026-11-04T13:00:00.000Z');assert.equal(h.get('outreach_tasks',first.id).status,'queued');
 h.set('2026-11-04T13:00:00.000Z');assert.equal(h.claim(first).id,first.id);
}));

check('strong content rejection remains an error and never releases a lease as a scheduling deferral',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder),task=h.get('outreach_tasks',reminder.id);task.text='我们保证不漏，绝对安全';h.put('outreach_tasks',task.id,task);
 assert.throws(()=>h.call('preflight',lease,'sixin'),/未经确认的承诺/);const held=h.get('outreach_tasks',task.id);assert.equal(held.status,'leased');assert.equal(held.leaseToken,lease.leaseToken);assert.equal(held.sendStartedAt,undefined);
}));

check('changing followup delay reschedules the existing reminder without cancelling or duplicating it',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0];h.call('policy',{followupHours:24});h.call('state');assert.equal(h.get('outreach_tasks',reminder.id).status,'queued');assert.equal(h.call('claim',{account:h.account,workerId:'offline-worker'},'sixin').task,null);
 h.set(h.due());h.call('state');assert.equal(h.claim(reminder).id,reminder.id);assert.equal(h.reminders().length,1);
}));

check('preflight rechecks a takeover immediately before reminder send',()=>withHarness({},h=>{
 h.normalReply();h.advance(12*HOUR);h.call('state');const reminder=h.reminders()[0],lease=h.claim(reminder);h.call('client',{account:h.account,userKey:h.userKey,action:'handoff'});assert.throws(()=>h.call('preflight',lease,'sixin'),/领取已失效|已暂停/);assert.equal(h.get('outreach_tasks',reminder.id).sendStartedAt,undefined);
}));

if(failed.length){console.error('FAILED '+failed.length+' / '+(passed.length+failed.length)+' followup scheduler checks');process.exitCode=1}else console.log('PASS '+passed.length+' offline followup scheduler checks: receipt clocks, one reminder per round, idempotency/restart, fresh customer/reply anchors, cancellation/preflight races, refusal and handoff gates, retries/unknowns and Beijing business hours; zero network and zero real messages.');
