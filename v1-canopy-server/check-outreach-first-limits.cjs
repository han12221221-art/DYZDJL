'use strict';
// Real service and SQLite, with a controlled clock. No browser/network/customer actions.
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const crypto=require('node:crypto');
const {analyze,candidate}=require('./backend/scoring.cjs');
const {identityHash}=require('./backend/outreach.cjs');
const {VERSION:QUALIFICATION_VERSION}=require('./backend/qualification.cjs');
const createOutreach=require('./backend/outreach-service.cjs');
const checks=[];
function fixture(options={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 const get=(kind,id)=>{const row=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
 let time=Date.parse('2026-11-10T04:00:00Z'),scriptRevision=0;
 const now=()=>new Date(time).toISOString(),id=()=>crypto.randomUUID(),account='额度回归账号';
 put('outreach_policy','main',{enabled:true,mode:'auto',dailyLimit:1,minIntervalSeconds:60,dmThreshold:0,maxTurns:1,followupEnabled:true,followupHours:12});
 const service=createOutreach({db,get,put,now,id,event:()=>{},candidate,knowledgeProvider:()=>[],scriptProfileProvider:()=>({schema:1,revision:scriptRevision,firstText:'',priceReply:'',fallbackReply:'',questionOrder:['city','size','installation','photo'],tone:'standard',concise:false}),...options});
 const call=(path,body={},role='admin')=>service.handle('/api/outreach/'+path,body,role);
 function lead(suffix){const profile='https://www.douyin.com/user/quota_'+suffix,key=identityHash(profile),name='客户'+suffix;put('leads',key,{userKey:key,commenterName:name,commenterProfileUrl:profile,status:'有效需求',profileQualification:{status:'normal',blocked:false,profileUrl:profile,observedName:name,ruleVersion:QUALIFICATION_VERSION,checkedAt:now()},latestComment:'露台想装20平方铝合金雨棚，这周安装，怎么联系',analysis:analyze('露台想装20平方铝合金雨棚，这周安装，怎么联系')});return {profile,key,name,cid:account+'|'+key}}
 function historical(suffix,kind='first',status='sent',other={}){const row={id:id(),account,userKey:'history-'+suffix,kind,status,sentAt:new Date(time-120000).toISOString(),claimedAt:new Date(time-120000).toISOString(),updatedAt:new Date(time-120000).toISOString(),...other};put('outreach_tasks',row.id,row);return row}
 function importReply(customer,messageId){return service.importConversation({account,profileUrl:customer.profile,name:customer.name,orderVerified:true,messages:[{id:messageId,role:'客户',text:'我在广州，想做12平雨棚，包安装'}]})}
 function lease(taskId){return call('claim',{account,workerId:'quota-worker',...(taskId?{taskId}:{})},'sixin')}
 function sent(task){const request={account,workerId:'quota-worker',id:task.id,leaseToken:task.leaseToken};call('preflight',request,'sixin');return call('result',{...request,status:'sent',attempted:true,messageId:'receipt-'+task.id},'sixin')}
 return {db,get,put,now,id,account,service,call,lead,historical,importReply,lease,sent,advance:ms=>time+=ms,setTime:at=>time=Date.parse(at),setScript:revision=>scriptRevision=revision};
}
function test(name,fn){const f=fixture();try{fn(f);checks.push(name);console.log('PASS '+name)}finally{f.db.close()}}

test('first quota full: queued first stays queued while an eligible reply can still be claimed',f=>{
 f.historical('full');const first=f.lead('first');f.call('prepare',{account:f.account});
 const reply=f.lead('reply');f.importReply(reply,'incoming-1');const lease=f.lease();
 assert.equal(lease.task.kind,'reply');assert.equal(lease.task.userKey,reply.key);f.sent(lease.task);
 f.advance(61000);const blocked=f.lease();assert.equal(blocked.task,null);assert.match(blocked.reason,/首次私信上限/);
 const firstTask=f.call('state').tasks.find(task=>task.userKey===first.key&&task.kind==='first');assert.equal(firstTask.status,'queued');
});
test('reply and reminder history do not consume first-message quota',f=>{
 for(let index=0;index<20;index++)f.historical('reply-'+index,index%2?'reply':'reminder');
 f.lead('available');f.call('prepare',{account:f.account});const task=f.lease().task;assert.equal(task.kind,'first');assert.equal(f.sent(task).status,'sent');
});
test('more than six replies to one customer remain eligible despite legacy maxTurns=1',f=>{
 const customer=f.lead('many');f.historical('first','first','sent',{userKey:customer.key});
 for(let index=0;index<10;index++){
  f.importReply(customer,'customer-'+index);const task=f.lease().task;assert.ok(task);assert.equal(task.kind,'reply');assert.equal(f.sent(task).status,'sent');f.advance(61000);
 }
 assert.equal(f.call('state').tasks.filter(task=>task.kind==='reply'&&task.status==='sent').length,10);
 assert.equal(f.service.policy().maxTurns,null);assert.equal(f.service.policy().replyDailyLimit,null);assert.equal(f.service.policy().reminderDailyLimit,null);
});
test('eligible single reminder bypasses first quota and legacy turn limit without repeating the same silence round',f=>{
 const customer=f.lead('reminder');f.historical('full','first','sent',{userKey:customer.key});
 f.importReply(customer,'customer-for-reminder');const reply=f.lease().task;assert.equal(reply.kind,'reply');f.sent(reply);
 f.setTime('2026-11-11T01:00:00Z');f.historical('today-full');f.service.tick();
 const reminder=f.lease().task;assert.equal(reminder.kind,'reminder');f.sent(reminder);f.advance(13*3600000);f.service.tick();
 assert.equal(f.call('state').tasks.filter(task=>task.kind==='reminder').length,1);
});
test('unknown first receipt reserves quota, unknown reply receipt does not reserve first quota',f=>{
 f.historical('unknown-first','first','unknown');f.lead('unknown-first-block');f.call('prepare',{account:f.account});assert.match(f.lease().reason,/首次私信上限/);
 const row=f.db.prepare("SELECT id,value FROM records WHERE kind='outreach_tasks' AND json_extract(value,'$.status')='unknown'").get();const t=JSON.parse(row.value);t.kind='reply';f.put('outreach_tasks',row.id,t);
 assert.equal(f.lease().task.kind,'first');
});
test('preflight counts other leases but excludes its own first-message reservation',f=>{
 f.lead('reservation');f.call('prepare',{account:f.account});const task=f.lease().task;assert.ok(task);assert.equal(f.sent(task).status,'sent');
});
test('first quota follows Beijing calendar days and is isolated by account',f=>{
 f.setTime('2026-11-10T01:00:00Z');f.historical('yesterday','first','sent',{sentAt:'2026-11-09T15:59:00Z',claimedAt:'2026-11-09T15:59:00Z'});
 f.historical('other-account','first','sent',{account:'另一个运营账号'});f.lead('new-day');f.call('prepare',{account:f.account});assert.equal(f.lease().task.kind,'first');
});
test('quota configuration changes only first count; minimum interval still applies to automatic replies',f=>{
 const updated=f.call('policy',{dailyLimit:37,maxTurns:1});assert.equal(updated.dailyLimit,37);assert.equal(updated.dailyLimitScope,'first');assert.equal(updated.maxTurns,null);
 assert.throws(()=>f.call('policy',{dailyLimit:201}),/范围/);assert.throws(()=>f.call('policy',{dailyLimit:0}),/范围/);
 const customer=f.lead('interval');f.importReply(customer,'interval-customer');f.historical('just-sent','reply','sent',{sentAt:f.now(),claimedAt:f.now()});assert.match(f.lease().reason,/发送间隔/);
 f.advance(61000);assert.equal(f.lease().task.kind,'reply');
});
test('changed candidate qualification cancels only definitely unstarted first tasks',f=>{
 const customer=f.lead('qualification');f.call('prepare',{account:f.account});const tasks=f.call('state').tasks;const first=tasks.find(t=>t.userKey===customer.key);assert.equal(first.status,'queued');
 const uncertain=f.historical('started','first','unknown',{userKey:customer.key,sendStartedAt:f.now()});
 const lead=f.get('leads',customer.key);lead.status='同行';f.put('leads',customer.key,lead);f.service.tick();
 assert.equal(f.get('outreach_tasks',first.id).status,'cancelled');assert.equal(f.get('outreach_tasks',first.id).resolution,'not-sent');assert.equal(f.get('outreach_tasks',uncertain.id).status,'unknown');
});
test('published script refreshes unstarted tasks for re-review and preserves sent/unknown history',f=>{
 const customer=f.lead('scripts');f.call('prepare',{account:f.account});const first=f.call('state').tasks.find(t=>t.userKey===customer.key);assert.equal(first.scriptRevision,0);
 const uncertain=f.historical('script-unknown','reply','unknown',{scriptRevision:0,sendStartedAt:f.now(),text:'不可覆盖的原文'});
 f.setScript(1);f.service.tick();const next=f.get('outreach_tasks',first.id);assert.equal(next.status,'review');assert.equal(next.scriptRevision,1);assert.match(next.reason,/重新审核/);
 assert.equal(f.get('outreach_tasks',uncertain.id).text,'不可覆盖的原文');assert.equal(f.get('outreach_tasks',uncertain.id).scriptRevision,0);
});
test('unknown homepage qualification holds an approved first task and restores approval only after normal qualification',f=>{
 const customer=f.lead('held');f.call('prepare',{account:f.account});let lead=f.get('leads',customer.key);const approved=lead.profileQualification;delete lead.profileQualification;f.put('leads',customer.key,lead);
 f.service.tick();let task=f.call('state').tasks.find(t=>t.userKey===customer.key);assert.equal(task.status,'review');assert.equal(task.qualificationHold.previousStatus,'queued');assert.equal(f.lease().task,null);assert.throws(()=>f.call('review',{id:task.id,approve:true}),/尚未核验/);
 lead.profileQualification=approved;f.put('leads',customer.key,lead);f.service.tick();task=f.call('state').tasks.find(t=>t.userKey===customer.key);assert.equal(task.status,'queued');assert.equal(task.qualificationHold,undefined);assert.equal(f.lease().task.id,task.id);
});
test('manually cancelled qualification-held tasks are never resurrected',f=>{
 const customer=f.lead('heldcancel');f.call('prepare',{account:f.account});let lead=f.get('leads',customer.key);const approved=lead.profileQualification;delete lead.profileQualification;f.put('leads',customer.key,lead);f.service.tick();const task=f.call('state').tasks.find(t=>t.userKey===customer.key);f.call('task',{id:task.id,action:'cancel'});
 lead.profileQualification=approved;f.put('leads',customer.key,lead);f.service.tick();assert.equal(f.get('outreach_tasks',task.id).status,'cancelled');assert.equal(f.get('outreach_tasks',task.id).qualificationHold,undefined);assert.equal(f.lease().task,null);
});
test('qualification recovery cannot bypass re-review after a new script replaces held approved text',f=>{
 const customer=f.lead('held-new-script');f.call('prepare',{account:f.account});const original=f.call('state').tasks.find(t=>t.userKey===customer.key);
 const lead=f.get('leads',customer.key),approved=lead.profileQualification;delete lead.profileQualification;f.put('leads',customer.key,lead);f.service.tick();
 assert.equal(f.get('outreach_tasks',original.id).qualificationHold.previousStatus,'queued');
 f.setScript(1);f.service.tick();let task=f.get('outreach_tasks',original.id);assert.equal(task.scriptRevision,1);assert.equal(task.status,'review');assert.equal(task.qualificationHold.previousStatus,'review');
 lead.profileQualification=approved;f.put('leads',customer.key,lead);f.service.tick();task=f.get('outreach_tasks',original.id);assert.equal(task.status,'review');assert.equal(task.qualificationHold,undefined);assert.equal(f.lease().task,null);
 f.call('review',{id:task.id,approve:true});assert.equal(f.lease().task.id,task.id);
});

test('qualification holds preserve failed and rejected states instead of implicitly approving them',f=>{
 for(const status of ['failed','rejected']){
  const customer=f.lead('held-original-'+status);f.call('prepare',{account:f.account});let task=f.call('state').tasks.find(t=>t.userKey===customer.key);task.status=status;task.reason='原状态必须保留';f.put('outreach_tasks',task.id,task);
  const lead=f.get('leads',customer.key),approved=lead.profileQualification;delete lead.profileQualification;f.put('leads',customer.key,lead);f.service.tick();task=f.get('outreach_tasks',task.id);assert.equal(task.status,'review');assert.equal(task.qualificationHold.previousStatus,status);
  lead.profileQualification=approved;f.put('leads',customer.key,lead);f.service.tick();task=f.get('outreach_tasks',task.id);assert.equal(task.status,status);assert.equal(task.qualificationHold,undefined);assert.equal(f.lease().task,null);
 }
});

test('publishing invalidates an unstarted lease but does not rewrite send-started or unknown tasks',f=>{
 const customer=f.lead('old-lease');f.call('prepare',{account:f.account});const leased=f.lease().task,request={account:f.account,workerId:'quota-worker',id:leased.id,leaseToken:leased.leaseToken};
 const started=f.historical('started-keep','reply','leased',{account:'独立已开始账号',scriptRevision:0,text:'已经预检的原始文案',sendStartedAt:f.now(),leaseUntil:new Date(Date.parse(f.now())+120000).toISOString()}),unknown=f.historical('unknown-keep','reply','unknown',{scriptRevision:0,text:'待人工核对原文'});
 f.setScript(1);f.service.tick();const refreshed=f.get('outreach_tasks',leased.id);assert.equal(refreshed.status,'review');assert.equal(refreshed.scriptRevision,1);assert.equal(refreshed.leaseToken,undefined);assert.equal(refreshed.workerId,undefined);assert.equal(refreshed.leaseUntil,undefined);
 assert.throws(()=>f.call('preflight',request,'sixin'),/领取已失效/);assert.equal(f.lease().task,null);
 assert.deepEqual(f.get('outreach_tasks',started.id),started);assert.deepEqual(f.get('outreach_tasks',unknown.id),unknown);
 f.call('review',{id:refreshed.id,approve:true});const newer=f.lease().task;assert.equal(newer.id,leased.id);assert.notEqual(newer.leaseToken,leased.leaseToken);
});

for(const status of ['failed','rejected'])for(const held of [false,true])test('script refresh preserves '+status+' with qualification hold='+held+' and permits explicit recovery',f=>{
 const customer=f.lead('script-recovery-'+status+'-'+held);f.call('prepare',{account:f.account});let task=f.call('state').tasks.find(t=>t.userKey===customer.key);task.status=status;f.put('outreach_tasks',task.id,task);
 const lead=f.get('leads',customer.key),normal=lead.profileQualification;
 if(held){delete lead.profileQualification;f.put('leads',customer.key,lead);f.service.tick();assert.equal(f.get('outreach_tasks',task.id).qualificationHold.previousStatus,status)}
 f.setScript(1);f.service.tick();task=f.get('outreach_tasks',task.id);assert.equal(task.scriptRevision,1);assert.equal(task.status,held?'review':status);
 if(held){assert.equal(task.qualificationHold.previousStatus,status);lead.profileQualification=normal;f.put('leads',customer.key,lead);f.service.tick();task=f.get('outreach_tasks',task.id);assert.equal(task.status,status);assert.equal(task.qualificationHold,undefined)}
 assert.equal(f.lease().task,null,'publishing or qualification recovery is never approval');
 if(status==='failed'){const retried=f.call('task',{id:task.id,action:'retry'});assert.equal(retried.status,'review');assert.equal(retried.scriptRevision,1);assert.equal(f.lease().task,null)}
 const reviewed=f.call('review',{id:task.id,approve:true});assert.equal(reviewed.status,'queued');assert.equal(reviewed.scriptRevision,1);assert.equal(f.lease().task.id,task.id);
});

console.log(JSON.stringify({result:'PASS',checks:checks.length,offline:true,realCustomersContacted:0}));
