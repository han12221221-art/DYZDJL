'use strict';
const crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {normalizeProfile,identityHash,maskContact,extractCustomerFacts,replyPlan}=require('./outreach.cjs');
const {qualificationGate}=require('./qualification.cjs');
const schedules=require('./account-schedule.cjs');
const {reminderMessage}=require('./script-profile.cjs');
const digest=x=>crypto.createHash('sha256').update(String(x)).digest('hex');
const clean=(x,max=5000)=>typeof x==='string'?x.trim().slice(0,max):'';
const DEFAULT_POLICY={enabled:false,mode:'review',dmThreshold:70,dailyLimit:20,cooldownHours:72,minIntervalSeconds:120,followupEnabled:false,followupHours:12,realtimeFirstEnabled:false,accountRules:[]};
const ACTIVE=['review','queued','leased'];
module.exports=function createOutreach({db,get,put,now,id,event,candidate,knowledgePath,knowledgeProvider,scriptProfileProvider}){
 const all=kind=>db.prepare('SELECT value FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(r=>JSON.parse(r.value));
 const policy=()=>({...DEFAULT_POLICY,...(get('outreach_policy','main')||{}),dailyLimitScope:'first',replyDailyLimit:null,reminderDailyLimit:null,maxTurns:null});
 const clock=()=>{const value=Date.parse(now());if(!Number.isFinite(value))throw Error('服务器时钟无效');return value};
 const clientId=(account,key)=>account+'|'+key;
 const accountName=b=>{const a=clean(b.account,80);if(!a)throw Error('请填写发送账号标记');return a};
 const customerMessages=c=>(c?.messages||[]).filter(m=>m.role==='客户');
 const latestCustomer=c=>customerMessages(c).at(-1);
 let knowledgeCache;
 const knowledge=()=>{
  if(knowledgeCache)return knowledgeCache;
  const base=JSON.parse(fs.readFileSync(knowledgePath,'utf8').replace(/^\uFEFF?window.KB=/,'').replace(/;\s*$/,''));
  const extraPath=path.join(__dirname,'knowledge-answers.json'),faqPath=path.join(__dirname,'customer-faq.json');
  const extra=fs.existsSync(extraPath)?JSON.parse(fs.readFileSync(extraPath,'utf8')):{docs:[]};
  const faq=fs.existsSync(faqPath)?JSON.parse(fs.readFileSync(faqPath,'utf8')):{docs:[]};
  knowledgeCache={docs:[...(base.docs||[]),...(extra.docs||[]),...(faq.docs||[])].map(doc=>({...doc,revision:Number.isSafeInteger(doc.revision)&&doc.revision>=1?doc.revision:1}))};return knowledgeCache;
 };
 function leadFor(key,profile){return (key?get('leads',key):null)||(profile?all('leads').find(l=>normalizeProfile(l.commenterProfileUrl)===profile):null)||null}
 function entry(account,key,profile,name){const cid=clientId(account,key);return get('outreach_clients',cid)||{id:cid,userKey:key,account,profileUrl:profile,name:clean(name,100),stage:'待首信',contactStatus:'none',owner:'',createdAt:now()}}
 function saveClient(c){c.updatedAt=now();put('outreach_clients',c.id,c)}
 function mergePendingQuestions(client,plan){client.pendingQuestions=[...new Set([...(Array.isArray(client.pendingQuestions)?client.pendingQuestions:[]),...(Array.isArray(plan.unresolvedQuestions)?plan.unresolvedQuestions:[])].map(question=>clean(question,2000)).filter(Boolean))].slice(-20)}
 function cancelPending(key,reason){for(const t of all('outreach_tasks').filter(t=>t.userKey===key&&ACTIVE.includes(t.status)&&!t.sendStartedAt)){t.status='cancelled';t.reason=reason;delete t.qualificationHold;t.updatedAt=now();put('outreach_tasks',t.id,t)}}
 function expire(){for(const t of all('outreach_tasks').filter(t=>t.status==='leased'&&Date.parse(t.leaseUntil)<clock())){t.status='unknown';t.reason='领取已超时，须人工核对发送结果，禁止自动重发';t.updatedAt=now();put('outreach_tasks',t.id,t);event('发送结果待核对',{id:t.id})}}
 function contactView(c){if(!c)return null;return {userKey:c.userKey,name:c.name,type:c.contacts?.map(x=>x.type).join(' / ')||'',masked:c.contacts?.map(x=>(x.type==='phone'?'手机 ':'微信 ')+maskContact(x.value)).join('；')||'',status:c.closed?'closed':c.status,consentWithdrawn:!!c.consentWithdrawn,source:'客户主动提供',city:c.city||'',size:c.size||'',owner:c.owner||'',notes:c.notes||[],updatedAt:c.updatedAt}}
 function safeTask(t){
  const {leaseToken,workerId,...view}=t;
  if(t.kind==='first'){
   const lead=leadFor(t.userKey,t.profileUrl),qualification=qualificationGate(lead||{});
   view.profileQualification={status:qualification.status,blocked:!!qualification.blocked,reason:lead?qualification.reason:'客户线索不存在',checkedAt:qualification.checkedAt||''};
  }
  return view;
 }
 function currentKnowledge(){
  // When present, the provider is the live registry: removed docs must not be
  // resurrected from static seeds. Saved database overrides always win.
  const docs=new Map((knowledgeProvider?knowledgeProvider():knowledge().docs).map(doc=>[doc.id,doc]));
  for(const doc of all('business_knowledge'))docs.set(doc.id,doc);
  return {docs:[...docs.values()]};
 }
 function currentScriptProfile(){return scriptProfileProvider?scriptProfileProvider():{revision:0}}
 function planFor(lead,c,contact){return replyPlan({lead,conversation:c,contact,knowledge:currentKnowledge(),scriptProfile:currentScriptProfile()})}
 function reconcileFirstTasks(){
  let cancelled=0;
  for(const task of all('outreach_tasks').filter(t=>t.kind==='first'&&[...ACTIVE,'failed','rejected'].includes(t.status)&&!t.sendStartedAt)){
   const lead=leadFor(task.userKey,task.profileUrl),gate=lead?candidate(lead,policy().dmThreshold):{eligible:false,reasons:['客户线索不存在']};
   if(gate.eligible){
    if(task.qualificationHold){task.status=task.qualificationHold.previousStatus==='leased'?'queued':task.qualificationHold.previousStatus;delete task.qualificationHold;task.reason='主页资格核验通过，已恢复原审批状态';task.updatedAt=now();put('outreach_tasks',task.id,task)}
    continue;
   }
   const qualification=lead?qualificationGate(lead):null;
   if(qualification?.blocked&&qualification.status!=='peer'&&!['同行','已关闭'].includes(lead.status)&&!lead.analysis?.peer&&!lead.analysis?.negative&&!lead.analysis?.risk){
    if(!task.qualificationHold){task.qualificationHold={previousStatus:task.status,heldAt:now()};task.status='review';task.reason='等待插件核验本人主页；核验通过后恢复原审批状态';task.updatedAt=now();delete task.workerId;delete task.leaseToken;delete task.leaseUntil;put('outreach_tasks',task.id,task)}
    continue;
   }
   task.status='cancelled';task.resolution='not-sent';task.reason='首信资格已失效：'+(gate.reasons||['不符合候选条件']).join('；');task.updatedAt=now();
   delete task.qualificationHold;
   put('outreach_tasks',task.id,task);cancelled++;
  }
  if(cancelled)event('撤销不合格首信任务',{cancelled});
  return cancelled;
 }
 function refreshScriptTasks(){
  const revision=currentScriptProfile()?.revision||0;let updated=0,cancelled=0;
  for(const task of all('outreach_tasks').filter(t=>['first','reply'].includes(t.kind)&&[...ACTIVE,'failed','rejected'].includes(t.status)&&!t.sendStartedAt&&(t.scriptRevision||0)!==revision)){
   const client=task.clientId?get('outreach_clients',task.clientId):null,conv=task.clientId?get('conversations',task.clientId):null,lead=leadFor(task.userKey,task.profileUrl),contact=task.userKey?get('outreach_contacts',task.userKey):null,plan=planFor(lead,conv,contact);
   if(!client||client.stopped||client.closed||plan.blocked||!plan.text){task.status='cancelled';task.resolution='not-sent';task.reason=plan.reason||'客户状态已变化，新话术不可用于旧任务';cancelled++}
   else{const prior=task.qualificationHold?.previousStatus||task.status,preserved=['failed','rejected'].includes(prior)?prior:'review';Object.assign(task,{text:plan.text,refs:plan.refs||[],engine:plan.engine,version:plan.version,needsSummary:plan.needsSummary||{},stage:plan.stage,status:task.qualificationHold?'review':preserved,reason:'话术版本已更新，请核对新文案后重新审核'});if(task.qualificationHold)task.qualificationHold.previousStatus=preserved;updated++}
   task.scriptRevision=revision;task.updatedAt=now();delete task.workerId;delete task.leaseToken;delete task.leaseUntil;
   put('outreach_tasks',task.id,task);
  }
  if(updated||cancelled)event('更新待发送话术版本',{revision,updated,cancelled});
  return {updated,cancelled};
 }
 // Proactive messages use Beijing business hours; inbound reply tasks remain
 // eligible around the clock. China has no daylight-saving offset to resolve.
 function nextSendTime(at,account=''){const state=schedules.evaluate({policy:{...policy(),enabled:true},account,kind:'reminder',rows:[],at});return state.ready?at:state.retryAt?Date.parse(state.retryAt):at}
 function sendWindowOpen(account=''){const at=clock();return nextSendTime(at,account)===at&&schedules.accountRule(policy(),account).enabled}
 function proactiveWindow(t){return ['first','reminder'].includes(t.kind)&&!sendWindowOpen(t.account)}
 function dispatchFor(account,task,excludeId){return schedules.evaluate({policy:policy(),account,kind:task?.kind||'first',rows:all('outreach_tasks'),at:clock(),excludeId,notBefore:task?.kind==='reminder'?Date.parse(task.dueAt)||0:0})}
 const normalizedReply=text=>clean(text).replace(/\s+/g,' ');
 function replyAnchorFields(reply){return {anchorReplyTaskId:reply.id,anchorReplyMessageId:clean(reply.messageId,200),anchorReplyText:reply.text||'',anchorReplyFingerprint:digest(normalizedReply(reply.text))}}
 function reminderContext(client,rows=all('outreach_tasks')){
  if(!client||client.stopped||client.closed)return {reason:'客户已暂停、人工接管或关闭'};
  const conv=get('conversations',client.id),contact=get('outreach_contacts',client.userKey),last=latestCustomer(conv);
  if(!conv?.identityVerified||conv.orderVerified===false||conv.messages?.at(-1)?.role==='待确认'||!last?.id)return {reason:'客户尚未回复，或会话身份、顺序未确认'};
  if(contact?.closed||contact?.status==='confirmed'||contact?.consentWithdrawn)return {reason:'客资已确认、关闭或客户已撤回联系同意'};
  const plan=planFor(leadFor(client.userKey,client.profileUrl),conv,contact);
  if(plan.blocked||plan.facts?.refused||plan.facts?.contactDeclined||plan.stage==='客资已确认')return {reason:plan.reason||'客户已拒绝联系、确认客资或需要停止自动跟进'};
  const replies=rows.filter(t=>t.clientId===client.id&&t.account===client.account&&t.userKey===client.userKey&&t.kind==='reply');
  const reply=replies.filter(t=>t.status==='sent'&&Number.isFinite(Date.parse(t.sentAt))).sort((a,b)=>Date.parse(b.sentAt)-Date.parse(a.sentAt)||String(b.id).localeCompare(String(a.id)))[0];
  if(!reply||reply.customerMessageId!==last.id)return {reason:'等待本轮正常回复的服务器已发送回执'};
  if(replies.some(t=>t.id!==reply.id&&t.customerMessageId===last.id&&[...ACTIVE,'unknown'].includes(t.status)))return {reason:'本轮正常回复尚在审核、发送或结果待核对'};
  const lastCustomerIndex=conv.messages.map(message=>message.id).lastIndexOf(last.id),staffAfter=conv.messages.slice(lastCustomerIndex+1).filter(message=>message.role==='客服');
  if(staffAfter.length){
   // Platform IDs are authoritative. A synthetic DOM-observation receipt has no
   // stable platform ID, so only one exact normalized-text match is acceptable.
   const nativeId=reply.messageId&&!/^(?:observed:|dom:)/.test(reply.messageId),matches=message=>normalizedReply(message.text)===normalizedReply(reply.text)&&(!nativeId||message.id===reply.messageId);
   if(!matches(staffAfter.at(-1))||staffAfter.filter(matches).length!==1)return {reason:'最近客服回复与Agent正常回复锚点不一致或存在同文案歧义，请人工核对'};
  }
  const dueAt=new Date(nextSendTime(Date.parse(reply.sentAt)+policy().followupHours*3600000,client.account)).toISOString();
  return {client,conv,plan,reply,customerMessageId:last.id,replyTaskId:reply.id,dueAt,dedupeKey:digest(['reminder',client.userKey,client.account,last.id,reply.id].join('|'))};
 }
 function reminderCheck(t){
  const context=reminderContext(get('outreach_clients',t.clientId));
  if(context.reason)throw Error(context.reason);
  if(context.customerMessageId!==t.customerMessageId||context.replyTaskId!==t.anchorReplyTaskId||context.dedupeKey!==t.dedupeKey)throw Error('客户消息或正常回复已变化，旧提醒不可发送');
  return context;
 }
 function tick(){
  expire();let cancelled=reconcileFirstTasks();const refreshed=refreshScriptTasks();cancelled+=refreshed.cancelled;let rows=all('outreach_tasks'),created=0;
  for(const task of rows.filter(t=>t.kind==='reminder'&&[...ACTIVE,'failed','rejected'].includes(t.status)&&!t.sendStartedAt)){
   try{
    const context=reminderCheck(task),profile=currentScriptProfile(),revision=profile?.revision||0;
    let changed=task.dueAt!==context.dueAt;task.dueAt=context.dueAt;
    if((task.scriptRevision||0)!==revision){
     const prior=task.status;task.text=reminderMessage(profile);task.scriptRevision=revision;
     task.status=['failed','rejected'].includes(prior)?prior:'review';
     task.reason='跟进话术版本已更新，请核对新文案后重新审核';
     delete task.workerId;delete task.leaseToken;delete task.leaseUntil;changed=true;
    }
    if(changed){task.updatedAt=now();put('outreach_tasks',task.id,task)}
   }catch(error){task.status='cancelled';task.reason=error.message;task.updatedAt=now();put('outreach_tasks',task.id,task);cancelled++}
  }
  const pol=policy();
  if(pol.enabled&&pol.followupEnabled){
   rows=all('outreach_tasks');
   for(const client of all('outreach_clients')){
    if(!sendWindowOpen(client.account))continue;
    const context=reminderContext(client,rows);
    if(context.reason||Date.parse(context.dueAt)>clock()||rows.some(t=>t.dedupeKey===context.dedupeKey||t.kind==='reminder'&&t.clientId===client.id&&t.customerMessageId===context.customerMessageId&&t.anchorReplyTaskId===context.replyTaskId))continue;
    const profile=currentScriptProfile();
    const task={id:id(),dedupeKey:context.dedupeKey,userKey:client.userKey,clientId:client.id,account:client.account,profileUrl:client.profileUrl,name:client.name,kind:'reminder',status:pol.mode==='auto'?'queued':'review',text:reminderMessage(profile),scriptRevision:profile?.revision||0,refs:[],engine:'规则跟进调度（未接大模型）',version:'rain-canopy-followup-20261104',needsSummary:context.plan.needsSummary||{},unresolvedQuestions:client.pendingQuestions||[],stage:'等待客户回复',customerMessageId:context.customerMessageId,...replyAnchorFields(context.reply),dueAt:context.dueAt,createdAt:now(),updatedAt:now()};
    put('outreach_tasks',task.id,task);rows.push(task);created++;event('创建单次跟进提醒',{id:task.id,userKey:task.userKey,customerMessageId:task.customerMessageId,replyTaskId:task.anchorReplyTaskId});
   }
  }
  return {created,cancelled};
 }
 function followupView(client,rows){
  const context=reminderContext(client,rows);
  if(context.reason)return {status:'ineligible',reason:context.reason};
  const task=rows.find(t=>t.dedupeKey===context.dedupeKey||t.kind==='reminder'&&t.clientId===client.id&&t.customerMessageId===context.customerMessageId&&t.anchorReplyTaskId===context.replyTaskId);
  const detail={customerMessageId:context.customerMessageId,replyTaskId:context.replyTaskId,dueAt:context.dueAt,nextSendAt:new Date(nextSendTime(Math.max(clock(),Date.parse(context.dueAt)),client.account)).toISOString()};
  if(task)return {...detail,status:task.status,taskId:task.id};
  if(!policy().enabled||!policy().followupEnabled)return {...detail,status:'paused'};
  return {...detail,status:Date.parse(context.dueAt)>clock()?'waiting':!sendWindowOpen(client.account)?'quiet':'due'};
 }
 function createTask(client,lead,conv,kind){
  const pol=policy(),contact=get('outreach_contacts',client.userKey),plan=planFor(lead,conv,contact);
  client.stage=plan.stage;client.reason=plan.reason||'';mergePendingQuestions(client,plan);
  for(const field of ['city','size','installation'])if(plan.facts?.[field])client[field]=plan.facts[field];
  if(plan.facts?.installation)client.installationRequested=plan.facts.installationRequested===true;
  if(plan.blocked){saveClient(client);return null}
  if(!plan.text)return null;
  const sourceId=kind==='first'?'first':latestCustomer(conv)?.id;
  if(!sourceId)return null;
  const key=digest(client.userKey+'|'+(kind==='first'?'global-first':client.account+'|'+sourceId));
  if(all('outreach_tasks').some(t=>t.dedupeKey===key&&t.resolution!=='not-sent'))return null;
  if(kind==='first'&&all('outreach_tasks').some(t=>t.userKey===client.userKey&&['sent','unknown'].includes(t.status)))return null;
  const task={id:id(),dedupeKey:key,userKey:client.userKey,clientId:client.id,account:client.account,profileUrl:client.profileUrl,name:client.name,kind,status:pol.mode==='auto'?'queued':'review',text:plan.text,refs:plan.refs||[],engine:plan.engine,version:plan.version,scriptRevision:plan.scriptRevision||0,needsSummary:plan.needsSummary||{},unresolvedQuestions:client.pendingQuestions,stage:plan.stage,customerMessageId:sourceId,createdAt:now(),updatedAt:now()};
  put('outreach_tasks',task.id,task);saveClient(client);event('创建私信任务',{id:task.id,kind,userKey:task.userKey});return task;
 }
 function rawFirstEligible(lead,threshold){
  const analysis=lead?.analysis,latest=lead?.latestAnalysis;
  return !!normalizeProfile(lead?.commenterProfileUrl)&&!['同行','已关闭','人工跟进'].includes(lead?.status)&&analysis?.eligible===true&&Array.isArray(analysis.exclusions)&&analysis.exclusions.length===0&&Number.isFinite(analysis.score)&&analysis.score>=threshold&&![analysis,latest].some(value=>value&&(value.peer||value.negative||value.risk));
 }
 function ingestCollected({account,userKeys}={}){
  account=clean(account,80);const pol=policy(),enabled=!!account&&pol.enabled&&pol.realtimeFirstEnabled&&schedules.accountRule(pol,account).enabled;
  const result={enabled:!!enabled,created:0,queued:0,qualificationPending:0};if(!enabled)return result;
  const keys=[...new Set(Array.isArray(userKeys)?userKeys:[])].slice(0,200);
  for(const collectedKey of keys){
   const lead=get('leads',collectedKey);if(!rawFirstEligible(lead,pol.dmThreshold))continue;
   const profile=normalizeProfile(lead.commenterProfileUrl),key=identityHash(profile),qualification=qualificationGate(lead);
   if(!key||qualification.status==='peer'||get('outreach_contacts',key))continue;
   const related=all('outreach_clients').filter(client=>client.userKey===key);
   if(related.some(client=>client.stopped||client.closed||client.stage==='停止联系'))continue;
   if(all('conversations').some(conv=>conv.userKey===key&&conv.messages?.length))continue;
   if(all('outreach_tasks').some(task=>task.userKey===key&&['sent','unknown','leased'].includes(task.status)))continue;
   const client=entry(account,key,profile,lead.commenterName),conv=get('conversations',client.id);
   if(client.stopped||client.closed||conv?.messages?.length)continue;
   client.score=lead.analysis.score;
   const task=createTask(client,lead,conv,'first');if(!task)continue;
   if(qualification.blocked){task.qualificationHold={previousStatus:task.status,heldAt:now()};task.status='review';task.reason='等待插件核验本人主页；核验通过后恢复原审批状态';put('outreach_tasks',task.id,task);result.qualificationPending++}
   else if(task.status==='queued')result.queued++;
   result.created++;
  }
  return result;
 }
 function accountNames(){
  const pol=policy(),time=clock();return [...new Set([...all('outreach_clients').map(value=>value.account),...all('outreach_tasks').map(value=>value.account),...pol.accountRules.map(value=>value.account),...all('plugin_access_tokens').filter(token=>!token.revoked&&Date.parse(token.expiresAt)>time).map(value=>value.account)].filter(Boolean))];
 }
 function queueDispatch(account,tasks){
  const pol=policy(),blocked=schedules.accountRule(pol,account);
  if(!pol.enabled||!blocked.enabled)return dispatchFor(account,{kind:'reply'});
  const leased=all('outreach_tasks').filter(task=>task.account===account&&task.status==='leased');
  if(leased.length)return {ready:false,retryAt:new Date(Math.max(clock(),...leased.map(task=>Date.parse(task.leaseUntil)||clock()+180000))).toISOString(),reason:'本账号有执行中的任务'};
  const states=tasks.filter(task=>task.status==='queued').map(task=>task.kind==='reminder'&&!pol.followupEnabled?{ready:false,retryAt:'',reason:'跟进提醒已暂停'}:dispatchFor(account,task));
  if(states.some(state=>state.ready))return {ready:true,retryAt:'',reason:'有可发送任务'};
  const next=states.filter(state=>state.retryAt).sort((a,b)=>Date.parse(a.retryAt)-Date.parse(b.retryAt))[0];
  return next||states[0]||{ready:false,retryAt:'',reason:tasks.some(task=>task.qualificationHold)?'等待插件核验本人主页，通过后恢复原审批状态':'没有可发送的任务'};
 }
 function importConversation(b){
  const account=clean(b.account,80),profile=normalizeProfile(b.profileUrl),stable=!!account&&!!profile;
  if(!Array.isArray(b.messages)||b.messages.length>500)throw Error('会话消息格式错误');
  const key=stable?identityHash(profile):clean(b.userKey,300);
  if(!key)throw Error('缺少客户主页身份，不能凭昵称关联客户');
  const cid=stable?clientId(account,key):key;
  const prior=get('conversations',cid);
  const messages=b.messages.slice(-100).map((m,index)=>{const role=['客户','客服','待确认'].includes(m.role)?m.role:'待确认',text=clean(m.text),at=clean(m.at,100);return {id:clean(m.id,200)||digest([role,text,at,Number.isFinite(m.index)?m.index:index].join('|')),role,text,at,index:Number.isFinite(m.index)?m.index:index}}).filter(m=>m.text);
  const old=prior?.messages||[],seen=new Set(old.map(m=>m.id)),added=messages.filter(m=>!seen.has(m.id));
  if(prior&&!added.length)return {duplicate:true,userKey:key,identityVerified:stable};
  const merged=[...old,...added].slice(-500),c={id:cid,userKey:key,account,name:clean(b.name,100),profileUrl:profile,messages:merged,identityVerified:stable,orderVerified:b.orderVerified!==false,fingerprint:digest(JSON.stringify(merged)),at:now()};
  put('conversations',cid,c);
  for(const d of all('drafts').filter(d=>[key,cid].includes(d.userKey)&&d.status==='已通过')){d.status='待审核';d.revision++;put('drafts',d.id,d)}
  event('同步会话',{userKey:key,count:messages.length,identityVerified:stable});
  const facts=extractCustomerFacts(merged),lead=leadFor(key,profile);
  const client=entry(account,key,profile,c.name);client.city=facts.city||client.city||'';client.size=facts.size||client.size||'';client.score=lead?.analysis?.score||0;
  let contact=get('outreach_contacts',key);
  if(facts.contactDeclined&&contact){
   if(!contact.consentWithdrawn)contact.consentWithdrawnAt=now();
   contact.status='pending';contact.consentWithdrawn=true;contact.reconsentDisclosures=[];
   for(const item of contact.contacts||[]){item.status='pending';item.consented=false}
   contact.updatedAt=now();put('outreach_contacts',key,contact);cancelPending(key,'客户拒绝或撤回站外联系同意，保留站内答疑');
  }
  if(facts.contactInvalidated&&contact){contact.status='pending';contact.invalidated=true;for(const x of contact.contacts){x.status='pending';x.verified=false;x.consented=false}contact.updatedAt=now();put('outreach_contacts',key,contact);cancelPending(key,'客户更正联系方式，停止使用旧号')}
  if(facts.contacts.length){
   if(contact?.consentWithdrawn){
    // A willingness statement cannot revive an old consent. Record a fresh
    // customer disclosure observed after withdrawal, then require its own later
    // confirmation and explicit consent before restoring contact permission.
    const addedIds=new Set(added.filter(message=>message.role==='客户').map(message=>message.id));
    const disclosures=new Map((contact.reconsentDisclosures||[]).map(item=>[item.account+'|'+item.type,item]));
    for(const item of facts.contacts){const source=merged[item.messageIndex];if(item.sourceRole==='客户'&&source?.role==='客户'&&addedIds.has(source.id))disclosures.set(account+'|'+item.type,{account,type:item.type,value:item.value,messageId:source.id})}
    contact.reconsentDisclosures=[...disclosures.values()].slice(-20);
    const renewed=facts.contacts.every(item=>{const source=merged[item.messageIndex],record=disclosures.get(account+'|'+item.type);return item.sourceRole==='客户'&&item.verified===true&&item.consented===true&&item.status==='confirmed'&&record?.value===item.value&&record.messageId===source?.id});
    if(renewed){contact.consentWithdrawn=false;contact.consentRestoredAt=now()}
   }
   const contacts=facts.contacts.map(v=>{const priorItem=!contact?.invalidated&&!contact?.consentWithdrawn&&contact?.contacts?.find(x=>x.type===v.type&&x.value===v.value);return contact?.consentWithdrawn?{...v,status:'pending',consented:false}:{...v,status:v.status==='confirmed'||priorItem?.status==='confirmed'?'confirmed':'pending'}});
   contact={...(contact||{}),userKey:key,name:client.name,profileUrl:profile,contacts,invalidated:false,status:contacts.every(v=>v.status==='confirmed')?'confirmed':'pending',city:client.city,size:client.size,owner:contact?.owner||'',notes:contact?.notes||[],updatedAt:now()};
   put('outreach_contacts',key,contact);
  }
  const plan=planFor(lead,c,contact);client.stage=client.stopped?'人工接管':plan.stage;client.reason=plan.reason||'';client.contactStatus=contact?.status||'none';
  const needs=plan.facts||facts;
  if(needs.city)client.city=needs.city;if(needs.size)client.size=needs.size;
  if(['包安装','仅材料'].includes(needs.installation)&&typeof needs.installationRequested==='boolean'){client.installation=needs.installation;client.installationRequested=needs.installationRequested}
  mergePendingQuestions(client,plan);
  if(!client.stopped&&!plan.blocked&&merged.at(-1)?.role==='客服')client.stage='等待客户回复';
  if(contact?.status==='confirmed'&&!facts.refused)client.stage='人工跟进';
  if(plan.contacts?.length&&contact&&!contact.consentWithdrawn){contact.contacts=plan.contacts;contact.status=plan.contacts.every(x=>x.status==='confirmed')?'confirmed':'pending';contact.updatedAt=now();put('outreach_contacts',key,contact);client.contactStatus=contact.status}
  saveClient(client);
  // A legacy/nickname-only sync remains visible for manual review, never enters the send queue.
  const newCustomer=added.filter(m=>m.role==='客户').at(-1);
  if(newCustomer)for(const task of all('outreach_tasks').filter(t=>t.clientId===cid&&t.kind==='reminder'&&ACTIVE.includes(t.status)&&!t.sendStartedAt&&t.customerMessageId!==latestCustomer(c)?.id)){task.status='cancelled';task.reason='客户有新消息，旧提醒已失效';task.updatedAt=now();put('outreach_tasks',task.id,task)}
  if(plan.blocked||facts.refused||contact?.status==='confirmed')cancelPending(key,plan.reason||'客资已确认，转人工跟进');
  else if(stable&&c.orderVerified&&!client.stopped&&!client.closed&&newCustomer&&merged.at(-1)?.role==='客户'){
   cancelPending(key,'客户有新消息，旧话术已失效');
   createTask(client,lead,c,'reply');
  }
  const mirror={id:cid,userKey:key,name:c.name,stage:client.stage,draft:plan.text,status:plan.blocked?'人工接管':'待审核',source:plan.engine,at:now()};put('followups',cid,mirror);
  return {saved:true,userKey:key,identityVerified:stable,stage:client.stage,contactStatus:client.contactStatus};
 }
 function actionable(t,{sending=false}={}){
  if(['first','reply'].includes(t.kind)&&(t.scriptRevision||0)!==(currentScriptProfile()?.revision||0))throw Error('话术版本已更新，请刷新并重新审核任务');
  const docs=currentKnowledge().docs;
  for(const ref of t.refs||[]){
   const doc=docs.find(d=>typeof ref.id==='string'&&ref.id&&d.id===ref.id),revision=ref.revision===undefined?1:ref.revision;
   const reviewStatus=doc?.reviewStatus??doc?.status,reviewAllowed=['已审核','已确认','approved'].includes(reviewStatus);
   const approved=doc?.approved!==false&&(doc?.approved===true||reviewAllowed)&&(reviewStatus==null||reviewAllowed);
   if(!doc||!approved||doc.enabled===false||!Number.isSafeInteger(revision)||revision<1||!Number.isSafeInteger(doc.revision)||doc.revision<1||revision!==doc.revision)throw Error('知识依据缺失、已更新或撤销审核，请取消旧任务并重新生成');
  }
  const c=get('outreach_clients',t.clientId),conv=get('conversations',t.clientId),lead=leadFor(t.userKey,t.profileUrl),contact=get('outreach_contacts',t.userKey);
  if(!normalizeProfile(t.profileUrl)||identityHash(t.profileUrl)!==t.userKey)throw Error('客户身份无效');
  if(c?.stopped||c?.closed||contact?.closed)throw Error('客户已暂停或关闭');
  if(contact?.status==='confirmed')throw Error('客资已确认，请人工跟进');
  const plan=planFor(lead,conv,contact);if(plan.blocked)throw Error(plan.reason||'需要人工接管');
  if(/百分之百|100%|绝对(?:防漏|防水|抗风|安全)|保证(?:不漏|抗风|成交)|(?:加|留).{0,4}(?:v信|薇信|微[\s·.]+信)/i.test(t.text))throw Error('话术包含未经确认的承诺或联系方式变体，请人工修改');
  if(conv?.orderVerified===false||conv?.messages?.at(-1)?.role==='待确认')throw Error('会话方向或顺序未确认');
  if(t.kind==='first'){
   if(!lead||!candidate(lead,policy().dmThreshold).eligible)throw Error('客户已不符合私信候选条件');
   if(conv?.messages?.length)throw Error('会话已有消息，取消首信并核对接待任务');
   const recent=all('outreach_tasks').find(x=>x.userKey===t.userKey&&x.id!==t.id&&['sent','unknown'].includes(x.status)&&clock()-Date.parse(x.sentAt||x.updatedAt)<policy().cooldownHours*3600000);
   if(recent)throw Error('客户仍在主动联系冷却期');
  }else if(t.kind==='reminder'){
   if((t.scriptRevision||0)!==(currentScriptProfile()?.revision||0))throw Error('跟进话术版本已变化，请刷新并重新审核');
   const context=reminderCheck(t);
   if(sending&&(!policy().followupEnabled||!policy().enabled))throw Error('跟进提醒或账号发送策略已停用');
   if(sending&&Date.parse(context.dueAt)>clock())throw Error('本轮跟进提醒尚未到期');
  }else{
   if(!conv||latestCustomer(conv)?.id!==t.customerMessageId||conv.messages.at(-1)?.role!=='客户')throw Error('客户消息已变化或已回复，旧任务不可发送');
  }
  if(sending){const dispatch=dispatchFor(t.account,t,t.id);if(!dispatch.ready)throw Error(dispatch.reason)}
 }
 function limits(account,taskId,kind){
  const state=dispatchFor(account,{kind:kind||'reply'},taskId);if(!state.ready)throw Error(state.reason);return state;
 }
 function validateLease(b){const t=get('outreach_tasks',b.id);if(!t||t.account!==b.account||t.workerId!==b.workerId||t.leaseToken!==b.leaseToken||t.status!=='leased'||Date.parse(t.leaseUntil)<clock())throw Error('任务领取已失效，请核对发送结果');return t}
 function handle(p,b,r){
  const admin=r==='admin';if(!admin&&r!=='sixin')throw Error('禁止访问');if(['/api/outreach/state','/api/outreach/queue','/api/outreach/claim'].includes(p))tick();else expire();
  if(p==='/api/outreach/state'){
   if(!admin)throw Error('禁止访问');const tasks=all('outreach_tasks'),items=all('outreach_clients').map(client=>({...client,followup:followupView(client,tasks)})),contacts=all('outreach_contacts').map(contactView),reminders=tasks.filter(task=>task.kind==='reminder');
   const accounts=accountNames();return {policy:policy(),followup:{enabled:policy().followupEnabled,hours:policy().followupHours,window:'按账号北京时间时段（未配置时09:00-21:00）',waiting:items.filter(c=>['waiting','quiet'].includes(c.followup.status)).length,due:items.filter(c=>c.followup.status==='due').length,created:reminders.length,pending:reminders.filter(t=>ACTIVE.includes(t.status)).length,sent:reminders.filter(t=>t.status==='sent').length,unknown:reminders.filter(t=>t.status==='unknown').length},accounts,accountUsage:accounts.map(account=>schedules.usage({policy:policy(),account,rows:tasks,at:clock()})),items:items.slice(0,1000),tasks:tasks.slice(0,500).map(safeTask),contacts:contacts.slice(0,1000),stats:{eligible:all('leads').filter(l=>candidate(l,policy().dmThreshold).eligible).length,clients:items.length,tasks:tasks.length,sent:tasks.filter(t=>t.status==='sent').length,waiting:items.filter(c=>c.stage==='等待客户回复').length,pending:contacts.filter(c=>c.status==='pending').length,confirmed:contacts.filter(c=>c.status==='confirmed').length,unknown:tasks.filter(t=>t.status==='unknown').length},realSendEnabled:policy().enabled,engine:'规则与知识库检索（未接大模型）'};
  }
  if(p==='/api/outreach/policy'){
   if(!admin)throw Error('禁止访问');const pol=policy();if(b.enabled!==undefined)pol.enabled=!!b.enabled;if(b.followupEnabled!==undefined)pol.followupEnabled=!!b.followupEnabled;if(b.mode!==undefined){if(!['review','auto'].includes(b.mode))throw Error('发送模式无效');pol.mode=b.mode}
   if(b.realtimeFirstEnabled!==undefined){if(typeof b.realtimeFirstEnabled!=='boolean')throw Error('实时首信开关无效');pol.realtimeFirstEnabled=b.realtimeFirstEnabled}
   if(b.accountRules!==undefined)pol.accountRules=schedules.normalizeRules(b.accountRules);
   for(const [key,min,max] of [['dmThreshold',0,100],['dailyLimit',1,200],['cooldownHours',1,720],['minIntervalSeconds',60,86400],['followupHours',1,168]])if(b[key]!==undefined){const n=Number(b[key]);if(!Number.isInteger(n)||n<min||n>max)throw Error(key+'超出允许范围');pol[key]=n}
   put('outreach_policy','main',pol);event('更新跟进策略',{...pol});return pol;
  }
  if(p==='/api/outreach/prepare'){
   if(!admin)throw Error('禁止访问');const account=accountName(b);let created=0,skipped=0;
   for(const lead of all('leads')){
    const profile=normalizeProfile(lead.commenterProfileUrl),key=identityHash(profile);if(!key||!candidate(lead,policy().dmThreshold).eligible){skipped++;continue}
    const contact=get('outreach_contacts',key),prior=all('outreach_tasks').find(t=>t.userKey===key&&['sent','unknown','leased'].includes(t.status));
    if(contact||prior){skipped++;continue}
    const c=entry(account,key,profile,lead.commenterName);c.score=lead.analysis?.score||0;
    const conv=get('conversations',c.id);if(conv?.messages?.length||c.stopped||c.closed){skipped++;continue}
    if(createTask(c,lead,conv,'first'))created++;else skipped++;
   }return {created,skipped};
  }
  if(p==='/api/outreach/review'){
   if(!admin)throw Error('禁止访问');const t=get('outreach_tasks',b.id);if(!t||!['review','queued','rejected'].includes(t.status))throw Error('任务状态不可审核');
   if(t.qualificationHold&&b.approve===true)throw Error('客户本人主页尚未核验通过，暂不可批准首信');
   if(b.text!==undefined){const text=clean(b.text,1500);if(!text)throw Error('话术不能为空');t.text=text;t.status='review';t.reason='修改后需重新审核';if(t.qualificationHold)t.qualificationHold.previousStatus='review'}
   else if(b.approve===true){actionable(t);t.status='queued';t.reviewedAt=now();t.reason='人工审核通过'}else{t.status='rejected';t.reason='人工退回';delete t.qualificationHold}
   t.updatedAt=now();put('outreach_tasks',t.id,t);event('审核私信任务',{id:t.id,status:t.status});return safeTask(t);
  }
  if(p==='/api/outreach/queue'){
   const account=accountName(b),tasks=all('outreach_tasks').filter(task=>task.account===account&&!['cancelled','rejected'].includes(task.status)).reverse();
   const held=task=>task.kind==='first'&&task.status==='review'&&!!task.qualificationHold;
   const rank=task=>task.status==='leased'?0:task.status==='unknown'?1:task.status==='queued'?2:task.status==='review'&&!held(task)?3:held(task)?4:task.status==='failed'?5:task.status==='sent'?6:7;
   // FIFO within each state follows row insertion order, exactly as claim does.
   // Recent held profiles must never hide older already-approved work.
   const ordered=tasks.map((task,index)=>({task,index})).sort((a,b)=>rank(a.task)-rank(b.task)||a.index-b.index).map(entry=>entry.task);
   const summary={total:tasks.length,leased:0,queued:0,qualificationPending:0,qualificationHeldFailed:0,manualReview:0,failed:0,unknown:0,sent:0};
   for(const task of tasks){
    if(held(task)){summary.qualificationPending++;if(task.qualificationHold.previousStatus==='failed')summary.qualificationHeldFailed++}
    else if(task.status==='review')summary.manualReview++;
    else if(['leased','queued','failed','unknown','sent'].includes(task.status))summary[task.status]++;
   }
   return {policy:policy(),items:ordered.slice(0,100).map(safeTask),summary,dispatch:queueDispatch(account,tasks),accountRule:schedules.accountRule(policy(),account)};
  }
  if(p==='/api/outreach/claim'){
   const account=accountName(b),workerId=clean(b.workerId,100);if(!workerId)throw Error('缺少插件设备标记');const pol=policy(),tasks=all('outreach_tasks').filter(t=>t.account===account),dispatch=queueDispatch(account,tasks);
   if(!dispatch.ready)return {task:null,policy:pol,reason:dispatch.reason,retryAt:dispatch.retryAt};
   const rows=tasks.slice().reverse().filter(t=>t.status==='queued'&&(!b.taskId||t.id===b.taskId));let deferredDispatch=null;
   for(const t of rows){
    const gate=t.kind==='reminder'&&!pol.followupEnabled?{ready:false,retryAt:'',reason:'跟进提醒已暂停'}:dispatchFor(account,t,t.id);
    if(!gate.ready){if(!deferredDispatch||gate.retryAt&&(!deferredDispatch.retryAt||gate.retryAt<deferredDispatch.retryAt))deferredDispatch=gate;continue}
    try{actionable(t)}catch(e){t.status='cancelled';t.reason=e.message;put('outreach_tasks',t.id,t);continue}
    // Eligibility validation can cross a window boundary. Scheduling is a
    // deferral, never a reason to cancel otherwise valid approved work.
    const latestGate=dispatchFor(account,t,t.id);if(!latestGate.ready){deferredDispatch=latestGate;continue}
    t.status='leased';t.workerId=workerId;t.leaseToken=crypto.randomBytes(24).toString('hex');t.claimedAt=now();t.leaseUntil=new Date(clock()+180000).toISOString();put('outreach_tasks',t.id,t);return {task:t,policy:pol};
   }return {task:null,policy:pol,reason:deferredDispatch?.reason||(all('outreach_tasks').some(t=>t.account===account&&t.qualificationHold)?'等待插件核验本人主页，通过后恢复原审批状态':'没有可发送的任务'),retryAt:deferredDispatch?.retryAt||''};
  }
  if(p==='/api/outreach/preflight'){
   const t=validateLease(b);if(t.sendStartedAt)throw Error('任务已进入发送，禁止重复执行');actionable(t);
   const dispatch=t.kind==='reminder'&&!policy().followupEnabled?{ready:false,retryAt:'',reason:'跟进提醒已暂停'}:dispatchFor(t.account,t,t.id);
   if(!dispatch.ready){
    t.status='queued';t.reason=dispatch.reason;t.updatedAt=now();
    for(const field of ['workerId','leaseToken','leaseUntil','claimedAt','sendStartedAt','sendContextCheck','expectedIncomingId'])delete t[field];
    put('outreach_tasks',t.id,t);return {deferred:true,task:null,retryAt:dispatch.retryAt,reason:dispatch.reason};
   }
   if(t.kind==='reminder')Object.assign(t,replyAnchorFields(reminderCheck(t).reply));t.sendStartedAt=now();t.sendContextCheck=true;t.expectedIncomingId=['reply','reminder'].includes(t.kind)?t.customerMessageId:'';put('outreach_tasks',t.id,t);return {task:t};
  }
  if(p==='/api/outreach/result'){
   const existing=get('outreach_tasks',b.id);if(existing&&existing.account===b.account&&existing.workerId===b.workerId&&existing.leaseToken===b.leaseToken&&['sent','failed','unknown','cancelled'].includes(existing.status))return {duplicate:true,status:existing.status};
   const t=validateLease(b);if(!['sent','failed','unknown'].includes(b.status))throw Error('发送结果无效');
   t.status=b.status==='sent'&&(!t.sendStartedAt||!clean(b.messageId,200))?'unknown':b.status;
   if(t.status==='failed'&&t.sendStartedAt&&b.attempted!==false)t.status='unknown';t.messageId=clean(b.messageId,200);t.reason=clean(b.error,500)||'';t.updatedAt=now();if(t.status==='sent')t.sentAt=now();put('outreach_tasks',t.id,t);
   const c=get('outreach_clients',t.clientId);if(c){c.stage=t.status==='sent'?'等待客户回复':t.status==='unknown'?'发送结果待核对':'发送失败';saveClient(c)}event('私信执行回执',{id:t.id,status:t.status,messageId:t.messageId});return {status:t.status};
  }
  if(p==='/api/outreach/task'){
   if(!admin)throw Error('禁止访问');const t=get('outreach_tasks',b.id);if(!t)throw Error('任务不存在');
   if(b.action==='cancel'&&['review','queued','failed','rejected'].includes(t.status)){t.status='cancelled';t.reason='人工取消';delete t.qualificationHold}
   else if(b.action==='retry'&&t.status==='failed'){actionable(t);t.status='review';delete t.sendStartedAt;delete t.leaseToken;delete t.workerId;t.reason='未点击发送的失败任务，重新审核'}
   else if(['resolve-sent','resolve-not-sent'].includes(b.action)&&t.status==='unknown'){t.status=b.action==='resolve-sent'?'sent':'cancelled';t.resolution=b.action==='resolve-sent'?'sent':'not-sent';t.reason='管理员在平台核对'+(t.resolution==='sent'?'已发送':'未发送');t.resolvedAt=now();if(t.resolution==='sent')t.sentAt=now();event('人工核对发送结果',{id:t.id,resolution:t.resolution})}
   else throw Error('当前状态不允许此操作，结果未知的任务须人工核对');put('outreach_tasks',t.id,t);return safeTask(t);
  }
  if(p==='/api/outreach/client'){
   if(!admin)throw Error('禁止访问');const key=clean(b.userKey,300),account=accountName(b),c=get('outreach_clients',clientId(account,key));if(!c)throw Error('客户不存在');
   if(b.action==='resume'){c.stopped=false;c.stage='待人工核对后续任务'}else if(['stop','handoff'].includes(b.action)){c.stopped=true;c.stage=b.action==='stop'?'停止自动跟进':'人工接管';cancelPending(key,c.stage)}else throw Error('客户操作无效');saveClient(c);event('调整客户跟进',{userKey:key,account,action:b.action});return c;
  }
  if(p==='/api/outreach/contact'){
   if(!admin)throw Error('禁止访问');const c=get('outreach_contacts',clean(b.userKey,300));if(!c)throw Error('客资不存在');
   if(b.action==='reveal'){event('查看客资明文',{userKey:c.userKey});return {value:c.contacts.map(x=>(x.type==='phone'?'手机 ':'微信 ')+x.value).join('；')}}
   if(b.action==='confirm'){if(c.consentWithdrawn)throw Error('客户已撤回联系同意，须由客户重新提供联系方式并明确同意');c.status='confirmed';c.confirmedBy='管理员核对';c.confirmedAt=now();for(const x of c.contacts)x.status='confirmed';cancelPending(c.userKey,'客资已确认，转人工跟进')}
   else if(b.action==='assign')c.owner=clean(b.owner,100);
   else if(b.action==='note'){const note=clean(b.note,1000);if(!note)throw Error('备注不能为空');c.notes=[...(c.notes||[]),{text:note,at:now()}].slice(-100)}
   else if(b.action==='close'){c.closed=true;cancelPending(c.userKey,'人工关闭客资')}
   else throw Error('客资操作无效');c.updatedAt=now();put('outreach_contacts',c.userKey,c);for(const item of all('outreach_clients').filter(x=>x.userKey===c.userKey)){item.contactStatus=c.status;item.owner=c.owner;item.closed=c.closed||false;if(c.status==='confirmed')item.stage='人工跟进';saveClient(item)}event('更新客资',{userKey:c.userKey,action:b.action});return contactView(c);
  }
  throw Error('跟进接口不存在');
 }
 return {handle,importConversation,policy,tick,reconcileFirstTasks,refreshScriptTasks,ingestCollected};
};
