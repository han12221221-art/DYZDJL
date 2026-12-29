'use strict';
// Read-only production characterization plus isolated service compatibility.
// No browser, network, real database, credentials, or message sending.
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const schedule=require('./backend/account-schedule.cjs');
const createOutreach=require('./backend/outreach-service.cjs');
let checks=0;
function test(name,fn){fn();checks++;console.log('PASS '+name)}
const fullRule=()=>({account:'继承与兼容测试账号',enabled:true,dailyLimit:20,minIntervalSeconds:120,slots:[{start:'09:00',end:'21:00',limit:20}]});
function fixture(saved){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 const get=(kind,id)=>{const row=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
 if(saved)put('outreach_policy','main',saved);
 const service=createOutreach({db,get,put,now:()=> '2026-11-11T04:00:00.000Z',id:()=>crypto.randomUUID(),event:()=>{},candidate:()=>({eligible:false}),knowledgeProvider:()=>[]});
 return {db,get,put,service,call:(path,body={})=>service.handle('/api/outreach/'+path,body,'admin')};
}
function serviceTest(name,run,saved={enabled:false,mode:'review',dailyLimit:20,minIntervalSeconds:120}){test(name,()=>{const f=fixture(saved);try{run(f)}finally{f.db.close()}})}

test('canonical HH:mm, end24:00 and generated missing slot ID already work',()=>{
 const value=fullRule();value.slots=[{start:'00:00',end:'24:00',limit:20}];const normalized=schedule.normalizeRules([value]);assert.equal(normalized[0].slots[0].id,'slot-1-0000-2400');assert.equal(normalized[0].slots[0].end,'24:00');
 assert.throws(()=>schedule.normalizeRules([{...value,slots:[{start:'24:00',end:'01:00',limit:20}]}]),/时间无效/);
});
test('current strict format rejects short hours, Chinese hour, zero seconds, full-width colon and whitespace',()=>{
 for(const [start,end] of [['9:00','21:00'],['9点','21:00'],['09:00:00','21:00'],['09：00','21:00'],[' 09:00 ','21:00'],['09:00','24:00:00']]){
  const value=fullRule();value.slots=[{start,end,limit:20}];assert.throws(()=>schedule.normalizeRules([value]),/HH:mm/,'current format handling for '+JSON.stringify({start,end}));
 }
});
test('nonzero seconds, bounds and ambiguous text remain invalid',()=>{
 for(const [start,end] of [['09:00:01','21:00'],['09:00','24:00:01'],['09:60','21:00'],['25:00','02:00'],['-1:00','21:00'],['09:00','24:01'],['09:00Z','21:00'],['9点半','21:00'],['09:00','次日02:00'],['','21:00'],[900,'21:00']]){
  const value=fullRule();value.slots=[{start,end,limit:20}];assert.throws(()=>schedule.normalizeRules([value]),undefined,'invalid time '+JSON.stringify({start,end}));
 }
});
serviceTest('pre-account-rules saved policy inherits defaults and unrelated policy patches save successfully',f=>{
 assert.deepEqual(f.service.policy().accountRules,[]);assert.equal(f.service.policy().realtimeFirstEnabled,false);
 const updated=f.call('policy',{dailyLimit:30,realtimeFirstEnabled:true});assert.equal(updated.dailyLimit,30);assert.deepEqual(updated.accountRules,[]);
 const fallback=schedule.accountRule(updated,fullRule().account);assert.equal(fallback.configured,false);assert.deepEqual(fallback.slots,[{id:'legacy-daytime',start:'09:00',end:'21:00',limit:30}]);
});
serviceTest('an active paired account is listed as inherited without inventing an incomplete configured rule',f=>{
 f.put('plugin_access_tokens','offline-token',{account:fullRule().account,expiresAt:'2026-12-01T00:00:00Z',revoked:false});
 const state=f.call('state');assert.deepEqual(state.policy.accountRules,[]);assert(state.accounts.includes(fullRule().account));
 const usage=state.accountUsage.find(row=>row.account===fullRule().account);assert.equal(usage.configured,false);assert.equal(usage.slots[0].start,'09:00');assert.equal(usage.slots[0].end,'21:00');
 const saved=f.call('policy',{...state.policy,followupHours:13});assert.equal(saved.followupHours,13);assert.deepEqual(saved.accountRules,[]);
});
serviceTest('explicit incomplete account rules fail atomically rather than silently turning into inherited schedules',f=>{
 f.call('policy',{accountRules:[fullRule()]});const before=f.get('outreach_policy','main');
 for(const field of ['enabled','dailyLimit','minIntervalSeconds','slots']){const value=fullRule();delete value[field];assert.throws(()=>f.call('policy',{enabled:true,accountRules:[value]}));assert.deepEqual(f.get('outreach_policy','main'),before)}
 for(const field of ['start','end','limit']){const value=fullRule();delete value.slots[0][field];assert.throws(()=>f.call('policy',{enabled:true,accountRules:[value]}));assert.deepEqual(f.get('outreach_policy','main'),before)}
 assert.equal(f.get('outreach_policy','main').enabled,false);
});
serviceTest('patches preserve a complete saved account rule and configured time window unchanged',f=>{
 f.call('policy',{accountRules:[fullRule()]});const before=f.service.policy().accountRules;
 f.call('policy',{followupEnabled:true,realtimeFirstEnabled:true});assert.deepEqual(f.service.policy().accountRules,before);
 const value=f.call('state').accountUsage.find(row=>row.account===fullRule().account);assert.equal(value.configured,true);assert.equal(value.slots[0].start,'09:00');assert.equal(value.slots[0].end,'21:00');
});
console.log(JSON.stringify({result:'PASS',checks,characterization:'strict-backend-time-v5.1.0',offline:true,realCustomersContacted:0}));
