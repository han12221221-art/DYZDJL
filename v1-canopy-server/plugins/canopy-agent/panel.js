'use strict';
const $=id=>document.getElementById(id);
$('plugin-version').textContent=chrome.runtime.getManifest().version;
let currentView='status',latest=null,waiting=false;
async function control(type,values={}){
  const response=await chrome.runtime.sendMessage({rxAgent:1,module:'control',message:{type,...values}});
  if(response?.error)throw Error(response.error);if(!response?.data)throw Error('后台尚未返回有效状态，请稍后重试');return response.data;
}
function view(name){
  currentView=name;
  for(const button of document.querySelectorAll('[data-view]'))button.classList.toggle('active',button.dataset.view===name);
  $('status-view').hidden=name!=='status';$('settings-view').hidden=name!=='settings';$('module-view').hidden=!['collect','reception'].includes(name);
  if(['collect','reception'].includes(name)){
    if(!latest?.paired){view('settings');$('pair-status').textContent='请先配对设备，再开始采集或智能接待。';return}
    const src='modules/'+name+'/popup.html';
    if($('module-frame').getAttribute('src')!==src)$('module-frame').setAttribute('src',src);
    $('module-description').textContent=name==='collect'?'关键词与筛选条件在此设置；操作页面期间智能接待等待。':'执行工作台审核任务；采集轮间空闲时才操作客户页面。初始为手动模式。';
  }
}
function render(state){
  latest=state;
  $('account-label').textContent=state.paired?state.account+' · '+state.deviceMark:'尚未绑定运营账号';
  const phases={idle:'未启动',running:state.collect.waiting?'轮间等待':'采集中',stopping:'停止确认中',stopped:'已暂停',completed:'已完成',error:'异常暂停'};
  $('collect-state').textContent=phases[state.collect.phase]||state.collect.phase;
  $('collect-detail').textContent=state.collect.message;
  $('reception-state').textContent=state.reception.running?'队列已开启':'自动已停止';
  $('reception-detail').textContent=state.reception.status;
  $('queue-count').textContent=state.reception.queueCount;
  $('receipt-state').textContent=state.reception.pendingReceipt?'存在待核对回执':'';
  renderQualification(state.qualification);
  const owner=state.coordinator.owner;
  $('coord-state').textContent=state.coordinator.blockedReason||(!owner?'当前空闲；等待人工启动或云端审核任务。':owner.module==='collect'?'采集模块持有操作权；智能接待等待。':'智能接待持有操作权；采集恢复前等待。');
  if(document.activeElement!==$('base'))$('base').value=state.base;
  if(document.activeElement!==$('deviceMark')&&!$('deviceMark').value)$('deviceMark').value=state.deviceMark;
  $('workbench-link').href=state.base+'/#outreach';$('plugins-link').href=state.base+'/#plugins';
}
function renderQualification(value){
  const q=value&&typeof value==='object'?value:null;
  const statuses={idle:'等待核验',pending:'待核验',checking:'核验中',running:'核验中',waiting:'等待操作权',paused:'核验已暂停',error:'核验异常',complete:'本轮核验完成',completed:'本轮核验完成'};
  const count=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?String(Math.floor(value)):'—';
  const timestamp=value=>{const time=typeof value==='number'&&value>0?value:typeof value==='string'&&value.trim()?Date.parse(value):NaN;return Number.isFinite(time)?new Date(time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):''};
  const detail=(id,text)=>{const node=$(id);node.textContent=text;node.hidden=!text};
  $('qualification-card').dataset.status=q?.status||'unknown';
  $('qualification-state').textContent=q?(statuses[q.status]||'核验状态待核对'):'尚未取得状态';
  $('qualification-reason').textContent=q?.reason||'等待后台返回核验状态。';
  for(const field of ['processed','normal','peer','skipped'])$('qualification-'+field).textContent=count(q?.[field]);
  detail('qualification-pending',q&&count(q.pending)!=='—'?'待核验 '+count(q.pending)+' 位':'');
  const results={normal:'正常通过',peer:'识别同行',needs_review:'需人工核验',error:'核验异常'};
  const result=typeof q?.lastStatus==='string'?q.lastStatus.trim():'';
  const resultLabel=result?(Object.hasOwn(results,result)?results[result]:'结论待核对'):'';
  const resultReason=typeof q?.lastReason==='string'?q.lastReason.trim():'';
  $('qualification-last-result').hidden=!resultLabel&&!resultReason;
  $('qualification-last-result').dataset.result=result;
  detail('qualification-last-status',resultLabel);
  detail('qualification-last-reason',resultReason);
  const last=timestamp(q?.lastAt),next=timestamp(q?.nextAt);
  detail('qualification-last',last?'最近处理 '+last+'（北京）':'');
  detail('qualification-next',next?'下一次检查 '+next+'（北京）':'');
}
async function refresh(){try{render(await control('state'))}catch(e){$('global-status').textContent=e.message}}
for(const button of document.querySelectorAll('[data-view]'))button.addEventListener('click',()=>view(button.dataset.view));
window.addEventListener('message',event=>{if(event.source===$('module-frame').contentWindow&&event.origin===location.origin&&event.data?.rxAgentUI===1)$('global-status').textContent=String(event.data.error||'模块操作已暂停');});
$('refresh').addEventListener('click',refresh);
$('pause-all').addEventListener('click',async()=>{
  if(waiting)return;waiting=true;$('pause-all').disabled=true;
  try{const result=await control('pause-all');$('global-status').textContent=result.pendingReceipt?'自动任务已暂停；已点击发送的任务仍核对回执，请勿重复发送。':'自动任务已暂停，正在核对采集停止状态。';await refresh()}
  catch(e){$('global-status').textContent=e.message}finally{waiting=false;$('pause-all').disabled=false}
});
$('pair-form').addEventListener('submit',async event=>{
  event.preventDefault();if(waiting)return;waiting=true;$('pair-submit').disabled=true;$('pair-status').textContent='正在绑定设备…';
  try{await control('pair',{base:$('base').value.trim(),code:$('code').value.trim(),deviceMark:$('deviceMark').value.trim()});$('code').value='';$('pair-status').textContent='配对成功，自动任务保持停止。请核对抖音运营账号后启动。';$('module-frame').removeAttribute('src');await refresh();view('status')}
  catch(e){$('pair-status').textContent=e.message}finally{waiting=false;$('pair-submit').disabled=false}
});
(async()=>{await refresh();if(!latest?.paired)view('settings')})();
setInterval(()=>{if(!document.hidden&&!waiting)refresh()},2500);
