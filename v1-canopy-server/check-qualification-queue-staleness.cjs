'use strict';
// Diagnosis-only real SQLite services + generated collector/reception modules.
// No sockets, platform account, claim, typing or send endpoint is used.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {prepare}=require('./build-agent-plugin.cjs'),{makeRuntime,pause,until}=require('./tests/agent-plugin/mock-runtime.cjs');
const {analyze,candidate}=require('./backend/scoring.cjs'),{identityHash}=require('./backend/outreach.cjs');
const {VERSION,createQualification}=require('./backend/qualification.cjs');
const createOutreach=require('./backend/outreach-service.cjs');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'rx-qualification-queue-'));prepare({outDir:output});
const scheduledOutput=path.join(output,'full-worker');prepare({outDir:scheduledOutput});
fs.writeFileSync(path.join(output,'worker.js'),"importScripts('runtime.js','coordinator.js');globalThis.RXAgentReady=Promise.resolve();RXAgent.boot=Promise.resolve();importScripts('modules/collect/worker.js','modules/reception/worker.js');");
const account='离线只读诊断',base='http://127.0.0.1:18991',profileUrl='https://www.douyin.com/user/qualification_diagnostic';
const checks=[];
async function fixture({mode='auto',name='普通客户',skipReason,bio='',works=[],scheduled=false}={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))');
 const get=(kind,id)=>{const row=db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.value):null};
 const put=(kind,id,value)=>db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)').run(kind,id,JSON.stringify(value));
 const now=()=>new Date('2026-11-10T04:00:00Z').toISOString(),id=()=>crypto.randomUUID(),key=identityHash(profileUrl),deviceId='offline-diagnostic-device';
 const args={db,get,put,now,id,event:()=>{}};
 const service=createOutreach({...args,candidate,knowledgeProvider:()=>[]}),qualification=createQualification(args);
 put('outreach_policy','main',{enabled:true,mode,dmThreshold:70,dailyLimit:20,minIntervalSeconds:120});
 put('leads',key,{userKey:key,commenterName:name,commenterProfileUrl:profileUrl,status:'有效需求',analysis:analyze('露台想装20平方铝合金雨棚，这周安装，怎么联系'),latestComment:'露台想装20平方铝合金雨棚，这周安装，怎么联系',profileQualification:{status:'normal',blocked:false,profileUrl,observedName:name,ruleVersion:VERSION,checkedAt:now()}});
 assert.equal(service.handle('/api/outreach/prepare',{account},'admin').created,1);
 const task=service.handle('/api/outreach/state',{},'admin').tasks[0],lead=get('leads',key);delete lead.profileQualification;put('leads',key,lead);service.tick();
 assert.equal(get('outreach_tasks',task.id).status,'review');assert.equal(get('outreach_tasks',task.id).qualificationHold.previousStatus,mode==='auto'?'queued':'review');
 const r=makeRuntime(scheduled?scheduledOutput:output,{stored:{'rxAgent.binding':{base,account,deviceId},'collect:douyinJieliuBackendUrl':base,'collect:douyinJieliuDeviceId':deviceId,'collect:douyinJieliuToken':'OFFLINE_ONLY_COLLECTOR_TOKEN','collect:agentManualPaused':false,'reception:running':false,'reception:config':{base,account,token:'OFFLINE_ONLY_RECEPTION_TOKEN',mode:'manual',monitor:false}},session:scheduled?{'rxAgent.browserSession':{startedAt:Date.now()}}:{}});
 r.setEndpointHandler((endpoint,body)=>{
  assert(!['/api/outreach/claim','/api/outreach/preflight','/api/outreach/result'].includes(endpoint),'diagnosis must never claim or send');
  if(endpoint==='/cwApi/douyin/jieliu/peer/users')return {data:qualification.users(body)};
  if(endpoint==='/cwApi/douyin/jieliu/peer/report'){const result=qualification.report(body);service.tick();return {data:result}}
  if(endpoint==='/api/outreach/queue')return {data:service.handle(endpoint,body,'sixin')};
 });
 r.setDomHandler((_id,message)=>{assert.equal(message.type,'PEER_CHECK_RUN','no conversation or sender action is allowed');return skipReason?{result:'skip',reason:skipReason}:{result:'profile',profileUrl,profile:{name,bio,works}}});
 await vm.runInContext('RXAgentReady',r.context);await vm.runInContext('RXAgent.boot',r.context);await pause(30);
 const refresh=()=>vm.runInContext("new Promise(resolve=>RXAgent.handlers.reception({type:'queue'},{},resolve))",r.context);
 const next=()=>vm.runInContext('RXAgent.hooks.collect.qualifyNext({account:'+JSON.stringify(account)+'})',r.context);
 const scheduledNext=async()=>{await r.chrome.storage.local.set({'collect:agentManualPaused':false,'collect:douyinJieliuTaskState':{phase:'completed',analysisRoundIds:[],pendingUsers:[],autoResumePending:false}});vm.runInContext("RXAgent.hooks.collect.resetCache();RXAgent.hooks.scheduler.wake('offline-diagnostic')",r.context);await until(()=>r.session['rxAgent.qualification']?.status==='complete','one actual scheduled profile completes');return r.session['rxAgent.qualification']};
 return {db,get,key,task,r,refresh,next,scheduledNext,qualification,deviceId};
}
async function test(name,options,fn){const f=await fixture(options);try{await fn(f);assert(!f.r.calls.some(c=>c.endpoint==='/api/outreach/claim'||['RX_SEND','RX_OPEN_CHAT','RX_READ_CONVERSATION'].includes(c.message?.type)));checks.push(name);console.log('PASS '+name)}finally{f.db.close()}}
(async()=>{
 await test('normal report immediately refreshes reception cache to the restored approved task through the real worker hook',{scheduled:true},async f=>{
  assert(!(await f.refresh()).error);assert.equal(f.r.stored['reception:queue'][0].status,'review');
  const result=await f.scheduledNext();assert.equal(result.normal,1);assert.equal(result.pending,0);assert.equal(f.get('leads',f.key).profileQualification.status,'normal');assert.equal(f.get('outreach_tasks',f.task.id).status,'queued');
  await until(()=>f.r.stored['reception:queue'][0].status==='queued','actual qualification report refreshes queue without a manual click');assert.equal(f.r.stored['reception:queueSummary'].queued,1);assert.equal(f.r.stored['reception:queue'][0].profileQualification.status,'normal');
 });
 await test('normal qualification does not bypass a separate original human review', {mode:'review'},async f=>{
  assert.equal((await f.next()).normal,1);const task=f.get('outreach_tasks',f.task.id);assert.equal(task.status,'review');assert.equal(task.qualificationHold,undefined);assert(!(await f.refresh()).error);assert.equal(f.r.stored['reception:queue'][0].status,'review');
 });
 for(const reason of ['private','homepage-timeout','identity-mismatch'])await test(reason+' reports one skipped attempt and a real future cooldown instead of granting normal qualification',{skipReason:reason},async f=>{
  const result=await f.next();assert.equal(result.processed,1);assert.equal(result.skipped,1);assert.equal(result.normal,0);assert.equal(result.reason,reason);assert.equal(result.pending,1);assert.equal(result.retryAt,'2026-11-10T04:10:00.000Z');
  const lead=f.get('leads',f.key);assert.equal(lead.profileQualification.status,'error');assert.deepEqual(lead.profileQualification.reasonCodes,[reason]);assert.equal(f.get('outreach_tasks',f.task.id).status,'review');
  const state=f.qualification.users({deviceId:f.deviceId,account,limit:1});assert.equal(state.users.length,0);assert.equal(state.pending,1);assert.equal(state.reason,'cooldown');
 });
 await test('ambiguous owner identity remains needs_review, not a failed profile payload or a verified normal customer',{name:'雨棚安装师傅小王'},async f=>{
  const result=await f.next();assert.equal(result.skipped,1);assert.equal(result.normal,0);assert.equal(result.pending,1);assert.equal(f.get('leads',f.key).profileQualification.status,'needs_review');assert.equal(f.get('outreach_tasks',f.task.id).qualificationHold.previousStatus,'queued');
 });
 console.log(JSON.stringify({ok:true,checks:checks.length,network:false,claims:0,sends:0,extension:output}));
})().catch(error=>{console.error(error);process.exitCode=1});
