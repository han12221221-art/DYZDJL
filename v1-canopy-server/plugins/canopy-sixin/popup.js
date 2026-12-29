const $=id=>document.getElementById(id);
let saved='',waiting=false,queueItems=[],queuePolicy={},visibleLimit=30;
const fields=['base','token','account','mode','monitor'];
const snapshot=()=>Object.fromEntries(fields.map(k=>[k,k==='monitor'?$(k).checked:$(k).value.trim()]));
const fingerprint=()=>JSON.stringify(snapshot());
function dirty(){const changed=fingerprint()!==saved;$('dirty').textContent=changed?'设置已修改，请先验证保存':'';for(const id of ['sync','refresh','start'])$(id).disabled=waiting||changed;return changed}
function node(tag,text,cls){const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n}
const labels={queued:'待执行',review:'文案待审核',pending_review:'文案待审核',draft:'文案待审核',leased:'已领取 · 执行中',sending:'发送中',sent:'已发送',failed:'发送失败',unknown:'结果待核对',cancelled:'已取消',blocked:'已拦截'};
const summaryLabels={total:'任务合计',queued:'待执行',qualificationPending:'主页待核验',manualReview:'文案待审核',leased:'执行中',failed:'发送失败',unknown:'结果待核对',sent:'已发送'};
const validCount=value=>Number.isSafeInteger(value)&&value>=0;
const held=item=>item.status==='review'&&!!item.qualificationHold;
const bucket=item=>held(item)?'qualificationPending':['review','pending_review','draft'].includes(item.status)?'manualReview':item.status;
function beijing(value){const time=Date.parse(value||'');return Number.isFinite(time)?new Date(time).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):''}
function renderSummary(summary,queueAt){
  const known=summary&&typeof summary==='object',host=$('queue-summary');host.replaceChildren();
  for(const [key,label] of Object.entries(summaryLabels)){const entry=node('div','','queue-metric');entry.dataset.metric=key;entry.append(node('dt',label),node('dd',known&&validCount(summary[key])?String(summary[key]):'—'));host.append(entry)}
  $('queue-summary-note').textContent=known?'当前账号任务统计（不含已取消、已退回）；各状态分别统计。':'全量统计尚未取得，请点击“刷新任务”。下方仅为本机缓存。';
  const notes=[];if(known&&summary.queued>0&&summary.qualificationPending>0)notes.push('待执行任务可与其他客户的主页核验分别推进。');
  if(known&&summary.manualReview>0)notes.push('文案待审核需到工作台确认；主页核验通过不会代替文案审核。');
  if(known&&summary.qualificationHeldFailed>0)notes.push('其中 '+summary.qualificationHeldFailed+' 条曾执行失败；主页核验通过后仍需人工重试并重新审核。');
  $('queue-explanation').textContent=notes.join(' ');$('queue-explanation').hidden=!notes.length;
  const updated=beijing(queueAt);$('queue-updated').textContent=updated?'任务缓存更新：'+updated+'（北京）':'任务缓存更新时间未知，请刷新任务。';
}
function render(items=[],policy={},running=false,summary,queueAt){
  queueItems=Array.isArray(items)?items:[];queuePolicy=policy||{};
  $('start').textContent=running?'自动队列运行中':'启动自动队列';
  $('policy').textContent=`工作台发送策略：${queuePolicy.enabled?'已开启':'未开启'} · 当前缓存 ${queueItems.length} 条 · ${running?'自动运行':'已停止'}`;
  renderSummary(summary,queueAt);renderQueue();
}
function renderQueue(){
  const filter=$('task-filter').value,matching=queueItems.filter(item=>filter==='all'||bucket(item)===filter),visible=matching.slice(0,visibleLimit);
  $('queue-list-note').textContent='显示 '+visible.length+' / '+matching.length+' 条匹配的缓存任务。列表最多缓存 100 条，筛选仅作用于当前缓存；全部任务请在工作台查看。';
  $('queue-more').hidden=matching.length<=visible.length;
  const host=$('queue');host.replaceChildren();if(!visible.length){host.append(node('p',queueItems.length?'当前缓存中没有此状态的任务。':'当前缓存暂无任务，请刷新或到工作台检查候选与审核状态。','hint'));return}
  for(const item of visible){
    const card=node('article','','task');card.dataset.taskId=item.id||'';card.dataset.taskBucket=bucket(item);
    const heading=node('div','','task-heading');heading.append(node('strong',item.name||'客户'),node('span',held(item)?'主页待核验':labels[item.status]||item.status||'待检查','badge badge-'+bucket(item)));card.append(heading);
    if(item.stage||item.kind)card.append(node('p',item.stage||({first:'首次私信',reply:'客户回复跟进',reminder:'一次跟进提醒'}[item.kind]||item.kind),'hint'));
    if(item.kind==='first'){
      const q=item.profileQualification,passed=q?.status==='normal'&&q.blocked===false;
      const profileState=passed?'已核验通过':q?.status==='peer'?'识别为同行':q?.status==='needs_review'?'需人工核验':q?.status==='error'?'核验未完成':'等待核验';
      const line=node('p','本人主页：'+profileState,'qualification-line '+(passed?'qualification-passed':'qualification-pending'));line.dataset.profileStatus=q?.status||'pending';card.append(line);
      if(q?.reason&&!passed)card.append(node('p',q.reason,'hint'));
      if(q?.checkedAt&&beijing(q.checkedAt))card.append(node('p','主页最近核验：'+beijing(q.checkedAt)+'（北京）','hint'));
      if(held(item)&&item.qualificationHold.previousStatus==='failed')card.append(node('p','原任务执行失败，核验通过后仍需人工重试并重新审核。','hint'));
    }
    card.append(node('p',item.text||item.draftText||'此任务暂未生成可发送内容','message'));
    if(item.reason||item.error||item.failureReason)card.append(node('p',item.reason||item.error||item.failureReason,'error'));
    if(item.status==='unknown')card.append(node('p','请在工作台核对实际发送结果；结果未明确前不重发。','error'));
    if(item.status==='review'&&!held(item))card.append(node('p','请到工作台审核文案；当前不能执行。','hint'));
    const row=node('div','','toolbar');
    const open=node('button','仅打开主页','secondary');open.type='button';open.disabled=!item.profileUrl;open.onclick=()=>action('open',{taskId:item.id});
    const execute=node('button','执行这条');execute.type='button';execute.dataset.executeTask=item.id||'';execute.disabled=item.status!=='queued'||!queuePolicy.enabled||!!item.qualificationHold||item.kind==='first'&&item.profileQualification?.blocked===true;execute.onclick=()=>action('execute',{taskId:item.id});
    row.append(open,execute);card.append(row,node('p','“仅打开主页”不会发送；执行请点击“执行这条”，或在自动模式启动队列。','hint'));host.append(card);
  }
}
async function reload(){
  const data=await chrome.storage.local.get(['queue','queueSummary','queueAt','policy','running','status','statusAt','lastDiagnostic','syncStatus','syncStatusAt']);
  render(data.queue,data.policy,data.running,data.queueSummary,data.queueAt);$('status').textContent=data.status||'请先保存设置并刷新任务';
  $('sync-status').textContent=data.syncStatus||'';$('sync-status').hidden=!data.syncStatus;
  $('diagnostic-box').hidden=!data.lastDiagnostic;$('diagnostic-text').textContent=data.lastDiagnostic?JSON.stringify(data.lastDiagnostic,null,2):'';dirty();
}
async function action(type,extra={}){
  if(waiting&&type!=='stop')return;const wasWaiting=waiting;if(type!=='save'&&type!=='stop'&&dirty()){$('status').textContent='设置已修改，请先点击验证并保存';return}
  waiting=true;dirty();$('status').textContent=type==='execute'?'正在核对客户身份并处理任务…':type==='save'?'正在验证私信令牌…':'正在处理…';
  try{const r=await chrome.runtime.sendMessage({type,...extra,...(type==='save'?{config:snapshot()}:{})});if(r?.error)throw Error(r.error);if(type==='save')saved=fingerprint();await reload();if(type==='open')$('status').textContent='已打开客户主页，此操作不会发送私信；执行请点击“执行这条”。';}
  catch(e){$('status').textContent=e.message}
  finally{waiting=type==='stop'&&wasWaiting;dirty()}
}
chrome.storage.local.get('config').then(({config:c})=>{if(c)for(const key of fields)if(key==='monitor')$(key).checked=!!c[key];else $(key).value=c[key]||({base:'https://workbench.invalid',mode:'manual'}[key]||'');saved=c?fingerprint():'';reload()});
for(const key of fields)$(key).addEventListener('input',dirty);
$('settings').onsubmit=e=>{e.preventDefault();action('save')};
$('sync').onclick=()=>action('sync');$('refresh').onclick=()=>action('queue');$('start').onclick=()=>action('start');$('stop').onclick=()=>action('stop');
$('task-filter').onchange=()=>{visibleLimit=30;renderQueue()};$('queue-more').onclick=()=>{visibleLimit+=30;renderQueue()};
$('copy-diagnostic').onclick=async()=>{try{await navigator.clipboard.writeText($('diagnostic-text').textContent);$('diagnostic-status').textContent='诊断已复制'}catch{$('diagnostic-status').textContent='复制失败，可选中上方诊断文字复制'}};
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&['queue','queueSummary','queueAt','policy','running','status','syncStatus','syncStatusAt'].some(k=>changes[k]))reload()});
