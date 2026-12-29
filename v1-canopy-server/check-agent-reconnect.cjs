'use strict';
// Offline-only transport tests: no browser account, server or customer is used.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const ROOT=__dirname,VERSION=require('./build-agent-plugin.cjs').VERSION;
const read=file=>fs.readFileSync(path.join(ROOT,file),'utf8');
const runtimeSource=read('plugins/canopy-agent/runtime.js');
const coordinatorSource=read('plugins/canopy-agent/coordinator.js');
const backgroundSource=read('plugins/canopy-sixin/background.js');
const contentSource=read('plugins/canopy-sixin/content.js');
const MISSING='Could not establish connection. Receiving end does not exist.';
const TARGET='https://www.douyin.com/user/offline_reconnect_target';
const checks=[];
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await pause(5)}assert.fail('Offline operation did not reach expected barrier')}
function passed(name){checks.push(name);console.log('PASS '+name)}
async function fixture(){
  const calls=[],documents=new Map(),tabs=new Map([[1,{id:1,url:TARGET,status:'complete'}]]),stored={},session={},listeners=[];
  const local={get:async key=>typeof key==='string'?{[key]:stored[key]}:{...stored},set:async values=>Object.assign(stored,values),remove:async key=>{delete stored[key]}};
  const event={addListener(){}};
  const native={runtime:{id:'offlineextension',getManifest:()=>({version:VERSION}),getURL:file=>'chrome-extension://offlineextension/'+file,onMessage:{addListener:fn=>listeners.push(fn),removeListener:fn=>{const i=listeners.indexOf(fn);if(i>=0)listeners.splice(i,1)}},onInstalled:event,onStartup:event,sendMessage:async()=>undefined},storage:{local,onChanged:event,session:{get:async()=>({...session}),set:async values=>Object.assign(session,values)}},alarms:{create:async()=>{},clear:async()=>{},get:async()=>undefined,onAlarm:event},tabs:{query:async()=>[...tabs.values()],get:async id=>{if(!tabs.has(id))throw Error('No tab with id: '+id);return {...tabs.get(id)}},create:async()=>{throw Error('Test must not create browser tabs')},update:async()=>{throw Error('Test must not navigate browser tabs')},remove:async()=>{},onUpdated:event,onRemoved:event},scripting:{},debugger:{}};
  let injectionGate=null,probeGate=null,probeHook=null,sendError=MISSING;
  function documentFor(tabId,version=VERSION){
    const handlers=[];
    const contentNative={...native,runtime:{...native.runtime,getManifest:()=>({version}),onMessage:{addListener:fn=>handlers.push(fn),removeListener:fn=>{const i=handlers.indexOf(fn);if(i>=0)handlers.splice(i,1)}}}};
    const sandbox={chrome:contentNative,URL,setTimeout,clearTimeout,console,location:new URL(tabs.get(tabId).url),document:{}};
    sandbox.window=sandbox;
    const context=vm.createContext(sandbox),doc={context,handlers,version};documents.set(tabId,doc);return doc;
  }
  const injectContent=doc=>vm.runInContext("(()=>{const chrome=RXAgent.moduleChrome('reception','content');\n"+contentSource+'\n})();',doc.context);
  native.scripting.executeScript=async details=>{
    calls.push({kind:'inject',details:structuredClone(details)});
    assert.deepEqual(structuredClone(details.target.frameIds),[0],'Inject only the main frame');
    assert.deepEqual(structuredClone(details.files),['runtime.js','modules/reception/content.js'],'Never reinject collection');
    if(injectionGate)await injectionGate.promise;
    const doc=documents.get(details.target.tabId)||documentFor(details.target.tabId);
    for(const file of details.files)if(file==='runtime.js')vm.runInContext(runtimeSource,doc.context);else injectContent(doc);
    return [{frameId:0,documentId:'offline-document'}];
  };
  native.tabs.sendMessage=async(tabId,packet,options)=>{
    assert.equal(packet.rxAgent,1);assert.equal(packet.module,'reception');assert.equal(options?.frameId,0,'All reception commands target the main frame');
    const message=packet.message;calls.push({kind:'message',tabId,type:message.type});
    if(message.type==='RX_SEND')throw Error(sendError);
    if(['RX_READ_CONVERSATION','RX_OPEN_CHAT'].includes(message.type))return {data:{offline:true}};
    if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};
    assert.equal(message.type,'RX_RECEPTION_READY');
    if(probeGate)await probeGate.promise;if(probeHook)return probeHook();
    const doc=documents.get(tabId);if(!doc?.handlers.length)throw Error(MISSING);
    let response;for(const handler of doc.handlers)handler(packet,{tab:{id:tabId},frameId:0},value=>{response=value});
    return response;
  };
  const sandbox={chrome:native,URL,Headers,AbortSignal,crypto:crypto.webcrypto,setTimeout,clearTimeout,console,fetch:async()=>{throw Error('Network is forbidden in reconnect regression')}};
  const context=vm.createContext(sandbox);
  vm.runInContext(runtimeSource,context);vm.runInContext(coordinatorSource,context);
  await vm.runInContext("RXCoordinator.acquire('reception',{kind:'offline-reconnect'})",context);
  vm.runInContext("(()=>{const chrome=RXAgent.moduleChrome('reception','worker');\n"+backgroundSource+'\nglobalThis.reconnectTest={ensureReceptionReady,sendTab};})();',context);
  return {calls,documents,tabs,context,documentFor,injectContent,ensure:(message={})=>context.reconnectTest.ensureReceptionReady(1,message),send:message=>context.reconnectTest.sendTab(1,message,1),setInjectionGate:gate=>injectionGate=gate,setProbeGate:gate=>probeGate=gate,setProbeHook:hook=>probeHook=hook,setSendError:value=>sendError=value};
}
async function main(){
  {
    const r=await fixture();await r.send({type:'RX_READ_CONVERSATION'});
    assert.equal(r.calls.filter(c=>c.kind==='inject').length,1);assert.equal(r.documents.get(1).handlers.length,1);
    assert.deepEqual(r.calls.filter(c=>c.kind==='message').map(c=>c.type),['RX_RECEPTION_READY','RX_RECEPTION_READY','RX_READ_CONVERSATION']);
    await Promise.all([r.ensure(),r.ensure(),r.ensure()]);assert.equal(r.calls.filter(c=>c.kind==='inject').length,1);assert.equal(r.documents.get(1).handlers.length,1);
    // Simulate both manifest and a second programmatic injection in one document.
    r.injectContent(r.documents.get(1));assert.equal(r.documents.get(1).handlers.length,1,'Same-version reinjection must retain exactly one content listener');
    passed('Missing receiver reconnects before read; repeated/concurrent ensure and injection keep one listener');
    const first=r.documents.get(1);r.documents.delete(1);await r.ensure();assert.notEqual(r.documents.get(1),first);assert.equal(r.calls.filter(c=>c.kind==='inject').length,2);
    passed('Reload with unchanged tab id and URL probes and reconnects the new document');
    const before=r.calls.length;await r.send({type:'RX_OPEN_CHAT',task:{profileUrl:TARGET}});assert.equal(r.calls[before].type,'RX_RECEPTION_READY');assert.equal(r.calls.at(-1).type,'RX_OPEN_CHAT');
    passed('Open-chat also probes readiness before any page operation');
  }
  {
    const r=await fixture();r.tabs.set(1,{id:1,url:'https://example.com/',status:'complete'});await assert.rejects(r.ensure(),/仅允许/);assert.equal(r.calls.length,0);
    r.tabs.set(1,{id:1,url:TARGET,pendingUrl:'https://example.com/',status:'complete'});await assert.rejects(r.ensure(),/导航/);assert.equal(r.calls.length,0);
    r.tabs.set(1,{id:1,url:'https://www.douyin.com/user/other',status:'complete'});await assert.rejects(r.ensure({type:'RX_OPEN_CHAT',task:{profileUrl:TARGET}}),/其他客户/);assert.equal(r.calls.length,0);
    passed('Non-platform URLs, pending navigation and wrong customer cannot probe or inject');
  }
  {
    const r=await fixture();r.setProbeHook(()=>({data:{version:'0.0.1',ready:true}}));await assert.rejects(r.ensure(),/旧版.*刷新/);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    r.setProbeHook(()=>undefined);await assert.rejects(r.ensure(),/未确认版本.*刷新/);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    r.setProbeHook(()=>{throw Error('The message port closed before a response was received.')});await assert.rejects(r.ensure(),/message port/);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    passed('Old version, unsupported probe and ambiguous transport failure demand refresh without reinjection');
  }
  {
    const r=await fixture(),doc=r.documentFor(1,'0.0.1');vm.runInContext(runtimeSource,doc.context);r.injectContent(doc);
    doc.context.chrome.runtime.getManifest=()=>({version:VERSION});r.injectContent(doc);
    assert.equal(doc.handlers.length,1,'A changed manifest must not replace old listeners or reset send deduplication');
    await assert.rejects(r.ensure(),/旧版.*0\.0\.1.*刷新/);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    passed('Actual old content registration reports its captured version after a manifest update and is never hot-replaced');
  }
  {
    const r=await fixture(),gate=deferred();r.setProbeGate(gate);const pending=r.send({type:'RX_READ_CONVERSATION'});
    await until(()=>r.calls.some(c=>c.type==='RX_RECEPTION_READY'));await vm.runInContext("RXAgent.handlers.reception({type:'stop'},{},()=>{})",r.context);
    await assert.rejects(pending,/停止/);gate.resolve();await pause(5);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);assert(!r.calls.some(c=>c.type==='RX_READ_CONVERSATION'));
    passed('Manual stop during a pending probe prevents injection and read');
  }
  {
    const r=await fixture(),gate=deferred();r.setInjectionGate(gate);const pending=r.send({type:'RX_OPEN_CHAT',task:{profileUrl:TARGET}});
    await until(()=>r.calls.some(c=>c.kind==='inject'));vm.runInContext('RXAgent.bumpGeneration()',r.context);
    await assert.rejects(pending,/暂停|取消/);gate.resolve();await pause(5);assert(!r.calls.some(c=>c.type==='RX_OPEN_CHAT'));assert(!r.calls.some(c=>c.type==='RX_SEND'));
    passed('Pause-all during injection prevents follow-on probe, open and send');
  }
  {
    const r=await fixture();r.setProbeHook(()=>{r.tabs.set(1,{id:1,url:'https://www.douyin.com/user/new_customer',status:'complete'});return {data:{version:VERSION,ready:true}}});
    await assert.rejects(r.ensure(),/导航/);assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    passed('Navigation during readiness probe invalidates the connection result');
  }
  {
    const r=await fixture();await assert.rejects(r.send({type:'RX_SEND',task:{id:'offline-no-send'}}),/Receiving end/);
    assert.equal(r.calls.length,1);assert.equal(r.calls[0].type,'RX_SEND');assert.equal(r.calls.filter(c=>c.kind==='inject').length,0);
    passed('RX_SEND transport failure is attempted once with no probe, injection or replay');
  }
  console.log(JSON.stringify({ok:true,version:VERSION,checks:checks.length,network:false,realSend:false}));
}
main().catch(error=>{console.error(error);process.exitCode=1});
