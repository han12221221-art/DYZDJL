'use strict';
// Controlled clocks and SQLite only: no network, browser, or real message sends.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const schedule=require('./backend/account-schedule.cjs');
const createOutreach=require('./backend/outreach-service.cjs');
const {analyze,candidate}=require('./backend/scoring.cjs');
const {identityHash}=require('./backend/outreach.cjs');
const {VERSION}=require('./backend/qualification.cjs');
const account='账号A',time=text=>Date.parse(text),iso=value=>new Date(value).toISOString();
const rule=(slots=[{id:'day',start:'09:00',end:'21:00',limit:2}],extra={})=>({account,enabled:true,dailyLimit:3,minIntervalSeconds:60,slots,...extra});
const policy=(rules=[rule()],extra={})=>({enabled:true,dailyLimit:20,minIntervalSeconds:120,accountRules:schedule.normalizeRules(rules),...extra});
const reservation=(at,extra={})=>({id:crypto.randomUUID(),account,kind:'first',status:'sent',sentAt:at,...extra});
let checks=0;
function test(name,fn){fn();checks++;console.log('PASS '+name)}
function evaluate(at,extra={}){return schedule.evaluate({policy:policy(),account,at:time(at),...extra})}

test('schedule validation accepts adjacent/cross-night/24:00 and rejects overlap, duplicates and malformed bounds',()=>{
 const valid=[{start:'23:00',end:'02:00',limit:2},{start:'02:00',end:'04:00',limit:0}];
 assert.equal(schedule.normalizeRules([rule(valid)])[0].slots[0].id,'slot-1-2300-0200');
 schedule.normalizeRules([rule([{start:'00:00',end:'24:00',limit:200}])]);
 for(const slots of [[],[{start:'24:00',end:'02:00',limit:1}],[{start:'09:00',end:'09:00',limit:1}],[{start:'9:00',end:'10:00',limit:1}],[{start:'23:00',end:'02:00',limit:1},{start:'01:30',end:'03:00',limit:1}],[{id:'same',start:'09:00',end:'10:00',limit:1},{id:'same',start:'10:00',end:'11:00',limit:1}]])assert.throws(()=>schedule.normalizeRules([rule(slots)]));
 assert.throws(()=>schedule.normalizeRules([rule(),rule()]));
 for(const extra of [{dailyLimit:0},{dailyLimit:201},{minIntervalSeconds:59},{enabled:'true'}])assert.throws(()=>schedule.normalizeRules([rule(undefined,extra)]));
});
test('time windows are half-open and unconfigured accounts keep legacy Beijing 09–21',()=>{
 assert.equal(evaluate('2026-11-10T00:59:59.999Z').retryAt,'2026-11-10T01:00:00.000Z');
 assert.equal(evaluate('2026-11-10T01:00:00Z').ready,true);
 assert.equal(evaluate('2026-11-10T13:00:00Z').retryAt,'2026-11-11T01:00:00.000Z');
 const fallback=schedule.accountRule(policy([]),'未配置账号');assert.equal(fallback.configured,false);assert.equal(fallback.slots[0].start,'09:00');
 assert.equal(evaluate('2026-11-10T01:00:00Z',{policy:policy([]),account:'未配置账号'}).ready,true);
});
test('slot cap defers to next slot while reminder and replies do not consume first quotas',()=>{
 const pol=policy([rule([{id:'morning',start:'09:00',end:'10:00',limit:1},{id:'afternoon',start:'14:00',end:'18:00',limit:2}])]);
 const rows=[reservation('2026-11-10T01:10:00Z'),reservation('2026-11-10T01:15:00Z',{kind:'reply'}),reservation('2026-11-10T01:20:00Z',{kind:'reminder'})];
 const at='2026-11-10T01:30:00Z';assert.equal(evaluate(at,{policy:pol,rows}).retryAt,'2026-11-10T06:00:00.000Z');
 assert.equal(evaluate(at,{policy:pol,rows,kind:'reminder'}).ready,true);
 assert.equal(evaluate('2026-11-10T15:00:00Z',{policy:pol,rows,kind:'reply'}).ready,true);
});
test('cross-night quota spans midnight, daily quota resets at Beijing 00:00',()=>{
 const pol=policy([rule([{id:'night',start:'23:00',end:'02:00',limit:1}],{dailyLimit:1})]);
 const rows=[reservation('2026-11-10T15:15:00Z')],at=time('2026-11-10T16:15:00Z');
 const usage=schedule.usage({policy:pol,account,rows,at});assert.equal(usage.used,0);assert.equal(usage.slots[0].used,1);assert.equal(usage.slots[0].active,true);assert.equal(usage.slots[0].windowStart,'2026-11-10T15:00:00.000Z');assert.equal(usage.slots[0].windowEnd,'2026-11-10T18:00:00.000Z');
 assert.equal(schedule.evaluate({policy:pol,account,rows,at}).retryAt,'2026-11-11T15:00:00.000Z');
 const noSlotCap=policy([rule([{id:'night',start:'23:00',end:'02:00',limit:2}],{dailyLimit:1})]);
 assert.equal(evaluate('2026-11-10T15:30:00Z',{policy:noSlotCap,rows}).retryAt,'2026-11-10T16:00:00.000Z');
 assert.equal(evaluate('2026-11-10T16:00:00Z',{policy:noSlotCap,rows}).ready,true);
});
test('unknown and lease occupancy use stable occurrence timestamps across updates and manual resolution',()=>{
 const old='2026-11-09T02:00:00Z',current='2026-11-10T02:00:00Z';
 const unknown=reservation(undefined,{status:'unknown',claimedAt:old,updatedAt:current});
 assert.equal(schedule.stamp(unknown),time(old));
 assert.equal(schedule.stamp({...unknown,status:'sent',resolution:'sent',sentAt:current}),time(old));
 const leased=reservation(undefined,{status:'leased',claimedAt:current,updatedAt:iso(time(current)+3600000)});
 const pol=policy([rule(undefined,{dailyLimit:1})]);
 assert.match(evaluate('2026-11-10T03:00:00Z',{policy:pol,rows:[leased]}).reason,/首次私信上限/);
 assert.equal(evaluate('2026-11-10T03:00:00Z',{policy:pol,rows:[leased],excludeId:leased.id}).ready,true);
 assert.equal(evaluate('2026-11-10T03:00:00Z',{policy:pol,rows:[{...leased,account:'另一个账号'}]}).ready,true);
});
test('rule edits recompute used quota from actual task timestamps and never reset counters',()=>{
 const rows=[reservation('2026-11-10T02:00:00Z')],at=time('2026-11-10T03:00:00Z');
 const changed=policy([rule([{id:'new-id',start:'09:30',end:'20:00',limit:1}],{dailyLimit:5})]);
 const usage=schedule.usage({policy:changed,account,rows,at});assert.equal(usage.used,1);assert.equal(usage.slots[0].used,1);assert.equal(usage.slots[0].remaining,0);
 assert.equal(schedule.evaluate({policy:changed,account,rows,at}).ready,false);
});
test('reply ignores windows and quantities but observes interval plus global/account pause',()=>{
 const pol=policy([rule([{id:'off-first',start:'09:00',end:'10:00',limit:0}],{dailyLimit:1})]),rows=[reservation('2026-11-10T13:00:00Z')];
 assert.equal(evaluate('2026-11-10T13:00:30Z',{policy:pol,rows,kind:'reply'}).retryAt,'2026-11-10T13:01:00.000Z');
 assert.equal(evaluate('2026-11-10T13:01:00Z',{policy:pol,rows,kind:'reply'}).ready,true);
 assert.equal(evaluate('2026-11-10T01:30:00Z',{policy:pol}).retryAt,'');assert.equal(evaluate('2026-11-10T01:30:00Z',{policy:pol,kind:'reminder'}).ready,true);
 assert.equal(evaluate('2026-11-10T13:01:00Z',{policy:{...pol,enabled:false},kind:'reply'}).ready,false);
 assert.equal(evaluate('2026-11-10T13:01:00Z',{policy:policy([rule(undefined,{enabled:false})]),kind:'reply'}).ready,false);
});

