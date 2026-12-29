/* Scoped Chrome facade: legacy modules never register competing worker listeners. */
(() => {
  'use strict';
  if (globalThis.RXAgent) return;
  const native = globalThis.chrome, rawFetch = globalThis.fetch?.bind(globalThis);
  const handlers = {}, hooks = {}, listenerMap = new WeakMap(), attached = new Map();
  const workerTypes = {
    collect: new Set(['START_DOUYIN_JIELIU','STOP_DOUYIN_JIELIU','GET_DOUYIN_JIELIU_STATUS','GET_DOUYIN_JIELIU_FILTERS','DOUYIN_JIELIU_RECORD','DOUYIN_JIELIU_PROGRESS','DOUYIN_JIELIU_FLUSH','DOUYIN_JIELIU_DONE','DOUYIN_JIELIU_STOPPED','DOUYIN_JIELIU_ERROR','DOUYIN_JIELIU_CAPTCHA','DOUYIN_JIELIU_RETRY_ANALYSIS','DOUYIN_JIELIU_REAL_INPUT','DOUYIN_JIELIU_CLOSE_AD_TABS','GET_DOUYIN_JIELIU_DEVICE_MARK']),
    reception: new Set(['save','sync','queue','followups','execute','open','start','stop','RX_TYPE_TASK_EDITOR','RX_CLICK_PROFILE_ENTRY','RX_CLICK_CONVERSATION_ENTRY','RX_CLICK_IM_CLOSE','RX_CLICK_TASK_SEND'])
  };
  const contentTypes = {collect:new Set(['START_DOUYIN_JIELIU','STOP_DOUYIN_JIELIU','PEER_CHECK_RUN']),reception:new Set(['RX_RECEPTION_READY','RX_CANCEL_TASK','RX_VERIFY_EDITOR','RX_VERIFY_PROFILE_ENTRY','RX_VERIFY_CONVERSATION_ENTRY','RX_VERIFY_IM_CLOSE','RX_VERIFY_IM_CLOSE_SETTLE','RX_VERIFY_TASK_SEND','RX_READ_CONVERSATION','RX_OPEN_CHAT','RX_SEND'])};
  const envelope = (module,message) => ({rxAgent:1,module,message});
  const valid = m => m?.rxAgent === 1 && ['collect','reception','control'].includes(m.module) && m.message && typeof m.message.type === 'string';
  const ready = async () => { if (globalThis.RXAgentReady) await globalThis.RXAgentReady; };
  function scopedStorage(module,context) {
    const prefix=module+':';
    return {
      async get(keys) {
        await ready();
        const query = keys == null ? null : typeof keys === 'string' ? prefix+keys : Array.isArray(keys) ? keys.map(k=>prefix+k) : Object.fromEntries(Object.entries(keys).map(([k,v])=>[prefix+k,v]));
        const result=await native.storage.local.get(query);
        return Object.fromEntries(Object.entries(result).filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k.slice(prefix.length),v]));
      },
      async set(values) {
        if(module==='collect'&&context==='popup'){
          values={...values};for(const key of ['douyinJieliuToken','douyinJieliuBackendUrl','douyinJieliuDeviceMark'])delete values[key];
          if(values.douyinJieliuUiSettings){values.douyinJieliuUiSettings={...values.douyinJieliuUiSettings};for(const key of ['douyinJieliuToken','backendBaseUrl','deviceMark'])delete values.douyinJieliuUiSettings[key];}
        }
        await ready(); await native.storage.local.set(Object.fromEntries(Object.entries(values).map(([k,v])=>[prefix+k,v])));
        if (module==='collect' && values.douyinJieliuTaskState && globalThis.RXCoordinator) {
          const state=values.douyinJieliuTaskState;
          if (!['running','stopping'].includes(state.phase)&&RXCoordinator.snapshot().owner?.kind==='collection') await RXCoordinator.release('collect');
        }
      },
      async remove(keys) { await ready(); await native.storage.local.remove((Array.isArray(keys)?keys:[keys]).map(k=>prefix+k)); },
      async clear() { const values=await this.get(null); await this.remove(Object.keys(values)); }
    };
  }
  function moduleChrome(module, context) {
    let callbackError=null;
    const bind=(object,key)=>(...args)=>object[key](...args);
    const runtime={
      get lastError() { return callbackError || native.runtime.lastError; },
      get id() { return native.runtime.id; },
      getManifest:bind(native.runtime,'getManifest'),getURL:bind(native.runtime,'getURL'),
      sendMessage:(message,...rest)=>native.runtime.sendMessage(envelope(module,message),...rest),
      onMessage:{
        addListener(fn) {
          if (context==='worker') { if (handlers[module]) throw Error('模块重复注册'); handlers[module]=fn; return; }
          const wrapped=(message,sender,reply)=>{
            if (!valid(message)||message.module!==module) return false;
            const allowed=context==='content'?contentTypes[module]:new Set(module==='collect'?['DOUYIN_JIELIU_STATUS','DOUYIN_JIELIU_VERSION_INFO']:[]);
            if (!allowed.has(message.message.type)) return false;
            return fn(message.message,sender,reply);
          };
          listenerMap.set(fn,wrapped); native.runtime.onMessage.addListener(wrapped);
        },
        removeListener(fn) { const wrapped=listenerMap.get(fn); if(wrapped) native.runtime.onMessage.removeListener(wrapped); }
      }
    };
    for (const event of ['onInstalled','onStartup']) runtime[event]={addListener(fn) { native.runtime[event]?.addListener((...args)=>{ ready().then(()=>fn(...args)).catch(()=>{}); }); }};
    const chrome={runtime,storage:{local:scopedStorage(module,context),onChanged:{addListener(fn) {
      native.storage.onChanged.addListener((changes,area)=>{
        if(area!=='local')return;const prefix=module+':';const filtered=Object.fromEntries(Object.entries(changes).filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k.slice(prefix.length),v]));
        if(Object.keys(filtered).length)fn(filtered,area);
      });
    }}},alarms:{
      create:async(name,options)=>{ await ready();return native.alarms.create(module+':'+name,options); },
      clear:async name=>{ await ready();return native.alarms.clear(module+':'+name); },
      get:async name=>{ await ready();const item=await native.alarms.get(module+':'+name);return item?{...item,name}:item; },
      onAlarm:{addListener(fn) {native.alarms.onAlarm.addListener(alarm=>{
        if(!alarm.name?.startsWith(module+':'))return;ready().then(()=>globalThis.RXAgent.boot).then(()=>fn({...alarm,name:alarm.name.slice(module.length+1)})).catch(()=>{});
      });}}
    }};
    // Content scripts do not have tabs/scripting/debugger APIs. Build no facade
    // that dereferences these worker-only namespaces before registering listeners.
    if(context==='content')return {runtime,storage:chrome.storage};
    const guarded=()=>{if(context==='worker')globalThis.RXCoordinator.assert(module);};
    chrome.tabs={};
    for(const method of ['query','get']) chrome.tabs[method]=bind(native.tabs,method);
    for(const method of ['create','update','remove'])chrome.tabs[method]=(...args)=>{
      if(context==='popup'){
        if(method!=='create')return Promise.reject(Error('模块侧栏不可直接修改标签页'));
        return native.runtime.sendMessage(envelope(module,{type:'__openProfile',url:args[0]?.url})).then(result=>{
          if(result?.error){globalThis.parent?.postMessage({rxAgentUI:1,error:result.error},globalThis.location.origin);throw Error(result.error)}return result?.tab;
        });
      }
      guarded();return native.tabs[method](...args);
    };
    chrome.tabs.sendMessage=(tabId,message,...rest)=>{if(context==='worker'&&(['START_DOUYIN_JIELIU','PEER_CHECK_RUN','RX_OPEN_CHAT','RX_SEND'].includes(message.type)||module==='reception'&&['RX_RECEPTION_READY','RX_READ_CONVERSATION'].includes(message.type)))guarded();return native.tabs.sendMessage(tabId,envelope(module,message),...rest);};
    for(const event of ['onUpdated','onRemoved'])if(native.tabs[event])chrome.tabs[event]=native.tabs[event];
    chrome.scripting={executeScript: details=>{
      guarded();const files=details.files?.flatMap(file=>file==='src/content.js'?['runtime.js','modules/collect/content.js']:file==='content.js'?['runtime.js','modules/reception/content.js']:[file]);
      return native.scripting.executeScript({...details,...(files?{files}: {})});
    }};
    if(native.sidePanel)chrome.sidePanel=native.sidePanel;
    if(native.debugger) {
      const fail=(error,callback)=>{ if(callback){callbackError={message:error.message};try{callback()}finally{callbackError=null}return;}return Promise.reject(error); };
      const mousePresses=new Map();
      chrome.debugger={
        attach(target,protocol,callback) {
          try{guarded();if(attached.has(target.tabId)&&attached.get(target.tabId)!==module)throw Error('另一模块已占用调试器');}catch(e){return fail(e,callback)}
          if(callback)return native.debugger.attach(target,protocol,()=>{if(!native.runtime.lastError){mousePresses.delete(target.tabId);attached.set(target.tabId,module);}callback();});
          return native.debugger.attach(target,protocol).then(result=>{mousePresses.delete(target.tabId);attached.set(target.tabId,module);return result});
        },
        detach(target,callback) {
          if(attached.get(target.tabId)!==module)return callback?callback():Promise.resolve();
          mousePresses.delete(target.tabId);attached.delete(target.tabId);return native.debugger.detach(target,callback);
        },
        sendCommand(target,method,params,callback) {
          const tabId=target.tabId,press=mousePresses.get(tabId),mouse=method==='Input.dispatchMouseEvent';
          const cleanup=context==='worker'&&module==='reception'&&mouse&&press&&Date.now()<press.expires&&params?.x===-1&&params?.y===-1;
          const keys=Object.keys(params||{}).sort().join(',');
          const park=cleanup&&press.phase==='pressed'&&params.type==='mouseMoved'&&params.button==='none'&&params.buttons===1&&keys==='button,buttons,type,x,y';
          const release=cleanup&&press.phase==='parked'&&params.type==='mouseReleased'&&params.button==='left'&&params.buttons===0&&params.clickCount===0&&keys==='button,buttons,clickCount,type,x,y';
          try{if(attached.get(tabId)!==module)throw Error('当前模块未持有目标调试器');if(!park&&!release)guarded();}catch(e){return fail(e,callback)}
          // Cancellation revokes ordinary actions immediately. Only an existing
          // owned press may move outside then release, never start another press.
          if(park){press.phase='moving';press.expires=Math.min(press.expires,Date.now()+500);}
          else if(release)press.phase='releasing';
          else if(mouse&&params.type==='mousePressed'&&params.button==='left')mousePresses.set(tabId,{phase:'pressed',expires:Date.now()+9000});
          const commandPress=mousePresses.get(tabId);
          const completed=error=>{
            if(park){if(mousePresses.get(tabId)===press&&!error&&Date.now()<press.expires)press.phase='parked';else if(mousePresses.get(tabId)===press)mousePresses.delete(tabId);}
            else if((release||mouse&&params.type==='mouseReleased'&&!error)&&mousePresses.get(tabId)===commandPress)mousePresses.delete(tabId);
          };
          if(callback)return native.debugger.sendCommand(target,method,params,(...args)=>{completed(native.runtime.lastError);callback(...args);});
          return native.debugger.sendCommand(target,method,params).then(result=>{completed(null);return result},error=>{completed(error);throw error});
        },
        onDetach:{addListener(fn){native.debugger.onDetach?.addListener((source,reason)=>{if(attached.get(source.tabId)!==module)return;mousePresses.delete(source.tabId);attached.delete(source.tabId);fn(source,reason);});}}
      };
    }
    return chrome;
  }
  async function detachModule(module) {
    for(const [tabId,owner]of attached)if(owner===module){try{await native.debugger.detach({tabId})}catch{}attached.delete(tabId);}
  }
  function normalizeBase(value) {
    const u=new URL(String(value||''));
    const local=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
    if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||(!local&&(u.hostname!=='workbench.invalid'||u.protocol!=='https:'||u.port))||(!['http:','https:'].includes(u.protocol)))throw Error('仅支持本机地址或构建时指定的 HTTPS 域名');
    return u.origin;
  }
  const api={native,handlers,hooks,valid,workerTypes,envelope,moduleChrome,normalizeBase,detachModule,generation:0,moduleGenerations:{collect:0,reception:0},
    stamp:module=>api.generation+':'+(api.moduleGenerations[module]||0),
    assertGeneration:(generation,module)=>{if(generation!==api.stamp(module))throw Error('启动已被暂停或设备配对更新取消，请重新操作');},
    bumpGeneration:module=>{if(module)api.moduleGenerations[module]++;else api.generation++;native.storage.session.set({'rxAgent.generation':api.generation,'rxAgent.moduleGenerations':{...api.moduleGenerations}}).catch(()=>{});return api.stamp(module);},
    registerHooks:(module,value)=>{hooks[module]=value;},
    debuggerOwned:(module,tabId)=>attached.get(tabId)===module,
    moduleFetch:module=>async(url,options={})=>{
      await ready();const values=await native.storage.local.get(['rxAgent.binding',module==='collect'?'collect:douyinJieliuToken':'reception:config']);
      const binding=values['rxAgent.binding'];if(!binding)throw Error('请先在统一设置中配对设备');
      const target=new URL(typeof url==='string'?url:url.url);if(target.origin!==normalizeBase(binding.base))throw Error('请求地址与已配对工作台不一致');
      const headers=new Headers(options.headers||{});headers.set('X-Douyin-Jieliu-Device',binding.deviceId);
      return rawFetch(url,{...options,headers});
    },
    collectYield:async(task,options={})=>{
      const response=await native.runtime.sendMessage(envelope('collect',{type:'__yield',runId:task.runId,...(options.realtime?{realtime:true}:{})}));
      if(response?.error)throw Error(response.error);
    },
    collectResume:async task=>{
      while(!task.stopped){
        const result=await native.runtime.sendMessage(envelope('collect',{type:'__resume',runId:task.runId}));
        if(result?.error)throw Error(result.error);if(result?.acquired)return true;
        await new Promise(resolve=>setTimeout(resolve,1000));
      }return false;
    }
  };
  globalThis.RXAgent=api;
})();
