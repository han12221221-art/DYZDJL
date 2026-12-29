const DEFAULT_CONFIG={base:'https://workbench.invalid',token:'',account:'',mode:'manual',monitor:true};
const ALARM='rx-followup-loop',HEARTBEAT='rx-plugin-heartbeat';
let typingGrant=null,openingGrant=null,sendingGrant=null;const debuggerTabs=new Set();
let busy=false,cancelRequested=false;
let receptionConnectionEpoch=0;
const receptionConnections=new Map();
async function config(){return {...DEFAULT_CONFIG,...((await chrome.storage.local.get('config')).config||{})}}
function normalizeConfig(c){
  let u;try{u=new URL(String(c.base||'').trim())}catch{throw Error('工作台地址格式错误')}
  if(!['workbench.invalid','127.0.0.1','localhost'].includes(u.hostname)||!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('仅允许雨棚工作台或本机地址');
  if(u.hostname==='workbench.invalid'&&u.protocol!=='https:')throw Error('线上工作台必须使用 HTTPS');
  if(!String(c.token||'').trim())throw Error('请填写私信插件令牌');
  if(!String(c.account||'').trim())throw Error('请填写当前登录抖音账号的标记');
  return {base:u.origin,token:String(c.token).trim(),account:String(c.account).trim().slice(0,100),mode:c.mode==='auto'?'auto':'manual',monitor:!!c.monitor};
}
async function api(path,body,cached){
  const c=normalizeConfig(cached||await config());
  const r=await fetch(c.base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Douyin-Jieliu-Token':c.token},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
  const raw=await r.text();let j;try{j=raw?JSON.parse(raw):null}catch{throw Error('后台返回格式异常，请稍后重试')}
  if(r.status===401||r.status===403)throw Error('私信令牌无效或没有权限，请重新保存私信插件令牌');
  if(!r.ok||!j||j.code!==0)throw Error(j?.message||`后台连接失败 HTTP ${r.status}`);return j.data;
}
async function status(message,extra={}){await chrome.storage.local.set({status:message,statusAt:new Date().toISOString(),...extra})}
async function worker(){let {workerId}=await chrome.storage.local.get('workerId');if(!workerId){workerId=crypto.randomUUID();await chrome.storage.local.set({workerId})}return workerId}

async function heartbeat(){
  const c=await config();if(!c.token||!c.account)return;
  const workerId=await worker(),{running}=await chrome.storage.local.get('running');
  await api('/cwApi/plugin/heartbeat',{instanceId:'sixin:'+workerId,deviceId:workerId,deviceMark:c.account,pluginType:'sixin',pluginVersion:chrome.runtime.getManifest().version,instanceState:busy?'执行任务':running?'自动队列运行':c.monitor?'监控已打开会话':'手动模式'},c);
}
function debuggerCommand(tabId,method,params){return new Promise((resolve,reject)=>chrome.debugger.sendCommand({tabId},method,params,result=>{const error=chrome.runtime.lastError;if(error)reject(Error(error.message||'编辑器输入失败'));else resolve(result)}))}
async function detachEditorDebugger(tabId){if(!debuggerTabs.has(tabId))return;await new Promise(resolve=>chrome.debugger.detach({tabId},()=>{void chrome.runtime.lastError;resolve()}));debuggerTabs.delete(tabId)}
function assertProfileGrant(grant,message,sender){
  if(!grant||openingGrant!==grant||grant.id!==message.taskId||grant.operationId!==message.operationId||sender?.tab?.id!==grant.tabId||(sender.frameId??0)!==0)throw Error('主页点击请求不属于当前客户任务');
  let url;try{url=new URL(sender.url||sender.tab.url||'')}catch{throw Error('主页点击来源无效')}
  if(url.origin!=='https://www.douyin.com'||url.origin+url.pathname.replace(/\/$/,'')!==grant.task.profileUrl.replace(/\/$/,''))throw Error('主页点击来源与任务客户不一致');
  if(cancelRequested)throw Error('任务已停止，未点击主页私信入口');
}
async function clickProfileEntry(message,sender){
  return clickOpeningControl(message,sender,'profile');
}
async function clickConversationEntry(message,sender){
  return clickOpeningControl(message,sender,'conversation');
}
async function clickImClose(message,sender){
  return clickOpeningControl(message,sender,'close');
}
async function clickOpeningControl(message,sender,kind){
  const grant=openingGrant;assertProfileGrant(grant,message,sender);
  const list=kind==='conversation',close=kind==='close',budget=close?'closeClicks':list?'listClicks':'clicks',limit=list?1:2;
  const label=close?'私信面板关闭入口':list?'目标会话列表项':'主页私信入口';
  if(grant.busy||grant[budget]>=limit)throw Error(label+'操作已在执行或达到重试上限');
  grant.busy=true;
  try{
    const checkTab=async()=>{
      const tab=await chrome.tabs.get(grant.tabId);assertProfileGrant(grant,message,sender);
      if(tab.status!=='complete'||tab.pendingUrl||String(tab.url||'').replace(/[?#].*$/,'').replace(/\/$/,'')!==grant.task.profileUrl.replace(/\/$/,''))throw Error('目标主页尚未稳定，未点击'+label);
    };
    await checkTab();
    await new Promise((resolve,reject)=>chrome.debugger.attach({tabId:grant.tabId},'1.3',()=>{const error=chrome.runtime.lastError;if(error)reject(Error('无法连接'+label+'：'+error.message));else{debuggerTabs.add(grant.tabId);resolve()}}));
    assertProfileGrant(grant,message,sender);
    const check=async()=>{
      const result=await chrome.tabs.sendMessage(grant.tabId,{type:close?'RX_VERIFY_IM_CLOSE':list?'RX_VERIFY_CONVERSATION_ENTRY':'RX_VERIFY_PROFILE_ENTRY',task:grant.task});
      assertProfileGrant(grant,message,sender);await checkTab();
      const point=result?.data;
      if(result?.error||!point?.ready||point.profileUrl!==grant.task.profileUrl||!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.y<0)throw Error(result?.error||label+'未确认');
      if(list&&!['rowProfileLink','profileNameAvatar'].includes(point.identitySource))throw Error('目标会话列表项的身份核对来源无效');
      if(close&&point.identitySource!=='imCloseControl')throw Error('私信面板关闭入口的核对来源无效');
      return point;
    };
    const point=await check();
    await debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y,button:'none'});
    const latest=await check();
    if(Math.abs(latest.x-point.x)>1||Math.abs(latest.y-point.y)>1)throw Error(label+'位置已变化，未点击');
    if((list||close)&&latest.identitySource!==point.identitySource)throw Error(label+'的身份核对来源已变化，未点击');
    // Only the verifier's exact target can receive mouse events; caller coordinates
    // and action parameters never select a control or change any click budget.
    assertProfileGrant(grant,message,sender);grant[budget]++;
    await debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mousePressed',x:latest.x,y:latest.y,button:'left',clickCount:1});
    await debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseReleased',x:latest.x,y:latest.y,button:'left',clickCount:1});
    if(close){
      // The old close coordinates may now hover a profile menu. Move only to a
      // static profile point selected twice by the current close operation.
      const settleDeadline=Date.now()+4000;
      const assertSettling=()=>{assertProfileGrant(grant,message,sender);if(Date.now()>=settleDeadline)throw Error('关闭后的页面确认超时，未移动鼠标')};
      const boundedSettle=async operation=>{
        assertSettling();let timer;
        try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('关闭后的页面确认超时，未移动鼠标')),settleDeadline-Date.now())})])}finally{clearTimeout(timer)}
      };
      const checkSettled=async()=>{
        const response=await boundedSettle(()=>chrome.tabs.sendMessage(grant.tabId,{type:'RX_VERIFY_IM_CLOSE_SETTLE',task:grant.task}));
        assertSettling();await boundedSettle(checkTab);assertSettling();
        if(response?.error)throw Error(response.error);
        const value=response?.data;
        if(!value||value.profileUrl!==grant.task.profileUrl)throw Error('关闭后的主页身份未确认，未移动鼠标');
        if(value.ready===false&&value.pending===true&&value.skip!==true)return {pending:true};
        if(value.ready!==true||value.pending!==false)throw Error('关闭后的页面确认响应无效，未移动鼠标');
        if(value.skip===true&&value.identitySource==='targetConversationReady')return {skip:true};
        if(value.skip!==false||value.identitySource!=='postCloseStaticProfile'||!Number.isFinite(value.x)||!Number.isFinite(value.y)||value.x<0||value.y<0)throw Error('关闭后的静态停留位置未确认，未移动鼠标');
        return value;
      };
      let settled=await checkSettled();
      while(settled.pending){await boundedSettle(()=>new Promise(resolve=>setTimeout(resolve,35)));settled=await checkSettled()}
      if(settled.skip)return {clicked:true,postCloseMouseMoved:false,parkSource:'targetConversationReady'};
      const confirmed=await checkSettled();
      if(confirmed.skip)return {clicked:true,postCloseMouseMoved:false,parkSource:'targetConversationReady'};
      if(confirmed.pending||Math.abs(confirmed.x-settled.x)>1||Math.abs(confirmed.y-settled.y)>1)throw Error('关闭后的静态停留位置已变化，未移动鼠标');
      if(grant.postCloseMoves>=2||grant.postCloseMoves>=grant.closeClicks)throw Error('关闭后的鼠标移动已达上限');
      assertSettling();grant.postCloseMoves++;
      await boundedSettle(()=>debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',x:confirmed.x,y:confirmed.y,button:'none',buttons:0}));
      return {clicked:true,postCloseMouseMoved:true,parkSource:'postCloseStaticProfile'};
    }
    return {clicked:true};
  }finally{await detachEditorDebugger(grant.tabId);grant.busy=false}
}
function sanitizeEditorDiagnostic(value){
  if(!value||typeof value!=='object')return null;
  const diagnostic={};
  for(const key of ['expectedLength','previousLength','currentLength','confirmedLength','unmarkedZeroWidth','markedFillerCount','phase','characterIndex','pollCount','elapsedMs','characterElapsedMs','baselineLength','baselineCodePoint','unmarkedU200B','unmarkedU200C','unmarkedU200D','unmarkedFEFF','unmarkedLeadingCount','unmarkedTrailingCount','baselineRejectReason','editorDescendantRebuilds','initialCaretBoundary','renderedCaretBoundary','receiptVersion','receiptPollCount','receiptElapsedMs','receiptRows','receiptBeforeRows','receiptIndexedRows','receiptDuplicateIndexes','receiptOutgoingRows','receiptUnknownRoleRows','receiptExactRows','receiptLatestExactRows','receiptFreshExactRows','receiptSystemRowsSkipped','receiptLowerStatusNodes','receiptEditorLength','receiptFailedRows','receiptPendingRows']){
    if(Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=1000000)diagnostic[key]=value[key];
  }
  for(const key of ['isPrevious','isExpected','hasAttachment','multipleBlocks','focusMatches','selectionInEditor','timedOut','baselineApplied','baselineRetired','baselineNodeMatches','editorHasSlateRoot','editorRootMatches','baselineEdgeLocked','receiptOrdered','receiptTailAdvanced','receiptRowsIncreased','receiptAdvanced','receiptEditorRootMatches','receiptEditorConnected','receiptEditorCleared','receiptEditorHasAttachment','receiptEditorMultipleBlocks','receiptEditorHasInitialToken']){
    if(typeof value[key]==='boolean')diagnostic[key]=value[key];
  }
  // Identity checks run before any editor input. Retain structural evidence only;
  // customer names, URLs, avatar asset IDs and message contents never enter it.
  for(const key of ['identityVersion','ownerTitleCount','matchingOwnerCount','userInfoCount','profileImageCount','headerImageCount','headerProfileCount','interactiveEditorCount']){
    if(Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=1000000)diagnostic[key]=value[key];
  }
  for(const key of ['bindingPresent','bindingClicked','bindingInvalidated','bindingMaterialized','operationActive','operationMatches','routeMatchesTarget','ownerNodeMatches','profileImageNodeMatches','layerNodeMatches','titleNodeMatches','headerNodeMatches','headerImageNodeMatches','profileAssetKnown','headerAssetKnown','assetsMatch','headerProfilesTargetMatch']){
    if(typeof value[key]==='boolean')diagnostic[key]=value[key];
  }
  if(['none','profileNameAvatar','rowProfileLink'].includes(value.bindingSource))diagnostic.bindingSource=value.bindingSource;
  if(['verified','binding_missing','binding_unconfirmed','asset_unknown','binding_invalidated','route_changed','name_changed','owner_ambiguous','owner_replaced','profile_region_ambiguous','profile_avatar_ambiguous','profile_avatar_replaced','profile_asset_changed','header_avatar_ambiguous','header_avatar_replaced','header_asset_changed','layer_replaced','title_replaced','header_replaced','stable_identity_conflict','operation_expired','operation_mismatch','cancelled','stable_identity_missing'].includes(value.identityReason))diagnostic.identityReason=value.identityReason;
  return Object.keys(diagnostic).length?diagnostic:null;
}
async function typeTaskEditor(message,sender){
  const grant=typingGrant;
  if(!grant||grant.used)throw Error('真实输入请求不属于当前已审核客户任务');
  if(!grant.text||grant.text.length>1000||/[\r\n\t\u0000-\u001F]/.test(grant.text))throw Error('真实输入只支持1000字内单行文本，请在工作台调整并重新审核');
  const started=Date.now(),deadline=started+25000;
  let phase=0,characterIndex=0,pollCount=0,characterStarted=started,characterDeadline=deadline,lastDiagnostic=null,timedOut=false;
  const profileRoute=value=>{try{const url=new URL(value);return url.origin==='https://www.douyin.com'&&/^\/user\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)?url.origin+url.pathname.replace(/\/$/,''):''}catch{return ''}};
  const target=profileRoute(grant.task.profileUrl);
  const timeoutError=()=>{timedOut=true;return Error('编辑器确认输入超时，草稿已保留，未继续输入或发送')};
  const assertActive=()=>{
    if(typingGrant!==grant||grant.id!==message.taskId||grant.operationId!==message.operationId||sender?.tab?.id!==grant.tabId||(sender.frameId??0)!==0||!target||profileRoute(sender.url||sender.tab.url||'')!==target)throw Error('真实输入请求不属于当前已审核客户任务');
    if(cancelRequested)throw Error('任务已停止，已输入的草稿保留但不会发送');
    if(Date.now()>=Math.min(deadline,characterDeadline))throw timeoutError();
  };
  const bounded=async operation=>{
    assertActive();
    const remaining=Math.min(deadline,characterDeadline)-Date.now();if(remaining<=0)throw timeoutError();
    let timer;try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(timeoutError()),remaining)})])}finally{clearTimeout(timer)}
  };
  const checkContext=async()=>{
    assertActive();const tab=await bounded(()=>chrome.tabs.get(grant.tabId));assertActive();
    if(tab.status!=='complete'||tab.pendingUrl||profileRoute(tab.url||'')!==target)throw Error('目标客户主页正在跳转或已变化，停止输入并保留草稿');
  };
  const verify=async(prefix,previousPrefix)=>{
    await checkContext();
    const response=await bounded(()=>chrome.tabs.sendMessage(grant.tabId,{type:'RX_VERIFY_EDITOR',task:grant.task,prefix,...(previousPrefix===undefined?{}:{previousPrefix})}));
    lastDiagnostic=sanitizeEditorDiagnostic(response?.diagnostic||response?.data?.diagnostic)||lastDiagnostic;
    await checkContext();
    if(response?.error)throw Error(response.error);
    return response?.data;
  };
  assertActive();
  grant.used=true;
  try{
    await checkContext();
    await bounded(()=>new Promise((resolve,reject)=>chrome.debugger.attach({tabId:grant.tabId},'1.3',()=>{
      const error=chrome.runtime.lastError;if(error){reject(Error('无法连接目标编辑器：'+error.message));return}
      debuggerTabs.add(grant.tabId);
      // An attach callback can arrive after its deadline or cancellation.
      // Release that late attachment without dispatching any editor input.
      if(typingGrant!==grant||cancelRequested||Date.now()>=deadline){detachEditorDebugger(grant.tabId).catch(()=>{});reject(Error('输入任务已停止，已释放迟到的编辑器连接'));return}
      resolve();
    })));
    let prefix='';
    for(const character of grant.text){
      characterIndex++;characterStarted=Date.now();characterDeadline=Math.min(deadline,characterStarted+1500);pollCount=0;phase=1;
      const checked=await verify(prefix);
      if(checked?.ready!==true||checked.pending!==undefined&&checked.pending!==false)throw Error('目标编辑器状态未确认，暂停输入');
      // No Ctrl+A, deletion, Enter or arbitrary key commands: only the exact approved text.
      const code=character.charCodeAt(0)<128?character.toUpperCase().charCodeAt(0):229;
      phase=2;await checkContext();
      await bounded(()=>debuggerCommand(grant.tabId,'Input.dispatchKeyEvent',{type:'keyDown',text:character,key:character,unmodifiedText:character,windowsVirtualKeyCode:code}));
      await checkContext();
      await bounded(()=>debuggerCommand(grant.tabId,'Input.dispatchKeyEvent',{type:'keyUp',key:character,windowsVirtualKeyCode:code}));
      const next=prefix+character;phase=3;
      // Wait only by reading. An already-dispatched character is never retried.
      while(true){
        pollCount++;const acknowledged=await verify(next,prefix);
        if(acknowledged?.ready===true&&acknowledged.pending===false){prefix=next;break}
        if(acknowledged?.ready!==false||acknowledged.pending!==true)throw Error('编辑器输入确认响应无效，已停止并保留草稿');
        await bounded(()=>new Promise(resolve=>setTimeout(resolve,35)));
      }
    }
    phase=4;characterDeadline=deadline;const verified=await verify(prefix);
    if(verified?.ready!==true||verified.pending!==undefined&&verified.pending!==false)throw Error('真实输入后的编辑器状态未确认');
    return {typed:true};
  }catch(error){
    error.diagnostic=sanitizeEditorDiagnostic({...lastDiagnostic,phase,characterIndex,pollCount,elapsedMs:Date.now()-started,characterElapsedMs:Date.now()-characterStarted,timedOut});throw error;
  }finally{await detachEditorDebugger(grant.tabId)}
}