function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 const get=(kind,id)=>{const row=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
 let at=time('2026-11-10T04:00:00Z');const now=()=>iso(at);
 const service=createOutreach({db,get,put,now,id:()=>crypto.randomUUID(),event:()=>{},candidate,knowledgeProvider:()=>[],scriptProfileProvider:()=>({revision:0})});
 const call=(path,body={},role='admin')=>service.handle('/api/outreach/'+path,body,role);
 call('policy',{enabled:true,mode:'auto',dmThreshold:0,minIntervalSeconds:60,realtimeFirstEnabled:true,accountRules:[rule([{id:'all',start:'00:00',end:'24:00',limit:2}])]});
 function lead(suffix,qualified=true){const profile='https://www.douyin.com/user/schedule_'+suffix,key=identityHash(profile),name='客户'+suffix,row={userKey:key,commenterName:name,commenterProfileUrl:profile,status:'有效需求',latestComment:'露台想装20平方铝合金雨棚，这周安装，怎么联系',analysis:analyze('露台想装20平方铝合金雨棚，这周安装，怎么联系')};if(qualified)row.profileQualification={status:'normal',profileUrl:profile,observedName:name,ruleVersion:VERSION,checkedAt:now()};put('leads',key,row);return row}
 return {db,get,put,call,lead,service,now,setTime:value=>at=time(value),advance:value=>at+=value,lease:taskId=>call('claim',{account,workerId:'offline-worker',...(taskId?{taskId}:{})},'sixin')};
}
function serviceTest(name,fn){test(name,()=>{const f=fixture();try{fn(f)}finally{f.db.close()}})}
serviceTest('realtime disabled does not create tasks; enabling is forward-only and global-first dedupes across accounts',f=>{
 f.call('policy',{realtimeFirstEnabled:false});const old=f.lead('old');assert.equal(f.service.ingestCollected({account,userKeys:[old.userKey]}).created,0);
 f.call('policy',{realtimeFirstEnabled:true});assert.equal(f.call('state').tasks.length,0);
 const fresh=f.lead('fresh');assert.equal(f.service.ingestCollected({account,userKeys:[fresh.userKey,fresh.userKey]}).queued,1);
 assert.equal(f.service.ingestCollected({account:'账号B',userKeys:[fresh.userKey]}).created,0);assert.equal(f.service.ingestCollected({account,userKeys:[fresh.userKey]}).created,0);
 assert.equal(f.call('state').tasks.length,1);assert.equal(f.service.ingestCollected({userKeys:[old.userKey]}).enabled,false);
});
serviceTest('qualification pending keeps original auto/review approval and recovers only normal qualification',f=>{
 const held=f.lead('held',false),result=f.service.ingestCollected({account,userKeys:[held.userKey]});assert.equal(result.qualificationPending,1);assert.equal(result.queued,0);
 let task=f.call('state').tasks[0];assert.equal(task.status,'review');assert.equal(task.qualificationHold.previousStatus,'queued');assert.equal(f.lease().task,null);
 const qualified=f.lead('held');f.service.tick();task=f.call('state').tasks.find(row=>row.userKey===qualified.userKey);assert.equal(task.status,'queued');assert.equal(task.qualificationHold,undefined);
 f.call('policy',{mode:'review'});const review=f.lead('review',false);f.service.ingestCollected({account,userKeys:[review.userKey]});f.lead('review');f.service.tick();task=f.call('state').tasks.find(row=>row.userKey===review.userKey);assert.equal(task.status,'review');assert.equal(task.qualificationHold,undefined);
});
serviceTest('intake excludes low score, peer, refusal, closed/manual clients, contacts and existing conversations',f=>{
 const rejected=[];const make=suffix=>{const row=f.lead(suffix,false);rejected.push(row.userKey);return row};
 let row=make('low');row.analysis.score=-1;f.put('leads',row.userKey,row);
 row=make('peer');row.analysis.peer=true;f.put('leads',row.userKey,row);
 row=make('refusal');row.latestAnalysis={negative:true};f.put('leads',row.userKey,row);
 row=make('closed');row.status='已关闭';f.put('leads',row.userKey,row);
 row=make('manual');row.status='人工跟进';f.put('leads',row.userKey,row);
 row=make('stopped');f.put('outreach_clients','other|'+row.userKey,{id:'other|'+row.userKey,account:'其他账号',userKey:row.userKey,stopped:true});
 row=make('contact');f.put('outreach_contacts',row.userKey,{userKey:row.userKey,status:'pending'});
 row=make('conversation');f.put('conversations','other|'+row.userKey,{id:'other|'+row.userKey,account:'其他账号',userKey:row.userKey,messages:[{role:'客户',text:'之前联系过'}]});
 assert.equal(f.service.ingestCollected({account,userKeys:rejected}).created,0);
});
serviceTest('claim serializes leases; schedule changes defer queued first tasks without cancelling them',f=>{
 const a=f.lead('first'),b=f.lead('second');f.service.ingestCollected({account,userKeys:[a.userKey,b.userKey]});
 const first=f.lease().task;assert.ok(first);assert.equal(f.lease().task,null);
 f.call('policy',{accountRules:[rule([{id:'later',start:'18:00',end:'20:00',limit:2}])]});
 const request={id:first.id,account,workerId:'offline-worker',leaseToken:first.leaseToken},deferred=f.call('preflight',request,'sixin');assert.equal(deferred.deferred,true);assert.match(deferred.reason,/发送时段/);assert.equal(deferred.task,null);
 assert.equal(f.get('outreach_tasks',first.id).status,'queued');assert.equal(f.get('outreach_tasks',first.id).leaseToken,undefined);assert.throws(()=>f.call('result',{...request,status:'failed',attempted:false},'sixin'),/领取已失效/);
 const claim=f.lease();assert.equal(claim.task,null);assert.equal(claim.retryAt,'2026-11-10T10:00:00.000Z');
 const queued=f.call('state').tasks.find(task=>task.userKey===b.userKey);assert.equal(queued.status,'queued');
 assert.equal(f.call('queue',{account},'sixin').dispatch.retryAt,claim.retryAt);
});
serviceTest('preflight rechecks daily/slot quota excluding own lease and replies bypass full first quotas',f=>{
 f.call('policy',{accountRules:[rule([{id:'all',start:'00:00',end:'24:00',limit:1}],{dailyLimit:1})]});
 const a=f.lead('reserved');f.service.ingestCollected({account,userKeys:[a.userKey]});const task=f.lease().task;
 const history=reservation('2026-11-10T03:00:00Z',{userKey:'history'});f.put('outreach_tasks',history.id,history);
 const request={id:task.id,account,workerId:'offline-worker',leaseToken:task.leaseToken},deferred=f.call('preflight',request,'sixin');assert.equal(deferred.deferred,true);assert.match(deferred.reason,/首次私信上限/);assert.equal(f.get('outreach_tasks',task.id).status,'queued');
 const b=f.lead('reply');f.service.importConversation({account,profileUrl:b.commenterProfileUrl,name:b.commenterName,orderVerified:true,messages:[{id:'customer-incoming',role:'客户',text:'我在广州，12平，包安装'}]});
 const reply=f.lease().task;assert.equal(reply.kind,'reply');assert.equal(f.call('preflight',{id:reply.id,account,workerId:'offline-worker',leaseToken:reply.leaseToken},'sixin').task.kind,'reply');
});
serviceTest('state accounts combine paired active accounts, configured rules, clients and historical tasks',f=>{
 const expiry='2026-12-01T00:00:00Z';f.put('plugin_access_tokens','a',{account:'仅配对账号',expiresAt:expiry,revoked:false});f.put('plugin_access_tokens','b',{account:'已过期账号',expiresAt:'2026-11-01T00:00:00Z',revoked:false});f.put('plugin_access_tokens','c',{account:'已吊销账号',expiresAt:expiry,revoked:true});
 const history=reservation('2026-11-10T03:00:00Z',{account:'历史账号'});f.put('outreach_tasks',history.id,history);
 const state=f.call('state');assert.deepEqual(new Set(state.accounts),new Set([account,'仅配对账号','历史账号']));
 assert.equal(state.accountUsage.find(row=>row.account==='仅配对账号').configured,false);assert.equal(state.accountUsage.find(row=>row.account===account).configured,true);
 assert.throws(()=>f.call('policy',{realtimeFirstEnabled:'true'}));assert.throws(()=>f.call('policy',{accountRules:[rule([])]}));
});
serviceTest('account and global pause defer an unstarted lease without downgrading strong content checks',f=>{
 const customer=f.lead('pause');f.service.ingestCollected({account,userKeys:[customer.userKey]});
 let task=f.lease().task,request={id:task.id,account,workerId:'offline-worker',leaseToken:task.leaseToken};
 f.call('policy',{accountRules:[rule([{id:'all',start:'00:00',end:'24:00',limit:2}],{enabled:false})]});
 let deferred=f.call('preflight',request,'sixin');assert.equal(deferred.deferred,true);assert.equal(deferred.retryAt,'');assert.match(deferred.reason,/账号发送已暂停/);assert.equal(f.get('outreach_tasks',task.id).workerId,undefined);
 f.call('policy',{accountRules:[rule([{id:'all',start:'00:00',end:'24:00',limit:2}])]});task=f.lease().task;request={...request,leaseToken:task.leaseToken};f.call('policy',{enabled:false});
 deferred=f.call('preflight',request,'sixin');assert.equal(deferred.deferred,true);assert.match(deferred.reason,/开关未启用/);assert.equal(f.get('outreach_tasks',task.id).status,'queued');
 f.call('policy',{enabled:true});task=f.lease().task;request={...request,leaseToken:task.leaseToken};task.text='我们保证不漏，绝对安全';f.put('outreach_tasks',task.id,task);
 assert.throws(()=>f.call('preflight',request,'sixin'),/未经确认的承诺/);assert.equal(f.get('outreach_tasks',task.id).status,'leased');assert.equal(f.get('outreach_tasks',task.id).sendStartedAt,undefined);
});
console.log(JSON.stringify({result:'PASS',checks,offline:true,realCustomersContacted:0}));
