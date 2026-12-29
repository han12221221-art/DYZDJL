(()=>{
  'use strict';
  const previousRender=render;
  if(!pages.some(page=>page[0]==='plugins'))pages.push(['plugins','◇','插件管理']);
  let devices=[];
  const api=async(path,body={})=>{
    const token=sessionStorage.getItem('rx-admin-token')||'';
    const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    const raw=await response.text();let result;try{result=JSON.parse(raw)}catch{throw Error('后台未返回有效数据，请确认已更新配套后台')}
    if(response.status===401){sessionStorage.removeItem('rx-admin-token');devices=[];drawDevices();const pair=document.getElementById('agent-pair-result');if(pair)pair.hidden=true}
    if(!response.ok||result.code!==0)throw Error(result.message||'连接失败');return result.data;
  };
  function setStatus(message){const element=document.getElementById('agent-console-status');if(element)element.textContent=message}
  function drawDevices(){
    const host=document.getElementById('agent-device-list');if(!host)return;
    host.innerHTML=devices.length?'<div class="table-wrap"><table><thead><tr><th>设备</th><th>运营账号</th><th>授权状态</th><th>有效期</th><th>操作</th></tr></thead><tbody>'+devices.map(device=>'<tr><td>'+esc(device.deviceMark||device.deviceId)+'</td><td>'+esc(device.account)+'</td><td>'+(device.revoked?'已失效':'已授权')+'</td><td>'+esc(device.expiresAt)+'</td><td>'+(device.revoked?'—':'<button class="secondary" data-revoke-agent="'+esc(device.id)+'">吊销设备授权</button>')+'</td></tr>').join('')+'</tbody></table></div>':'<p class="muted">暂无配对设备。</p>';
  }
  async function refresh(){const data=await api('/api/plugin/pairing/list');devices=data.items||[];drawDevices();setStatus('管理后台已连接')}
  function shell(){return head('插件管理','统一采集与接待插件 · 5.0.0 本地首版')+
    '<section class="panel"><h2>安装统一插件</h2><p>更新时覆盖原插件目录，在扩展页点击“重新加载”。首次安装请开启开发者模式，选择“加载已解压的扩展程序”。使用统一版前停用旧采集插件和旧跟进助手。</p><p><a class="primary" href="canopy-agent.zip?v=5.1.0" download>下载统一获客助手 ZIP · 5.1.0（需先在服务器构建）</a></p><p class="muted">采集与接待使用同一侧栏。首次安装、重新配对及浏览器重启后，自动执行保持停止；需保持运营账号登录。</p></section>'+
    '<section class="panel"><h2>连接管理后台</h2><form id="agent-console-login"><label>工作台管理令牌<input name="token" type="password" autocomplete="off" required></label><button class="primary">连接后台</button></form><p id="agent-console-status" role="status"></p></section>'+
    '<section class="panel"><h2>生成一次性配对码</h2><form id="agent-console-pair"><label>运营账号标记<input name="account" maxlength="80" required placeholder="例如：雨棚销售号一"></label><button class="primary">生成配对码</button></form><p class="muted">配对码10分钟有效，仅可使用一次。插件内输入配对码，获得绑定此账号的采集及接待权限。管理令牌仅用于工作台。</p><div id="agent-pair-result" hidden><label>一次性配对码<input id="agent-pair-code" type="password" autocomplete="off" readonly></label><button class="secondary" id="agent-pair-copy">复制配对码</button><p id="agent-pair-expiry" class="muted"></p></div></section>'+
    '<section class="panel"><div class="panel-head"><h2>已授权设备</h2><button class="secondary" id="agent-device-refresh">刷新设备</button></div><div id="agent-device-list"></div></section>'+
    '<section class="panel"><h2>跟进运行方式</h2><p>首信未收到客户回复时不追发。客户回复并进入聊天后，从最新一次正常回复发送成功起计时，沉默12小时最多提醒一次；提醒后等待客户下次回复。</p><p>发送开关、审核模式和沉默跟进开关在<a href="#outreach">跟进与客资</a>中设置。当前接待使用已审核知识与规则，大模型尚未连接。</p></section>';
  }
  render=function(){
    if(location.hash!=='#plugins'){previousRender();return}
    if(!sessionStorage.getItem('rx-admin-token'))devices=[];
    active='plugins';document.getElementById('nav').innerHTML=pages.map(page=>'<a href="#'+esc(page[0])+'" class="'+(page[0]===active?'active':'')+'"><span class="nav-icon">'+esc(page[1])+'</span>'+esc(page[2])+'</a>').join('');
    document.getElementById('crumb').textContent='插件管理';document.getElementById('main').innerHTML=shell();drawDevices();
    if(sessionStorage.getItem('rx-admin-token'))refresh().catch(error=>setStatus(error.message));
  };
  window.removeEventListener('hashchange',previousRender);window.addEventListener('hashchange',render);
  document.addEventListener('submit',async event=>{
    const form=event.target;if(!['agent-console-login','agent-console-pair'].includes(form.id))return;event.preventDefault();
    const button=form.querySelector('button');if(button.disabled)return;button.disabled=true;
    try{
      if(form.id==='agent-console-login'){
        const token=form.elements.token.value.trim();if(!token)throw Error('请输入管理令牌');
        sessionStorage.setItem('rx-admin-token',token);
        try{await refresh();form.elements.token.value=''}catch(error){sessionStorage.removeItem('rx-admin-token');devices=[];drawDevices();document.getElementById('agent-pair-result').hidden=true;throw error}
      }else{
        const result=await api('/api/plugin/pairing/create',{account:form.elements.account.value.trim()});
        document.getElementById('agent-pair-code').value=result.code;document.getElementById('agent-pair-result').hidden=false;
        document.getElementById('agent-pair-expiry').textContent='绑定账号：'+result.account+' · 有效期至 '+result.expiresAt;setStatus('配对码已生成，在插件中粘贴后绑定');
      }
    }catch(error){setStatus(error.message)}finally{button.disabled=false}
  });
  document.addEventListener('click',async event=>{
    const button=event.target.closest('button');if(!button)return;
    try{
      if(button.id==='agent-pair-copy'){const value=document.getElementById('agent-pair-code').value;if(!value)throw Error('请先生成配对码');await navigator.clipboard.writeText(value);setStatus('配对码已复制')}
      else if(button.id==='agent-device-refresh')await refresh();
      else if(button.dataset.revokeAgent){await api('/api/plugin/pairing/revoke',{id:button.dataset.revokeAgent});await refresh();setStatus('设备授权已吊销')}
    }catch(error){setStatus(error.message)}
  });
  if(location.hash==='#plugins')render();
  else {const nav=document.getElementById('nav');if(nav&&!nav.querySelector('a[href="#plugins"]'))nav.insertAdjacentHTML('beforeend','<a href="#plugins"><span class="nav-icon">◇</span>插件管理</a>')}
})();