async function clickTaskSend(message,sender){
  const grant=sendingGrant,deadline=Date.now()+8000;
  let acquired=false,attached=false,attempted=false,released=false,sameOperation=false;
  const route=value=>{try{const url=new URL(value);return url.origin==='https://www.douyin.com'&&/^\/user\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)?url.origin+url.pathname.replace(/\/$/,''):''}catch{return ''}};
  const target=route(grant?.task?.profileUrl);
  const assertActive=()=>{
    if(!grant||sendingGrant!==grant||grant.id!==message.taskId||grant.operationId!==message.operationId||sender?.tab?.id!==grant.tabId||(sender.frameId??0)!==0||!target||route(sender.url||sender.tab.url||'')!==target)throw Error('发送点击请求不属于当前已审核客户任务');
    if(cancelRequested)throw Error('任务已停止，未继续点击发送');
    if(Date.now()>=deadline)throw Error('发送按钮确认超过8秒，未继续点击');
  };
  const bounded=async operation=>{
    assertActive();let timer;
    try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('发送按钮确认超过8秒，未继续点击')),deadline-Date.now())})])}finally{clearTimeout(timer)}
  };
  const checkTab=async()=>{
    assertActive();const tab=await bounded(()=>chrome.tabs.get(grant.tabId));assertActive();
    if(tab.status!=='complete'||tab.pendingUrl||route(tab.url||'')!==target)throw Error('目标客户主页正在跳转或已变化，未继续点击发送');
  };
  const verify=async()=>{
    await checkTab();
    const response=await bounded(()=>chrome.tabs.sendMessage(grant.tabId,{type:'RX_VERIFY_TASK_SEND',task:grant.task}));
    assertActive();await checkTab();
    const point=response?.data;
    if(response?.error||point?.ready!==true||point.profileUrl!==target||point.identitySource!=='taskSendControl'||!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.y<0)throw Error(response?.error||'发送按钮或完整已审核草稿未确认');
    return point;
  };
  try{
    sameOperation=!!grant&&grant.id===message.taskId&&grant.operationId===message.operationId&&sender?.tab?.id===grant.tabId&&(sender.frameId??0)===0;
    if(sameOperation&&(grant.busy||grant.used))return {clicked:false,attempted:true,error:'本任务发送点击已在执行或已经使用，不会重复发送'};
    assertActive();
    if(Object.keys(message).some(key=>!['type','taskId','operationId'].includes(key)))throw Error('发送点击只接受当前任务标识，不接受坐标或自定义动作');
    grant.busy=true;acquired=true;
    if(debuggerTabs.has(grant.tabId))throw Error('目标页面仍有受控输入操作，未点击发送');
    const first=await verify();
    if(debuggerTabs.has(grant.tabId))throw Error('目标页面仍有受控输入操作，未点击发送');
    await bounded(()=>new Promise((resolve,reject)=>chrome.debugger.attach({tabId:grant.tabId},'1.3',()=>{
      const error=chrome.runtime.lastError;if(error){reject(Error('无法连接发送按钮：'+error.message));return}
      try{assertActive()}catch(error){chrome.debugger.detach({tabId:grant.tabId},()=>{void chrome.runtime.lastError});reject(error);return}
      attached=true;debuggerTabs.add(grant.tabId);resolve();
    })));
    assertActive();await checkTab();
    await bounded(()=>debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',x:first.x,y:first.y,button:'none'}));
    assertActive();
    const second=await verify();
    if(second.x!==first.x||second.y!==first.y||second.identitySource!==first.identitySource)throw Error('发送按钮位置或核对来源已变化，未点击');
    await checkTab();assertActive();
    await bounded(()=>{
      // Once mousePressed is dispatched, even a lost/error reply is uncertain.
      grant.used=true;grant.attempted=true;attempted=true;
      return debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mousePressed',x:second.x,y:second.y,button:'left',clickCount:1});
    });
    assertActive();
    await bounded(()=>debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseReleased',x:second.x,y:second.y,button:'left',clickCount:1}));
    released=true;
    assertActive();
    return {clicked:true,attempted:true};
  }catch(error){
    return {clicked:false,attempted:attempted||!!(sameOperation&&grant?.attempted),error:error.message||'发送按钮操作未确认'};
  }finally{
    if(attached&&attempted&&!released){
      // Release an uncertain pressed pointer outside the viewport. Moving first
      // also leaves pointer-captured controls; releasing in place can still click.
      let cleanupActive=true,timer;
      try{await Promise.race([(async()=>{
        await debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseMoved',x:-1,y:-1,button:'none',buttons:1});
        if(cleanupActive)await debuggerCommand(grant.tabId,'Input.dispatchMouseEvent',{type:'mouseReleased',x:-1,y:-1,button:'left',buttons:0,clickCount:0});
      })(),new Promise(resolve=>{timer=setTimeout(resolve,500)})])}catch{}finally{cleanupActive=false;clearTimeout(timer)}
    }
    if(attached)await detachEditorDebugger(grant.tabId);
    if(acquired)grant.busy=false;
  }
}
async function refreshQueue(){const c=await config();const data=await api('/api/outreach/queue',{account:c.account},c);await chrome.storage.local.set({queue:data.items||[],policy:data.policy||{},queueSummary:data.summary||null,queueAt:new Date().toISOString()});return data}
function isUnavailableConversationReceiver(error){
  return /^(?:Could not establish connection\. Receiving end does not exist\.?|Receiving end does not exist\.?|No tab with id: \d+\.?|The tab was closed\.?)$/.test(error?.message||'');
}
function receptionConnectionGuard(epoch,generation){
  try{
    if(epoch!==receptionConnectionEpoch)throw Error('页面重连已被停止，未继续操作');
    if(generation!==undefined)globalThis.RXAgent.assertGeneration(generation,'reception');
    if(globalThis.RXCoordinator)globalThis.RXCoordinator.assert('reception');
  }catch(error){error.paused=true;throw error}
}
function receptionPageUrl(tab){
  let url;try{url=new URL(tab?.url||'')}catch{throw Error('当前标签页尚未加载抖音页面，请稍后重试')}
  if(url.origin!=='https://www.douyin.com'||url.username||url.password)throw Error('仅允许连接抖音主页面，未注入脚本');
  if(tab.pendingUrl&&tab.pendingUrl!==tab.url||tab.status==='loading')throw Error('抖音页面正在导航，请加载完成后重试');
  return url.href;
}
async function receptionConnectionStep(operation,epoch,generation){
  receptionConnectionGuard(epoch,generation);
  let timer;const deadline=Date.now()+5000;
  const interrupted=new Promise((_,reject)=>{
    const check=()=>{
      try{receptionConnectionGuard(epoch,generation)}catch(error){reject(error);return}
      if(Date.now()>=deadline){reject(Error('接待页面连接确认超时，请刷新页面后重试'));return}
      timer=setTimeout(check,50);
    };check();
  });
  try{return await Promise.race([Promise.resolve().then(()=>{receptionConnectionGuard(epoch,generation);return operation()}),interrupted])}finally{clearTimeout(timer)}
}
async function ensureReceptionReady(tabId,message={}){
  if(!Number.isInteger(tabId)||tabId<0)throw Error('抖音标签页无效');
  const epoch=receptionConnectionEpoch,generation=globalThis.RXAgent?.stamp?.('reception');
  receptionConnectionGuard(epoch,generation);
  const pending=receptionConnections.get(tabId);
  if(pending){await pending;receptionConnectionGuard(epoch,generation);}
  // Deliberately do not cache readiness by tab id: a navigation/reload replaces
  // its document without changing that id. Every operation probes frame 0 anew.
  const operation=(async()=>{
    receptionConnectionGuard(epoch,generation);
    const initial=receptionPageUrl(await receptionConnectionStep(()=>chrome.tabs.get(tabId),epoch,generation));
    receptionConnectionGuard(epoch,generation);
    if(message.type==='RX_OPEN_CHAT'&&message.task?.profileUrl){
      const actual=new URL(initial),expected=new URL(message.task.profileUrl);
      if(actual.origin+actual.pathname.replace(/\/$/,'')!==expected.origin+expected.pathname.replace(/\/$/,''))throw Error('页面已切换到其他客户，未重连或打开会话');
    }
    const assertPage=async()=>{
      receptionConnectionGuard(epoch,generation);
      const current=receptionPageUrl(await receptionConnectionStep(()=>chrome.tabs.get(tabId),epoch,generation));
      receptionConnectionGuard(epoch,generation);
      if(current!==initial)throw Error('重连时页面已导航，请重新核对当前会话');
    };
    const probe=async()=>{
      await assertPage();
      const response=await receptionConnectionStep(()=>chrome.tabs.sendMessage(tabId,{type:'RX_RECEPTION_READY'},{frameId:0}),epoch,generation);
      await assertPage();
      if(response?.data?.ready!==true||typeof response.data.version!=='string')throw Error('页面接待脚本未确认版本，请刷新该抖音页面后重试');
      if(response.data.version!==chrome.runtime.getManifest().version)throw Error('抖音页面仍在使用旧版接待脚本（'+response.data.version+'），请刷新页面后重试');
      return response.data;
    };
    try{return await probe()}catch(error){
      const missing=/^(?:Could not establish connection\. Receiving end does not exist\.?|Receiving end does not exist\.?)$/.test(error?.message||'');
      if(!missing)throw error;
      await assertPage();
      if(!chrome.scripting?.executeScript){const unavailable=Error('当前页面未连接接待脚本，请刷新该抖音页面后重试');unavailable.conversationReceiverUnavailable=true;throw unavailable}
      await receptionConnectionStep(()=>chrome.scripting.executeScript({target:{tabId,frameIds:[0]},files:['content.js']}),epoch,generation);
      await assertPage();
      try{return await probe()}catch(retryError){
        if(/Receiving end does not exist|Could not establish connection/.test(retryError?.message||'')){const unavailable=Error('接待脚本重连尚未完成，请刷新该抖音页面后重试');unavailable.conversationReceiverUnavailable=true;throw unavailable}
        throw retryError;
      }
    }
  })();
  receptionConnections.set(tabId,operation);
  try{return await operation}finally{if(receptionConnections.get(tabId)===operation)receptionConnections.delete(tabId)}
}
async function sendTab(tabId,message,readAttempts=15){
  const max=message.type==='RX_SEND'?1:message.type==='RX_READ_CONVERSATION'&&readAttempts===1?1:15;
  for(let n=0;n<max;n++){try{
    let response;
    if(['RX_READ_CONVERSATION','RX_OPEN_CHAT'].includes(message.type))try{await ensureReceptionReady(tabId,message)}catch(error){if(message.type==='RX_READ_CONVERSATION'&&error.paused!==true)error.conversationRead=true;throw error}
    try{response=await chrome.tabs.sendMessage(tabId,message,{frameId:0})}catch(error){
      if(message.type==='RX_READ_CONVERSATION'&&error?.paused!==true&&isUnavailableConversationReceiver(error))error.conversationReceiverUnavailable=true;
      throw error;
    }
    if(!response)throw Error('页面未响应');if(response.error){const error=Error(response.error);error.paused=response.paused===true;error.conversationRead=message.type==='RX_READ_CONVERSATION';error.diagnostic=message.type==='RX_SEND'?sanitizeEditorDiagnostic(response.diagnostic):response.diagnostic||null;error.stage=response.stage||'';throw error}return response.data}catch(e){if(!/Receiving end does not exist|Could not establish connection|页面未响应/.test(e.message)||n===max-1)throw e;await new Promise(r=>setTimeout(r,500))}}
}
async function waitForPage(tabId){
  const deadline=Date.now()+25000;
  while(Date.now()<deadline){
    if(cancelRequested)throw Error('队列已停止，未触发发送');
    let tab;try{tab=await chrome.tabs.get(tabId)}catch{throw Error('客户主页标签页已关闭，未触发发送')}
    if(!/^https:\/\/www\.douyin\.com\//.test(tab.pendingUrl||tab.url||''))throw Error('客户主页跳转到非抖音页面，未触发发送');
    if(tab.status==='complete')return;
    await new Promise(r=>setTimeout(r,500));
  }
  throw Error('客户主页加载超过25秒，请检查网络、抖音登录状态后重新审核任务');
}
async function track(tabId,c){const {trackedTabs=[]}=await chrome.storage.local.get('trackedTabs');await chrome.storage.local.set({trackedTabs:[...trackedTabs.filter(x=>x.tabId!==tabId),{tabId,account:c.account,base:c.base}].slice(-20)})}
async function syncTab(tabId,c,readAttempts=15){
  const conversation=await sendTab(tabId,{type:'RX_READ_CONVERSATION'},readAttempts);
  if(!conversation.profileUrl)throw Error('会话缺少稳定客户主页，未上传');
  const result=await api('/api/conversation/import',{...conversation,account:c.account},c);
  await track(tabId,c);return {conversation,result};
}
async function syncCurrent(){const c=await config(),[tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});if(!/^https:\/\/www\.douyin\.com\//.test(tab?.url||''))throw Error('请切换到抖音客户会话标签页');const result=await syncTab(tab.id,c);await status('当前会话已同步，后台已更新跟进阶段');await refreshQueue();return result.result}
async function syncTracked(){
  const c=await config();if(!c.monitor)return;
  let syncStatus='';
  const {trackedTabs=[]}=await chrome.storage.local.get('trackedTabs');
  const tabs=await chrome.tabs.query({url:'https://www.douyin.com/*'});
  const active=tabs.filter(t=>t.active).map(t=>t.id);
  const ids=[...new Set([...active,...trackedTabs.filter(t=>t.account===c.account&&t.base===c.base).map(t=>t.tabId)])];
  for(const tabId of ids){if(!tabs.some(t=>t.id===tabId))continue;try{await syncTab(tabId,c,1)}catch(e){
    // A profile or conversation-list tab is not a failed send. Leave the queue
    // running so its task can open and verify the target chat itself.
    if(!e.paused&&(e.conversationRead||e.conversationReceiverUnavailable===true)){
      syncStatus='此标签页会话同步暂缓：'+e.message+(e.conversationReceiverUnavailable===true?' 请刷新该抖音页面后重试同步。':'');continue;
    }
    await status('会话同步暂停：'+e.message,{running:false});return;
  }}
  await chrome.storage.local.set({syncStatus,syncStatusAt:syncStatus?new Date().toISOString():''});
}
async function recover(beforeClaim=false){
  if(busy&&!beforeClaim)return;
  const {job}=await chrome.storage.local.get('job');if(!job)return;
  const c=await config();if(c.account!==job.account||c.base!==job.base)throw Error('有未结算任务，请先恢复原账号设置');
  await api('/api/outreach/result',{account:job.account,workerId:job.workerId,id:job.id,leaseToken:job.leaseToken,status:job.attempted?'unknown':'failed',attempted:!!job.attempted,error:job.attempted?'浏览器中断，发送结果未知，请人工核对':'浏览器中断，尚未触发发送'},c);
  await chrome.storage.local.remove('job');await status('已恢复中断任务，自动队列保持暂停',{running:false});
}
async function execute(taskId){
  if(busy)throw Error('已有任务处理中，请等待完成');busy=true;cancelRequested=false;
  let job,reported=false,stage='领取任务';
  try{
    await recover(true);const c=await config(),workerId=await worker();
    const claim=await api('/api/outreach/claim',{account:c.account,workerId,...(taskId?{taskId}:{})},c);
    if(!claim.task){await status(claim.reason||'暂无可执行任务，请在工作台检查审核、发送策略和限额');await refreshQueue();return {empty:true,retryAt:typeof claim.retryAt==='string'?claim.retryAt:'',reason:typeof claim.reason==='string'?claim.reason:''}}
    const task=claim.task;
    job={id:task.id,leaseToken:task.leaseToken,workerId,account:c.account,base:c.base,operationId:crypto.randomUUID(),attempted:false};
    await chrome.storage.local.set({job});await status('已领取任务，正在确认客户会话',{lastDiagnostic:null});
    const target=new URL(task.profileUrl);if(target.origin!=='https://www.douyin.com'||!/^\/user\/[A-Za-z0-9_-]+\/?$/.test(target.pathname))throw Error('任务客户主页地址不可信');
    stage='加载客户主页';
    const tab=await chrome.tabs.create({url:target.origin+target.pathname,active:true});job.tabId=tab.id;await chrome.storage.local.set({job});await track(tab.id,c);
    await status('客户主页已打开，正在等待页面加载');await waitForPage(tab.id);
    stage='打开私信会话';await status('正在等待主页私信入口并核对客户会话，请保持页面打开（最多45秒）');
    const openingTask={id:task.id,operationId:job.operationId,profileUrl:target.origin+target.pathname.replace(/\/$/,''),name:task.name};
    openingGrant={id:task.id,operationId:job.operationId,tabId:tab.id,task:openingTask,clicks:0,listClicks:0,closeClicks:0,postCloseMoves:0,busy:false};
    try{await sendTab(tab.id,{type:'RX_OPEN_CHAT',task:openingTask})}finally{openingGrant=null}
    stage='同步客户会话';await status('私信窗口已核对，正在同步消息');
    await syncTab(tab.id,c);
    if(cancelRequested)throw Error('队列已停止，未触发发送');
    stage='发送前后台复核';
    const preflight=await api('/api/outreach/preflight',{account:c.account,workerId,id:job.id,leaseToken:job.leaseToken},c);
    if(preflight?.deferred===true){
      reported=true;await chrome.storage.local.remove('job');
      await status('任务按发送策略延后：'+(preflight.reason||'等待发送条件恢复'));
      return {deferred:true,retryAt:typeof preflight.retryAt==='string'?preflight.retryAt:'',reason:typeof preflight.reason==='string'?preflight.reason:''};
    }
    if(!preflight?.task?.text)throw Error('任务已失效或待重新审核，未发送');
    if(preflight.task.id!==task.id||preflight.task.profileUrl!==task.profileUrl)throw Error('任务身份发生变化，暂停发送');
    if(cancelRequested)throw Error('队列已停止，未触发发送');
    stage='发送并核对回执';await status('会话身份已核对，正在执行审核后的消息');
    job.attempted=true;await chrome.storage.local.set({job});
    if(cancelRequested){job.attempted=false;throw Error('队列已停止，未触发发送')}
    const approvedTask={...preflight.task,operationId:job.operationId};
    typingGrant={id:job.id,operationId:job.operationId,tabId:tab.id,text:approvedTask.text,task:approvedTask,used:false};
    sendingGrant={id:job.id,operationId:job.operationId,tabId:tab.id,task:approvedTask,busy:false,used:false,attempted:false};
    const receipt=await sendTab(tab.id,{type:'RX_SEND',task:approvedTask});
    const attempted=receipt.attempted!==false;
    const resultStatus=receipt.status==='sent'&&receipt.messageId?'sent':receipt.status==='failed'&&!attempted?'failed':'unknown';
    await api('/api/outreach/result',{account:c.account,workerId,id:job.id,leaseToken:job.leaseToken,status:resultStatus,attempted,messageId:receipt.messageId||'',error:receipt.error||''},c);reported=true;
    await chrome.storage.local.remove('job');
    if(resultStatus!=='sent'){
      const diagnostic=sanitizeEditorDiagnostic(receipt.diagnostic);
      await status((resultStatus==='unknown'?'发送结果未知，不会自动重发：':'执行已暂停：')+(receipt.error||'请人工检查'),{running:false,lastDiagnostic:diagnostic?{stage,openStage:diagnostic.identityVersion===1?'conversation_identity':diagnostic.receiptVersion===1?'send_receipt':'editor_input',details:diagnostic,at:new Date().toISOString()}:null});return {status:resultStatus};
    }
    await status('消息已观察到发送回执，等待客户回复');
    try{await syncTab(tab.id,c)}catch(e){await status('发送有回执；回复同步暂缓：'+e.message)}
    return {status:'sent'};
  }catch(e){
    e.message=stage+'：'+e.message;
    if(job&&!reported){try{await api('/api/outreach/result',{account:job.account,workerId:job.workerId,id:job.id,leaseToken:job.leaseToken,status:job.attempted?'unknown':'failed',attempted:job.attempted,error:e.message});await chrome.storage.local.remove('job')}catch{}}
    await status('执行暂停：'+e.message,{running:false,lastDiagnostic:{stage,openStage:e.stage||'',details:e.diagnostic||null,at:new Date().toISOString()}});throw e;
  }finally{const grant=typingGrant;typingGrant=null;sendingGrant=null;if(grant)await detachEditorDebugger(grant.tabId);busy=false;try{await refreshQueue()}catch{}}
}
async function openTarget(taskId){const data=await refreshQueue(),item=data.items.find(x=>x.id===taskId);if(!item?.profileUrl)throw Error('任务客户主页不存在');const u=new URL(item.profileUrl);if(u.origin!=='https://www.douyin.com'||!/^\/user\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))throw Error('客户主页地址不可信');await chrome.tabs.create({url:u.origin+u.pathname,active:true});return {opened:true}}
async function schedule(c){await chrome.alarms.create(HEARTBEAT,{periodInMinutes:1});if(c.monitor)await chrome.alarms.create(ALARM,{periodInMinutes:1});else{const {running}=await chrome.storage.local.get('running');if(!running)await chrome.alarms.clear(ALARM)}}
chrome.runtime.onMessage.addListener((m,s,reply)=>{
  (async()=>{
    if(m.type==='RX_TYPE_TASK_EDITOR')return typeTaskEditor(m,s);
    if(m.type==='RX_CLICK_TASK_SEND')return clickTaskSend(m,s);
    if(m.type==='RX_CLICK_PROFILE_ENTRY')return clickProfileEntry(m,s);
    if(m.type==='RX_CLICK_CONVERSATION_ENTRY')return clickConversationEntry(m,s);
    if(m.type==='RX_CLICK_IM_CLOSE')return clickImClose(m,s);
    if(m.type==='save'){
      if(busy)throw Error('任务处理中，请完成后修改设置');
      const c=normalizeConfig(m.config),old=await config(),{job}=await chrome.storage.local.get('job');
      if(job)throw Error('存在未结算任务，请先点击刷新恢复任务后再改设置');
      await api('/api/outreach/queue',{account:c.account},c);
      await chrome.storage.local.set({config:c,running:false,queue:[],policy:{},queueSummary:null,queueAt:'',...(old.account!==c.account||old.base!==c.base?{trackedTabs:[],syncStatus:'',syncStatusAt:''}:{})});await schedule(c);await refreshQueue();await status('设置已验证保存；自动队列处于停止状态');await heartbeat().catch(()=>{});return {saved:true};
    }
    if(m.type==='sync')return syncCurrent();
    if(m.type==='queue'||m.type==='followups'){await recover();return refreshQueue()}
    if(m.type==='execute')return execute(m.taskId);
    if(m.type==='open')return openTarget(m.taskId);
    if(m.type==='start'){
      const c=await config();if(c.mode!=='auto')throw Error('请先选择自动模式并保存设置');await recover();const data=await refreshQueue();if(!data.policy.enabled)throw Error('工作台发送策略尚未开启，请先在后台设置');
      await chrome.storage.local.set({running:true});await chrome.alarms.create(ALARM,{periodInMinutes:1});await status('自动队列已启动；每分钟同步回复并尝试一个已审核任务');return {running:true};
    }
    if(m.type==='stop'){receptionConnectionEpoch++;cancelRequested=true;await chrome.storage.local.set({running:false});const {job}=await chrome.storage.local.get('job');if(busy&&job?.tabId!==undefined&&job?.operationId){try{await chrome.tabs.sendMessage(job.tabId,{type:'RX_CANCEL_TASK',taskId:job.id,operationId:job.operationId})}catch{}}await schedule(await config());await status(busy?'队列已停止；未发送的任务将中止，已点击发送的任务仍核对回执':'自动队列已停止');return {running:false}}
    throw Error('不支持的操作');
  })().then(data=>reply({data})).catch(e=>reply({error:e.message,...(m.type==='RX_TYPE_TASK_EDITOR'?{diagnostic:sanitizeEditorDiagnostic(e.diagnostic)}:{})}));return true;
});
chrome.alarms.onAlarm.addListener(a=>{if(a.name===HEARTBEAT){heartbeat().catch(()=>{});return}if(a.name!==ALARM||busy)return;(async()=>{await recover();await syncTracked();const c=await config(),{running}=await chrome.storage.local.get('running');if(running&&c.mode==='auto')await execute();else await refreshQueue()})().catch(e=>status('跟进暂停：'+e.message,{running:false}))});
chrome.runtime.onInstalled.addListener(()=>{chrome.storage.local.set({running:false}).then(()=>config()).then(schedule)});
chrome.runtime.onStartup.addListener(()=>{chrome.storage.local.set({running:false}).then(()=>recover()).then(()=>config()).then(schedule).catch(e=>status('需要处理：'+e.message,{running:false}))});
