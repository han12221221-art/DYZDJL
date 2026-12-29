/* Registered synchronously so MV3 event wake-ups have exactly one message router. */
importScripts('runtime.js','coordinator.js');
(() => {
  'use strict';
  const agent=RXAgent,chrome=agent.native,SESSION='rxAgent.browserSession',BINDING='rxAgent.binding';
  let restartSerial=Promise.resolve(),pairing=false;
  const read=keys=>chrome.storage.local.get(keys);
  const QUALIFICATION_KEY='rxAgent.qualification',QUALIFICATION_ALARM='rxAgent.qualificationWake';
  const DISPATCH_KEY='rxAgent.realtimeDispatch',DISPATCH_ALARM='rxAgent.dispatchWake';
  let realtimePending=null,handoff=null,dispatchNotBefore=0,dispatchTimer=null;
  const saveDispatch=()=>chrome.storage.session.set({[DISPATCH_KEY]:{pending:realtimePending,handoff,notBefore:dispatchNotBefore}});
  function clearDispatch(){realtimePending=null;handoff=null;dispatchNotBefore=0;clearTimeout(dispatchTimer);dispatchTimer=null;chrome.alarms.clear(DISPATCH_ALARM).catch(()=>{});saveDispatch().catch(()=>{})}
  async function finishHandoff(){if(handoff){handoff=null;await saveDispatch()}}
  function clearDispatchDeadline(){dispatchNotBefore=0;clearTimeout(dispatchTimer);dispatchTimer=null;chrome.alarms.clear(DISPATCH_ALARM).catch(()=>{});saveDispatch().catch(()=>{})}
  async function deferDispatch(retryAt){
    const at=Date.parse(retryAt||'');if(!Number.isFinite(at)||at<=Date.now())return;
    dispatchNotBefore=at;await saveDispatch();clearTimeout(dispatchTimer);dispatchTimer=null;
    await chrome.alarms.create(DISPATCH_ALARM,{when:Math.max(at,Date.now()+30000)});
    if(at-Date.now()<=30000)dispatchTimer=setTimeout(()=>{dispatchTimer=null;wakeQualification('dispatch-deadline')},Math.max(20,at-Date.now()));
  }
  const freshQualification=()=>({status:'idle',reason:'等待人工启动自动队列或采集',processed:0,normal:0,peer:0,skipped:0,lastAt:'',lastStatus:'',lastReason:'',nextAt:'',pending:null});
  let qualification=freshQualification(),qualificationReady=Promise.resolve(),qualificationEpoch=0,qualificationRunning=false,qualificationTimer=null,qualificationRequested=false,qualificationNotBefore=0,qualificationFault='',qualificationReceptionDue=false,qualificationSuspended=false;
  const saveQualification=()=>chrome.storage.session.set({[QUALIFICATION_KEY]:{...qualification,fault:qualificationFault,notBefore:qualificationNotBefore}});
  function invalidateQualification(reason){
    clearDispatch();
    qualificationEpoch++;qualificationRequested=false;clearTimeout(qualificationTimer);qualificationTimer=null;
    qualificationSuspended=true;qualificationNotBefore=0;qualificationReceptionDue=false;qualification={...qualification,status:'paused',reason,nextAt:''};
    chrome.alarms.clear(QUALIFICATION_ALARM).catch(()=>{});saveQualification().catch(()=>{});
  }
  function restartQualification(){
    clearDispatch();
    qualificationEpoch++;qualificationSuspended=false;qualificationNotBefore=0;qualificationFault='';qualificationReceptionDue=false;qualification=freshQualification();qualification.status='pending';qualification.reason='按首信优先逐个核验本人主页';
    wakeQualification('manual-start');
  }
  async function qualificationContext(){
    if(qualificationSuspended)return {active:false,reason:qualification.reason||'正在暂停主页核验'};
    const values=await read([BINDING,'collect:douyinJieliuTaskState','collect:agentManualPaused','reception:running','reception:config','reception:job']);
    const binding=values[BINDING],collect=values['collect:douyinJieliuTaskState'];
    if(pairing||!binding)return {active:false,reason:pairing?'设备配对中':'请先配对设备'};
    const reception=values['reception:running']===true&&values['reception:config']?.mode==='auto';
    const collecting=!values['collect:agentManualPaused']&&['running','completed'].includes(collect?.phase);
    if(!reception&&!collecting)return {active:false,reason:'自动任务已暂停，请手动启动自动队列或采集'};
    if(values['reception:job'])return {active:true,busy:true,reason:'私信任务正在执行或等待回执',account:binding.account};
    return {active:true,account:binding.account,automatic:reception};
  }
  async function tryReadyDispatch(epoch,context){
    if(!context.automatic)return false;
    const queue=await agent.hooks.reception?.refreshQueue?.();
    if(epoch!==qualificationEpoch||qualificationSuspended||pairing)return false;
    const fresh=await qualificationContext();if(epoch!==qualificationEpoch||!fresh.active||!fresh.automatic||fresh.busy)return false;
    if(queue?.dispatch?.ready!==true){await deferDispatch(queue?.dispatch?.retryAt);return false}
    // A first-contact window/quota deadline is only a wake hint. A fresh,
    // account-scoped dispatch can contain an eligible all-day reply instead.
    // Keep claim/preflight authoritative and never let the old deadline hide it.
    clearDispatchDeadline();await saveDispatch();
    if(epoch!==qualificationEpoch||qualificationSuspended||pairing)return false;
    const response=await invoke('reception',{type:'execute'});
    if(epoch!==qualificationEpoch)return true;
    const result=response?.data||response;
    if(response?.error)throw Error(response.error);
    if(result?.empty||result?.deferred)await deferDispatch(result.retryAt);
    await finishHandoff();return true;
  }
  function wakeQualification(reason='requested',previous){
    // The current one-profile operation already arranges its continuation. Its
    // own lock release must not create a second loop or poll an empty queue.
    if(reason==='page-idle'&&previous?.kind==='peer'&&qualificationRunning)return;
    qualificationRequested=true;
    if(qualificationRunning||qualificationTimer)return;
    qualificationTimer=setTimeout(()=>{qualificationTimer=null;drainQualification().catch(()=>{});},20);
  }
  async function scheduleQualification(at,reason,status='pending'){
    const time=Math.max(Date.now()+100,Number(at)||Date.now()+60000);
    qualification={...qualification,status,reason,nextAt:new Date(time).toISOString()};await saveQualification();
    await chrome.alarms.create(QUALIFICATION_ALARM,{when:Math.max(time,Date.now()+30000)});
    if(time-Date.now()<=30000&&!qualificationTimer)qualificationTimer=setTimeout(()=>{qualificationTimer=null;wakeQualification('scheduled');},Math.max(20,time-Date.now()));
  }
  async function drainQualification(){
    if(qualificationRunning)return;
    qualificationRunning=true;qualificationRequested=false;
    let epoch=qualificationEpoch,continueImmediately=false;
    try{
      await RXAgentReady;await agent.boot;await qualificationReady;
      if(epoch!==qualificationEpoch)return;
      const context=await qualificationContext();if(epoch!==qualificationEpoch)return;
      if(!context.active){qualification={...qualification,status:'paused',reason:context.reason,nextAt:''};await chrome.alarms.clear(QUALIFICATION_ALARM);await saveQualification();return}
      if(qualificationFault){qualification={...qualification,status:'error',reason:qualificationFault,nextAt:''};await saveQualification();return}
      if(qualificationNotBefore>Date.now()){await scheduleQualification(qualificationNotBefore,qualification.reason,'error');return}
      const coordination=RXCoordinator.snapshot();
      if(context.busy||coordination.owner||coordination.blockedReason){await scheduleQualification(Date.now()+60000,coordination.blockedReason||context.reason||'等待当前页面任务释放操作权');return}
      if(await tryReadyDispatch(epoch,context)){continueImmediately=true;return}
      if(epoch!==qualificationEpoch)return;
      if(qualificationReceptionDue){
        qualificationReceptionDue=false;
        const values=await read(['reception:running','reception:config']);
        if(epoch!==qualificationEpoch)return;
        if(values['reception:running']===true&&values['reception:config']?.mode==='auto'&&dispatchNotBefore<=Date.now()){
          // Only retry a normal automatic execution that the existing reception
          // alarm already requested while this one profile owned the page.
          const response=await invoke('reception',{type:'execute'});if(response?.data?.empty||response?.data?.deferred)await deferDispatch(response.data.retryAt);await finishHandoff();continueImmediately=true;return;
        }
      }
      const run=agent.hooks.collect?.qualifyNext;
      if(typeof run!=='function')throw Error('主页核验模块尚未就绪');
      qualification={...qualification,status:'checking',reason:'正在核验本人主页；已排队首信优先',nextAt:''};await saveQualification();
      // Persist a recovery wake before awaiting a real page. Normal completion
      // continues immediately; this alarm is only for suspended MV3 workers.
      await chrome.alarms.create(QUALIFICATION_ALARM,{when:Date.now()+60000});
      if(epoch!==qualificationEpoch)return;
      const result=await run({account:context.account});
      if(epoch!==qualificationEpoch)return;
      const fresh=await qualificationContext();if(epoch!==qualificationEpoch)return;
      if(!fresh.active){qualification={...qualification,status:'paused',reason:fresh.reason,nextAt:''};await saveQualification();return}
      if(result.paused){await finishHandoff();qualification={...qualification,status:'paused',reason:result.reason||'自动任务已暂停',nextAt:''};await saveQualification();return}
      if(result.busy){await scheduleQualification(Date.now()+60000,result.reason||'等待页面操作权');return}
      if(result.processed===1){
        for(const field of ['processed','normal','peer','skipped'])qualification[field]+=result[field]===1?1:0;
        qualification.lastAt=new Date().toISOString();
        qualification.lastStatus=['normal','peer','needs_review','error'].includes(result.status)?result.status:result.normal===1?'normal':result.peer===1?'peer':'error';
        qualification.lastReason=typeof result.lastReason==='string'?result.lastReason.slice(0,200):'';
        if(Number.isSafeInteger(result.pending)&&result.pending>=0)qualification.pending=result.pending;
        qualification.status='pending';qualification.reason=result.queueWarning||'本次主页核验完成，继续处理下一位';await saveQualification();
        if(result.captcha||result.blocked){await finishHandoff();qualificationFault='主页出现验证码，请处理后重新启动自动队列';qualification.status='error';qualification.reason=qualificationFault;qualification.nextAt='';await chrome.alarms.clear(QUALIFICATION_ALARM);await saveQualification();return}
        if(await tryReadyDispatch(epoch,await qualificationContext())){continueImmediately=true;return}
        if(epoch!==qualificationEpoch)return;
        await finishHandoff();
        continueImmediately=true;return;
      }
      if(Number.isSafeInteger(result.pending)&&result.pending>=0)qualification.pending=result.pending;
      await finishHandoff();
      const retry=Date.parse(result.retryAt||'');
      if(qualification.pending>0&&Number.isFinite(retry)){await scheduleQualification(retry,result.reason==='leased'?'待核验主页已被领取，等待租约释放':'暂时没有可领取主页，等待失败重试冷却');return}
      qualification={...qualification,status:'complete',reason:'当前可领取的主页已核验完毕；新任务到来会继续',nextAt:''};await chrome.alarms.clear(QUALIFICATION_ALARM);await saveQualification();
    }catch(error){
      if(epoch===qualificationEpoch){await finishHandoff();qualificationNotBefore=Date.now()+30000;await scheduleQualification(qualificationNotBefore,'核验暂缓：'+String(error?.message||'未知错误').slice(0,200),'error').catch(()=>{});}
    }finally{
      qualificationRunning=false;
      if(continueImmediately||qualificationRequested||epoch!==qualificationEpoch)wakeQualification('continue');
    }
  }
  agent.registerHooks('scheduler',{wake:wakeQualification,queueUpdated:(queue,generation)=>{if(generation!==agent.stamp('reception')||queue?.dispatch?.ready!==true)return;clearDispatchDeadline();wakeQualification('queue-ready')},canExecute:generation=>!qualificationSuspended&&!pairing&&!qualificationFault&&dispatchNotBefore<=Date.now()&&generation===agent.stamp('reception'),deferReception:generation=>{if(qualificationSuspended||pairing||generation!==agent.stamp('reception'))return;qualificationReceptionDue=true;wakeQualification('reception-waiting');}});
  const trustedUI=sender=>typeof sender?.url==='string'&&sender.url.startsWith(chrome.runtime.getURL(''))&&(!sender.id||sender.id===chrome.runtime.id);
  function invoke(module,message,sender={}) {
    return new Promise((resolve,reject)=>{
      const fn=agent.handlers[module];if(!fn)return reject(Error('模块尚未就绪'));
      try{const result=fn(message,sender,resolve);if(result===false)reject(Error('不支持的模块操作'));}catch(e){reject(e)}
    });
  }
  async function pauseAll(reason='已人工暂停全部自动任务') {
    invalidateQualification(reason);
    agent.bumpGeneration();agent.hooks.reception?.pauseNow?.();agent.hooks.collect?.pauseNow?.();
    const values=await read(['collect:douyinJieliuTaskState','reception:job']);
    const state=values['collect:douyinJieliuTaskState'],job=values['reception:job'];
    const pending=[];
    if(state?.tabId!==undefined&&state?.runId)pending.push(chrome.tabs.sendMessage(state.tabId,agent.envelope('collect',{type:'STOP_DOUYIN_JIELIU',payload:{runId:state.runId}})).catch(()=>null));
    if(job?.tabId!==undefined&&job?.operationId)pending.push(chrome.tabs.sendMessage(job.tabId,agent.envelope('reception',{type:'RX_CANCEL_TASK',taskId:job.id,operationId:job.operationId})).catch(()=>null));
    await chrome.storage.local.set({'collect:agentManualPaused':true,'reception:running':false,'reception:status':reason,'reception:statusAt':new Date().toISOString()});
    agent.hooks.collect?.pauseCache?.();
    await chrome.alarms.clear('collect:douyinJieliuDailyResume');
    if(state)await chrome.storage.local.set({'collect:douyinJieliuTaskState':{...state,autoResumePending:false,message:reason}});
    await Promise.all(pending);
    // Invoke the original cancellation paths too. A sending receipt is still settled by the original worker.
    if(agent.handlers.reception)await invoke('reception',{type:'stop'}).catch(()=>{});
    if(agent.handlers.collect&&state?.runId)await invoke('collect',{type:'STOP_DOUYIN_JIELIU',payload:{runId:state.runId}}).catch(()=>{});
    return {paused:true,pendingReceipt:!!job};
  }
  async function initialize() {
    const session=await chrome.storage.session.get([SESSION,'rxAgent.coordinator','rxAgent.generation','rxAgent.moduleGenerations']);
    agent.generation=Math.max(agent.generation,Number(session['rxAgent.generation'])||0);
    for(const module of ['collect','reception'])agent.moduleGenerations[module]=Math.max(agent.moduleGenerations[module],Number(session['rxAgent.moduleGenerations']?.[module])||0);
    const values=await read(['collect:douyinJieliuTaskState','reception:job']);
    if(!session[SESSION]) {
      // A new browser session never inherits automatic sends or a stale collection loop.
      const state=values['collect:douyinJieliuTaskState'];
      await chrome.storage.local.set({'collect:agentManualPaused':true,'reception:running':false,'reception:status':'浏览器会话已暂停，请核对后手动启动',...(state?{'collect:douyinJieliuTaskState':{...state,phase:'stopped',autoResumePending:false,agentWaiting:false,message:'浏览器已重启，采集已暂停'}}:{})});
      await chrome.alarms.clear('collect:douyinJieliuDailyResume');
      await RXCoordinator.reset();
      await chrome.storage.session.set({[SESSION]:{startedAt:Date.now()}});
    } else {
      await RXCoordinator.restore(session['rxAgent.coordinator']);
      const state=values['collect:douyinJieliuTaskState'],job=values['reception:job'];
      const previous=RXCoordinator.snapshot().owner;
      // Reconcile a worker suspended between its final local write and lock release.
      if(previous?.module==='reception'&&!job)await RXCoordinator.release('reception');
      if(previous?.module==='collect'&&(previous.kind==='peer'||previous.kind==='collection'&&(!state||!['running','stopping'].includes(state.phase)||state.agentWaiting)))await RXCoordinator.release('collect');
      if(job && !RXCoordinator.snapshot().owner)await RXCoordinator.acquire('reception',{kind:'recovery'});
      else if(state&&['running','stopping'].includes(state.phase)&&!state.agentWaiting&&!RXCoordinator.snapshot().owner)await RXCoordinator.acquire('collect',{kind:'collection',runId:state.runId});
    }
  }
  globalThis.RXAgentReady=initialize();
  async function state() {
    const values=await read([BINDING,'collect:douyinJieliuTaskState','reception:running','reception:status','reception:queue','reception:queueSummary','reception:job']);
    const binding=values[BINDING],collect=values['collect:douyinJieliuTaskState']||{};
    return {paired:!!binding,account:binding?.account||'',base:binding?.base||'https://workbench.invalid',deviceId:binding?.deviceId||'',deviceMark:binding?.deviceMark||'',version:chrome.runtime.getManifest().version,engine:'FAQ规则Agent',modelConfigured:false,
      collect:{phase:collect.phase||'idle',message:collect.message||'未启动',waiting:!!collect.agentWaiting,comments:Number(collect.commentCount)||0},
      reception:{running:values['reception:running']===true,status:values['reception:status']||'未启动',queueCount:Number.isSafeInteger(values['reception:queueSummary']?.total)&&values['reception:queueSummary'].total>=0?values['reception:queueSummary'].total:(values['reception:queue']||[]).length,pendingReceipt:!!values['reception:job']},qualification:{...qualification},coordinator:RXCoordinator.snapshot()};
  }
  async function pair(message) {
    if(pairing)throw Error('设备配对中，请稍候');pairing=true;
    invalidateQualification('设备配对中');
    try{
      const base=agent.normalizeBase(message.base),code=String(message.code||'').trim(),deviceMark=String(message.deviceMark||'').trim().slice(0,80);
      if(!code||!deviceMark)throw Error('请填写配对码和设备名');
      const values=await read(['rxAgent.deviceId','reception:job','collect:douyinJieliuUiSettings']);
      if(values['reception:job']||!await RXCoordinator.reserve('设备配对中'))throw Error('请先停止任务并核对未结算回执，再重新配对');
      agent.bumpGeneration();
      const deviceId=values['rxAgent.deviceId']||crypto.randomUUID();
      await chrome.storage.local.set({'rxAgent.deviceId':deviceId});
      const response=await fetch(base+'/api/plugin/pairing/redeem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,deviceId,deviceMark}),signal:AbortSignal.timeout(20000)});
      const text=await response.text();let result;try{result=JSON.parse(text)}catch{throw Error('工作台未返回有效配对结果')}
      if(!response.ok||result?.code!==0)throw Error(result?.message||'配对失败，请检查配对码是否有效');
      const data=result.data;
      if(!data||typeof data.account!=='string'||!data.account.trim()||typeof data.collectorToken!=='string'||!data.collectorToken||typeof data.sixinToken!=='string'||!data.sixinToken||data.deviceId!==deviceId)throw Error('工作台配对结果不完整或设备不匹配，未保存');
      const binding={base,account:data.account,deviceId,deviceMark,pairedAt:new Date().toISOString(),expiresAt:data.expiresAt||null};
      await chrome.storage.local.set({[BINDING]:binding,
        'collect:douyinJieliuBackendUrl':base,'collect:douyinJieliuToken':data.collectorToken,'collect:douyinJieliuDeviceId':deviceId,'collect:douyinJieliuInstanceId':deviceId,'collect:douyinJieliuDeviceMark':deviceMark,
        'collect:douyinJieliuUiSettings':{...(values['collect:douyinJieliuUiSettings']||{}),backendBaseUrl:base,douyinJieliuToken:data.collectorToken,deviceMark,autoLoop:false},
        'collect:agentManualPaused':true,'collect:douyinJieliuTaskState':{phase:'idle',runId:'',autoResumePending:false,agentWaiting:false,message:'设备已配对，采集未启动'},
        'reception:config':{base,token:data.sixinToken,account:data.account,mode:'manual',monitor:true},'reception:workerId':deviceId,'reception:running':false,'reception:queue':[],'reception:policy':{},'reception:queueSummary':null,'reception:queueAt':'','reception:trackedTabs':[],'reception:status':'设备已配对，自动队列未启动','reception:syncStatus':'','reception:syncStatusAt':''
      });
      agent.hooks.collect?.resetCache?.();
      qualificationFault='';qualification=freshQualification();qualification.status='paused';qualification.reason='设备已配对，等待人工启动';await saveQualification();
      return {paired:true,account:data.account,deviceId};
    }finally{await RXCoordinator.unreserve('设备配对中');pairing=false}
  }
  async function coordinate(message,sender) {
    if(!Number.isInteger(sender.tab?.id)||sender.frameId!==undefined&&sender.frameId!==0||!/^https:\/\/(?:www\.)?douyin\.com\//.test(sender.url||''))throw Error('仅允许已绑定的抖音采集主页面申请执行权');
    const values=await read(['collect:douyinJieliuTaskState']),task=values['collect:douyinJieliuTaskState'];
    if(!task||task.runId!==message.runId||task.tabId!==sender.tab.id||!['running','stopping'].includes(task.phase))throw Error('采集任务已失效，请手动重新启动');
    agent.assertGeneration(task.agentGeneration,'collect');
    if(message.type==='__yield') {
      const binding=(await read(BINDING))[BINDING];
      const automatic=(await qualificationContext()).automatic===true;
      agent.assertGeneration(task.agentGeneration,'collect');
      if(!handoff&&(automatic||message.realtime&&realtimePending?.runId===task.runId&&realtimePending.account===binding?.account&&realtimePending.generation===agent.stamp('collect'))){
        handoff={runId:task.runId,tabId:task.tabId,generation:agent.stamp('collect'),until:Date.now()+90000};realtimePending=null;await saveDispatch();
      }
      agent.hooks.collect?.setWaiting?.(true);
      await chrome.storage.local.set({'collect:douyinJieliuTaskState':{...task,agentWaiting:true}});agent.assertGeneration(task.agentGeneration,'collect');await RXCoordinator.release('collect',{kind:'collection',runId:task.runId});wakeQualification('collection-checkpoint');return {yielded:true};
    }
    agent.assertGeneration(task.agentGeneration,'collect');
    if(task.phase!=='running')return {acquired:false,stopped:true};
    if(handoff?.runId===task.runId&&handoff.generation===agent.stamp('collect')&&handoff.until>Date.now())return {acquired:false,realtime:true};
    const current=RXCoordinator.snapshot().owner;
    const acquired=current?.module==='collect'&&current.kind==='collection'&&current.runId===task.runId||await RXCoordinator.acquire('collect',{kind:'collection',runId:task.runId});
    if(acquired){RXCoordinator.assert('collect');agent.hooks.collect?.setWaiting?.(false);await chrome.storage.local.set({'collect:douyinJieliuTaskState':{...task,agentWaiting:false}});RXCoordinator.assert('collect');await chrome.tabs.update(task.tabId,{active:true});}
    return {acquired:!!acquired};
  }
  async function openProfile(module,message) {
    const binding=(await read([BINDING]))[BINDING];if(!binding)throw Error('请先配对设备');
    const url=new URL(message.url);if(url.origin!=='https://www.douyin.com'||!/^\/user\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)||url.search||url.hash)throw Error('客户主页地址不可信');
    if(!await RXCoordinator.acquire(module,{kind:'manual-open'}))throw Error('另一项页面任务正在执行，请暂停或等待空闲再打开客户主页');
    try{return {tab:await chrome.tabs.create({url:url.origin+url.pathname,active:true})}}finally{await RXCoordinator.release(module)}
  }
  chrome.runtime.onMessage.addListener((request,sender,reply)=>{
    if(!agent.valid(request))return false;
    const {module,message}=request,generation=agent.stamp(module);
    if(module==='control') {
      if(!trustedUI(sender)||!['state','pair','pause-all'].includes(message.type))return false;
      if(message.type==='pause-all'){invalidateQualification('已人工暂停全部自动任务');agent.bumpGeneration();agent.hooks.reception?.pauseNow?.();agent.hooks.collect?.pauseNow?.();}
      RXAgentReady.then(()=>agent.boot).then(()=>qualificationReady).then(()=>message.type==='state'?state():message.type==='pair'?pair(message):pauseAll()).then(data=>reply({data})).catch(e=>reply({error:e.message}));return true;
    }
    if(module==='collect'&&['__yield','__resume'].includes(message.type)) {
      RXAgentReady.then(()=>agent.boot).then(()=>qualificationReady).then(()=>coordinate(message,sender)).then(reply).catch(e=>reply({error:e.message}));return true;
    }
    if(message.type==='__openProfile'){
      if(!trustedUI(sender))return false;
      RXAgentReady.then(()=>agent.boot).then(()=>openProfile(module,message)).then(reply).catch(e=>reply({error:e.message}));return true;
    }
    if(!agent.workerTypes[module].has(message.type))return false;
    if(pairing&&!['stop','STOP_DOUYIN_JIELIU','GET_DOUYIN_JIELIU_STATUS'].includes(message.type)){reply({error:'设备配对中，请稍后操作'});return false;}
    let qualificationStopEpoch;
    if(message.type==='stop'||message.type==='STOP_DOUYIN_JIELIU'){invalidateQualification('任务停止，正在释放主页核验操作权');qualificationStopEpoch=qualificationEpoch;agent.bumpGeneration(module);agent.hooks[module]?.pauseNow?.();}
    RXAgentReady.then(()=>agent.boot).then(()=>qualificationReady).then(async()=>{
      if(['START_DOUYIN_JIELIU','execute','start','save','open','sync'].includes(message.type))agent.assertGeneration(generation,module);
      if(module==='collect'&&message.type==='STOP_DOUYIN_JIELIU'){
        await chrome.storage.local.set({'collect:agentManualPaused':true});agent.hooks.collect?.pauseCache?.();
      }
      if(module==='collect'&&message.type==='DOUYIN_JIELIU_RECORD'){
        const task=(await read('collect:douyinJieliuTaskState'))['collect:douyinJieliuTaskState'];
        if(!task||task.phase!=='running'||task.runId!==message.payload?.runId||task.tabId!==sender.tab?.id||sender.frameId!==undefined&&sender.frameId!==0||!/^https:\/\/(?:www\.)?douyin\.com\//.test(sender.url||''))throw Error('评论回执不属于当前已绑定采集任务');
        agent.assertGeneration(task.agentGeneration,'collect');
      }
      const result=await invoke(module,message,sender);
      if(module==='collect'&&message.type==='DOUYIN_JIELIU_RECORD'&&!result?.error){
        agent.assertGeneration(generation,'collect');
        const realtime=result?.realtime||result?.data?.realtime;
        if(realtime?.enabled===true&&(realtime.created>0||realtime.queued>0||realtime.qualificationPending>0)){
          const binding=(await read(BINDING))[BINDING];
          agent.assertGeneration(generation,'collect');
          realtimePending={runId:message.payload.runId,tabId:sender.tab.id,account:binding?.account,generation};await saveDispatch();wakeQualification('new-comment');
        }
      }
      if(!result?.error&&['START_DOUYIN_JIELIU','start'].includes(message.type))restartQualification();
      else if(!result?.error&&qualificationStopEpoch===qualificationEpoch){qualificationSuspended=false;wakeQualification('module-stopped');}
      else if(!result?.error&&['DOUYIN_JIELIU_FLUSH','DOUYIN_JIELIU_DONE','DOUYIN_JIELIU_STOPPED','queue','followups'].includes(message.type))wakeQualification('module-'+message.type);
      return result;
    }).then(reply).catch(e=>reply({error:e.message}));return true;
  });
  chrome.runtime.onStartup.addListener(()=>{restartSerial=restartSerial.then(()=>RXAgentReady).then(()=>agent.boot).then(()=>pauseAll('浏览器已启动，自动任务已暂停，请手动恢复')).catch(()=>{});});
  chrome.runtime.onInstalled.addListener(()=>{restartSerial=restartSerial.then(()=>RXAgentReady).then(()=>agent.boot).then(()=>pauseAll('插件安装或更新完成，自动任务已暂停')).catch(()=>{});});
  importScripts('modules/collect/worker.js','modules/reception/worker.js');
  agent.boot=RXAgentReady.then(async()=>{
    const values=await read(['reception:job']);
    if(values['reception:job']){
      const job=values['reception:job'];
      if(job.tabId!==undefined&&job.operationId)try{await chrome.tabs.sendMessage(job.tabId,agent.envelope('reception',{type:'RX_CANCEL_TASK',taskId:job.id,operationId:job.operationId}))}catch{}
      try{await agent.hooks.reception.recover();if(!(await read(['reception:job']))['reception:job'])await RXCoordinator.release('reception');}
      catch(e){await chrome.storage.local.set({'reception:running':false,'reception:status':'未结算任务待核对：'+e.message});await RXCoordinator.block('未结算私信任务需先刷新核对，不能恢复页面操作');}
    }
  });
  qualificationReady=agent.boot.then(async()=>{
    const dispatch=(await chrome.storage.session.get(DISPATCH_KEY))[DISPATCH_KEY];
    if(dispatch){dispatchNotBefore=Number(dispatch.notBefore)||0;realtimePending=dispatch.pending||null;handoff=dispatch.handoff&&dispatch.handoff.until>Date.now()?dispatch.handoff:null}
    const saved=(await chrome.storage.session.get(QUALIFICATION_KEY))[QUALIFICATION_KEY];
    if(saved&&['processed','normal','peer','skipped'].every(field=>Number.isSafeInteger(saved[field])&&saved[field]>=0)){
      qualification={...freshQualification(),...saved};qualificationFault=typeof saved.fault==='string'?saved.fault:'';qualificationNotBefore=Number(saved.notBefore)||0;
      if(qualification.status==='checking'){qualification.status='pending';qualification.reason='浏览器工作进程已唤醒，继续核验待办'}
    }
  });
  chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===QUALIFICATION_ALARM||alarm.name===DISPATCH_ALARM||alarm.name==='reception:rx-followup-loop')wakeQualification('alarm');});
  qualificationReady.then(()=>wakeQualification('worker-ready')).catch(()=>{});
  agent.control={state,pair,pauseAll,invoke};
})();
