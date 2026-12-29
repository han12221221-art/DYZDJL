'use strict';
importScripts('keywords.js');
const BASE='http://127.0.0.1:4319';
let running=false;
let scanning=false;
let activeTaskKind='';
let restoringChat=false;
const stopState=async()=>{const x=await chrome.storage.local.get(['stopped','stopEpoch']);return {stopped:x.stopped===true,epoch:Number(x.stopEpoch)||0};};
async function ensureActive(epoch){const state=await stopState();if(state.stopped||state.epoch!==epoch){const error=Error('插件已手动停止');error.stopped=true;throw error;}}
async function api(path,method='GET',data){const {token}=await chrome.storage.local.get('token');if(!token)throw Error('请先填写扩展令牌');const res=await fetch(BASE+path,{method,signal:AbortSignal.timeout(30000),headers:{Authorization:`Bearer ${token}`,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});const out=await res.json();if(!res.ok)throw Error(out.error||`HTTP ${res.status}`);return out;}
const currentVersion=()=>chrome.runtime.getManifest?.().version||'0.2.41';
const watched=new Map();
const chatKey=url=>String(url||'').split(/[?#]/)[0].replace(/\/$/,'');
async function watchCounts(){
  const values=await chrome.storage.local.get(null);
  const sessions=Object.keys(values).filter(k=>k.startsWith('chat:')&&values[k]?.leadId);
  const live=new Set();
  for(const [tab,x] of watched){
    if(Date.now()-x.time>90000)watched.delete(tab);
    else live.add(x.url);
  }
  return {watches:live.size,unwatched:sessions.filter(k=>!live.has(k.slice(5))).length};
}
async function heartbeat(){
  const x=await chrome.storage.local.get(['token','scanStatus','pollError','stopped','lastScanAt']);
  if(!x.token)return;
  const interrupted=!scanning&&/^(扫描停止|正在)/.test(x.scanStatus||'');
  return api('/api/extension/heartbeat','POST',{version:currentVersion(),stopped:x.stopped===true,
    scanning,busy:running||restoringChat,lastStart:x.lastScanAt||0,detail:x.scanStatus||'',
    error:x.pollError||(interrupted?'上次采集中断，请核对插件提示':''),...await watchCounts()});
}
const ping=()=>heartbeat().catch(()=>{});
function setupPoll(){chrome.alarms.create('poll',{periodInMinutes:0.5});void ping();}
chrome.runtime.onInstalled.addListener(setupPoll);
chrome.runtime.onStartup.addListener(setupPoll);
if(chrome.alarms.get)chrome.alarms.get('poll').then(a=>{if(!a)setupPoll();}).catch(()=>{});
chrome.alarms.onAlarm.addListener(async alarm=>{
  if(alarm.name!=='poll')return;
  await ping();
  if(scanning||running||restoringChat)return;
  const {pendingVideo}=await chrome.storage.local.get('pendingVideo');
  const result=await poll(undefined,!!pendingVideo);
  if(result.error){await chrome.storage.local.set({pollError:result.error});await ping();return;}
  if(result.paused){await chrome.storage.local.set({scanStatus:result.reason||'平台限制，发送已暂停'});return;}
  if(result.busy||result.stopped)return;
  await chrome.storage.local.remove('pollError');
  if(result.idle)await autoScan().catch(async error=>{await chrome.storage.local.set({pollError:error.message});await ping();});
});

function idleStatus(settings,stored,now=Date.now()){
  const next=(stored.lastScanAt||0)+(settings.scanHours||24)*3600000;
  const schedule=!settings.autoScan?'定时扫描已关闭':
    next<=now?'已到扫描时间，等待定时检查':
    '下次扫描 '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(next)+'（北京时间）';
  const status=stored.scanStatus||'';
  if(stored.pollError)return {state:'paused',label:'任务检查失败',detail:stored.pollError};
  if(status.startsWith('扫描停止')||status.includes('扫描已中断')||status.startsWith('正在'))
    return {state:'paused',label:'上次扫描中断',detail:(status.startsWith('正在')?'中断前：':'')+status+'。'+schedule};
  return {state:'idle',label:settings.autoScan?'等待下次扫描':'已连接 · 待命',detail:schedule+(status.startsWith('已检查')?'。'+status.split('。')[0]:'')};
}
chrome.runtime.onMessage.addListener((message,sender,send)=>{
  (async()=>{
    if(message.type==='watchCounts')return await watchCounts();
    if(message.type==='watchActive'){
      const url=chatKey(sender.url);
      if(sender.tab?.id&&url===message.profileUrl&&!(await stopState()).stopped)
        watched.set(sender.tab.id,{url,time:Date.now()});
      return {};
    }
    if(message.type==='runtimeStatus'){
      if((await stopState()).stopped)return {state:'paused',label:'已手动停止',detail:'点击插件面板中的“继续运行”恢复'};
      const {token}=await chrome.storage.local.get('token');
      if(!token)return {state:'disconnected',label:'未连接',detail:'请在插件中填写扩展令牌'};
      try{
        const response=await fetch(BASE+'/api/extension/settings',{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(5000)});
        if(!response.ok)throw Error(response.status===401?'扩展令牌无效':`工作台返回 ${response.status}`);
        const settings=await response.json();
        if(scanning||activeTaskKind){const x=await chrome.storage.local.get('scanStatus');return {state:'running',label:'运行中',detail:scanning?(x.scanStatus||'正在查找视频和采集评论'):`正在执行：${activeTaskKind}`};}
        const stored=await chrome.storage.local.get(['lastScanAt','scanStatus','pollError']);
        const status=idleStatus(settings,stored);
        if(settings.outreachPaused) return {...status,state:'paused',label:'陌生人私信已暂停',detail:`${settings.outreachPaused.reason}。预计明天恢复，待执行任务已保留。`};
        return {...status,canScan:!running&&!restoringChat};
      }catch(error){return {state:'disconnected',label:'未连接',detail:error.name==='TimeoutError'?'工作台连接超时':error.message};}
    }
    if(message.type==='stop'){
      const state=await stopState();await chrome.storage.local.set({stopped:true,stopEpoch:state.epoch+1,scanStatus:'已手动停止'});
      watched.clear();await ping();return {stopped:true};
    }
    if(message.type==='resume'){
      await chrome.storage.local.set({stopped:false,scanStatus:'已恢复运行'});
      chrome.alarms.create('poll',{periodInMinutes:0.5});
      await ping();return {stopped:false};
    }
    if(message.type==='videoCheck')return await api('/api/scan/check','POST',message.data);
    if(message.type==='check'){const s=await api('/api/extension/settings');await ping();return s;}
    if(message.type==='lead'){if((await stopState()).stopped)throw Error('插件已手动停止');return await api('/api/leads','POST',message.data);}
    if(message.type==='incoming'){if((await stopState()).stopped)throw Error('插件已手动停止');return await api('/api/extension/message','POST',message.data);}
    if(message.type==='preflight'){try{await ensureActive(message.epoch);}catch(e){return {ready:false,reason:e.message};}return await api('/api/extension/check','POST',{id:message.id});}
    if(message.type==='session'){
      if((await stopState()).stopped)return {session:null};
      return {session:await lookupSession(sender.tab?.id,sender.url)};
    }
    if(message.type==='isStopped')return {stopped:(await stopState()).stopped};
    if(message.type==='scanProgress'){if((await stopState()).stopped)return {stopped:true};if(!scanning)return {};await chrome.storage.local.set({scanStatus:String(message.text||'').slice(0,200)});return {};}
    if(message.type==='restoreChat'){
      if(scanning||running||restoringChat)throw Error('插件正在处理其他任务，请稍后恢复会话');
      restoringChat=true;
      try{
        const {epoch}=await stopState();await ensureActive(epoch);
        const session=await lookupSession(null,message.profileUrl);
        if(!session?.name||session.profileUrl!==message.profileUrl)throw Error('未找到已确认身份的会话');
        const tabs=await chrome.tabs.query({url:session.profileUrl+'*'});
        const matching=tabs.filter(page=>page.url?.split(/[?#]/)[0].replace(/\/$/,'')===session.profileUrl);
        if(matching.length>1)throw Error('同一主页有多个标签，请保留一个再恢复');
        const createdByExtension=matching.length===0;
        const tab=matching[0]||await chrome.tabs.create({url:session.profileUrl,active:true});
        await waitTab(tab.id,epoch);
        const task={profile_url:session.profileUrl,name:session.name};
        const verify=()=>sendTab(tab.id,{type:'checkSession',task});
        if(!(await verify())?.ok)await openPrivate(tab.id,task,epoch);
        if(!(await verify())?.ok)throw Error('已打开客户主页，请选择与客户昵称一致的会话');
        if(createdByExtension)await keepConversation(tab,task.profile_url);
        return {restored:true};
      }finally{restoringChat=false;}
    }
    if(message.type==='scanState')return {scanning};
    if(message.type==='poll')return await poll();
    if(message.type==='scan')return await runScan();
    return {error:'未知消息'};
  })().then(x=>send({ok:true,...x})).catch(e=>send({ok:false,error:e.message}));return true;
});
async function waitTab(id,epoch,expectedUrl){for(let i=0;i<40;i++){if(epoch!==undefined)await ensureActive(epoch);const t=await chrome.tabs.get(id);if(t.status==='complete'&&(!expectedUrl||new URL(t.url).pathname===new URL(expectedUrl).pathname)){await new Promise(r=>setTimeout(r,1200));if(epoch!==undefined)await ensureActive(epoch);return;}await new Promise(r=>setTimeout(r,250));}throw Error('页面打开超时');}
async function sendTab(id,message){return await chrome.tabs.sendMessage(id,message);}
async function closeTemporaryTab(tab){
  if(!tab)return;
  try{
    const current=await chrome.tabs.get(tab.id);
    if(chrome.tabs.query&&current?.windowId!==undefined){
      const siblings=await chrome.tabs.query({windowId:current.windowId});
      if(siblings.length<=1)return;
    }
    await chrome.tabs.remove(tab.id);
  }catch(error){
    if(!/No tab with id|Invalid tab ID/i.test(error.message))console.warn('临时标签回收失败',tab.id,error.message);
  }
}
// Only tabs created in this browser session can be retired. Never close a user tab,
// a reused tab ID, a page the user has navigated away from or an active draft.
const trackedTabs=()=>chrome.storage.session||chrome.storage.local;
const chatLimit=6;
async function keepConversation(tab,expected=tab.url){
  // tabs.create may return an empty URL until the navigation has committed.
  const current=await chrome.tabs.get(tab.id).catch(()=>null);
  if(!current||!expected||chatKey(current.url)!==chatKey(expected))return;
  tab=current;
  const storage=trackedTabs();
  const {managedChats=[]}=await storage.get('managedChats');
  const entries=[];
  for(const x of managedChats){
    if(x.id===tab.id)continue;
    const page=await chrome.tabs.get(x.id).catch(()=>null);
    if(page&&chatKey(page.url)===x.profileUrl&&page.windowId===x.windowId)entries.push(x);
  }
  entries.push({id:tab.id,windowId:tab.windowId,profileUrl:chatKey(tab.url)});
  for(const entry of [...entries]){
    if(entries.length<=chatLimit||entry.id===tab.id)break;
    const page=await chrome.tabs.get(entry.id).catch(()=>null);
    if(!page||page.active||page.pinned||page.audible||chatKey(page.url)!==entry.profileUrl)continue;
    const ok=await sendTab(entry.id,{type:'canReleaseChat',profileUrl:entry.profileUrl}).catch(()=>null);
    if(!ok?.safe)continue;
    const latest=await chrome.tabs.get(entry.id).catch(()=>null);
    if(!latest||latest.active||latest.pinned||latest.audible||latest.windowId!==entry.windowId||chatKey(latest.url)!==entry.profileUrl)continue;
    await closeTemporaryTab(latest);
    entries.splice(entries.indexOf(entry),1);
  }
  await storage.set({managedChats:entries});
}
async function debuggerClick(tabId,point){await chrome.debugger.sendCommand({tabId},'Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});await chrome.debugger.sendCommand({tabId},'Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1});await chrome.debugger.sendCommand({tabId},'Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',clickCount:1});}
async function focusMessageTab(tabId,epoch){
  await ensureActive(epoch);
  const tab=await chrome.tabs.get(tabId),win=await chrome.windows.get(tab.windowId);
  await chrome.windows.update(tab.windowId,{focused:true,...(win.state==='minimized'?{state:'normal'}:{})});
  await chrome.tabs.update(tabId,{active:true});
  await ensureActive(epoch);
}
async function openPrivate(tabId,task,epoch){
  await focusMessageTab(tabId,epoch);
  const entry=await sendTab(tabId,{type:'privateEntry',task});if(!entry?.ok)throw Object.assign(Error(entry?.error||'私信入口不可用'),{code:entry?.code});
  await ensureActive(epoch);await chrome.debugger.attach({tabId},'1.3');
  try{await debuggerClick(tabId,entry.point);}finally{await chrome.debugger.detach({tabId}).catch(()=>{});}
  let selected=false,lastError='消息面板尚未加载';
  for(let i=0;i<30;i++){
    await new Promise(r=>setTimeout(r,500));await ensureActive(epoch);
    const next=await sendTab(tabId,{type:'conversationEntry',task});
    if(next?.code)throw Object.assign(Error(next.error),{code:next.code});
    if(next?.ready)return;
    lastError=next?.error||'已选中客户，但聊天输入框尚未出现';
    if(next?.ok&&next.point&&!selected){await chrome.debugger.attach({tabId},'1.3');try{await ensureActive(epoch);await debuggerClick(tabId,next.point);selected=true;}finally{await chrome.debugger.detach({tabId}).catch(()=>{});}}
  }
  throw Error('打开私信未完成：'+lastError);
}
async function sendText(tabId,text,prepared,epoch,task){
  await chrome.debugger.attach({tabId},'1.3');
  let attempted=false,draftTouched=false;
  try{
    await debuggerClick(tabId,prepared.editor);
    draftTouched=true;
    await chrome.debugger.sendCommand({tabId},'Input.insertText',{text});
    const check=await sendTab(tabId,{type:'editorCheck',text});if(!check?.ok)throw Error(check?.error||'编辑器文字未匹配，未发送');
    const send=await sendTab(tabId,{type:'sendPoint'});if(!send?.ok)throw Error(send?.error||'未识别发送按钮');
    await ensureActive(epoch);
    const finalCheck=await api('/api/extension/check','POST',{id:prepared.taskId});if(!finalCheck.ready)throw Error(finalCheck.reason||'任务已停止，未点击发送');
    await ensureActive(epoch);
    const identity=await sendTab(tabId,{type:'verifyRecipient',task});
    if(!identity?.ok)throw Object.assign(Error(identity?.error||'无法确认会话，未发送'),{code:identity?.code});
    await ensureActive(epoch);
    attempted=true;if(send.keyboard){await chrome.debugger.sendCommand({tabId},'Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await chrome.debugger.sendCommand({tabId},'Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});}else await debuggerClick(tabId,send.point);
  }catch(error){error.attempted=attempted;error.draftTouched=draftTouched;throw error;
  }finally{await chrome.debugger.detach({tabId}).catch(()=>{});}
}
async function execute(task,epoch){
  activeTaskKind=task.kind;
  let attempted=false,tab,keepTab=false,reused=false,createdByExtension=false;
  try{
    await ensureActive(epoch);
    if(task.kind.startsWith('AI回复')){
      const stored=await chrome.storage.local.get('sessions');
      if(chrome.tabs.query){
        const pages=await chrome.tabs.query({url:task.profile_url+'*'});
        const matches=pages.filter(page=>page.url?.split(/[?#]/)[0].replace(/\/$/,'')===task.profile_url);
        if(matches.length===1&&(await lookupSession(matches[0].id,task.profile_url))?.leadId===task.lead_id){tab=matches[0];reused=true;}
      }
      for(const [id,session] of Object.entries(tab?{}:stored.sessions||{})){
        if(session.leadId!==task.lead_id||session.profileUrl!==task.profile_url)continue;
        const current=await chrome.tabs.get(Number(id)).catch(()=>null);
        if(current?.url&&new URL(current.url).origin+new URL(current.url).pathname===task.profile_url){tab=current;reused=true;break;}
      }
    }
    // Follow tabs are temporary. A verified message tab stays open to receive replies.
    if(!tab){
      tab=await chrome.tabs.create({url:task.profile_url,active:task.kind!=='关注'});
      createdByExtension=true;
    }
    await waitTab(tab.id,epoch);
    if(['关注','首信'].includes(task.kind)){
      const profileGate=await sendTab(tab.id,{type:'profileIp',profile_url:task.profile_url});
      if(!profileGate?.allowed){const error=Error(profileGate?.error||'主页未识别到IP属地，未执行触达');error.code=profileGate?.code||'PROFILE_IP_UNKNOWN';throw error;}
    }
    const preflight=await api('/api/extension/check','POST',{id:task.id});if(!preflight.ready)throw Error(preflight.reason||'任务已停止');
    await ensureActive(epoch);
    if(task.kind==='关注'){attempted=true;const result=await sendTab(tab.id,{type:'follow',task,epoch});if(!result?.ok){attempted=!!result?.attempted;await ensureActive(epoch);throw Error(result?.error||'关注未确认');}return {status:'已完成'};}
    await openPrivate(tab.id,task,epoch);
    const prepared=await sendTab(tab.id,{type:'prepare',task,opened:true});if(!prepared?.ok){const error=Error(prepared?.error||'私信入口未确认');error.code=prepared?.code;throw error;}
    await ensureActive(epoch);
    try{await sendText(tab.id,task.text,{...prepared,taskId:task.id},epoch,task);attempted=true;}catch(error){attempted=!!error.attempted;throw error;}
    const result=await sendTab(tab.id,{type:'verifySent',task,text:task.text,before:prepared.before});
    if(!result?.ok){const error=Error(result?.error||'发送结果未确认');error.code=result?.code;throw error;}
    const prior=await lookupSession(tab.id,task.profile_url);
    const session={leadId:task.lead_id,profileUrl:task.profile_url,name:task.name,account:task.account,
      baseline:task.kind==='首信'?prepared.baseline:(prior?.baseline||prepared.baseline||[])};
    await chrome.storage.local.set({['chat:'+task.profile_url]:session});
    if(createdByExtension)await keepConversation(tab,task.profile_url);
    keepTab=true;
    return {status:'已完成',platformId:result.platformId||task.id};
  }catch(e){
    if(e.code==='DAILY_LIMIT'||e.code==='RATE_LIMIT')return {status:attempted?'待核对':'待执行',attempted,code:e.code,reason:e.message};
    if(e.code==='OUTSIDE_SICHUAN'||e.code==='PROFILE_IP_UNKNOWN')return {status:'已取消',code:e.code,reason:e.message};
    if(attempted)return {status:'待核对',attempted:true,reason:e.message};
    if(e.stopped&&e.draftTouched)return {status:'失败',reason:'已手动停止；输入框可能留有草稿，请清理后人工确认未发送'};
    if(e.stopped)return {status:'待执行',reason:'插件已手动停止，尚未操作'};
    return {status:'失败',attempted:false,reason:e.message};
  }finally{
    if(tab&&!keepTab&&!reused)await closeTemporaryTab(tab);
  }
}
async function poll(video,repliesOnly=false){
  if(running||restoringChat||(scanning&&!video&&!repliesOnly))return {busy:true};running=true;
  try{const state=await stopState();if(state.stopped)return {stopped:true};const settings=await api('/api/extension/settings');await ensureActive(state.epoch);if(settings.outreachPaused)return {paused:true,reason:`${settings.outreachPaused.reason}，预计明天恢复`};if(settings.version&&settings.version!==currentVersion())throw Error('插件与工作台版本不匹配，请重新加载插件');const lease=await api('/api/extension/lease','POST',{version:currentVersion(),account:settings.account,...(video?{video}:{}),...(repliesOnly?{repliesOnly:true}:{})});if(!lease.task)return {idle:true};const result=await execute(lease.task,state.epoch);await api('/api/extension/complete','POST',{id:lease.task.id,...result});return result;}
  catch(e){return {error:e.message};}
  finally{running=false;activeTaskKind='';}
}
async function runScan(){
  if(scanning)throw Error('关键词扫描正在进行');
  if(running||restoringChat)throw Error('正在检查或执行联系任务，请稍后开始扫描');
  scanning=true;
  try{
    const state=await stopState();if(state.stopped)throw Error('插件已手动停止');
    await chrome.storage.local.set({scanStatus:'正在检查重点账号和关键词…',selectedKeywords:[],lastScanAt:Date.now()});
    const result=await scanKeywords(state.epoch);
    const summary=`已检查 ${result.videos} 个视频（重点账号/指定视频 ${result.seedVideos}，搜索关键词 ${result.keywordVideos}；确认到底 ${result.videos-result.partial} 个，部分采集 ${result.partial} 个），识别 ${result.found} 条评论，新增 ${result.created} 条。跳过 ${result.skipped} 个近期已查视频；超期 ${result.expired} 个；不相关 ${result.irrelevant} 个；日期待核实 ${result.unknown} 个；页面失败 ${result.failed} 个。`;
    await chrome.storage.local.set({scanStatus:summary});return result;
  }catch(e){await chrome.storage.local.set({scanStatus:`扫描停止：${e.message}`});throw e;}
  finally{scanning=false;await ping();}
}
async function autoScan(){
  if(scanning||running||(await stopState()).stopped)return;
  const s=await api('/api/extension/settings');if(!s.autoScan)return;
  const {lastScanAt}=await chrome.storage.local.get('lastScanAt');
  if(Date.now()-(lastScanAt||0)>=(s.scanHours||24)*3600000){
    if(s.canSend===false&&s.autoOutreach&&(await chrome.storage.local.get('pendingVideo')).pendingVideo)return;
    await runScan();
  }
}
async function scanWait(ms,epoch){for(let n=0;n<ms;n+=500){await ensureActive(epoch);await new Promise(r=>setTimeout(r,Math.min(500,ms-n)));}}
async function finishVideo(checkpoint,id,settings,epoch){
  const {meta,since}=checkpoint,c={url:meta.url};
  await api('/api/scan/report','POST',{...checkpoint.report,visitId:since,workflow:'处理中'});
  let pending=0,progress;
  for(let i=0;i<300;i++){
    progress=await api('/api/scan/video-progress','POST',{url:c.url,since});pending=progress.pending||0;
    if(progress.workflowVersion!==2||progress.videoHistoryVersion!==1){const error=Error('后台尚未加载 v0.2.31 逐条触达流程，请重启后台后再扫描');error.stopScan=true;throw error;}
    if(progress.analysisProblems){const error=Error(`本条视频有 ${progress.analysisProblems} 条评论 AI 判断失败，已暂停扫描，请检查后台最近记录`);error.stopScan=true;throw error;}
    if(!pending)break;
    await chrome.storage.local.set({scanStatus:`正在分析本条视频：${pending} 条评论待处理；完成后再打开下一条`});
    await scanWait(2000,epoch);
  }
  if(pending){const error=Error(`本条视频仍有 ${pending} 条评论未分析，已暂停扫描，请检查后台 AI 错误`);error.stopScan=true;throw error;}
  for(let i=0;progress.autoOutreach&&i<900;i++){
    progress=await api('/api/scan/video-progress','POST',{url:c.url,since});
    if(progress.outreachPending&&progress.canSend===false){
      const error=Error('当前不在发送时段，已保留本条视频进度，发送时段内继续');error.stopScan=true;throw error;
    }
    if(progress.outreachReviewPending && progress.outreachPending===progress.outreachReviewPending){
      const deadline=Date.parse(progress.outreachReviewOldestAt)+300000;
      const remaining=Math.max(0,deadline-Date.now());
      await chrome.storage.local.set({scanStatus:`有 ${progress.outreachReviewPending} 个任务等待核对，最近一个还剩 ${Math.ceil(remaining/1000)} 秒`});
      await scanWait(Math.max(100,Math.min(2000,remaining)),epoch);
      continue;
    }
    if(progress.outreachProblems){const error=Error('请核对后台任务状态');error.stopScan=true;throw error;}
    if(!progress.outreachPending)break;
    if(!progress.autoOutreach){const error=Error('自动触达已关闭，本条视频仍有未完成的关注或首信任务；已暂停扫描');error.stopScan=true;throw error;}
    await chrome.storage.local.set({scanStatus:`正在处理本条视频的关注和首信：${progress.outreachPending} 个任务待完成；完成后再打开下一条`});
    const delivery=await poll({url:c.url,since});
    if(delivery.paused||delivery.code==='DAILY_LIMIT'||delivery.code==='RATE_LIMIT'){const error=Error(`平台已限制陌生人私信，已暂停发送，预计明天恢复：${delivery.reason||''}`);error.stopScan=true;throw error;}
    if(delivery.error){const error=Error(`本条视频任务执行中断：${delivery.error}`);error.stopScan=true;throw error;}
    await scanWait(2000,epoch);
  }
  if(progress.autoOutreach&&progress.outreachPending){const error=Error(`本条视频仍有 ${progress.outreachPending} 个关注或首信任务未完成，已暂停扫描，请检查发送时段及任务状态`);error.stopScan=true;throw error;}
  await chrome.storage.local.set({scanStatus:progress.outreachTotal?`本条视频的关注和首信任务已处理：完成 ${progress.outreachDone} 个`: '本条评论已分析，没有生成自动触达任务'});
  await ensureActive(epoch);
  const sent=progress.firstMessagesDone||0;
  await api('/api/scan/report','POST',{...checkpoint.report,visitId:since,firstMessagesDone:sent,firstMessagesUnknown:progress.firstMessagesUnknown||0,resultVersion:41,workflow:'处理完成'});
  await chrome.storage.local.set({pendingVideo:null});
}
async function scanKeywords(epoch){
  await ensureActive(epoch);
  const settings=await api('/api/extension/settings');
  const keywords=EngineeringKeywords.sample(settings.keywords);
  await chrome.storage.local.set({selectedKeywords:keywords});
  const seeds=[...new Set(settings.seedUrls.split(/\s+/).filter(Boolean))].slice(0,20).filter(x=>{try{const u=new URL(x);return u.protocol==='https:'&&u.hostname==='www.douyin.com'&&(/^\/video\/\d+/.test(u.pathname)||/^\/user\/[\w-]+/.test(u.pathname));}catch{return false;}});
  const {pendingVideo}=await chrome.storage.local.get('pendingVideo');
  if(!pendingVideo&&!keywords.length&&!seeds.length)throw Error('请先填写关键词或重点账号链接');
  let scanTab;const stats={videos:0,seedVideos:0,keywordVideos:0,found:0,created:0,failed:0,partial:0,expired:0,irrelevant:0,unknown:0,skipped:0};
  const candidates=seeds.filter(x=>new URL(x).pathname.startsWith('/video/')).map(url=>({url,source:'指定视频'}));
  let pagesSinceRecycle=0;
  const open=async(url,fresh=false)=>{await ensureActive(epoch);if(!scanTab||fresh||pagesSinceRecycle>=5){const old=scanTab;scanTab=await chrome.tabs.create({url,active:false});pagesSinceRecycle=1;if(old)await closeTemporaryTab(old);}else{scanTab=await chrome.tabs.update(scanTab.id,{url,active:false});pagesSinceRecycle++;}await waitTab(scanTab.id,epoch,url);await scanWait(3000,epoch);const page=await chrome.tabs.get(scanTab.id);if(/验证码中间页|安全验证|滑块验证/.test(page.title||''))throw Error('页面出现验证或操作限制：抖音要求人工完成验证，请处理后再启动扫描');return scanTab.id;};
  try{
    if(pendingVideo){
      await chrome.storage.local.set({scanStatus:'正在恢复上次未处理完的视频'});
      const id=await open(pendingVideo.meta.url,true);
      await finishVideo(pendingVideo,id,settings,epoch);
    }
    const seedSources=seeds.filter(x=>new URL(x).pathname.startsWith('/user/')).map(url=>({url,source:'重点账号 '+url}));
    const keywordSources=keywords.map(word=>({url:`https://www.douyin.com/search/${encodeURIComponent(EngineeringKeywords.term(word))}?type=video`,source:`${EngineeringKeywords.group(word)}：${EngineeringKeywords.term(word)}`}));
    const sources=[];for(let i=0;i<Math.max(seedSources.length,keywordSources.length);i++){if(seedSources[i])sources.push(seedSources[i]);if(keywordSources[i])sources.push(keywordSources[i]);}
    for(const [index,src] of sources.entries()){
      try{await chrome.storage.local.set({scanStatus:`正在查找视频 ${index+1}/${sources.length}：${src.source}`});const id=await open(src.url);const result=await sendTab(id,{type:'searchResults'});if(result?.error)throw Error(result.error);for(const url of result?.links||[])candidates.push({url,source:src.source});}
      catch(e){if(e.stopped||/验证|操作限制|操作频繁/.test(e.message))throw e;stats.failed++;}
    }
    const plan=await api('/api/scan/plan','POST',{candidates});stats.skipped=plan.skipped;
    const keywordVideos=plan.candidates.filter(c=>/^(案例|日常|技术|本地)：/.test(c.source));
    const seedVideos=plan.candidates.filter(c=>!/^(案例|日常|技术|本地)：/.test(c.source));
    while(stats.videos<30&&(keywordVideos.length||seedVideos.length)){
      await ensureActive(epoch);
      if(settings.autoReply)await poll(undefined,true);
      const takeSeed=[1,4,7].includes(stats.videos%10);
      let group=takeSeed?seedVideos:keywordVideos;
      if(!group.length||(group===seedVideos&&stats.seedVideos>=9&&keywordVideos.length)||(group===keywordVideos&&stats.keywordVideos>=21&&seedVideos.length))group=group===seedVideos?keywordVideos:seedVideos;
      const c=group.shift();if(!c)break;
      let processing=false;
      try{
        await chrome.storage.local.set({scanStatus:`正在逐条核对视频：${c.source}`});
        const id=await open(c.url,true),meta=await sendTab(id,{type:'videoMeta'});
        if(meta?.error)throw Error(meta.error);
        if(meta.url!==c.url)throw Error('视频地址跳转，未采集');
        const gate=await api('/api/scan/check','POST',meta);
        if(!gate.pass){const status=gate.status==='不相关'?'不相关':gate.status==='排除'?'超期':'待核实';stats[status==='超期'?'expired':status==='不相关'?'irrelevant':'unknown']++;await api('/api/scan/report','POST',{...c,...meta,status,reason:gate.reason});continue;}
        await chrome.storage.local.set({scanStatus:`正在翻阅并采集评论：${meta.title||c.source}`});
        processing=true;
        const since=new Date().toISOString();
        const r=await sendTab(id,{type:'captureDeep',source:c.source,recheck:c.recheck===true});await ensureActive(epoch);if(!r||r.error||!Number.isInteger(r.found))throw Error(r?.error||'评论采集未收到完整回执');
        stats.videos++;stats[group===keywordVideos?'keywordVideos':'seedVideos']++;stats.found+=r.found||0;stats.created+=r.created||0;if(r.complete!==true)stats.partial++;
        const checkpoint={meta,since,report:{...c,...meta,status:r.complete===true?'已采集':'部分采集',found:r.found,created:r.created,reason:r.reason,rounds:r.rounds,expanded:r.expanded,switched:r.switched,skipped:r.skipped}};
        await chrome.storage.local.set({pendingVideo:checkpoint});
        await finishVideo(checkpoint,id,settings,epoch);
      }catch(e){if(processing||e.stopped||e.stopScan||/验证|操作限制|操作频繁/.test(e.message))throw e;stats.failed++;await api('/api/scan/report','POST',{...c,status:'失败',reason:e.message});}
    }
  }finally{await closeTemporaryTab(scanTab);}
  await ensureActive(epoch);return stats;
}
async function lookupSession(tabId,url){
  if(!url)return null;
  let page;
  try{page=new URL(url);}catch{return null;}
  if(page.origin!=='https://www.douyin.com'||!/^\/user\/[\w-]+\/?$/.test(page.pathname))return null;
  const profile=page.origin+page.pathname.replace(/\/$/,'');
  const key='chat:'+profile;
  const saved=await chrome.storage.local.get([key,'sessions']);
  if(saved[key]?.profileUrl===profile&&saved[key].name)return saved[key];
  const legacy=[saved[key],saved.sessions?.[tabId],...Object.values(saved.sessions||{})].find(entry=>entry?.profileUrl===profile);
  if(legacy?.name){
    const session={...legacy,profileUrl:profile,baseline:legacy.baseline||[]};
    await chrome.storage.local.set({[key]:session});
    return session;
  }
  let identity;
  try {
    identity=await api('/api/extension/session-identity','POST',legacy?.leadId
      ? {id:legacy.leadId,profileUrl:profile}
      : {profileUrl:profile});
  } catch (error) {
    // A random profile URL must remain a quiet miss when the extension is not
    // connected. The normal polling path will retry identity recovery once a
    // valid token is available.
    if (/请先填写扩展令牌|令牌无效|来源不匹配/.test(error.message||''))return null;
    throw error;
  }
  if(!identity?.name||!identity.id)return null;
  const session={...legacy,leadId:legacy?.leadId||identity.id,name:identity.name,account:legacy?.account||identity.account,profileUrl:profile,baseline:legacy?.baseline||[]};
  await chrome.storage.local.set({[key]:session});
  return session;
}
chrome.tabs.onRemoved.addListener(async id=>{
  watched.delete(id);
  const {managedChatTab}=await chrome.storage.local.get('managedChatTab');
  if(managedChatTab?.id===id)await chrome.storage.local.remove('managedChatTab');
  const {sessions}=await chrome.storage.local.get('sessions');
  const session=sessions?.[id];
  if(session){
    const key='chat:'+session.profileUrl;
    if(!(await chrome.storage.local.get(key))[key])await chrome.storage.local.set({[key]:session});
    // New sessions use stable profile keys; old records may still reference this tab.
  }
});
