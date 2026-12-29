'use strict';
/* Reproducible adapter build. Requiring this file does not build or zip anything. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const ROOT=__dirname,SOURCE=path.join(ROOT,'plugins','canopy-agent'),VERSION='5.1.0';
function read(file){return fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')}
function exact(source,anchor,replacement){const count=source.split(anchor).length-1;if(count!==1)throw Error('上游源码适配锚点已改变：'+anchor.slice(0,95)+' ('+count+')');return source.replace(anchor,replacement)}
function rename(source,name){return exact(source,'async function '+name+'(','async function legacy_'+name+'(')}
function wrap(module,context,source){
  source=source.replaceAll('私信令牌无效或没有权限，请重新保存私信插件令牌','设备权限无效或已吊销，请在设备设置重新配对').replaceAll('请填写私信插件令牌','请先在设备设置配对').replaceAll('请填写当前登录抖音账号的标记','请先配对绑定运营账号').replaceAll('正在验证私信令牌…','正在验证设备权限与执行设置…');
  return `/* Generated module adapter; see build-agent-plugin.cjs and build-info.json. */\n(()=>{\n'use strict';\nconst chrome=RXAgent.moduleChrome('${module}','${context}');\n${context==='content'?'':`const fetch=RXAgent.moduleFetch('${module}');\n`}${source}\n})();\n`;
}
function collectorWorker(source){
  for(const name of ['startTask','resumeDailyTask','runPeerCheckTask'])source=rename(source,name);
  source=exact(source,'if (attachedDebuggerTabs.has(tabId)) return true;',"if (attachedDebuggerTabs.has(tabId) && RXAgent.debuggerOwned('collect', tabId)) return true; attachedDebuggerTabs.delete(tabId);");
  source=exact(source,"if (/already attached/i.test(error.message || '')) { attachedDebuggerTabs.add(tabId); return true }; return false","return false");
  source=exact(source,'const adTabs = tabs.filter((tab) => {',`const adTabs = tabs.filter((tab) => {
    if (tab.openerTabId !== taskState?.tabId && tab.openerTabId !== peerCheckTabId) return false`);
  source=exact(source,'runId, tabId, backendBaseUrl, deviceId:',"agentGeneration: RXAgent.stamp('collect'), runId, tabId, backendBaseUrl, deviceId:");
  source=exact(source,"state.runId = runId; state.roundNo = 1;","state.agentGeneration = RXAgent.stamp('collect'); state.runId = runId; state.roundNo = 1;");
  source=exact(source,'async function loadTaskState() {',"async function loadTaskState() {\n  await globalThis.RXAgentReady; await RXAgent.boot;");
  // A stopped run cannot leave a next-day alarm armed by a late backend acknowledgement.
  source+=`\nlet agentCollectionPaused=false;
  async function startTask(payload){
    const generation=RXAgent.stamp('collect');
    if(!await RXCoordinator.acquire('collect',{kind:'collection',runId:payload.runId}))throw Error('智能接待正在操作页面，采集尚未启动，请等待空闲');
    try{RXAgent.assertGeneration(generation,'collect');await chrome.storage.local.set({agentManualPaused:false});RXAgent.assertGeneration(generation,'collect');agentCollectionPaused=false;return await legacy_startTask(payload)}catch(e){
      if(generation!==RXAgent.stamp('collect'))await chrome.storage.local.set({agentManualPaused:true});
      const state=await getTaskState();if(state.runId===payload.runId&&['running','stopping'].includes(state.phase))await stopTask({runId:state.runId}).catch(()=>{});else await RXCoordinator.release('collect');throw e;
    }
  }
  async function resumeDailyTask(){
    const generation=RXAgent.stamp('collect');
    const paused=(await chrome.storage.local.get('agentManualPaused')).agentManualPaused;
    if(paused||agentCollectionPaused){const state=await getTaskState();state.autoResumePending=false;await persistTaskState();return state}
    if(!await RXCoordinator.acquire('collect',{kind:'collection'})){await scheduleDailyResume();return {waiting:true}}
    try{RXAgent.assertGeneration(generation,'collect');const state=await legacy_resumeDailyTask();if(state?.phase==='running')await RXCoordinator.update('collect',{runId:state.runId});else await RXCoordinator.release('collect');return state}catch(e){await RXCoordinator.release('collect');throw e}
  }
  async function runPeerCheckTask(){
    await globalThis.RXAgentReady;await RXAgent.boot;
    return RXAgent.hooks.scheduler?.wake?.('peer-fallback');
  }
  async function qualifyNext({account}={}){
    await globalThis.RXAgentReady;await RXAgent.boot;
    const empty={processed:0,normal:0,peer:0,skipped:0,pending:0,reason:''},generation=RXAgent.stamp('collect'),receptionGeneration=RXAgent.stamp('reception');
    const guard=()=>{RXAgent.assertGeneration(generation,'collect');RXAgent.assertGeneration(receptionGeneration,'reception');RXCoordinator.assert('collect')};
    const allowed=async()=>{
      const values=await RXAgent.native.storage.local.get(['rxAgent.binding','collect:agentManualPaused','reception:running']);
      RXAgent.assertGeneration(generation,'collect');RXAgent.assertGeneration(receptionGeneration,'reception');
      const binding=values['rxAgent.binding'];
      if(!binding)return {...empty,paused:true,reason:'请先配对设备'};
      if(account&&account!==binding.account)return {...empty,paused:true,reason:'核验账号与当前配对账号不一致'};
      if((agentCollectionPaused||values['collect:agentManualPaused'])&&!values['reception:running']||(await getTaskState()).phase==='stopping')return {...empty,paused:true,reason:'自动任务已暂停'};
      return binding;
    };
    const binding=await allowed();if(binding.paused)return binding;
    const peerOperationId='peer-'+crypto.randomUUID();
    if(!await RXCoordinator.acquire('collect',{kind:'peer',runId:peerOperationId}))return {...empty,busy:true,reason:'其他页面任务正在执行'};
    let result;
    try{guard();const fresh=await allowed();guard();if(fresh.paused)return fresh;result=await runPeerCheckOne({account:binding.account},guard)}
    finally{const owner=RXCoordinator.snapshot().owner;if(owner?.module==='collect'&&owner.kind==='peer'&&owner.runId===peerOperationId)await RXCoordinator.release('collect')}
    RXAgent.assertGeneration(generation,'collect');RXAgent.assertGeneration(receptionGeneration,'reception');
    if(result.processed===1){try{await RXAgent.hooks.reception?.refreshQueue?.()}catch(error){RXAgent.assertGeneration(generation,'collect');RXAgent.assertGeneration(receptionGeneration,'reception');result.queueWarning='主页核验已保存，任务列表刷新暂缓'}}
    return result;
  }
  RXAgent.registerHooks('collect',{qualifyNext,resetCache:()=>{taskState=null},pauseCache:()=>{if(taskState)taskState.autoResumePending=false},pauseNow:()=>{agentCollectionPaused=true;if(taskState){taskState.autoResumePending=false;if(taskState.tabId!==undefined&&taskState.runId)chrome.tabs.sendMessage(taskState.tabId,{type:'STOP_DOUYIN_JIELIU',payload:{runId:taskState.runId}}).catch(()=>{})}},setWaiting:value=>{if(taskState)taskState.agentWaiting=value},getState:()=>getTaskState()});\n`;
  return wrap('collect','worker',source);
}
function collectorContent(source){
  source=exact(source,"const DOUYIN_JIELIU_CONTENT_VERSION = '4.0.0'",`const DOUYIN_JIELIU_CONTENT_VERSION = '${VERSION}-agent'`);
  source=exact(source,'while (!task.stopped && isAllowedCollectionTime()) {',`while (!task.stopped && isAllowedCollectionTime()) {
    if (!await RXAgent.collectResume(task)) break;`);
  source=exact(source,"await sendRuntimeMessage('DOUYIN_JIELIU_FLUSH', { runId: task.runId })\n    await waitForTask(task, task.loopIntervalSeconds * 1000)","await sendRuntimeMessage('DOUYIN_JIELIU_FLUSH', { runId: task.runId })\n    await RXAgent.collectYield(task)\n    await waitForTask(task, task.loopIntervalSeconds * 1000)");
  source=exact(source,"await sendRuntimeMessage('DOUYIN_JIELIU_CAPTCHA', { runId: task.runId, url: location.href }).catch(() => {})","await sendRuntimeMessage('DOUYIN_JIELIU_CAPTCHA', { runId: task.runId, url: location.href }).catch(() => {})\n      await RXAgent.collectYield(task)");
  source=exact(source,'if (task.stopped || !isAllowedCollectionTime()) break\n    cycleNumber += 1','if (task.stopped || !isAllowedCollectionTime()) break\n    if (!await RXAgent.collectResume(task)) break\n    cycleNumber += 1');
  source=exact(source,"if (result?.recordAccepted === false) continue",`if (result?.realtime?.enabled && (result.realtime.created > 0 || result.realtime.queued > 0 || result.realtime.qualificationPending > 0)) {
      await RXAgent.collectYield(task,{realtime:true});
      if (!await RXAgent.collectResume(task)) break;
    }
    if (result?.recordAccepted === false) continue`);
  // A stopped/waiting collector must not navigate a tab being used by reception.
  source=exact(source,'await restoreSearchPage(task.sourceUrl).catch(() => {})','// Unified package: stopping never restores/navigates the page after releasing its lease.');
  return wrap('collect','content',source);
}
function receptionWorker(source){
  source=exact(source,'async function refreshQueue(){',"async function refreshQueue(){const agentQueueGeneration=RXAgent.stamp('reception');");
  source=exact(source,"const data=await api('/api/outreach/queue',{account:c.account},c);","const data=await api('/api/outreach/queue',{account:c.account},c);RXAgent.assertGeneration(agentQueueGeneration,'reception');RXAgent.hooks.scheduler?.queueUpdated?.(data,agentQueueGeneration);");
  for(const name of ['execute','syncCurrent','syncTracked','openTarget','recover'])source=rename(source,name);
  source=exact(source,'async function legacy_execute(taskId){','async function legacy_execute(taskId,agentGeneration){');
  source=exact(source,'const claim=await api(',"RXAgent.assertGeneration(agentGeneration,'reception');if(cancelRequested)throw Error('队列已暂停，未领取任务');\n    const claim=await api(");
  source=exact(source,"stage='加载客户主页';","stage='加载客户主页';if(cancelRequested)throw Error('队列已停止，未打开客户主页');");
  source=exact(source,"stage='加载客户主页';if(cancelRequested)","RXAgent.assertGeneration(agentGeneration,'reception');stage='加载客户主页';if(cancelRequested)");
  source=exact(source,"stage='打开私信会话';await status(","RXAgent.assertGeneration(agentGeneration,'reception');stage='打开私信会话';await status(");
  source=exact(source,"stage='发送前后台复核';","RXAgent.assertGeneration(agentGeneration,'reception');stage='发送前后台复核';");
  source=exact(source,"stage='发送并核对回执';","RXAgent.assertGeneration(agentGeneration,'reception');stage='发送并核对回执';");
  source=source.replaceAll('await chrome.storage.local.set({job});','agentLiveJob=job;await chrome.storage.local.set({job});');
  source=exact(source,'}finally{const grant=typingGrant;typingGrant=null;','}finally{agentLiveJob=null;const grant=typingGrant;typingGrant=null;');
  source=exact(source,"if(m.type==='start'){","if(m.type==='start'){\n      const agentStartGeneration=RXAgent.stamp('reception');");
  source=exact(source,"await chrome.storage.local.set({running:true});","RXAgent.assertGeneration(agentStartGeneration,'reception');await chrome.storage.local.set({running:true});if(agentStartGeneration!==RXAgent.stamp('reception')){await chrome.storage.local.set({running:false});RXAgent.assertGeneration(agentStartGeneration,'reception')}agentAutoPaused=false;");
  const saveStart="    if(m.type==='save'){\n",saveNext="    if(m.type==='sync')",saveIndex=source.indexOf(saveStart),saveEnd=source.indexOf(saveNext,saveIndex);
  if(saveIndex<0||saveEnd<0)throw Error('reception save adapter anchor missing');
  const saveClause=source.slice(saveIndex,saveEnd);if(!saveClause.endsWith('    }\n'))throw Error('reception save adapter shape changed');
  let saveBody=saveClause.slice(saveStart.length,-6);
  saveBody=exact(saveBody,'await chrome.storage.local.set({config:c,',"RXAgent.assertGeneration(generation,'reception');await chrome.storage.local.set({config:c,");
  source=exact(source,saveClause,"    if(m.type==='save')return agentSave(m);\n");
  source+=`\nasync function moduleOperation(kind,fn,manual=false){
    const generation=RXAgent.stamp('reception');
    if(!await RXCoordinator.acquire('reception',{kind,manual,generation})){
      const message='采集模块正在操作页面，智能接待等待空闲；尚未领取或发送任务';await status(message);
      if(manual)throw Error(message);return {waiting:true};
    }
    try{RXAgent.assertGeneration(generation,'reception');return await fn(generation)}finally{
      const {job}=await chrome.storage.local.get('job');
      if(kind==='execute'&&job){
        if(job.tabId!==undefined&&job.operationId)try{await chrome.tabs.sendMessage(job.tabId,{type:'RX_CANCEL_TASK',taskId:job.id,operationId:job.operationId})}catch{}
        await RXCoordinator.update('reception',{kind:'recovery'});await RXCoordinator.block('未结算私信任务需先刷新核对，不能恢复页面操作');
      }else await RXCoordinator.release('reception');
    }
  }
  let agentLiveJob=null,agentAutoPaused=false;
  async function agentSave(m){return moduleOperation('settings',async generation=>{
    const requestedConfig=normalizeConfig(m.config),pairedConfig=await config();
    if(['base','account','token'].some(key=>requestedConfig[key]!==pairedConfig[key]))throw Error('账号与令牌由设备配对管理；绑定已变更，请刷新插件页面后再保存模式');
    ${saveBody}
  },true)}
  async function execute(taskId){return moduleOperation('execute',async generation=>{if(!taskId){const {running,config}=await chrome.storage.local.get(['running','config']);RXAgent.assertGeneration(generation,'reception');if(!running||config?.mode!=='auto'||agentAutoPaused||RXAgent.hooks.scheduler?.canExecute?.(generation)===false)return {paused:true}}return legacy_execute(taskId,generation)},!!taskId)}
  async function syncCurrent(){return moduleOperation('sync',()=>legacy_syncCurrent(),true)}
  async function syncTracked(){return moduleOperation('sync',()=>legacy_syncTracked())}
  async function openTarget(taskId){return moduleOperation('open',()=>legacy_openTarget(taskId),true)}
  async function recover(beforeClaim=false){
    const result=await legacy_recover(beforeClaim);
    const {job}=await chrome.storage.local.get('job');
    if(!job&&!busy){await RXCoordinator.resolvedRecovery();const owner=RXCoordinator.snapshot().owner;if(owner?.module==='reception'&&owner.kind==='recovery')await RXCoordinator.release('reception')}
    return result;
  }
  RXAgent.registerHooks('reception',{recover,refreshQueue:async()=>{await globalThis.RXAgentReady;await RXAgent.boot;return refreshQueue()},pauseNow:()=>{agentAutoPaused=true;cancelRequested=true;const task=agentLiveJob||typingGrant;if(task?.tabId!==undefined&&task?.operationId)chrome.tabs.sendMessage(task.tabId,{type:'RX_CANCEL_TASK',taskId:task.id,operationId:task.operationId}).catch(()=>{})}});\n`;
  return wrap('reception','worker',source);
}
function receptionContent(source){
  source=exact(source,"const expected=String(task.expectedIncomingId||'');","const expected=String(task.expectedIncomingId||'');\n    if(task.kind==='reminder'&&!expected)throw Error('补跟进任务缺少客户消息锚点');");
  const anchor="const latest=read.messages.at(-1);\n    if(!latest||latest.role!=='客户'||latest.id!==expected)throw Error('客户已产生新消息或客服已回复，旧任务已暂停');";
  source=exact(source,anchor,`const latest=read.messages.at(-1);
    if(task.kind==='reminder'){
      const normalize=text=>String(text||'').trim().replace(/\\s+/g,' ');
      const incoming=read.messages.filter(message=>message.role==='客户').at(-1);
      if(!incoming||incoming.id!==expected||latest?.role!=='客服')throw Error('补跟进锚点已变化，等待重新核对');
      const anchorId=String(task.anchorReplyMessageId||''),anchorText=normalize(task.anchorReplyText);
      if(!task.anchorReplyTaskId||!anchorText||normalize(latest.text)!==anchorText)throw Error('最后客服回复与补跟进锚点不符，暂停发送');
      if(anchorId&&!/^(observed:|dom:)/.test(anchorId)){
        if(latest.id!==anchorId)throw Error('正常客服回复的平台回执不匹配，暂停补跟进');
      }else{
        const after=read.messages.slice(read.messages.lastIndexOf(incoming)+1);
        if(after.length!==1||after[0]!==latest||read.messages.filter(message=>message.role==='客服'&&normalize(message.text)===anchorText).length!==1)throw Error('补跟进回复存在歧义或已有人继续答复，暂停发送');
      }
      return;
    }
    if(!latest||latest.role!=='客户'||latest.id!==expected)throw Error('客户已产生新消息或客服已回复，旧任务已暂停');`);
  return wrap('reception','content',source);
}
// A network build trusts exactly one origin in addition to loopback.
function configuredHost(value) {
  const host=String(value || '').trim().toLowerCase();
  if (!host) return '';
  const valid=host.length<=253 && host.includes('.') && host.split('.').every(part =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
  if (!valid || !/^[a-z]{2,63}$/.test(host.split('.').at(-1)) || host.endsWith('.invalid'))
    throw Error('RX_PUBLIC_HOST 请只填独立域名，不带协议、端口或路径');
  return host;
}
function prepare({outDir, publicHost=process.env.RX_PUBLIC_HOST}={}){
  const domain=configuredHost(publicHost);
  const origin=domain ? 'https://'+domain : 'http://127.0.0.1:4318';
  const render=value=>value.replaceAll('https://workbench.invalid',origin)
    .replaceAll('workbench.invalid',domain || 'no-remote.invalid');
  if(!outDir)throw Error('prepare需要显式指定隔离输出目录');
  const target=path.resolve(outDir),relative=path.relative(ROOT,target);
  if(!relative||target===SOURCE||relative.startsWith('plugins'+path.sep)||target===path.parse(target).root)throw Error('输出目录不能覆盖项目或插件源码');
  fs.mkdirSync(target,{recursive:true});
  const write=(file,value)=>{const destination=path.join(target,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,render(value));};
  for(const file of ['runtime.js','coordinator.js','worker.js','panel.html','panel.js','panel.css','README.md'])write(file,read(path.join(SOURCE,file)));
  const collector=path.join(ROOT,'plugins','canopy-jieliu','src'),reception=path.join(ROOT,'plugins','canopy-sixin');
  const inputs={'collect/worker.js':path.join(collector,'background.js'),'collect/content.js':path.join(collector,'content.js'),'collect/popup.js':path.join(collector,'popup.js'),'reception/worker.js':path.join(reception,'background.js'),'reception/content.js':path.join(reception,'content.js'),'reception/popup.js':path.join(reception,'popup.js')};
  write('modules/collect/worker.js',collectorWorker(read(inputs['collect/worker.js'])));
  write('modules/collect/content.js',collectorContent(read(inputs['collect/content.js'])));
  write('modules/reception/worker.js',receptionWorker(read(inputs['reception/worker.js'])));
  write('modules/reception/content.js',receptionContent(read(inputs['reception/content.js'])));
  for(const module of ['collect','reception']){
    const directory=module==='collect'?collector:reception;
    write('modules/'+module+'/popup.js',wrap(module,'popup',read(inputs[module+'/popup.js'])));
    let html=read(path.join(directory,'popup.html')).replaceAll('4.0.0',VERSION);
    html=html.replace('<script src="popup.js"></script>','<script src="../../runtime.js"></script><script src="popup.js"></script>');
    html=html.replace('</head>',`<link rel="stylesheet" href="../../module.css"></head>`);
    if(module==='reception')for(const id of ['base','token','account'])html=html.replace(new RegExp('<label>([^<]+)<input id="'+id+'"[^>]*></label>'),match=>match.replace('<label>','<label hidden>'));
    write('modules/'+module+'/popup.html',html);
    write('modules/'+module+'/style.css',read(path.join(directory,module==='collect'?'style.css':'style.css')));
  }
  write('module.css',`html,body{min-width:0!important;width:auto!important;max-width:none!important;margin:0}body{box-sizing:border-box;padding:12px}label[for="deviceMark"],#deviceMark,label[for="backendBaseUrl"],#backendBaseUrl,label[for="douyinJieliuToken"],#douyinJieliuToken{display:none!important}[hidden]{display:none!important}main{max-width:none!important}.app{width:auto!important}`);
  const manifest={manifest_version:3,name:'雨棚运营助手',version:VERSION,description:'统一采集、FAQ规则接待与云端任务执行；设备配对、页面互斥和发送回执保护。',permissions:['storage','tabs','activeTab','scripting','sidePanel','debugger','alarms'],host_permissions:['https://*.douyin.com/*',...(domain ? ['https://'+domain+'/*'] : []),'http://localhost/*','https://localhost/*','http://127.0.0.1/*','https://127.0.0.1/*'],background:{service_worker:'worker.js'},action:{default_title:'打开雨棚运营助手'},side_panel:{default_path:'panel.html'},content_scripts:[{matches:['https://*.douyin.com/*'],js:['runtime.js','modules/collect/content.js','modules/reception/content.js'],run_at:'document_idle'}],content_security_policy:{extension_pages:"script-src 'self'; object-src 'self'; frame-src 'self'"}};
  write('manifest.json',JSON.stringify(manifest,null,2)+'\n');
  write('build-info.json',JSON.stringify({version:VERSION,modules:Object.fromEntries(Object.entries(inputs).map(([key,file])=>[key,{source:path.relative(ROOT,file).replaceAll('\\','/'),sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}]))},null,2)+'\n');
  return {outDir:target,manifest,version:VERSION};
}
function build(){
  const outDir=path.join(ROOT,'dist','canopy-agent'),zip=path.join(ROOT,'dist','canopy-agent.zip');
  // Only archive files generated in this invocation.
  const staging=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'canopy-zip-'));
  const cleanDir=path.join(staging,'canopy-agent');
  try {
  const result=prepare({outDir:cleanDir});
  fs.cpSync(cleanDir,outDir,{recursive:true});
  const quote=value=>"'"+value.replaceAll("'","''")+"'";
  if(fs.existsSync(zip))fs.unlinkSync(zip);
  const command=`Add-Type -AssemblyName System.IO.Compression.FileSystem;[System.IO.Compression.ZipFile]::CreateFromDirectory(${quote(cleanDir)},${quote(zip)},[System.IO.Compression.CompressionLevel]::Optimal,$true)`;
  const done=process.platform!=='win32'
    ? cp.spawnSync('python3',['-m','zipfile','-c',zip,cleanDir],{encoding:'utf8'})
    : cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true});
  if(done.status!==0)throw Error(done.stderr||done.stdout||'ZIP构建失败');
  console.log('插件目录与 ZIP 已生成，版本 '+VERSION);return {...result,outDir};
  } finally {
    if(path.dirname(staging)===path.resolve(require('node:os').tmpdir()) && path.basename(staging).startsWith('canopy-zip-'))
      fs.rmSync(staging,{recursive:true,force:true});
  }
}
module.exports={prepare,build,VERSION};
if(require.main===module){
  if(process.argv.includes('--dir')) {
    prepare({outDir:path.join(ROOT,'dist','canopy-agent')});
    console.log('已生成 dist/canopy-agent/，可在扩展管理页加载。');
  } else build();
}
