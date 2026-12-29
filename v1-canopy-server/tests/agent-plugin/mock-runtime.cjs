'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const clone = value => value === undefined ? undefined : structuredClone(value);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(predicate, description, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await pause(5); }
  assert.fail('Timed out: ' + description);
}

function assertReceptionProbeOrder(calls) {
  const commands=calls.filter(call=>call.kind==='dom'&&call.module==='reception');
  for(let index=0;index<commands.length;index++){
    const call=commands[index];
    if(!['RX_OPEN_CHAT','RX_READ_CONVERSATION'].includes(call.message.type))continue;
    const previous=commands.slice(0,index).findLast(item=>item.id===call.id);
    assert.equal(previous?.message.type,'RX_RECEPTION_READY','Every open/read must perform its own READY probe');
    assert.equal(previous.options?.frameId,0,'READY probe must target the top frame');
    assert.equal(call.options?.frameId,0,'Reception command must target the top frame');
    const state=calls.slice(0,calls.indexOf(previous)).findLast(item=>item.kind==='tab-get'&&item.id===call.id)?.tab;
    assert.equal(state?.status,'complete','READY must follow a completed tab check');
    assert.match(state?.url||'',/^https:\/\/www\.douyin\.com\//,'READY must use the stable Douyin URL');
    assert(!state.pendingUrl||state.pendingUrl===state.url,'READY must not use a pending navigation');
  }
}

function makeRuntime(extension, options = {}) {
  const stored = options.stored || {}, session = options.session || {};
  const calls = [], replies = [], eventHandlers = {}, alarms = new Map(), tabs = new Map();
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
  let nextTabId = 1, endpointHandler = options.endpointHandler, domHandler = options.domHandler;
  const task = {id:'offline-task', profileUrl:'https://www.douyin.com/user/offline_agent_target',name:'离线雨棚客户',text:'收到，先帮您确认现场需求。',leaseToken:'offline-test-lease',sendContextCheck:true,expectedIncomingId:'customer-1'};
  tabs.set(1, {id:1,url:task.profileUrl,status:'complete',active:true});
  const event = name => ({addListener(fn) { (eventHandlers[name] ||= []).push(fn); },removeListener(fn) { eventHandlers[name] = (eventHandlers[name] || []).filter(item => item !== fn); }});
  let context;
  const chrome = {
    runtime: {
      id:'abcdefghijklmnopabcdefghijklmnop',getManifest:()=>clone(manifest),getURL:value=>'chrome-extension://abcdefghijklmnopabcdefghijklmnop/'+value,
      onMessage:event('message'),onInstalled:event('installed'),onStartup:event('startup'),onSuspend:event('suspend'),
      sendMessage:async message => { calls.push({kind:'broadcast',message:clone(message)}); return undefined; }
    },
    storage:{local:{
      get:async keys => { if(keys === null || keys === undefined)return clone(stored); const list=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys); return Object.fromEntries(list.map(key=>[key,clone(stored[key]===undefined&&!Array.isArray(keys)&&typeof keys==='object'?keys[key]:stored[key])])); },
      set:async values => { const changes={}; for(const [key,value] of Object.entries(values)){changes[key]={oldValue:clone(stored[key]),newValue:clone(value)};stored[key]=clone(value);} for(const fn of eventHandlers.storage || [])fn(changes,'local'); },
      remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete stored[key];},
      clear:async()=>{for(const key of Object.keys(stored))delete stored[key];}
    },onChanged:event('storage')},
    tabs:{
      query:async query=>[...tabs.values()].filter(tab=>!query.active||tab.active).map(clone),
      get:async id=>{if(!tabs.has(id))throw Error('No tab with id');const tab=clone(tabs.get(id));calls.push({kind:'tab-get',id,tab});return tab;},
      create:async details=>{const tab={id:++nextTabId,status:'complete',active:true,...details};tabs.set(tab.id,tab);calls.push({kind:'tab-create',details:clone(details)});return clone(tab);},
      update:async(id,details)=>{calls.push({kind:'tab-update',id,details:clone(details)});Object.assign(tabs.get(id),details);return clone(tabs.get(id));},
      remove:async id=>{tabs.delete(id);calls.push({kind:'tab-remove',id});},
      onRemoved:event('tab-removed'),onUpdated:event('tab-updated'),
      sendMessage:async(id,packet,options={})=>{assert.equal(packet.rxAgent,1,'Content command must use the unified envelope');const message=packet.message;calls.push({kind:'dom',id,module:packet.module,message:clone(message),options:clone(options)});if(message.type==='RX_RECEPTION_READY'){assert.equal(packet.module,'reception');assert.equal(options.frameId,0);return {data:{version:manifest.version,ready:true}}}if(domHandler)return domHandler(id,message);if(message.type==='RX_READ_CONVERSATION')return {data:{profileUrl:task.profileUrl,name:task.name,messages:[{id:'customer-1',role:'客户',text:'我想做雨棚，大概12平方。'}],orderVerified:true}};if(message.type==='RX_SEND')return {data:{status:'sent',attempted:true,messageId:'offline-receipt'}};if(message.type==='RX_OPEN_CHAT')return {data:{opened:true}};if(message.type==='RX_CANCEL_TASK')return {data:{cancelled:true}};return {ok:true,started:true};}
    },
    alarms:{get:async name=>clone(alarms.get(name)),getAll:async()=>[...alarms.values()].map(clone),create:async(name,details)=>{alarms.set(name,{name,...details});calls.push({kind:'alarm-create',name,details:clone(details)});},clear:async name=>alarms.delete(name),clearAll:async()=>alarms.clear(),onAlarm:event('alarm')},
    sidePanel:{setPanelBehavior:async()=>{},open:async()=>{}},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},onClicked:event('action')},
    windows:{getCurrent:async()=>({id:1})},scripting:{executeScript:async details=>{calls.push({kind:'script-injection',details:clone(details)});return [{result:true}]}},
    debugger:{attach:(target,_version,callback)=>{calls.push({kind:'debugger-attach',target:clone(target)});callback()},detach:(target,callback)=>{calls.push({kind:'debugger-detach',target:clone(target)});callback()},sendCommand:(target,method,params,callback)=>{calls.push({kind:'debugger-command',target:clone(target),method,params:clone(params)});callback({})}}
  };
  const fetch = async (url, init={}) => {
    const endpoint = new URL(url).pathname, body = JSON.parse(init.body || '{}');
    calls.push({kind:'api',endpoint,url:String(url),body:clone(body),headers:Object.fromEntries(new Headers(init.headers||{}))});
    let result = endpointHandler ? await endpointHandler(endpoint,body,init) : undefined;
    if(result===undefined){
      if(endpoint==='/api/plugin/pairing/redeem')result={data:{account:'离线账号',collectorToken:'COLLECTOR_TEST_ROLE_TOKEN',sixinToken:'RECEPTION_TEST_ROLE_TOKEN',deviceId:body.deviceId,expiresAt:new Date(Date.now()+3600000).toISOString(),adminToken:'ADMIN_MUST_NOT_BE_STORED'}};
      else if(endpoint==='/api/outreach/claim')result={data:{task:clone(task),policy:{enabled:true}}};
      else if(endpoint==='/api/outreach/preflight')result={data:{task:clone(task)}};
      else if(endpoint==='/api/outreach/queue')result={data:{items:[clone(task)],policy:{enabled:true}}};
      else if(endpoint==='/cwApi/douyin/jieliu/round/create')result={data:{roundId:'offline-round',id:'offline-round'}};
      else result={data:{saved:true,items:[],keywords:['铝合金雨棚']}};
    }
    const status=result.status || 200, json={code:status===200?0:status,...result};delete json.status;
    return {ok:status>=200&&status<300,status,text:async()=>JSON.stringify(json),json:async()=>clone(json)};
  };
  chrome.storage.session={
    get:async keys=>{if(keys===null||keys===undefined)return clone(session);const list=typeof keys==='string'?[keys]:Array.isArray(keys)?keys:Object.keys(keys);return Object.fromEntries(list.map(key=>[key,clone(session[key]===undefined&&!Array.isArray(keys)&&typeof keys==='object'?keys[key]:session[key])]))},
    set:async values=>{for(const [key,value] of Object.entries(values))session[key]=clone(value)},
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete session[key]},
    clear:async()=>{for(const key of Object.keys(session))delete session[key]}
  };
  const sandbox={chrome,fetch,URL,Headers,AbortSignal,AbortController,TextEncoder,TextDecoder,setTimeout,clearTimeout,setInterval,clearInterval,console,crypto:crypto.webcrypto,navigator:{userAgent:'Offline Agent Test Edge'},structuredClone};
  context=vm.createContext(sandbox);
  sandbox.importScripts=(...files)=>{for(const file of files){const absolute=path.resolve(extension,file);assert(absolute.startsWith(path.resolve(extension)+path.sep),'Worker import must remain in extension');vm.runInContext(fs.readFileSync(absolute,'utf8'),context,{filename:absolute});}};
  vm.runInContext(fs.readFileSync(path.join(extension,manifest.background.service_worker),'utf8'),context,{filename:manifest.background.service_worker});
  async function message(payload,sender={url:chrome.runtime.getURL('panel.html')},timeout=3000) {
    const responses=[],returns=[];
    const handlers=eventHandlers.message || [];
    let resolveFirst; const first=new Promise(resolve=>resolveFirst=resolve);
    for(const handler of handlers)returns.push(handler(clone(payload),sender,result=>{responses.push(clone(result));replies.push({payload:clone(payload),result:clone(result)});if(responses.length===1)resolveFirst(result);}));
    const willReply=returns.some(value=>value===true);
    if(!responses.length&&willReply){let timer;try{await Promise.race([first,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Message response timeout: '+JSON.stringify(payload))),timeout))]);}finally{clearTimeout(timer);}}
    await pause(15);
    return {value:responses[0],responses,returns};
  }
  async function fire(name,arg){for(const handler of eventHandlers[name] || [])await handler(clone(arg));await pause(35);}
  return {context,chrome,stored,session,calls,replies,eventHandlers,alarms,tabs,task,message,fire,until,pause,setEndpointHandler:handler=>endpointHandler=handler,setDomHandler:handler=>domHandler=handler};
}
module.exports={makeRuntime,until,pause,clone,assertReceptionProbeOrder};
