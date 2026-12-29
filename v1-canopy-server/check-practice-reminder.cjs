'use strict';
// Actual scheduler + in-memory SQLite, with simulated receipts only.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const make=require('./backend/outreach-service.cjs'),{identityHash}=require('./backend/outreach.cjs');
const {DEFAULT_REMINDER_TEXT}=require('./backend/script-profile.cjs');
function fixture(profile={revision:1,reminderText:'雨棚方案还想继续了解哪一部分？有空时我们再聊。'}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 let clock=Date.parse('2026-11-03T13:00:00Z'),live=profile,seq=0;
 const account='离线陪练提醒号',profileUrl='https://www.douyin.com/user/offline-practice-reminder',userKey=identityHash(profileUrl);
 const get=(kind,id)=>{const r=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return r?JSON.parse(r.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
 const rows=()=>db.prepare("SELECT value FROM records WHERE kind='outreach_tasks' ORDER BY rowid").all().map(r=>JSON.parse(r.value));
 put('outreach_policy','main',{enabled:true,mode:'auto',followupEnabled:true,followupHours:12,dailyLimit:6,minIntervalSeconds:60});
 const service=make({db,get,put,now:()=>new Date(clock).toISOString(),id:()=>crypto.randomUUID(),event:()=>{},candidate:()=>({eligible:true}),knowledgeProvider:()=>[],scriptProfileProvider:()=>live});
 const api=(name,b={},role='sixin')=>service.handle('/api/outreach/'+name,b,role);
 const claim=task=>{const r=api('claim',{account,workerId:'offline-worker',taskId:task.id});assert(r.task,r.reason);return {account,workerId:'offline-worker',id:r.task.id,leaseToken:r.task.leaseToken}};
 const result=(lease,status='sent')=>api('result',{...lease,status,messageId:'offline-receipt-'+(++seq)});
 const receive=()=>service.importConversation({account,profileUrl,name:'离线模拟咨询',orderVerified:true,messages:[{id:'customer-'+(++seq),role:'客户',text:'我在广州，12平，需要包安装'}]});
 const normalReply=()=>{receive();const task=rows().find(t=>t.kind==='reply'),lease=claim(task);api('preflight',lease);assert.equal(result(lease).status,'sent');return get('outreach_tasks',task.id)};
 return {db,get,put,rows,api,claim,result,normalReply,advance:ms=>clock+=ms,profile:p=>live=p,reminders:()=>rows().filter(t=>t.kind==='reminder'),tick:()=>service.tick()};
}
const checks=[];
function test(name,run){const f=fixture();try{run(f);checks.push(name);console.log('PASS '+name)}finally{f.db.close()}}
test('published reminder wording is used only after a customer-replied conversation becomes due',f=>{
 assert.equal(f.reminders().length,0);f.normalReply();f.advance(12*3600000-1);f.tick();assert.equal(f.reminders().length,0);
 f.advance(1);f.tick();assert.equal(f.reminders().length,1);const t=f.reminders()[0];assert.equal(t.text,'雨棚方案还想继续了解哪一部分？有空时我们再聊。');assert.equal(t.scriptRevision,1);assert.equal(t.status,'queued');
});
test('new script version refreshes unsent reminder, preserves its timer, and requires fresh review',f=>{
 f.normalReply();f.advance(12*3600000);f.tick();const old=f.reminders()[0],lease=f.claim(old);
 f.profile({revision:2,reminderText:'雨棚方案还有哪里想了解？方便时我们继续聊。'});f.tick();const next=f.reminders()[0];
 assert.equal(next.id,old.id);assert.equal(next.dueAt,old.dueAt);assert.equal(next.status,'review');assert.equal(next.scriptRevision,2);assert.match(next.text,/方便时我们继续聊/);assert.equal(next.leaseToken,undefined);
 assert.throws(()=>f.api('preflight',lease),/领取已失效/);
});
test('a publication between claim and preflight cannot send the stale reminder',f=>{
 f.normalReply();f.advance(12*3600000);f.tick();const lease=f.claim(f.reminders()[0]);f.profile({revision:2,reminderText:'现场方案还需要继续了解吗？'});
 assert.throws(()=>f.api('preflight',lease),/话术版本/);assert.equal(f.get('outreach_tasks',lease.id).sendStartedAt,undefined);
});
test('started or unknown reminders are preserved and never replayed by a new wording version',f=>{
 f.normalReply();f.advance(12*3600000);f.tick();const old=f.reminders()[0],lease=f.claim(old);f.api('preflight',lease);
 f.profile({revision:2,reminderText:'现场方案还需要继续了解吗？'});f.tick();assert.equal(f.get('outreach_tasks',old.id).text,old.text);
 f.result(lease,'unknown');f.advance(24*3600000);f.tick();assert.equal(f.reminders().length,1);assert.equal(f.reminders()[0].status,'unknown');assert.equal(f.reminders()[0].text,old.text);
});
test('empty custom reminder retains the old default and failed tasks stay failed after refresh',f=>{
 f.profile({revision:1});f.normalReply();f.advance(12*3600000);f.tick();const old=f.reminders()[0];assert.equal(old.text,DEFAULT_REMINDER_TEXT);
 f.put('outreach_tasks',old.id,{...old,status:'failed'});f.profile({revision:2,reminderText:'方便时再看看雨棚方案，还有什么疑问吗？'});f.tick();assert.equal(f.reminders()[0].status,'failed');assert.match(f.reminders()[0].text,/方便时/);
});
test('an explicitly edited and reviewed reminder remains usable under the same script version',f=>{
 f.normalReply();f.advance(12*3600000);f.tick();const old=f.reminders()[0],text='之前聊的现场方案，还有哪里需要我补充吗？';
 f.api('review',{id:old.id,text},'admin');f.api('review',{id:old.id,approve:true},'admin');
 const lease=f.claim(f.reminders()[0]);f.api('preflight',lease);assert.equal(f.result(lease).status,'sent');assert.equal(f.reminders()[0].text,text);
});
console.log(JSON.stringify({result:'PASS',checks:checks.length,modelCalls:0,realCustomersContacted:0}));
