'use strict';
const $=id=>document.getElementById(id);
let token=sessionStorage.getItem('leadsAdmin')||'', state=null;
let leadStatusFilter='',refreshRevision=0;
let settingsLoaded=false, editRevision=0, saving=false;
let recheckLoaded=false;
const saveStatus=(text,error=false)=>{ $('saveStatus').textContent=text; $('saveStatus').className=error?'error':''; };
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const api=async(path,method='GET',data)=>{const res=await fetch(path,{method,headers:{Authorization:`Bearer ${token}`,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):undefined});const out=await res.json();if(!res.ok)throw Error(out.error||`HTTP ${res.status}`);return out;};
const notice=(msg,error=false)=>{ $('notice').textContent=msg; $('notice').className=error?'error':''; };
const inlineStatus=(id,msg,error=false)=>{const el=$(id);el.textContent=msg;el.className=error?'error':'';};
async function refresh(){const revision=++refreshRevision;const params=[leadStatusFilter?'status='+encodeURIComponent(leadStatusFilter):'',$('taskFilter').value?'tasks=unverified':''].filter(Boolean);
  const next=await api('/api/state'+(params.length?'?'+params.join('&'):''));if(revision!==refreshRevision)return;state=next;render();$('status').textContent='本机已连接';}
function showOperations(){
  const r=state.runtime||{},s=state.settings,counts=state.counts;
  const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'暂无记录';
  const warning=!r.online||r.error||s.outreachPaused||r.stopped||r.version!==r.serverVersion||r.status==='扫描已逾期';
  const detail=!r.online?'工作台在线，浏览器插件尚未连接或已离线。请在已安装插件的浏览器核对版本与连接状态。':
    r.version!==r.serverVersion?'重新加载插件并刷新相关页面后再运行。':
    s.outreachPaused?s.outreachPause?.reason:r.error||r.detail;
  $('runtime').innerHTML=`<div class="healthTitle"><h2>运行状态</h2><span class="${warning?'warn':'good'}">${escape(r.status||'等待连接')}</span></div>
    <div class="statusLine"><small>插件 ${escape(r.version?'v'+r.version:'未连接')}</small><small>上次心跳 ${date(r.at)}</small><small>最近视频 ${date(r.lastVideoAt)}</small></div>
    <div class="statusLine"><small>下次检查 ${!s.autoScan?'定时关闭':r.stopped||!r.online?'等待插件恢复':r.scanning?'本轮结束后检查':r.nextScanAt?date(r.nextScanAt):'等待调度'}</small>
    <small>待执行 ${counts.queued||0} 项，含首信 ${counts.firstQueued||0} 条</small>
    <small>正在监听 ${r.online&&!r.stopped?r.watches||0:0} 个会话</small></div>
    ${detail?`<p class="${warning?'explain':'hint'}">${escape(detail)}</p>`:''}
    ${r.online&&r.unwatched?`<p class="hint">另有 ${Number(r.unwatched)} 个保存的会话未检测到监听。可在插件的高级工具恢复，未监听期间请核对平台收件箱。</p>`:''}`;
  const first=counts.first||{};
  const cards=['页面已回显','人工已确认','历史完成','历史未核实','未执行','未核实','待核实','失败待复核'];
  $('delivery').innerHTML=`<div class="healthTitle"><h2>首信结果</h2><button type="button" class="secondary" id="openReviews">查看待核实首信</button></div>
    <div class="deliveryGrid">${cards.map(k=>`<div class="${/核实|复核|未执行/.test(k)?'checkValue':''}"><small>${k}</small><strong>${first[k]||0}</strong></div>`).join('')}</div>
    <p class="hint">页面回显表示在聊天窗口看到了消息，客户是否收到或已读需另行核实。旧版超时记录单独列出，不会自动重发。</p>`;
  $('openReviews').onclick=async()=>{$('taskFilter').value='unverified';document.querySelector('nav [data-tab="activity"]').click();await refresh().catch(e=>notice(e.message,true));};
}
function render(){
  showOperations();
  const s=state.settings;
  if(s.outreachPaused)notice(`${s.outreachPause?.reason||'平台提示限制'}。发送已暂停。`);
  if(s.scoringVersion!==2||![30,90,180].includes(s.videoDays)||![30,90,180].includes(s.commentDays))saveStatus('后台尚未加载新版评分和时间规则，请重启后台后刷新页面',true);
  if(s.recheckVersion!==1)inlineStatus('recheckStatus','后台尚未加载复查设置；请先重启工作台后台并刷新网页。',true);
  if(s.resetVersion!==1)inlineStatus('resetStatus','重置功能尚未生效：后台仍在运行旧版本。请先重启工作台后台并刷新网页。',true);
  const counts={全部:state.counts.all,待分析:state.counts.analysis,待触达:state.counts.ready,合作候选:state.counts.partners||0,待复核入队:state.counts.review||0,已拦截:state.counts.blocked||0,人工接管:state.counts.handoff};
  $('counts').innerHTML=Object.entries(counts).map(([k,v])=>`<button type="button" class="count${leadStatusFilter===(k==='全部'?'':k)?' active':''}" data-status="${k==='全部'?'':k}" aria-pressed="${leadStatusFilter===(k==='全部'?'':k)}"><strong>${v}</strong>${k}</button>`).join('');
  if(!recheckLoaded){$('recheckForm').elements.keywordRecheckDays.value=s.keywordRecheckDays??5;$('recheckForm').elements.seedRecheckDays.value=s.seedRecheckDays??3;recheckLoaded=true;}
  const selected=$('leadTypeFilter').value;const shown=state.leads.filter(x=>(!leadStatusFilter||leadStatusFilter==='已拦截'||x.status===leadStatusFilter)&&(!selected||(selected==='未分类'?!x.lead_type:x.lead_type===selected)));
  $('leadList').innerHTML=shown.length?shown.map(x=>`<div class="item"><div class="item-head"><strong>${escape(x.name||'未命名客户')}</strong><span class="badge">${escape(x.lead_type||'未分类')} · ${escape(x.status)}${x.score===null?'':` · ${x.score}分`}</span></div><p>${escape(x.comment)}</p><small class="queueLine">${escape(x.reviewReason||x.queued||(['待触达','合作候选'].includes(x.status)?'尚未排队':x.status))}</small><small>视频：${escape(x.video_title||'未记录')}　发布：${escape(x.video_date||x.video_time_raw||'未识别')}　来源：${escape(x.discovery_source||'未记录')}</small>${x.comment_score?`<small>评论判分：${escape(x.comment_score.summary)}</small>`:''}<small>评论日期：${escape(x.comment_time_raw||x.comment_date||'未识别')}　页面 IP：${escape(x.ip||'未显示')}　账号：${escape(x.account)}　${escape(x.reason||'')}</small><small><a href="${escape(x.profile_url)}" target="_blank" rel="noopener">客户主页</a>${x.video_url?`　<a href="${escape(x.video_url)}" target="_blank" rel="noopener">来源视频</a>`:''}</small><div><button data-action="classify" data-id="${x.id}" class="secondary">重新分析</button>${!x.queued&&['待触达','合作候选','待复核入队'].includes(x.status)?`<button data-action="queue" data-id="${x.id}">${x.status==='待复核入队'?'复核话术并入队':'加入发送队列'}</button>`:''}${!x.queued&&['待触达','合作候选'].includes(x.status)?`<button data-action="test-one" data-id="${x.id}" class="secondary">只测试此人（5分钟）</button>`:''}<button data-action="messages" data-id="${x.id}" class="secondary">对话记录</button><button data-action="handoff" data-id="${x.id}" class="secondary">人工接管</button></div></div>`).join(''):`<p class="hint">暂无${escape(leadStatusFilter||'符合条件的')}线索</p>`;
  $('taskList').innerHTML=state.tasks.length?state.tasks.map(x=>{
    const uncertain=['待核对','失败','未核实','未执行'].includes(x.status)||x.delivery==='历史未核实';
    const retry=!x.kind.startsWith('AI回复')&&!(x.kind==='关注'&&x.delivery==='历史未核实');
    return `<div class="item"><strong>${escape(x.kind)}</strong> <span class="badge">${escape(x.delivery||x.status)}</span>
      <small>${x.profile_url?`<a href="${escape(x.profile_url)}" target="_blank" rel="noopener">${escape(x.name||'核实主页')}</a> · `:''}${escape(x.updated_at)} · ${escape(x.reason||'')}</small>
      ${uncertain?`<div><button data-review="已发送" data-id="${x.id}">人工确认已完成</button>
      ${retry?`<button data-review="确认未发送" data-id="${x.id}" class="secondary">确认未执行，重新入队</button>`:''}
      <button data-review="取消" data-id="${x.id}" class="secondary">取消</button></div>`:''}</div>`;
  }).join(''):'<p class="hint">暂无符合条件的任务</p>';
  $('eventList').innerHTML=state.events.length?state.events.map(x=>`<div class="item"><strong>${escape(x.type)}</strong><small>${escape(x.created_at)} · ${escape(x.detail)}</small></div>`).join(''):'<p class="hint">暂无记录</p>';
  if(!settingsLoaded){const form=$('settingsForm');for(const name of ['service','keywords','seedUrls','firstMessage','approvedFacts','commentScoringRules','mechanicalLexicon','civilLexicon','sendFrom','sendTo','minScore','commentDays','videoDays','scanHours'])form.elements[name].value=s[name]??'';form.elements.autoOutreach.checked=s.autoOutreach;form.elements.autoReply.checked=s.autoReply;form.elements.autoScan.checked=s.autoScan;form.elements.outsideSichuanZero.checked=s.outsideSichuanZero===true;settingsLoaded=true;}
  $('deepseekKey').placeholder=s.hasDeepseekKey?'已配置 DeepSeek Key（输入新值可替换）':'粘贴 DeepSeek API Key';$('pushToken').placeholder=s.pushToken?'已配置 PushPlus Token（输入新值可替换）':'PushPlus Token';
}
async function run(fn){try{await fn();await refresh();notice('已完成');}catch(e){notice(e.message,true);}}
$('taskFilter').onchange=()=>refresh().catch(e=>notice(e.message,true));
$('loginButton').onclick=async()=>{token=$('adminToken').value.trim();try{await refresh();sessionStorage.setItem('leadsAdmin',token);$('adminToken').value='';$('login').hidden=true;$('workspace').hidden=false;$('loginError').textContent='';}catch(e){$('loginError').textContent=e.message;}};
if(token){refresh().then(()=>{$('login').hidden=true;$('workspace').hidden=false;}).catch(()=>sessionStorage.removeItem('leadsAdmin'));}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('active',x===b));document.querySelectorAll('.tab').forEach(x=>x.hidden=x.id!==b.dataset.tab);if(b.dataset.tab==='activity')$('refreshScans').click();if(b.dataset.tab==='settings')api('/api/credentials').then(x=>$('extensionToken').value=x.extension).catch(e=>notice(e.message,true));});
async function saveAllSettings(){
  if(saving)return;
  saving=true;const revision=editRevision,f=$('settingsForm');
  const secrets=[['deepseekKey',$('deepseekKey').value.trim()],['pushToken',$('pushToken').value.trim()]];
  $('saveSettingsTop').disabled=true;$('applyConfirmedPreset').disabled=true;saveStatus('正在保存…');
  try{
    const running=(await api('/api/state')).settings;
    if(running.scoringVersion!==2||![30,90,180].includes(running.videoDays)||![30,90,180].includes(running.commentDays))throw Error('后台尚未加载新版评分和时间规则，请重启后台后再保存');
    if(new Set(f.elements.keywords.value.split(/[，,\r\n]/).map(x=>x.trim()).filter(Boolean)).size>40)throw Error('搜索关键词最多保存 40 个，请减少后再保存');
    await api('/api/settings','POST',{service:f.elements.service.value,keywords:f.elements.keywords.value,seedUrls:f.elements.seedUrls.value,firstMessage:f.elements.firstMessage.value,approvedFacts:f.elements.approvedFacts.value,commentScoringRules:f.elements.commentScoringRules.value,mechanicalLexicon:f.elements.mechanicalLexicon.value,civilLexicon:f.elements.civilLexicon.value,sendFrom:f.elements.sendFrom.value,sendTo:f.elements.sendTo.value,videoDays:Number(f.elements.videoDays.value),autoScan:f.elements.autoScan.checked,scanHours:Number(f.elements.scanHours.value),commentDays:Number(f.elements.commentDays.value),minScore:Number(f.elements.minScore.value),autoOutreach:f.elements.autoOutreach.checked,autoReply:f.elements.autoReply.checked,outsideSichuanZero:f.elements.outsideSichuanZero.checked});
    for(const [key,value] of secrets){if(!value)continue;await api('/api/secret','POST',{key,value});if($(key).value.trim()===value)$(key).value='';}
    await refresh();
    const held=state.counts.review||0;
    saveStatus(revision!==editRevision?'已保存，仍有新修改未保存':held?'已保存，'+held+' 条旧候选待复核入队':'已保存到本机');
    notice(held?'请在线索概况中复核旧候选，本次没有自动补发。':'设置已保存到本机，刷新页面后仍会保留。');
  }catch(error){saveStatus(`保存未完成：${error.message}`,true);notice(error.message,true);}
  finally{saving=false;$('saveSettingsTop').disabled=false;$('applyConfirmedPreset').disabled=false;}
}
async function applyConfirmedPreset(){
  if(saving)return;
  saving=true;$('applyConfirmedPreset').disabled=true;$('saveSettingsTop').disabled=true;saveStatus('正在录入已确认配置…');
  try{
    const running=(await api('/api/state')).settings;
    if(running.presetVersion!==1)throw Error('后台尚未加载一键录入功能，请重启后台后刷新页面');
    const result=await api('/api/settings/apply-preset','POST',{});
    for(const name of ['service','keywords','seedUrls','firstMessage','approvedFacts','commentScoringRules','mechanicalLexicon','civilLexicon','sendFrom','sendTo','minScore','commentDays','videoDays','scanHours'])$('settingsForm').elements[name].value=result.settings[name]??'';
    for(const name of ['autoOutreach','autoReply','autoScan'])$('settingsForm').elements[name].checked=result.settings[name];
    $('recheckForm').elements.keywordRecheckDays.value=result.settings.keywordRecheckDays??5;$('recheckForm').elements.seedRecheckDays.value=result.settings.seedRecheckDays??3;
    $('deepseekKey').value='';$('pushToken').value='';
    state.settings=result.settings;settingsLoaded=true;editRevision++;render();
    saveStatus('已录入并保存已确认配置');notice('已恢复全部已确认设置及连接凭据，无需再点保存。');
  }catch(error){saveStatus('录入未完成：'+error.message,true);notice(error.message,true);}
  finally{saving=false;$('applyConfirmedPreset').disabled=false;$('saveSettingsTop').disabled=false;}
}
$('applyConfirmedPreset').onclick=applyConfirmedPreset;
$('settingsForm').onsubmit=e=>{e.preventDefault();saveAllSettings();};
$('saveSettingsTop').onclick=()=>{$('settingsForm').requestSubmit();};
$('settings').addEventListener('input',()=>{editRevision++;saveStatus('有未保存修改');});
$('saveDeepseek').onclick=()=>run(async()=>{await api('/api/secret','POST',{key:'deepseekKey',value:$('deepseekKey').value.trim()});$('deepseekKey').value='';});
$('savePush').onclick=()=>run(async()=>{await api('/api/secret','POST',{key:'pushToken',value:$('pushToken').value.trim()});$('pushToken').value='';});
$('testPush').onclick=async()=>{try{await api('/api/notify/test','POST',{});await refresh();notice('测试提醒请求已提交，请在手机微信查看。');}catch(e){notice(e.message,true);}};
$('testDeepseek').onclick=()=>run(async()=>{const result=await api('/api/ai/test','POST',{});if(result.ok!==true)throw Error('模型返回内容异常');});
$('copyExtension').onclick=()=>navigator.clipboard.writeText($('extensionToken').value).then(()=>notice('扩展令牌已复制'));
$('leadList').onclick=e=>{const b=e.target.closest('button[data-action]');if(!b)return;run(async()=>{const id=b.dataset.id;if(b.dataset.action==='test-one')await api(`/api/test-one/${id}`,'POST',{});if(b.dataset.action==='classify')await api(`/api/classify/${id}`,'POST',{});if(b.dataset.action==='queue'){
    const lead=state.leads.find(l=>l.id===id);
    if(!lead||!confirm(`请核对客户 ${lead.name||'未命名'} 和以下首信内容。\n\n${state.settings.firstMessage}\n\n确认后加入真实任务队列。`))return;
    await api(`/api/queue/${id}`,'POST',{firstMessage:state.settings.firstMessage});
  }if(b.dataset.action==='handoff')await api(`/api/handoff/${id}`,'POST',{});if(b.dataset.action==='messages'){const rows=await api(`/api/messages/${id}`);alert(rows.map(x=>`${x.role}: ${x.text}`).join('\n\n')||'尚无对话');}});};
