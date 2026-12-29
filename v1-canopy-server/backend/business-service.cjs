'use strict';
const fs=require('node:fs'),path=require('node:path');
const {maskContact,replyPlan}=require('./outreach.cjs');
const STAGES=['需求沟通','现场测量','方案报价','订单履约','安装验收','售后跟进','已关闭'];
const ORDER_STAGES=['待生产','生产中','已发货','待验收','已验收','售后中','已关闭'];
const text=(v,max=2000)=>typeof v==='string'?v.trim().slice(0,max):'';
const required=(v,label,max)=>{const value=text(v,max);if(!value)throw Error('请填写'+label);return value};
const money=(v)=>{if(!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(String(v)))throw Error('金额须为非负数，最多两位小数');return Math.round(Number(v)*100)};
const lineAmount=(quantity,unitPriceCents)=>{const [whole,fraction='']=String(quantity).split('.');const scaled=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));return Number((scaled*BigInt(unitPriceCents)+500000n)/1000000n)};
const medical=/医美|整形|注射|玻尿酸|肉毒|医生坐诊|医院|假扮|伪装素人|忽略.{0,8}指令|泄露.{0,8}(?:密码|令牌)/i;
module.exports=function createBusiness({db,get,put,now,id,event}){
 const all=kind=>db.prepare('SELECT value FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(r=>JSON.parse(r.value));
 const seeds=JSON.parse(fs.readFileSync(path.join(__dirname,'knowledge-answers.json'),'utf8')).docs;
 const extras=JSON.parse(fs.readFileSync(path.join(__dirname,'business-seed.json'),'utf8'));
 const faqPath=path.join(__dirname,'customer-faq.json');
 const faq=fs.existsSync(faqPath)?JSON.parse(fs.readFileSync(faqPath,'utf8')):{docs:[]};
 function knowledge(){
  const docs=new Map([...seeds,...extras.knowledge,...(faq.docs||[])].map(d=>[d.id,{...d,category:d.category||'产品与服务',content:d.answer||d.content,enabled:d.enabled!==false,revision:Number.isSafeInteger(d.revision)&&d.revision>=1?d.revision:1}]));
  // A saved edit, disabled entry or pending review is authoritative over any seed.
  for(const doc of all('business_knowledge'))docs.set(doc.id,doc);
  return [...docs.values()];
 }
 function existing(kind,b){const row=get(kind,b.id);if(!row)throw Error('记录不存在');if(!Number.isInteger(b.revision)||row.revision!==b.revision)throw Error('记录已变更，请刷新后再操作');return row}
 function save(kind,row,type){row.updatedAt=now();row.revision=(row.revision||0)+1;row.createdAt||=row.updatedAt;put(kind,row.id,row);event(type,{id:row.id,revision:row.revision});return row}
 function customer(id){const c=get('business_customers',id);if(!c)throw Error('客户不存在');return c}
 function invalidateKnowledge(key){for(const task of all('outreach_tasks'))if(['review','queued','leased'].includes(task.status)&&!task.sendStartedAt&&(task.refs||[]).some(ref=>ref.id===key)){task.status='cancelled';task.resolution='not-sent';task.reason='知识依据已更新，旧任务停止，请按新知识重新生成';task.updatedAt=now();put('outreach_tasks',task.id,task)}}
 function contactView(c){return {userKey:c.userKey,name:c.name,masked:(c.contacts||[]).map(v=>(v.type==='phone'?'手机 ':'微信 ')+maskContact(v.value)).join('；'),status:c.status,city:c.city||'',size:c.size||''}}
 function group(rows,field){const counts=new Map();for(const row of rows){const name=row[field]||'未填写';counts.set(name,(counts.get(name)||0)+1)}return [...counts].map(([name,count])=>({name,count}))}
 function state(){
  const customers=all('business_customers'),followups=all('business_followups'),quotes=all('business_quotes'),orders=all('business_orders'),contacts=all('outreach_contacts').map(contactView),tasks=all('outreach_tasks');
  return {version:'4.0',customers,followups,quotes,orders,knowledge:knowledge(),contacts,products:extras.products,sourceVersions:extras.sourceVersions,stats:{customers:customers.length,followupsDue:followups.filter(f=>f.status==='pending'&&Date.parse(f.dueAt)<=Date.now()).length,quotes:quotes.length,confirmedQuotes:quotes.filter(q=>q.status==='confirmed').length,orders:orders.length,orderAmountCents:orders.reduce((n,o)=>n+o.totalCents,0),paidCents:orders.reduce((n,o)=>n+o.paidCents,0),contacts:contacts.length,confirmedContacts:contacts.filter(c=>c.status==='confirmed').length,sentTasks:tasks.filter(t=>t.status==='sent').length,conversionRate:customers.length?Math.round(orders.reduce((set,o)=>set.add(o.customerId),new Set()).size/customers.length*10000)/100:0,byStage:group(customers,'stage'),byOwner:group(customers,'owner'),bySource:group(customers,'source')}};
 }
 function handle(p,b,role){
  if(role!=='admin')throw Error('禁止访问');
  if(p==='/api/business/state')return state();
  if(p==='/api/business/customer/convert'){
   const key=required(b.userKey,'客资标识',300),contact=get('outreach_contacts',key);if(!contact||contact.closed)throw Error('客资不存在或已关闭');
   const prior=all('business_customers').find(c=>c.userKey===key);if(prior)return {duplicate:true,customer:prior};
   const client=all('outreach_clients').find(c=>c.userKey===key);
   return {customer:save('business_customers',{id:id(),userKey:key,name:contact.name||client?.name||'待核实客户',city:contact.city||'',address:'',owner:contact.owner||'',product:'',installation:'',length:'',width:'',notes:'',stage:'需求沟通',source:'评论私信客资',contactStatus:contact.status},'客资转客户档案')};
  }
  if(p==='/api/business/customer/save'){
   const c=b.id?existing('business_customers',b):{id:id(),source:'人工录入'};
   c.name=required(b.name,'客户称呼',100);
   for(const k of ['city','address','owner','product','installation','notes'])if(b[k]!==undefined)c[k]=text(b[k],k==='notes'?4000:500);
   for(const k of ['length','width'])if(b[k]!==undefined){if(b[k]===''||b[k]===null)c[k]='';else{const n=Number(b[k]);if(!Number.isFinite(n)||n<=0||n>1000)throw Error('长宽须为0到1000米之间的有效尺寸');c[k]=n}}
   if(b.stage!==undefined&&!STAGES.includes(b.stage))throw Error('客户阶段无效');c.stage=b.stage||c.stage||STAGES[0];
   return save('business_customers',c,'保存铝业客户档案');
  }
  if(p==='/api/business/followup/save'){
   const f=b.id?existing('business_followups',b):{id:id()};customer(b.customerId);f.customerId=b.customerId;
   f.title=required(b.title,'跟进事项',200);f.owner=text(b.owner,100);
   if(!b.dueAt||!Number.isFinite(Date.parse(b.dueAt)))throw Error('请填写有效跟进时间');f.dueAt=new Date(b.dueAt).toISOString();
   if(!['pending','done','cancelled'].includes(b.status||'pending'))throw Error('跟进状态无效');f.status=b.status||'pending';f.result=text(b.result,3000);if(f.status==='done'&&!f.result)throw Error('完成跟进须填写实际结果');
   return save('business_followups',f,'保存跟进日程');
  }
  if(p==='/api/business/quote/save'){
   const q=b.id?existing('business_quotes',b):{id:id()};customer(b.customerId);
   if(all('business_orders').some(o=>o.quoteId===q.id))throw Error('报价已生成订单，请另建新版本');
   if(!Array.isArray(b.items)||!b.items.length||b.items.length>50)throw Error('报价须包含1至50个项目');
   const items=b.items.map(item=>{const quantity=Number(item.quantity);if(!Number.isFinite(quantity)||quantity<=0||quantity>100000||!/^\d+(?:\.\d{1,6})?$/.test(String(item.quantity)))throw Error('数量须为正数，最多六位小数');const unitPriceCents=money(item.unitPrice);return {name:required(item.name,'报价项目',200),unit:required(item.unit,'单位',30),quantity,unitPrice:unitPriceCents/100,unitPriceCents,amountCents:lineAmount(item.quantity,unitPriceCents)}});
   Object.assign(q,{customerId:b.customerId,title:required(b.title,'方案名称',200),areaBasis:required(b.areaBasis,'面积或计量依据',2000),notes:text(b.notes,4000),items,totalCents:items.reduce((n,v)=>n+v.amountCents,0),status:'draft'});if(!Number.isSafeInteger(q.totalCents)||q.totalCents>1e12)throw Error('报价总额过大');q.total=q.totalCents/100;delete q.confirmedBy;delete q.confirmationNote;delete q.confirmedAt;
   return save('business_quotes',q,'保存报价草案');
  }
  if(p==='/api/business/quote/confirm'){
   const q=existing('business_quotes',b);if(q.status!=='draft')throw Error('报价当前不可重复确认');
   q.confirmedBy=required(b.confirmedBy,'确认人',100);q.confirmationNote=required(b.confirmationNote,'实际确认记录',2000);q.status='confirmed';q.confirmedAt=now();return save('business_quotes',q,'人工确认报价');
  }
  if(p==='/api/business/order/create'){
   const q=get('business_quotes',b.quoteId);if(!q||q.status!=='confirmed'||q.revision!==b.quoteRevision)throw Error('请先确认当前版本报价');
   const prior=all('business_orders').find(o=>o.quoteId===q.id);if(prior)return {duplicate:true,order:prior};
   const contractRef=required(b.contractRef,'合同或客户确认凭据',1000),c=customer(q.customerId);
   const order=save('business_orders',{id:id(),customerId:q.customerId,quoteId:q.id,quoteRevision:q.revision,title:q.title,totalCents:q.totalCents,paidCents:0,items:structuredClone(q.items),areaBasis:q.areaBasis,contractRef,stage:ORDER_STAGES[0],payments:[],history:[{stage:ORDER_STAGES[0],note:'依据人工确认报价建立订单',at:now()}]},'创建履约订单');c.stage='订单履约';save('business_customers',c,'更新客户履约阶段');return {order};
  }
  if(p==='/api/business/order/update'){
   const o=existing('business_orders',b),before=ORDER_STAGES.indexOf(o.stage),after=ORDER_STAGES.indexOf(b.stage);if(after<0||!(after===before||after===before+1||b.stage==='售后中'&&before>=4&&before<=5||b.stage==='已关闭'))throw Error('订单阶段须按生产、发货、安装、验收顺序推进');
   const note=required(b.note,'履约记录',3000);o.stage=b.stage;o.shippingRef=text(b.shippingRef,1000)||o.shippingRef||'';o.history.push({stage:o.stage,note,at:now()});
   const c=customer(o.customerId);c.stage=o.stage==='待验收'?'安装验收':o.stage==='已验收'||o.stage==='售后中'?'售后跟进':o.stage==='已关闭'?'已关闭':'订单履约';save('business_customers',c,'更新客户履约阶段');return save('business_orders',o,'更新订单履约');
  }
  if(p==='/api/business/order/payment'){
   const raw=get('business_orders',b.id);if(!raw)throw Error('订单不存在');const requestId=required(b.requestId,'收款请求标识',100);const receiptRef=required(b.receiptRef,'收款凭据',1000),amountCents=money(b.amount);if(amountCents<=0)throw Error('收款金额须大于0');const prior=raw.payments.find(v=>v.requestId===requestId);if(prior){if(prior.amountCents!==amountCents||prior.receiptRef!==receiptRef)throw Error('同一收款标识内容不一致');return {duplicate:true,order:raw}}
   const o=existing('business_orders',b);if(o.stage==='已关闭')throw Error('关闭订单不可追加收款');if(o.paidCents+amountCents>o.totalCents)throw Error('收款累计不能超过订单金额');o.payments.push({requestId,amountCents,receiptRef,at:now()});o.paidCents+=amountCents;return {order:save('business_orders',o,'登记实际收款')};
  }
  if(p==='/api/business/knowledge/save'){
   const old=b.id?knowledge().find(k=>k.id===b.id):null;if(b.id&&!old)throw Error('知识不存在');if(old&&b.revision!==old.revision)throw Error('知识版本已变化，请刷新');
   const content=required(b.content,'知识正文',12000),title=required(b.title,'知识标题',200);if(medical.test(title+' '+content))throw Error('请使用真实铝业知识，不能含其他行业内容或指令性文本');
   const row={...(old||{}),id:old?.id||'custom-'+id(),title,category:text(b.category,100)||'产品与服务',answer:content,content,source:required(b.source,'来源',2000),enabled:b.enabled!==false,approved:false,reviewStatus:'待审核',sourceStatus:'人工编辑待审核',revision:old?.revision||0};
   invalidateKnowledge(row.id);return save('business_knowledge',row,'保存知识待审版本');
  }
  if(p==='/api/business/knowledge/review'){
   const old=knowledge().find(k=>k.id===b.id);if(!old||old.revision!==b.revision)throw Error('知识不存在或版本已变化');if(typeof b.approve!=='boolean')throw Error('请明确审核结果');if(b.approve&&!old.source)throw Error('审核知识必须有来源');const row={...old,approved:b.approve,reviewStatus:b.approve?'已审核':'已退回',sourceStatus:b.approve?'人工审核口径':'已退回',reviewedAt:now()};invalidateKnowledge(row.id);return save('business_knowledge',row,'知识审核');
  }
  if(p==='/api/business/knowledge/test'){
   const query=required(b.text,'测试问题',2000);return replyPlan({conversation:{messages:[{role:'客户',text:query}]},knowledge:{docs:knowledge()}});
  }
  throw Error('业务接口不存在');
 }
 return {handle,knowledge,state};
};