// Conversation-based training is separate from the local customer-chat sandbox.
(()=>{
  'use strict';
  const previous=render,safe=value=>esc(String(value??'')),list=value=>Array.isArray(value)?value:[];
  const defaults={schema:1,firstText:'',priceReply:'',fallbackReply:'',reminderText:'',questionOrder:['city','size','installation','photo'],tone:'standard',concise:false};
  const orderLabels={city:'安装城市',size:'大致面积 / 尺寸',installation:'安装位置 / 条件',photo:'现场照片'};
  const t={data:null,draft:null,profile:null,preview:null,loadedAuth:'',tab:'practice',scenario:'first',mode:'model',busy:false,dirty:false,message:'',error:'',notice:'',serial:0};
  const practice={data:null,session:null,review:null,loadedAuth:'',epoch:0,serial:0,op:null,inputs:new Map(),selected:new Set(),edits:new Map(),confirm:false,pending:null,recover:false,setup:{scenarioId:'',difficulty:'standard',goal:'full'},adopted:null};
  const sceneLabels={first:'首次私信',reply:'客户回复',reminder:'补充跟进'},goalLabels={contact:'自愿留资',quote:'推进报价',deal:'推进成交',full:'完整销售过程'},difficultyLabels={easy:'容易沟通',standard:'常规客户',hard:'谨慎挑剔'};
  const clone=value=>JSON.parse(JSON.stringify(value));
  const currentAuth=()=>sessionStorage.getItem('rx-admin-token')||'';
  const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未记录';
  const agentPage=pages.find(page=>page[0]==='agent');if(agentPage)agentPage[2]='话术工作台';
  function requestId(){return globalThis.crypto?.randomUUID?.()||('practice-'+Date.now()+'-'+Math.random().toString(36).slice(2))}
  function resetPractice(){practice.epoch++;practice.serial++;practice.op=null;practice.data=null;practice.session=null;practice.review=null;practice.loadedAuth='';practice.inputs.clear();practice.selected.clear();practice.edits.clear();practice.confirm=false;practice.pending=null;practice.recover=false;practice.adopted=null}
  function practiceInput(){return practice.inputs.get(practice.session?.id||'')||''}
  function usePracticeSession(session,review){
    const changed=practice.session?.id!==session?.id||practice.review?.id!==review?.id;
    practice.session=session||null;practice.review=review||null;
    if(changed){practice.selected.clear();practice.edits.clear();practice.confirm=false;practice.adopted=null}
    if(session&&practice.data){const rows=list(practice.data.sessions),i=rows.findIndex(row=>row.id===session.id),meta={...session,messages:undefined};practice.data.sessions=i<0?[meta,...rows]:rows.map((row,index)=>index===i?meta:row)}
    const pending=practice.pending;
    if(pending?.kind==='message'&&session?.id===pending.body.sessionId&&list(session.messages).some(row=>row.role==='sales'&&row.requestId===pending.body.requestId)){
      if((practice.inputs.get(session.id)||'').trim()===pending.body.text)practice.inputs.set(session.id,'');practice.pending=null;
    }
    if(pending?.kind==='start'&&session?.startRequestId===pending.body.requestId)practice.pending=null;
    if(pending?.kind==='finish'&&session?.id===pending.body.sessionId&&review)practice.pending=null;
  }
  async function loadPractice(sessionId=practice.session?.id||''){
    const serial=++practice.serial,epoch=practice.epoch,auth=currentAuth(),next=await trainingApi('practice/state',sessionId?{sessionId}:{});
    if(serial!==practice.serial||epoch!==practice.epoch||auth!==currentAuth()||location.hash!=='#agent')return;
    practice.data=next;practice.loadedAuth=auth;
    if(!practice.setup.scenarioId)practice.setup.scenarioId=list(next.scenarios)[0]?.id||'';
    usePracticeSession(next.session,next.review);practice.recover=false;
  }
  async function runPractice(action){
    if(t.busy)return;const op={epoch:practice.epoch,auth:currentAuth()};practice.op=op;t.busy=true;t.error='';t.notice='';drawTraining();
    const live=()=>practice.op===op&&op.epoch===practice.epoch&&op.auth===currentAuth()&&location.hash==='#agent';
    try{await action(live)}catch(error){if(live()){practice.recover=true;t.error=error.name==='TimeoutError'||error.name==='AbortError'?'陪练响应超时，输入已保留。请先核对服务端记录，再重试同一操作。':error.message}}
    finally{if(practice.op===op){practice.op=null;t.busy=false;drawTraining()}}
  }
  function practiceModelCard(){return `<details class="sp-model"><summary>DeepSeek 模型设置 <span>${t.data?.model?.configured?'沿用工作台已保存配置':'尚未配置'}</span></summary>${modelCard()}</details>`}
  function historyPicker(){return `<div class="sp-history"><label>继续历史练习<select id="sp-history" ${t.busy?'disabled':''}><option value="">选择练习记录</option>${list(practice.data?.sessions).map(row=>`<option value="${safe(row.id)}" ${practice.session?.id===row.id?'selected':''}>${safe(row.scenarioTitle||'销售练习')} · ${row.status==='finished'?'已结束':'进行中'} · ${safe(date(row.updatedAt||row.createdAt))}</option>`).join('')}</select></label><button type="button" class="secondary" data-sp-action="refresh" ${t.busy?'disabled':''}>核对服务端记录</button></div>`}
  function practiceTranscript(){
    const rows=list(practice.session?.messages);
    return rows.length?rows.map(row=>`<article id="sp-msg-${safe(row.id)}" data-sp-message="${safe(row.id)}" class="sp-message ${row.role==='sales'?'sales':'customer'}"><div><b>${row.role==='sales'?'我 · 销售':'AI · 模拟客户'}</b><time>${safe(date(row.at))}</time></div><p>${safe(row.text)}</p></article>`).join(''):`<div class="at-empty"><strong>${practice.session?'由你先开场':'先选一个销售情境'}</strong><p>${practice.session?'像平时接待客户一样，发出你的第一句话。':'AI 扮演有真实顾虑的雨棚客户，你来练习接待和推进需求。'}</p></div>`;
  }
  function practicePanel(){
    const session=practice.session,setup=practice.setup,activeSession=session?.status==='active';
    return `<p class="sp-simulation">仅用于销售演练。模拟报价、联系方式和成交不计入真实业务统计。</p>${practiceModelCard()}${historyPicker()}${practice.recover?'<p class="at-alert" role="status">操作结果尚需核对。输入已保留，请先点“核对服务端记录”。</p>':''}<div class="sp-layout"><section class="at-panel sp-chat"><div class="at-panel-head"><div><h2>${safe(session?.scenarioTitle||'和 AI 客户练一轮')}</h2><p>${session?'你是销售，AI 是客户。请用自己的话回复。':'练习内容保存在后台，可随时继续。'}</p></div>${session?`<span class="at-badge ${activeSession?'good':''}">${activeSession?'进行中':'已结束'}</span>`:''}</div><div class="sp-transcript" aria-live="polite" aria-label="销售陪练对话">${practiceTranscript()}</div><form id="sp-message"><label for="sp-message-text">我作为销售回复<textarea id="sp-message-text" name="text" rows="3" maxlength="2000" placeholder="简短自然地回应客户，每次推进一个问题" ${!activeSession?'disabled':''}>${safe(practiceInput())}</textarea></label><div class="at-composer-foot"><span>${t.busy?'客户正在思考，请稍候…':session?.stage?safe(session.stage):'请先开始一轮练习'}</span><button class="primary" ${t.busy||!activeSession||practice.recover?'disabled':''}>发送给模拟客户</button></div></form>${session?`<div class="sp-session-actions"><button type="button" class="secondary" data-sp-action="finish" ${t.busy||!activeSession||practice.recover?'disabled':''}>结束并生成复盘</button>${practice.review?'<button type="button" class="link" data-at-tab="review">查看本轮复盘 →</button>':''}</div>`:''}</section><aside class="sp-sidebar"><section class="at-panel"><h2>练习设置</h2><p class="at-note">新建练习保留已有记录，不会覆盖正在编辑的话术草稿。</p><form id="sp-start"><label>客户情境<select name="scenarioId" required>${list(practice.data?.scenarios).map(row=>`<option value="${safe(row.id)}" ${setup.scenarioId===row.id?'selected':''}>${safe(row.title)}</option>`).join('')}</select></label><p class="sp-scenario-brief">${safe(list(practice.data?.scenarios).find(row=>row.id===setup.scenarioId)?.brief||'正在加载练习情境…')}</p><label>客户难度<select name="difficulty">${Object.entries(difficultyLabels).map(([value,label])=>`<option value="${value}" ${setup.difficulty===value?'selected':''}>${label}</option>`).join('')}</select></label><label>本轮目标<select name="goal">${Object.entries(goalLabels).map(([value,label])=>`<option value="${value}" ${setup.goal===value?'selected':''}>${label}</option>`).join('')}</select></label><button class="primary" ${t.busy||!practice.data||practice.recover?'disabled':''}>开始新练习</button></form></section><section class="at-panel sp-guidance"><span class="sp-kicker">如何练习</span><h3>先回应，再推进</h3><p>了解客户顾虑，依据已审核资料回答。需要报价时先核实条件；留资以客户自愿为前提。</p><p>结束后会引用你的原话，归纳可复用的表达。未经审核的经验不会直接成为产品事实。</p><a href="#business">知识与产品审核入口 →</a></section></aside></div>`;
  }
  function evidenceHtml(rows){return list(rows).map(row=>`<button type="button" class="sp-evidence" data-sp-evidence="${safe(row.messageId)}"><span>销售原话</span><q>${safe(row.quote)}</q></button>`).join('')}
  function practiceMethods(scope='session'){
    const source=scope==='draft'?t.draft?.practice:{sessionId:practice.session?.id,reviewId:practice.review?.id};
    if(!source?.sessionId)return [];
    const rows=[...new Map([...list(practice.adopted?.knowledgeDrafts),...list(practice.data?.methodKnowledge)].map(row=>[row.id,row])).values()];
    return rows.filter(row=>row.origin==='practice'&&row.visibility==='internal'&&row.practice?.sessionId===source.sessionId&&(!source.reviewId||row.practice?.reviewId===source.reviewId)&&(!source.candidateIds||source.candidateIds.includes(row.practice?.candidateId)));
  }
  function knowledgeReady(){return t.draft?.origin!=='practice'||list(t.draft.practice?.candidateIds).length>0&&list(t.draft.practice?.candidateIds).every(id=>practiceMethods('draft').some(row=>row.practice?.candidateId===id&&row.approved===true&&row.enabled!==false))}
  function methodReviewPanel(scope='session'){
    const rows=practiceMethods(scope);if(!rows.length)return '';
    return `<section class="at-panel sp-method-review"><div class="at-panel-head"><div><h2>本轮归纳知识 · 管理员审核</h2><p>以下内容仅限本轮练习来源。请逐条核对，再明确审核通过。</p></div><span class="at-badge">内部销售沟通方法</span></div><div class="sp-method-list">${rows.map(row=>`<article data-sp-method="${safe(row.id)}"><div><h3>${safe(row.title)}</h3><span class="at-badge ${row.approved&&row.enabled!==false?'good':'warn'}">${row.enabled===false?'已停用':row.approved?'已审核':safe(row.reviewStatus||'待审核')}</span></div><p>${safe(row.text||row.content||'')}</p><button type="button" class="${row.approved?'secondary':'primary'}" data-sp-action="approve-knowledge" data-sp-knowledge="${safe(row.id)}" data-sp-scope="${scope}" ${t.busy||row.approved||row.enabled===false?'disabled':''}>${row.approved?'已审核通过':'审核通过'}</button></article>`).join('')}</div><p class="at-note">审核通过的内容只作为内部沟通方法；草稿仍须预览并发布才用于接待。<a href="#business">前往知识与产品查看或编辑 →</a></p></section>`;
  }
  function reviewPanel(){
    const review=practice.review,session=practice.session;
    if(!review)return `${historyPicker()}<section class="at-panel sp-review-empty"><span class="sp-kicker">复盘与归纳</span><h2>先完成一轮销售练习</h2><p>结束练习后，查看沟通评分、有效原话与改进建议，再选择值得保留的内容。</p><button type="button" class="primary" data-at-tab="practice">返回销售陪练</button></section>`;
    return `${historyPicker()}<section class="at-panel sp-review-summary"><div><span class="sp-kicker">${safe(session?.scenarioTitle||'销售陪练')} · 本轮复盘</span><h2>把有效表达留下来</h2><p>${safe(review.summary)}</p></div><span class="at-badge">模拟练习</span></section><div class="sp-scores">${list(review.dimensions).map(row=>`<section class="at-panel"><div><h3>${safe(row.label)}</h3><b>${safe(row.score)}<small> / 5</small></b></div><p>${safe(row.reason)}</p>${evidenceHtml(row.evidence)}</section>`).join('')}</div><div class="sp-review-layout"><section class="at-panel"><h2>有效原话、改进与风险</h2>${list(review.findings).map(row=>`<article class="sp-finding"><h3>${safe(row.title)}</h3>${evidenceHtml(row.evidence)}<p>${safe(row.text)}</p></article>`).join('')||'<p class="at-note">本轮没有额外归纳；可换一个情境再练习。</p>'}</section><section class="at-panel sp-adoption"><div class="at-panel-head"><div><h2>归纳为待审核知识</h2><p>核对并编辑后保存。每种话术场景最多选择一条。</p></div><span class="at-badge warn">管理员确认后生效</span></div><form id="sp-adopt">${list(review.candidates).map(row=>{const edit=practice.edits.get(row.id)||row;return `<article class="sp-candidate" data-sp-candidate="${safe(row.id)}"><label class="at-checkbox"><input type="checkbox" name="selected" value="${safe(row.id)}" ${practice.selected.has(row.id)?'checked':''}>${safe(sceneLabels[row.scene]||'销售方法')}</label><label>知识标题<input name="title" data-sp-edit="title" maxlength="100" value="${safe(edit.title)}"></label><label>可直接对客户说的建议话术<textarea name="text" data-sp-edit="text" rows="4" maxlength="300">${safe(edit.text)}</textarea></label>${row.why?'<p class="sp-method-note"><b>方法说明</b> '+safe(row.why)+'</p>':''}${evidenceHtml(row.evidence)}</article>`}).join('')||'<p class="at-note">尚无有充分原话依据的候选内容。</p>'}<label class="at-checkbox sp-confirm"><input type="checkbox" name="confirm" ${practice.confirm?'checked':''}>我已核对所选内容，保存为“内部销售沟通方法（待审核）”，并生成所选场景的话术草稿。</label><button class="primary" ${t.busy||!list(review.candidates).length?'disabled':''}>确认保存知识并生成草稿</button><p class="at-note">不会直接发布。知识需管理员审核，话术需在“话术草稿与版本”中预览、发布后才用于接待。</p></form><a href="#business">进入知识与产品审核 →</a>${practice.adopted?'<p class="at-notice" role="status">已保存待审核知识与未发布话术草稿。</p>':''}</section></div>${methodReviewPanel()}`;
  }
  async function submitPractice(kind,body,live){
    const pending=practice.pending;
    if(pending?.kind===kind&&kind==='message'&&pending.body.sessionId===body.sessionId&&pending.body.text===body.text)body={...pending.body};
    else if(pending?.kind===kind&&kind!=='message'&&JSON.stringify({...pending.body,requestId:''})===JSON.stringify({...body,requestId:''}))body={...pending.body};
    practice.pending={kind,body};const result=await trainingApi('practice/'+kind,body);if(!live())return;
    practice.pending=null;practice.recover=false;
    if(kind==='adopt'){
      if(result.session)usePracticeSession(result.session,practice.review);practice.adopted=result;
      if(result.draft){chooseDraft(result.draft);if(t.data){t.data.drafts=[result.draft,...list(t.data.drafts).filter(row=>row.id!==result.draft.id)]}t.scenario=list(practice.review?.candidates).find(row=>practice.selected.has(row.id))?.scene||'first';t.tab='training'}
      t.notice='已保存 '+list(result.knowledgeDrafts).length+' 条内部销售沟通方法（待审核）。话术草稿尚未发布，请先到知识与产品审核，再预览发布。';return;
    }
    if(kind==='message'&&(practice.inputs.get(body.sessionId)||'').trim()===body.text)practice.inputs.set(body.sessionId,'');
    usePracticeSession(result.session,result.review||null);
    if(kind==='finish'){t.tab='review';t.notice='复盘已生成。请核对原话和归纳内容，再确认保存。'}
  }
  function trainingApi(path,body={}){return adminApi('/api/agent-training/'+path,body)}
  async function adminApi(path,body={}){
    const auth=currentAuth(),response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
    const raw=await response.text();let json;try{json=JSON.parse(raw)}catch{throw Error('培训后台返回异常，请确认配套后台已更新')}
    if(auth!==currentAuth()){t.data=null;t.loadedAuth='';chooseDraft(null);resetPractice();t.busy=false;drawTraining();throw Error('管理连接已变化，请刷新后继续')}
    if(response.status===401){sessionStorage.removeItem('rx-admin-token');t.data=null;t.draft=null;t.profile=null;t.preview=null;t.loadedAuth='';t.dirty=false;resetPractice();t.busy=false;t.error='管理连接已失效，请重新连接';drawTraining();throw Error(t.error)}
    if(!response.ok||json.code!==0)throw Error(json.message||'请求失败，请稍后重试');return json.data;
  }
  function chooseDraft(draft){t.draft=draft?clone(draft):null;t.profile=clone(draft?.profile||t.data?.active?.profile||defaults);t.preview=null;t.dirty=false}
  async function loadTraining(){const serial=++t.serial,next=await trainingApi('state');if(serial!==t.serial||location.hash!=='#agent')return;t.data=next;t.loadedAuth=currentAuth();const draft=list(next.drafts).find(d=>d.id===t.draft?.id&&d.status==='draft')||list(next.drafts).find(d=>d.status==='draft');chooseDraft(draft);if(practice.loadedAuth!==currentAuth())await loadPractice();drawTraining()}
  function trainingShell(){return `<div id="agent-training"><div class="at-heading"><div><span class="at-eyebrow">销售接待 / AGENT TRAINING</span><h1>销售陪练与话术</h1><p>练习沟通，复盘有效表达，经管理员确认后再用于接待。</p></div><a class="secondary" href="#outreach">查看真实跟进任务 →</a></div><div class="sp-flow" aria-label="话术优化流程"><span>1 销售演练</span><i>→</i><span>2 复盘归纳</span><i>→</i><span>3 确认知识</span><i>→</i><span>4 预览发布</span></div><div class="at-tabs" role="tablist" aria-label="话术工作区"><button type="button" data-at-tab="practice" role="tab">销售陪练</button><button type="button" data-at-tab="review" role="tab">陪练复盘</button><button type="button" data-at-tab="training" role="tab">话术草稿与版本</button><button type="button" data-at-tab="sandbox" role="tab">接待规则测试</button></div><div id="at-training-body"></div><section id="at-sandbox-host" hidden></section></div>`}
  function modelCard(){const model=t.data?.model||{};return `<section class="at-panel"><div class="at-panel-head"><div><h2>DeepSeek 模型连接</h2><p>密钥只提交到当前管理后台，不会写入浏览器存储或回显。</p></div><span class="at-badge ${model.lastTestOk?'good':''}">${model.configured?(model.lastTestOk?'最近测试通过':'已配置 · 待测试'):'未配置密钥'}</span></div><form id="at-model-config" class="at-model-form"><label>官方接口<input value="https://api.deepseek.com/chat/completions" readonly aria-label="DeepSeek 官方接口"></label><label>模型<select name="model"><option value="deepseek-flash" ${model.model!=='deepseek-v4-pro'?'selected':''}>deepseek-flash</option><option value="deepseek-v4-pro" ${model.model==='deepseek-v4-pro'?'selected':''}>deepseek-v4-pro</option></select></label><label>API Key<input name="apiKey" type="password" autocomplete="off" placeholder="${model.configured?'留空保留现有密钥':'输入 DeepSeek API Key'}"></label><div class="at-actions"><button class="primary" ${t.busy?'disabled':''}>保存模型配置</button><button type="button" class="secondary" data-at-action="test-model" ${!model.configured||t.busy?'disabled':''}>测试连接</button>${model.configured?'<button type="button" class="link" data-at-action="clear-key" '+(t.busy?'disabled':'')+'>清除密钥</button>':''}</div></form><p class="at-note">${model.configured?'密钥已配置不等于模型可用，请以连接测试和实际对话结果为准。':'未配置时不能使用模型培训；可明确选择“内置指令编辑”或直接编辑结构化草稿。'}${model.lastTestAt?' 最近测试 '+safe(date(model.lastTestAt))+'。':''}</p></section>`}
  function messages(){const rows=list(t.draft?.messages);return rows.length?rows.map(m=>`<article class="at-message ${m.role==='user'?'user':'assistant'}"><div><b>${m.role==='user'?'我的指令':'编辑反馈'}</b><time>${safe(date(m.at))}</time></div><p>${safe(m.text)}</p></article>`).join(''):'<div class="at-empty"><strong>从一句调整要求开始</strong><p>例如“更简短”“先问城市”或“首信改成：您好，看到您在了解雨棚，{question}”。修改先保存在草稿，发布后才生效。</p></div>'}
  function previewInput(value){if(typeof value==='string')return value;const rows=[];if(value?.comment)rows.push('原评论：'+value.comment);for(const message of list(value?.messages))rows.push((message.role||'客户')+'：'+String(message.text||''));return rows.join('\n')||'暂无客户消息'}
  function conversationPanel(){return `<section class="at-panel at-chat-panel"><div class="at-panel-head"><div><h2>对话式话术培训</h2><p>${t.draft?'当前草稿':'尚未创建草稿'} · 修订 ${safe(t.draft?.revision??'—')}</p></div></div><div class="at-chat-settings"><label>编辑场景<select id="at-scenario"><option value="first" ${t.scenario==='first'?'selected':''}>首条私信</option><option value="reply" ${t.scenario==='reply'?'selected':''}>自动回复</option><option value="reminder" ${t.scenario==='reminder'?'selected':''}>补充跟进</option></select></label><label>执行方式<select id="at-mode"><option value="model" ${t.mode==='model'?'selected':''}>DeepSeek 模型对话</option><option value="builtin" ${t.mode==='builtin'?'selected':''}>内置指令编辑（无模型）</option></select></label></div><p class="at-mode-note">${t.mode==='model'?'当前选择真实模型对话；未配置、连接失败会明确报错，不会静默切换为内置编辑。':'当前为内置指令编辑，不调用大模型。支持改短、改自然、调整提问顺序和明确替换文案。'} 场景决定快捷指令和右侧编辑字段，语气与提问顺序共享。</p><div id="at-messages" class="at-messages" aria-live="polite">${messages()}</div><div class="at-shortcuts">${(t.scenario==='first'?['更简短','先问城市','首信改成：']:t.scenario==='reminder'?['更简短','更自然','跟进提醒改成：']:['更自然','先问面积','询价回复改成：','默认回复改成：']).map(text=>`<button type="button" data-at-prompt="${safe(text)}" ${t.busy?'disabled':''}>${safe(text)}</button>`).join('')}</div><form id="at-instruction"><label class="at-sr">话术调整指令<textarea name="message" rows="3" maxlength="2000" required placeholder="描述要调整的话术；不要在聊天中填写 API Key 或客户隐私">${safe(t.message)}</textarea></label><div class="at-composer-foot"><span>记录多轮指令 · 不向客户发消息</span><button class="primary" ${t.busy?'disabled':''}>${t.busy?'正在处理…':'应用指令'}</button></div></form></section>`}
  function profilePanel(){const p=t.profile||defaults;return `<section class="at-panel"><div class="at-panel-head"><div><h2>结构化草稿</h2><p>${t.dirty?'有未保存修改，请先保存再预览。':'草稿修改不会立即影响线上话术。'}</p></div><button class="link" type="button" data-at-action="new" ${t.busy?'disabled':''}>基于当前版本新建</button></div><form id="at-profile"><div ${t.scenario==='first'?'':'hidden'}><label>首次私信文案<textarea name="firstText" rows="4" maxlength="300" placeholder="留空沿用当前话术；{question} 可放置下一项提问">${safe(p.firstText)}</textarea></label></div><div ${t.scenario==='reply'?'':'hidden'}><label>询价回复<textarea name="priceReply" rows="3" maxlength="300" placeholder="不承诺未经核实的价格，具体答案仍需知识依据">${safe(p.priceReply)}</textarea></label><label>其他需求的默认回复<textarea name="fallbackReply" rows="3" maxlength="300" placeholder="留空沿用当前话术">${safe(p.fallbackReply)}</textarea></label></div><div ${t.scenario==='reminder'?'':'hidden'}><label>补充跟进文案<textarea name="reminderText" rows="4" maxlength="300" placeholder="客户回复后跟进中断超过12小时，仅补充跟进一次">${safe(p.reminderText)}</textarea></label></div><div class="at-field-grid"><label>表达风格<select name="tone"><option value="standard" ${p.tone!=='natural'?'selected':''}>标准清晰</option><option value="natural" ${p.tone==='natural'?'selected':''}>自然口语</option></select></label><label class="at-checkbox"><input name="concise" type="checkbox" ${p.concise?'checked':''}>更简短</label></div><fieldset><legend>需求提问顺序</legend><div class="at-order-grid">${(p.questionOrder||defaults.questionOrder).map((value,index)=>`<label>第 ${index+1} 项<select data-at-order>${Object.entries(orderLabels).map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${safe(label)}</option>`).join('')}</select></label>`).join('')}</div></fieldset><p class="at-note">每轮只问一项。拒联、身份核验、知识审核与人工接管规则始终生效；不通过培训更改发送额度。留空的文案沿用当前规则。</p><button class="secondary" ${t.busy?'disabled':''}>保存结构化草稿</button></form></section>`}
  function previewPanel(){const p=t.preview,reviewed=knowledgeReady();return `<section class="at-panel"><div class="at-panel-head"><div><h2>预览模拟</h2><p>核对首次私信、回复与补充跟进样例，确认后才允许发布。不向客户发消息。</p></div><button class="secondary" type="button" data-at-action="preview" ${!t.draft||t.busy||t.dirty?'disabled':''}>运行预览</button></div>${p?`<p class="at-preview-status ${p.ready?'good':'warn'}">${p.ready?'预览已完成，可核对后发布。':'当前预览未满足发布条件，请检查阻断原因。'} · 草稿修订 ${safe(p.revision)}</p><div class="at-samples">${list(p.samples).map(s=>`<article><div><b>${safe(s.label||'模拟场景')}</b><span class="at-badge ${s.blocked?'warn':''}">${s.blocked?'已阻断':safe(s.stage||'预览')}</span></div><p class="at-sample-input">${safe(previewInput(s.input))}</p><blockquote>${safe(typeof s.reply==='string'?s.reply:s.reply?.text||'未生成答复')}</blockquote>${s.reason?'<p class="at-note">'+safe(s.reason)+'</p>':''}${list(s.refs).length?'<details><summary>知识依据 '+list(s.refs).length+' 条</summary>'+list(s.refs).map(r=>'<p>'+safe(typeof r==='string'?r:r.title||r.id)+'</p>').join('')+'</details>':''}</article>`).join('')}</div>`:'<div class="at-empty">保存草稿后运行预览。任何修改都会使上次预览失效。</div>'}<form id="at-publish" class="at-publish"><label>发布备注<input name="note" maxlength="300" placeholder="例如：精简首信，优先确认安装地点"></label><button class="primary" ${!p?.ready||!reviewed||t.dirty||t.busy?'disabled':''}>发布当前草稿</button></form>${!reviewed?'<p class="at-preview-status warn">请先在本页逐条审核本轮归纳知识，再发布陪练话术草稿。</p>':''}<p class="at-note">发布后首次私信、自动回复与补充跟进采用新版本；旧的未发送任务重新待审核。发送中或结果待核实的任务不会自动重放。</p></section>`}
  function versionsPanel(){const active=t.data?.active||{},versions=list(t.data?.versions);return `<section class="at-panel"><div class="at-panel-head"><div><h2>当前版本与历史</h2><p>当前生效 v${safe(active.version??'默认')} · ${safe(date(active.publishedAt))}</p></div><button class="link" type="button" data-at-action="refresh" ${t.busy?'disabled':''}>刷新</button></div><div class="at-draft-picker"><label>继续编辑历史草稿<select id="at-draft-picker"><option value="">选择未发布草稿</option>${list(t.data?.drafts).filter(d=>d.status==='draft').map(d=>`<option value="${safe(d.id)}" ${t.draft?.id===d.id?'selected':''}>草稿 ${safe(date(d.updatedAt||d.createdAt))} · 修订 ${safe(d.revision)}</option>`).join('')}</select></label></div><div class="at-version-list">${versions.length?versions.map(v=>`<div><span><b>v${safe(v.version)}</b><small>${safe(date(v.publishedAt||v.createdAt))}</small><small>${safe(v.note||'未填写发布备注')}</small></span>${Number(v.version)===Number(active.version)?'<span class="at-badge good">当前生效</span>':'<button type="button" class="link" data-at-action="rollback" data-at-version="'+safe(v.version)+'" '+(t.busy?'disabled':'')+'>恢复此版本</button>'}</div>`).join(''):'<p class="at-note">尚无已发布版本。</p>'}</div><label class="at-rollback-label">恢复版本原因<input id="at-rollback-reason" maxlength="300" placeholder="恢复前填写原因，恢复动作会保留版本记录"></label></section>`}
  function drawTraining(){
    const body=document.getElementById('at-training-body'),sandbox=document.getElementById('at-sandbox-host');if(!body||location.hash!=='#agent')return;
    document.querySelectorAll('[data-at-tab]').forEach(button=>{const selected=button.dataset.atTab===t.tab;button.setAttribute('aria-selected',String(selected));button.classList.toggle('selected',selected)});
    body.hidden=t.tab==='sandbox';sandbox.hidden=t.tab!=='sandbox';if(t.tab==='sandbox')return;
    const notices=(t.error?'<p class="at-alert" role="alert">'+safe(t.error)+'</p>':'')+(t.notice?'<p class="at-notice" role="status">'+safe(t.notice)+'</p>':'')+(practice.adopted?'<p class="sp-review-links"><a href="#business">进入知识与产品审核 →</a> <button type="button" class="link" data-at-tab="review">返回陪练复盘</button></p>':'');
    if(!currentAuth()||!t.data){body.innerHTML=notices+'<section class="at-panel at-auth"><h2>连接话术管理后台</h2><p>陪练、知识归纳、版本发布与模型配置仅限管理员操作。</p><form id="at-login"><label>工作台管理令牌<input name="token" type="password" autocomplete="off" required></label><button class="primary" '+(t.busy?'disabled':'')+'>连接后台</button></form></section>';return}
    if(t.tab==='practice'||t.tab==='review'){body.innerHTML=notices+(t.tab==='practice'?practicePanel():reviewPanel());return}
    body.innerHTML=notices+'<div class="at-summary"><span><i></i>当前生效 <b>v'+safe(t.data.active?.version??'默认')+'</b></span><span>编辑修订 <b>'+safe(t.draft?.revision??'未创建')+'</b></span><span>'+(t.mode==='builtin'?'内置指令编辑 · 无模型调用':'DeepSeek 对话 · '+(t.data.model?.configured?'已配置密钥':'待配置密钥'))+'</span></div>'+modelCard()+'<div class="at-layout">'+conversationPanel()+'<div class="at-editor-stack">'+profilePanel()+versionsPanel()+'</div></div>'+methodReviewPanel('draft')+previewPanel();
  }
  function readProfile(){const form=document.getElementById('at-profile');if(!form)return clone(t.profile||defaults);return {schema:1,firstText:form.elements.firstText.value,priceReply:form.elements.priceReply.value,fallbackReply:form.elements.fallbackReply.value,reminderText:form.elements.reminderText.value,tone:form.elements.tone.value,concise:form.elements.concise.checked,questionOrder:[...form.querySelectorAll('[data-at-order]')].map(e=>e.value)}}
  async function perform(action){if(t.busy)return;t.busy=true;t.error='';t.notice='';drawTraining();try{await action()}catch(error){t.error=error.name==='TimeoutError'?'模型或后台响应超时，请先刷新核对草稿，再决定是否重试。':error.message}finally{t.busy=false;drawTraining()}}
  render=function(){if(location.hash!=='#agent'){t.serial++;practice.epoch++;practice.serial++;practice.op=null;practice.loadedAuth='';t.busy=false;previous();return}if(t.loadedAuth!==currentAuth()){resetPractice();t.data=null;t.loadedAuth='';chooseDraft(null);t.message='';t.notice='';t.error=''}previous();const main=document.getElementById('main'),legacy=document.createElement('div');while(main.firstChild)legacy.append(main.firstChild);main.innerHTML=trainingShell();document.getElementById('at-sandbox-host').append(legacy);document.getElementById('crumb').textContent='话术工作台';document.querySelectorAll('#nav a[href="#agent"]').forEach(a=>{const mark=a.querySelector('.nav-icon');a.replaceChildren();if(mark)a.append(mark);a.append(document.createTextNode('话术工作台'))});drawTraining();if(currentAuth()&&!t.data)perform(loadTraining);else if(currentAuth()&&practice.loadedAuth!==currentAuth())runPractice(async live=>{await loadPractice();if(live())t.notice='练习记录已同步'})};
  window.removeEventListener('hashchange',previous);window.addEventListener('hashchange',render);
  document.addEventListener('submit',event=>{
    const form=event.target;if(!form.closest('#agent-training')||!['sp-start','sp-message','sp-adopt'].includes(form.id))return;
    event.preventDefault();if(t.busy)return;
    if(form.id==='sp-start'){
      const body={...practice.setup,requestId:requestId()};return runPractice(live=>submitPractice('start',body,live));
    }
    if(form.id==='sp-message'){
      const text=form.elements.text.value.trim(),session=practice.session;if(!text||!session||practice.recover)return;
      practice.inputs.set(session.id,form.elements.text.value);
      const body={sessionId:session.id,revision:session.revision,text,requestId:requestId()};return runPractice(live=>submitPractice('message',body,live));
    }
    if(form.id==='sp-adopt'){
      return runPractice(async live=>{
        if(t.dirty)throw Error('话术草稿还有未保存修改，请先到“话术草稿与版本”保存，再归纳新内容');
        if(!practice.confirm)throw Error('请先核对所选内容，并勾选保存为待审核知识的确认项');
        const selectedIds=[...practice.selected],rows=list(practice.review?.candidates).filter(row=>practice.selected.has(row.id));
        if(!selectedIds.length)throw Error('请至少选择一条需要保留的话术');
        if(new Set(rows.map(row=>row.scene)).size!==rows.length)throw Error('每种话术场景最多选择一条');
        const edits=rows.map(row=>{const edit=practice.edits.get(row.id)||row;return {id:row.id,title:String(edit.title||'').trim(),text:String(edit.text||'').trim()}});
        if(edits.some(row=>!row.title||!row.text||row.title.length>100||row.text.length>300))throw Error('请填写所选知识标题（100字内）和建议话术（300字内）');
        await submitPractice('adopt',{sessionId:practice.session.id,reviewId:practice.review.id,revision:practice.session.revision,selectedIds,edits,confirm:true,requestId:requestId()},live);
      });
    }
  });
  document.addEventListener('input',event=>{
    const input=event.target;
    if(input.closest('#sp-message')&&input.name==='text')practice.inputs.set(practice.session?.id||'',input.value);
    const candidate=input.closest('[data-sp-candidate]');
    if(candidate&&input.dataset.spEdit){const id=candidate.dataset.spCandidate,row=list(practice.review?.candidates).find(item=>item.id===id);if(row)practice.edits.set(id,{...(practice.edits.get(id)||row),[input.dataset.spEdit]:input.value})}
  });
  document.addEventListener('change',event=>{
    const input=event.target;
    if(input.closest('#sp-start')){practice.setup[input.name]=input.value;const brief=document.querySelector('.sp-scenario-brief');if(brief)brief.textContent=list(practice.data?.scenarios).find(row=>row.id===practice.setup.scenarioId)?.brief||''}
    if(input.id==='sp-history'&&input.value&&!t.busy){const id=input.value;runPractice(async live=>{await loadPractice(id);if(live())t.notice='已载入历史练习，未发送的文字仍保留'})}
    if(input.closest('#sp-adopt')&&input.name==='confirm')practice.confirm=input.checked;
    if(input.closest('#sp-adopt')&&input.name==='selected'){
      if(input.checked){const rows=list(practice.review?.candidates),row=rows.find(item=>item.id===input.value);for(const id of practice.selected){if(rows.find(item=>item.id===id)?.scene===row?.scene){practice.selected.delete(id);for(const box of document.querySelectorAll('#sp-adopt [name="selected"]'))if(box.value===id)box.checked=false}}practice.selected.add(input.value)}else practice.selected.delete(input.value);
    }
  });
  document.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button?.closest('#agent-training'))return;
    if(button.dataset.spEvidence){t.tab='practice';drawTraining();document.getElementById('sp-msg-'+button.dataset.spEvidence)?.scrollIntoView({block:'center',behavior:'smooth'});return}
    const action=button.dataset.spAction;if(!action||t.busy)return;
    if(action==='approve-knowledge'){
      const row=practiceMethods(button.dataset.spScope).find(item=>item.id===button.dataset.spKnowledge);if(!row||row.approved||row.enabled===false)return;
      return runPractice(async live=>{await adminApi('/api/business/knowledge/review',{id:row.id,revision:row.revision,approve:true});if(!live())return;await loadPractice(row.practice.sessionId);if(live())t.notice='这条内部销售沟通方法已审核通过。请继续核对草稿，再预览发布。'});
    }
    if(action==='refresh')return runPractice(async live=>{await loadPractice();if(live())t.notice=practice.pending?'记录已刷新；若操作尚未完成，可用相同内容重试原操作。':'练习记录已核对，未发送的文字仍保留'});
    if(action==='finish'&&practice.session?.status==='active'&&!practice.recover){const session=practice.session;return runPractice(live=>submitPractice('finish',{sessionId:session.id,revision:session.revision,requestId:requestId()},live))}
  });
  document.addEventListener('submit',event=>{const form=event.target;if(!form.closest('#agent-training')||!['at-login','at-instruction','at-profile','at-publish','at-model-config'].includes(form.id))return;event.preventDefault();if(t.busy)return;
    const values=form.elements;
    if(form.id==='at-profile'){const profile=readProfile();t.profile=profile;return perform(async()=>{if(new Set(profile.questionOrder).size!==profile.questionOrder.length)throw Error('提问顺序不能重复，请每项选择不同信息');const result=await trainingApi('draft',{draftId:t.draft?.id,revision:t.draft?.revision,profile});chooseDraft(result.draft);t.notice='结构化草稿已保存，请运行新的预览';t.data=await trainingApi('state')})}
    if(form.id==='at-instruction'){const message=values.message.value.trim(),mode=t.mode;if(!message)return;return perform(async()=>{if(t.dirty)throw Error('请先保存右侧结构化草稿，再应用对话指令');const result=await trainingApi('chat',{draftId:t.draft?.id,revision:t.draft?.revision,message,mode});chooseDraft(result.draft);t.message='';t.notice=(result.applied?'已应用指令':'指令反馈')+' · '+(mode==='builtin'?'内置编辑，未调用模型':String(result.engine||'DeepSeek'));t.data=await trainingApi('state')})}
    if(form.id==='at-login'){const auth=values.token.value.trim();if(!auth)return;values.token.value='';sessionStorage.setItem('rx-admin-token',auth);return perform(loadTraining)}
    if(form.id==='at-model-config'){const apiKey=values.apiKey.value,model=values.model.value;values.apiKey.value='';return perform(async()=>{const result=await trainingApi('model/config',{revision:t.data.model?.revision??0,model,...(apiKey?{apiKey}:{})});t.data.model=result.model;t.notice='模型配置已保存，请测试连接。密钥不在页面回显'})}
    if(form.id==='at-publish'){const preview=t.preview,note=values.note.value.trim();return perform(async()=>{if(!t.draft||!preview?.ready||t.dirty)throw Error('请先保存当前草稿并完成预览');if(!knowledgeReady())throw Error('请先审核本轮归纳知识，再发布陪练话术草稿');await trainingApi('publish',{draftId:t.draft.id,revision:t.draft.revision,previewId:preview.previewId,...(note?{note}:{})});await loadTraining();t.notice='新话术已发布；旧的未发送任务将重新待审核'})}
  });
  document.addEventListener('input',event=>{const e=event.target;if(e.closest('#at-profile')){t.profile=readProfile();t.dirty=true;t.preview=null;const preview=document.querySelector('[data-at-action="preview"]'),publish=document.querySelector('#at-publish button');if(preview)preview.disabled=true;if(publish)publish.disabled=true}if(e.closest('#at-instruction')&&e.name==='message')t.message=e.value});
  document.addEventListener('change',event=>{const e=event.target;if(e.id==='at-scenario'){t.scenario=e.value;drawTraining()}if(e.id==='at-mode'){t.mode=e.value;drawTraining()}if(e.id==='at-draft-picker'){if(t.dirty){t.error='有未保存的结构化修改，请先保存再切换草稿';drawTraining();return}const draft=list(t.data?.drafts).find(d=>d.id===e.value);if(draft){chooseDraft(draft);drawTraining()}}});
  document.addEventListener('click',event=>{const button=event.target.closest('button');if(!button?.closest('#agent-training'))return;if(button.dataset.atTab){t.tab=button.dataset.atTab;drawTraining();return}if(button.dataset.atPrompt!==undefined){t.message=button.dataset.atPrompt;const input=document.querySelector('#at-instruction textarea');if(input){input.value=t.message;input.focus()}return}const action=button.dataset.atAction;if(!action||t.busy)return;const reason=document.getElementById('at-rollback-reason')?.value.trim()||'',version=Number(button.dataset.atVersion);perform(async()=>{
    if(['new','refresh','rollback'].includes(action)&&t.dirty)throw Error('有未保存的结构化修改，请先保存');
    if(action==='refresh'){await loadTraining();return}
    if(action==='new'){const result=await trainingApi('draft',{profile:clone(t.data?.active?.profile||defaults)});chooseDraft(result.draft);t.data=await trainingApi('state');t.notice='已基于当前版本创建新草稿';return}
    if(action==='preview'){if(t.dirty||!t.draft)throw Error('请先保存草稿');t.preview=await trainingApi('preview',{draftId:t.draft.id,revision:t.draft.revision});t.notice='预览已生成，请逐条核对后发布';return}
    if(action==='rollback'){if(!Number.isInteger(version)||version<1)throw Error('版本无效');if(!reason)throw Error('请填写恢复版本原因');await trainingApi('rollback',{version,reason});await loadTraining();t.notice='已恢复指定话术版本，并保留版本记录';return}
    if(action==='test-model'){try{await trainingApi('model/test')}finally{t.data=await trainingApi('state')}t.notice='DeepSeek 连接测试通过';return}
    if(action==='clear-key'){const result=await trainingApi('model/config',{revision:t.data.model?.revision??0,clearKey:true});t.data.model=result.model;t.notice='模型密钥已清除；模型模式将明确提示未配置';return}
  })});
  if(location.hash==='#agent')render();
})();