$('taskList').onclick=e=>{
  const b=e.target.closest('button[data-review]');if(!b)return;
  const decision=b.dataset.review,firstMessage=state.settings.firstMessage;
  const action=decision==='确认未发送'?`重新加入队列。自动触达开启后可执行真实操作，当前首信为\n\n${firstMessage}`:`将此任务标记为“${decision}”`;
  if(!confirm(`请先在抖音核对结果。确认要${action}？`))return;
  run(()=>api(`/api/review-task/${b.dataset.id}`,'POST',{decision,firstMessage}));
};
setInterval(()=>{if(!$('workspace').hidden)refresh().catch(()=>{$('status').textContent='连接中断';});},15000);

$('leadTypeFilter').onchange=()=>{if(state)render();};
$('recheckForm').onsubmit=async e=>{e.preventDefault();if(state?.settings?.recheckVersion!==1){inlineStatus('recheckStatus','后台尚未加载复查时间设置，请重启后台后刷新页面',true);return;}const f=$('recheckForm'),keywordRecheckDays=Number(f.elements.keywordRecheckDays.value),seedRecheckDays=Number(f.elements.seedRecheckDays.value);if(![keywordRecheckDays,seedRecheckDays].every(x=>Number.isInteger(x)&&x>=1&&x<=365)){inlineStatus('recheckStatus','复查间隔请输入1至365天的整数',true);return;}inlineStatus('recheckStatus','正在保存…');try{await api('/api/settings','POST',{keywordRecheckDays,seedRecheckDays});await refresh();inlineStatus('recheckStatus','复查时间已保存');}catch(error){inlineStatus('recheckStatus','保存失败：'+error.message,true);}};
$('resetCollected').onclick=async()=>{if(state?.settings?.resetVersion!==1){inlineStatus('resetStatus','重置功能尚未生效：请重启工作台后台并刷新网页。',true);return;}const count=state?.counts?.all??0;if(!confirm(`即将清空 ${count} 条线索及关联任务、对话、视频扫描历史和最近记录。后台会先备份数据库，设置与连接凭据保留。请确认已在插件中点“停止运行”。确定重置吗？`)){inlineStatus('resetStatus','已取消重置，数据未改变。');return;}const button=$('resetCollected');button.disabled=true;inlineStatus('resetStatus','正在备份数据库并重置，请稍候…');try{const result=await api('/api/reset-collected','POST',{confirmation:'清空全部采集数据'});leadStatusFilter='';$('leadTypeFilter').value='';await refresh();inlineStatus('resetStatus',`已重置 ${result.counts.leads} 条线索；备份：${result.backup}`);}catch(error){inlineStatus('resetStatus','重置失败：'+error.message,true);}finally{button.disabled=false;}};
$('refreshScans').onclick=async()=>{try{const rows=await api('/api/scans');const sourceTotals=new Map();for(const row of rows){const name=row.source||'未记录来源';const a=sourceTotals.get(name)||{videos:0,newLeads:0,useful:0};a.videos++;a.newLeads+=row.totalCreated||0;a.useful+=row.useful||0;sourceTotals.set(name,a);}const summary=[...sourceTotals].map(([name,a])=>`<div class="item"><strong>${escape(name)}</strong><small>已记录 ${a.videos} 个视频 · 累计新增 ${a.newLeads} 条 · 当前候选 ${a.useful} 条</small></div>`).join('');$('scanList').innerHTML=rows.length?'<h3>来源效果（当前显示的视频）</h3>'+summary+'<h3>视频明细</h3>'+rows.map(x=>`<div class="item"><strong>${escape(x.title||'未识别标题')}</strong> <span class="badge">${escape(x.status)}</span><small>${escape(x.source)} · 发布 ${escape(x.published||'未识别')} · 上次检查 ${escape(new Date(x.lastAt).toLocaleString('zh-CN'))}</small><p>本次识别 ${x.found} 条，新增 ${x.created} 条；当前候选 ${x.useful} 条。${escape(x.reason)}${x.rounds?' · 翻阅 '+Number(x.rounds)+' 轮，展开 '+Number(x.expanded||0)+' 处回复，切换滚动区域 '+Number(x.switched||0)+' 次':''}${x.workflow?` · ${escape(x.workflow)}${x.workflow==='处理完成'?(x.resultVersion===41?' · 本轮有回显或人工确认的首信 '+Number(x.firstMessagesDone||0)+' 条，未执行或未核实 '+Number(x.firstMessagesUnknown||0)+' 条':' · 旧版记录未区分回执'):''}`:''}${x.nextCheckAt?' · 本来源可复查时间 '+escape(new Date(x.nextCheckAt).toLocaleString('zh-CN')):''}</p><a href="${escape(x.url)}" target="_blank" rel="noopener">查看视频</a></div>`).join(''):'<p>新版插件完成扫描后，这里会显示视频记录。</p>';}catch(e){notice(e.message,true);}};

