'use strict';
// Qualification is independent of comment intent/score. Only the account's own
// visible identity/profile may establish its role as an industry supplier.
const VERSION='canopy-profile-qualification-v1';
// JSON clients cannot supply this server-only account binding marker.
const ACCOUNT_BINDING=Symbol('peer-account-binding');
const clean=(value,max=1000)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,max):'';
const INDUSTRY=/雨棚|车棚|窗棚|遮阳棚|遮雨棚|阳光房|门窗|幕墙|铝艺/;
const LEGAL=/有限公司|有限责任公司|加工厂|生产厂家|源头工厂|工厂|厂家|经营部|商行|门窗店|雨棚店/;
const ROLE=/厂家直销|专业(?:生产|加工|安装)|生产厂家|加工定制|承接.{0,12}(?:安装|工程)|定制安装|门窗安装|安装师傅|安装团队|源头工厂|批发|招(?:商|代理)|经销|销售安装|(?:主营|专注|经营|从事).{0,12}(?:门窗|雨棚|阳光房|幕墙)|(?:门窗|雨棚|阳光房).{0,12}(?:\d{1,2}|十)年(?:质保|保修)/;
const CASE=/施工案例|安装案例|工程案例|完工实拍|现场安装|门窗施工|雨棚施工/;
const BUYER=/我家|自家|求推荐|求助|想装|想买|需要安装|寻找|找师傅|请问|咨询|有没有|能否|怎么|多少|靠谱吗|可靠吗|[？?]/;
function normalizeProfile(value){try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='www.douyin.com'&&!u.username&&!u.password&&!u.port&&/^\/user\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)?u.origin+u.pathname.replace(/\/$/,''):''}catch{return ''}}
function evidence(field,text,rule){return {field,text:clean(text,180).replace(/1[3-9]\d{9}/g,'[手机号已遮盖]'),rule}}
function assessProfile(input={}){
 const name=clean(input.name,100),bio=clean(input.bio,1200),works=Array.isArray(input.works)?input.works.slice(0,8).map(x=>clean(x,180)).filter(Boolean):[];
 const proof=[];
 if(INDUSTRY.test(name)&&!BUYER.test(name)&&LEGAL.test(name))proof.push(evidence('name',name,'industry-business-name'));
 if(proof.length)return {status:'peer',reason:'昵称同时包含本行业与经营主体证据',reasonCodes:['industry-business-name'],evidence:proof};
 if(bio&&!BUYER.test(bio)&&((INDUSTRY.test(bio)&&(ROLE.test(bio)||LEGAL.test(bio)))||(INDUSTRY.test(name)&&ROLE.test(bio)))){
  proof.push(evidence('bio',bio,'industry-supplier-bio'));
  if(INDUSTRY.test(name))proof.unshift(evidence('name',name,'industry-name-context'));
  return {status:'peer',reason:'本人简介表明从事本行业供给或安装业务',reasonCodes:['industry-supplier-bio'],evidence:proof};
 }
 const cases=works.filter(text=>INDUSTRY.test(text)&&!BUYER.test(text)&&(CASE.test(text)||ROLE.test(text)));
 if(cases.length>=2)return {status:'peer',reason:'本人多条作品包含本行业施工或经营案例',reasonCodes:['multiple-own-industry-cases'],evidence:cases.slice(0,3).map(text=>evidence('work',text,'own-industry-case'))};
 const suspiciousName=INDUSTRY.test(name)&&!BUYER.test(name)&&/安装|工程|定制|加工|建材|师傅|门店|批发|直销/.test(name);
 if(suspiciousName||cases.length)return {status:'needs_review',reason:'存在本行业经营线索，需核验客户身份',reasonCodes:['possible-industry-supplier'],evidence:[...(suspiciousName?[evidence('name',name,'possible-business-name')]:[]),...cases.map(text=>evidence('work',text,'single-own-industry-case'))]};
 return {status:'normal',reason:'已读取的本人资料未发现本行业经营组合证据',reasonCodes:[],evidence:[]};
}
function qualificationGate(lead={}){
 const profileUrl=normalizeProfile(lead.commenterProfileUrl),nameResult=assessProfile({name:lead.commenterName});
 const base={status:'pending',blocked:true,reason:'等待核验本人主页资料，首次私信暂不可发送',reasonCodes:['profile-not-verified'],evidence:[],source:'legacy',profileUrl,ruleVersion:VERSION,checkedAt:''};
 if(nameResult.status==='peer')return {...base,...nameResult,blocked:true,source:'name',checkedAt:lead.at||''};
 const stored=lead.profileQualification;
 if(stored&&stored.profileUrl!==profileUrl)return {...base,status:'needs_review',blocked:true,source:'profile',reason:'主页身份已变化，原资格结论失效',reasonCodes:['profile-identity-changed']};
 if(stored&&['peer','pending','needs_review','error'].includes(stored.status))return {...base,...stored,blocked:true,profileUrl};
 if(stored?.status==='normal'&&stored.ruleVersion===VERSION&&stored.observedName===clean(lead.commenterName,100))return {...base,...stored,blocked:false,profileUrl};
 if(nameResult.status==='needs_review')return {...base,...nameResult,status:'pending',blocked:true,source:'name'};
 return base;
}
function createQualification({db,get,put,now,id,event}){
 const {extractCustomerFacts}=require('./outreach.cjs');
 const all=()=>db.prepare("SELECT value FROM records WHERE kind='leads' ORDER BY rowid DESC LIMIT 1000").all().map(row=>JSON.parse(row.value));
 const decorate=lead=>({...lead,profileQualification:qualificationGate(lead)});
 function candidates(account){
  const tasks=db.prepare("SELECT value FROM records WHERE kind='outreach_tasks' ORDER BY rowid ASC").all().map(row=>JSON.parse(row.value));
  const clients=db.prepare("SELECT value FROM records WHERE kind='outreach_clients'").all().map(row=>JSON.parse(row.value));
  const queue=new Map();let order=0;
  function add(lead,rank,task){
   if(!lead||!clean(lead.userKey,100))return;
   const key=lead.userKey,url=normalizeProfile(lead.commenterProfileUrl),gate=qualificationGate(lead);
   if(!url||['同行','已关闭'].includes(lead.status)||['peer','normal'].includes(gate.status))return;
   if([lead.analysis,lead.latestAnalysis].some(analysis=>analysis&&(analysis.peer||analysis.negative||analysis.risk)))return;
   if(rank===2&&!lead.analysis?.eligible)return;
   if(task&&normalizeProfile(task.profileUrl)!==url)return;
   const contact=get('outreach_contacts',key);
   if(contact&&(contact.closed||contact.consentWithdrawn||contact.status==='confirmed'))return;
   const related=clients.filter(client=>client.userKey===key&&(!account||client.account===account));
   if(related.some(client=>client.stopped||client.closed||client.stage==='停止联系'||extractCustomerFacts(get('conversations',client.id)?.messages||[]).refused))return;
   const previous=queue.get(key);
   if(!previous||rank<previous.rank)queue.set(key,{lead,rank,order:order++});
  }
  for(const task of tasks){
   if(task.kind!=='first'||task.sendStartedAt||account&&task.account!==account||!['queued','leased','review'].includes(task.status))continue;
   const status=task.qualificationHold?.previousStatus||task.status;
   if(!['queued','leased','review'].includes(status))continue;
   const url=normalizeProfile(task.profileUrl);
   const direct=get('leads',task.userKey);
   const row=!direct&&url?db.prepare("SELECT value FROM records WHERE kind='leads' AND rtrim(json_extract(value,'$.commenterProfileUrl'),'/')=? ORDER BY rowid DESC LIMIT 1").get(url):null;
   const lead=direct||(row?JSON.parse(row.value):null);
   add(lead,['queued','leased'].includes(status)?0:1,task);
  }
  for(const lead of all())add(lead,2);
  return [...queue.values()].sort((a,b)=>a.rank-b.rank||a.order-b.order).map(entry=>entry.lead);
 }
 function schedule(account,time=Date.parse(now())){
  const entries=candidates(account).map(lead=>{
   const prior=get('profile_checks',lead.userKey),same=prior?.profileUrl===normalizeProfile(lead.commenterProfileUrl);
   const lease=same&&!prior.completedAt&&Date.parse(prior.expiresAt)>time?Date.parse(prior.expiresAt):0;
   const cooldown=same&&Date.parse(prior.retryAt)>time?Date.parse(prior.retryAt):0;
   return {lead,prior,availableAt:Math.max(lease,cooldown),reason:cooldown>=lease&&cooldown?'cooldown':'leased'};
  });
  const available=entries.filter(entry=>entry.availableAt<=time);
  const next=entries.filter(entry=>entry.availableAt>time).sort((a,b)=>a.availableAt-b.availableAt)[0];
  return {entries,available,summary:{pending:entries.length,retryAt:available.length||!next?'':new Date(next.availableAt).toISOString(),reason:available.length?'ready':next?next.reason:'none'}};
 }
 function users(body={}){
  const deviceId=clean(body.deviceId,100),account=clean(body.account,80);if(!deviceId)throw Error('缺少同行核验设备标记');
  const limit=body.limit===undefined?3:Number(body.limit);if(!Number.isInteger(limit)||limit<1||limit>3)throw Error('主页核验数量须为1至3的整数');
  const time=Date.parse(now()),users=[],state=schedule(account,time);
  for(const {lead,prior} of state.available.slice(0,limit)){
   const gate=qualificationGate(lead),url=normalizeProfile(lead.commenterProfileUrl);
   const check={checkId:id(),userKey:lead.userKey,profileUrl:url,deviceId,account,createdAt:now(),expiresAt:new Date(time+120000).toISOString(),attempts:(prior?.attempts||0)+1};
   put('profile_checks',lead.userKey,check);
   if(gate.blocked){lead.profileQualification={...gate,status:'pending',reason:'等待插件核验本人主页资料',source:'profile'};put('leads',lead.userKey,lead)}
   users.push({userKey:lead.userKey,commenterName:lead.commenterName,commenterProfileUrl:url,checkId:check.checkId});
  }
  return {users,...(users.length?{pending:state.summary.pending,retryAt:'',reason:'ready'}:state.summary)};
 }
 function report(body={}){
  const userKey=clean(body.userKey,100),lead=get('leads',userKey),check=get('profile_checks',userKey);
  if(!lead||!check||check.checkId!==clean(body.checkId,100)||check.deviceId!==clean(body.deviceId,100))throw Error('主页核验任务或设备身份无效');
  if(body[ACCOUNT_BINDING]&&check.account&&body[ACCOUNT_BINDING]!==check.account)throw Error('主页核验任务与设备绑定账号不一致');
  const url=normalizeProfile(body.profileUrl);
  if(!url||url!==check.profileUrl||url!==normalizeProfile(lead.commenterProfileUrl))throw Error('主页核验身份与线索不一致');
  if(check.completedAt)return {duplicate:true,qualification:qualificationGate(lead),...schedule(clean(body.account,80)||check.account||'').summary};
  if(Date.parse(check.expiresAt)<=Date.parse(now()))throw Error('主页核验任务已过期，请重新领取');
  let result;
  if(body.result==='profile'){
   if(!body.profile||!clean(body.profile.name,100))throw Error('主页本人昵称缺失，不能判断为普通客户');
   result=assessProfile(body.profile);
  }else if(body.result==='skip')result={status:'error',reason:'主页未完成核验，需重试或人工确认',reasonCodes:[['captcha','private','identity-mismatch','homepage-timeout','profile-missing','error'].includes(body.reason)?body.reason:'profile-unavailable'],evidence:[]};
  else throw Error('无效主页核验结果');
  // A weaker result cannot overwrite an existing confirmed supplier conclusion.
  const current=qualificationGate(lead);
  if(current.status==='peer')result={status:'peer',reason:current.reason,reasonCodes:current.reasonCodes,evidence:current.evidence};
  const observedName=body.result==='profile'?clean(body.profile.name,100):clean(lead.commenterName,100);
  if(body.result==='profile')lead.commenterName=observedName;
  lead.profileQualification={...result,blocked:result.status!=='normal',source:'profile',profileUrl:url,observedName,ruleVersion:VERSION,checkedAt:now()};
  put('leads',userKey,lead);put('profile_checks',userKey,{...check,completedAt:now(),status:result.status,retryAt:result.status==='error'||result.status==='needs_review'?new Date(Date.parse(now())+10*60*1000).toISOString():''});
  event('主页同行资格核验',{userKey,status:result.status,reasonCodes:result.reasonCodes});
  return {saved:true,qualification:qualificationGate(lead),...schedule(clean(body.account,80)||check.account||'').summary};
 }
 return {users,report,decorate};
}
module.exports={VERSION,ACCOUNT_BINDING,normalizeProfile,assessProfile,qualificationGate,createQualification};
