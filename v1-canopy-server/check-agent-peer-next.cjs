'use strict';
// Real generated collector adapter in a VM. Network, platform DOM and tabs are
// mocked. A small boot harness isolates the hook from the worker scheduler.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {prepare,VERSION}=require('./build-agent-plugin.cjs');
const {makeRuntime,until,pause}=require('./tests/agent-plugin/mock-runtime.cjs');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'rx-peer-next-'));prepare({outDir:output});
fs.writeFileSync(path.join(output,'worker.js'),`importScripts('runtime.js','coordinator.js');
 globalThis.RXAgentReady=new Promise(resolve=>globalThis.releasePeerReady=resolve);
 RXAgent.boot=new Promise(resolve=>globalThis.releasePeerBoot=resolve);
 importScripts('modules/collect/worker.js');`);
const account='离线核验账号',base='http://127.0.0.1:18991';
const envelope=(module,message)=>({rxAgent:1,module,message});
const fixture=(overrides={})=>makeRuntime(output,{stored:{'rxAgent.binding':{account,base,deviceId:'offline-peer-device'},'collect:douyinJieliuBackendUrl':base,'collect:douyinJieliuDeviceId':'offline-peer-device','collect:douyinJieliuToken':'OFFLINE_COLLECTOR_ROLE_TOKEN','collect:agentManualPaused':false,'reception:running':false,...overrides}});
const next=r=>vm.runInContext('RXAgent.hooks.collect.qualifyNext({account:'+JSON.stringify(account)+'})',r.context);
async function boot(r){vm.runInContext('releasePeerReady();releasePeerBoot()',r.context);await pause(5)}
const peerCalls=r=>r.calls.filter(c=>c.endpoint==='/cwApi/douyin/jieliu/peer/users'||c.endpoint==='/cwApi/douyin/jieliu/peer/report');
function mock(r,{status='normal',reason,empty=false,pending=2,retryAt,reportFailure=false}={}){
 let number=0;r.setEndpointHandler((endpoint,body)=>{
  if(endpoint==='/cwApi/douyin/jieliu/peer/users')return {data:{users:empty?[]:[{userKey:'peer-user-'+(++number),commenterProfileUrl:'https://www.douyin.com/user/peer_user_'+number,commenterName:'离线核验客户',checkId:'peer-check-'+number}],pending,retryAt,reason:empty?'cooldown':'ready'}};
  if(endpoint==='/cwApi/douyin/jieliu/peer/report')return reportFailure?{status:503,message:'offline failure'}:{data:{saved:true,qualification:{status:body.result==='skip'?'error':status},pending:Math.max(0,pending-1),retryAt,reason:'ready'}};
 });
 r.setDomHandler(async(_id,message)=>{if(message.type==='PEER_CHECK_RUN')return reason?{result:'skip',reason}:{result:'profile',profile:{name:'离线核验客户',bio:'',works:[]}};return {ok:true}});
}
const passed=[];async function test(name,fn){await fn();passed.push(name);console.log('PASS '+name)}
(async()=>{
 await test('startup and hook wait for both session readiness and boot reconciliation',async()=>{
  const r=fixture();mock(r);const work=next(r);await pause(10);assert.equal(peerCalls(r).length,0);assert.equal(r.stored['collect:douyinJieliuStateVersion'],undefined);
  vm.runInContext('releasePeerReady()',r.context);await pause(10);assert.equal(peerCalls(r).length,0);assert.equal(r.stored['collect:douyinJieliuStateVersion'],undefined);
  vm.runInContext('releasePeerBoot()',r.context);const result=await work;assert.equal(result.processed,1);assert.equal(r.stored['collect:douyinJieliuStateVersion'],VERSION);
 });
 await test('one hook claims exactly one bound profile, reports, closes tab and releases peer ownership',async()=>{
  const r=fixture();mock(r);await boot(r);const waits=[];r.context.setTimeout=(fn,ms,...args)=>{waits.push(ms);return setTimeout(fn,ms,...args)};
  const result=await next(r);assert.equal(result.processed,1);assert.equal(result.normal,1);assert.equal(result.peer,0);assert.equal(result.pending,1);
  const calls=peerCalls(r);assert.equal(calls.length,2);assert.equal(calls[0].body.limit,1);assert.equal(calls[0].body.account,account);assert.equal(calls[1].body.account,account);assert.equal(calls[1].body.checkId,'peer-check-1');
  assert(r.calls.some(c=>c.kind==='tab-remove'));assert.equal(vm.runInContext('RXCoordinator.snapshot().owner',r.context),null);assert(!waits.some(ms=>ms>=2000&&ms<=5000),'no fixed inter-profile delay');
  assert(!r.calls.some(c=>c.message?.type==='RX_SEND'||c.endpoint==='/api/outreach/claim'));
 });
 await test('the lock is available to reception between profiles and busy checks never claim a ticket',async()=>{
  const r=fixture();mock(r,{status:'peer'});await boot(r);assert.equal((await next(r)).peer,1);
  assert.equal(await vm.runInContext("RXCoordinator.acquire('reception',{kind:'reply-test'})",r.context),true);const count=peerCalls(r).length;const blocked=await next(r);assert.equal(blocked.busy,true);assert.equal(peerCalls(r).length,count);
  await vm.runInContext("RXCoordinator.release('reception')",r.context);assert.equal((await next(r)).peer,1);assert.equal(peerCalls(r).filter(c=>c.endpoint.endsWith('/users')).length,2);
 });
 await test('manual pause, stopping state and wrong account forbid all profile claims',async()=>{
  for(const overrides of [{'collect:agentManualPaused':true},{'collect:douyinJieliuTaskState':{phase:'stopping'}}]){
   const r=fixture(overrides);mock(r);await boot(r);const result=await next(r);assert.equal(result.paused,true);assert.equal(peerCalls(r).length,0);
  }
  const r=fixture();mock(r);await boot(r);const result=await vm.runInContext("RXAgent.hooks.collect.qualifyNext({account:'另一个账号'})",r.context);assert.equal(result.paused,true);assert.equal(peerCalls(r).length,0);
 });
 await test('deliberately running reception may qualify while collection itself is paused',async()=>{
  const r=fixture({'collect:agentManualPaused':true,'reception:running':true});mock(r);await boot(r);assert.equal((await next(r)).normal,1);
 });
 await test('STOP while coordinator acquisition is pending prevents ticket claims and navigation',async()=>{
  const r=fixture();mock(r);await boot(r);vm.runInContext("globalThis.releaseAcquire=null;globalThis.realAcquire=RXCoordinator.acquire;RXCoordinator.acquire=async(...args)=>{await new Promise(resolve=>globalThis.releaseAcquire=resolve);return realAcquire(...args)}",r.context);
  const work=next(r);await until(()=>vm.runInContext('!!releaseAcquire',r.context),'pending peer lock');vm.runInContext("RXAgent.bumpGeneration('collect');RXAgent.hooks.collect.pauseNow();releaseAcquire()",r.context);
  await assert.rejects(work,/暂停|取消/);assert.equal(peerCalls(r).length,0);assert(!r.calls.some(c=>c.kind==='tab-create'));assert.equal(vm.runInContext('RXCoordinator.snapshot().owner',r.context),null);
 });
 await test('STOP during page readiness prevents DOM reading/reporting and releases the old owner',async()=>{
  const r=fixture();mock(r);await boot(r);const original=r.chrome.tabs.get;r.chrome.tabs.get=async id=>{const value=await original(id);return {...value,status:'loading'}};
  const work=next(r);await until(()=>r.calls.some(c=>c.kind==='tab-create'),'profile tab opened');vm.runInContext("RXAgent.bumpGeneration('collect');RXAgent.hooks.collect.pauseNow()",r.context);await assert.rejects(work,/暂停|取消/);
  assert(!r.calls.some(c=>c.kind==='dom'&&c.message.type==='PEER_CHECK_RUN'));assert.equal(peerCalls(r).filter(c=>c.endpoint.endsWith('/report')).length,0);assert.equal(vm.runInContext('RXCoordinator.snapshot().owner',r.context),null);
 });
 await test('single-profile skips retain reason, queue metadata and captcha suspension flags',async()=>{
  for(const reason of ['private','captcha','homepage-timeout']){
   const r=fixture();mock(r,{reason,pending:3,retryAt:'2026-11-10T12:00:00Z'});await boot(r);const result=await next(r);assert.equal(result.processed,1);assert.equal(result.skipped,1);assert.equal(result.reason,reason);assert.equal(result.pending,2);assert.equal(result.retryAt,'2026-11-10T12:00:00Z');assert.equal(result.captcha===true,reason==='captcha');assert.equal(result.blocked===true,reason==='captcha');assert.equal(vm.runInContext('RXCoordinator.snapshot().owner',r.context),null);
  }
 });
 await test('empty/cooldown responses preserve backend scheduling metadata without opening a tab',async()=>{
  const r=fixture();mock(r,{empty:true,pending:5,retryAt:'2026-11-10T12:30:00Z'});await boot(r);const result=await next(r);assert.equal(result.processed,0);assert.equal(result.pending,5);assert.equal(result.reason,'cooldown');assert.equal(result.retryAt,'2026-11-10T12:30:00Z');assert(!r.calls.some(c=>c.kind==='tab-create'));
 });
 await test('network/report failures release ownership and are never counted as successful completion',async()=>{
  const r=fixture();mock(r,{reportFailure:true});await boot(r);await assert.rejects(next(r),/503/);assert.equal(vm.runInContext('RXCoordinator.snapshot().owner',r.context),null);assert(r.calls.some(c=>c.kind==='tab-remove'));
 });
 await test('legacy peer alarm only wakes scheduler, without independent ticket batches',async()=>{
  const r=fixture();mock(r);await boot(r);vm.runInContext("globalThis.peerWakeReasons=[];RXAgent.registerHooks('scheduler',{wake:reason=>peerWakeReasons.push(reason)})",r.context);await r.fire('alarm',{name:'collect:douyinJieliuPeerCheck'});assert.deepEqual([...vm.runInContext('peerWakeReasons',r.context)],['peer-fallback']);assert.equal(peerCalls(r).length,0);
 });
 console.log(JSON.stringify({ok:true,checks:passed.length,network:false,realMessages:false,extension:output}));
})().catch(error=>{console.error(error);process.exitCode=1});