$('stopSingleTest').onclick=()=>run(()=>api('/api/test-stop','POST',{}));

$('counts').onclick=async e=>{const b=e.target.closest('button[data-status]');if(!b)return;leadStatusFilter=b.dataset.status;$('leadTypeFilter').value='';render();try{await refresh();}catch(error){notice('筛选加载失败：'+error.message,true);}};

let replyTestHistory=[],replyTestBusy=false,replyTestEnded=false;
$('replyTestForm').onsubmit=async e=>{
 e.preventDefault();if(replyTestBusy||replyTestEnded)return;
 const question=$('replyTestQuestion').value.trim();if(!question)return;
 replyTestBusy=true;$('replyTestSend').disabled=true;$('replyTestReset').disabled=true;$('replyTestStatus').textContent='AI正在回复…';
 try{
  const running=(await api('/api/state')).settings;
  if(running.replyTestVersion!==1)throw Error('后台尚未加载AI回复测试，请重启后台后刷新页面');
  const result=await api('/api/reply-test','POST',{question,history:replyTestHistory});
  $('replyTestLog').innerHTML+=`<div class="item"><strong>模拟客户</strong><p>${escape(question)}</p><strong>${result.handoff?'建议转人工':'AI回复'}</strong><p>${escape(result.handoff?result.reason:result.reply)}</p><small>判断依据：${escape(result.reason)} · 模型：${escape(result.model)}</small></div>`;
  if(!result.handoff)replyTestHistory.push({role:'customer',text:question},{role:'assistant',text:result.reply});
  replyTestEnded=result.handoff||result.round>=15;
  $('replyTestQuestion').value='';$('replyTestStatus').textContent=`已回复${result.round} / 15轮。${result.notice||''}${result.handoff?'本轮建议转人工。':''}${replyTestEnded?'点击“开始新测试”可重试。':''}`;
 }catch(error){$('replyTestStatus').textContent='测试失败：'+error.message;}
 finally{replyTestBusy=false;$('replyTestSend').disabled=replyTestEnded;$('replyTestReset').disabled=false;}
};
$('replyTestReset').onclick=()=>{if(replyTestBusy)return;replyTestHistory=[];replyTestEnded=false;$('replyTestLog').innerHTML='';$('replyTestQuestion').value='';$('replyTestStatus').textContent='已回复0 / 15轮';$('replyTestSend').disabled=false;};
