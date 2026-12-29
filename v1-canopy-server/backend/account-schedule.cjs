'use strict';
// All account schedules use the Beijing civil day (UTC+8, no DST).
const DAY=86400000,MINUTE=60000,OFFSET=8*3600000;
const clean=(value,max=80)=>typeof value==='string'?value.trim().slice(0,max):'';
function integer(value,min,max,label){const n=Number(value);if(!Number.isInteger(n)||n<min||n>max)throw Error(label+'超出允许范围');return n}
function minutes(value,end=false){
 if(typeof value!=='string'||!/^\d{2}:\d{2}$/.test(value))throw Error('时段必须使用HH:mm格式');
 const [hour,minute]=value.split(':').map(Number);
 if(minute>59||hour>23&&!(end&&hour===24&&minute===0))throw Error('时段时间无效');
 return hour*60+minute;
}
function normalizeRules(input){
 if(!Array.isArray(input)||input.length>100)throw Error('账号规则须为不超过100项的数组');
 const accounts=new Set();
 return input.map(rule=>{
  const account=clean(rule?.account);if(!account||accounts.has(account))throw Error('账号规则标记为空或重复');accounts.add(account);
  if(typeof rule.enabled!=='boolean')throw Error('账号启用状态无效');
  if(!Array.isArray(rule.slots)||!rule.slots.length||rule.slots.length>24)throw Error('账号至少配置一个发送时段，最多24个');
  const ids=new Set(),segments=[];
  const slots=rule.slots.map((slot,index)=>{
   const start=minutes(slot?.start),end=minutes(slot?.end,true);if(start===end)throw Error('发送时段不能为零时长');
   const id=clean(slot.id)||'slot-'+(index+1)+'-'+slot.start.replace(':','')+'-'+slot.end.replace(':','');if(ids.has(id))throw Error('时段标记重复');ids.add(id);
   for(const range of end>start?[[start,end]]:[[start,1440],[0,end]])if(range[0]!==range[1])segments.push(range);
   return {id,start:slot.start,end:slot.end,limit:integer(slot.limit,0,200,'时段首信上限')};
  });
  segments.sort((a,b)=>a[0]-b[0]);for(let i=1;i<segments.length;i++)if(segments[i][0]<segments[i-1][1])throw Error('发送时段不可重叠（含跨夜部分）');
  return {account,enabled:rule.enabled,dailyLimit:integer(rule.dailyLimit,1,200,'账号每日首信上限'),minIntervalSeconds:integer(rule.minIntervalSeconds,60,86400,'账号发送间隔'),slots};
 });
}
function accountRule(policy,account){
 const saved=(policy.accountRules||[]).find(rule=>rule.account===account);
 return saved?{...saved,slots:saved.slots.map(slot=>({...slot})),configured:true}:{account,configured:false,enabled:true,dailyLimit:policy.dailyLimit,minIntervalSeconds:policy.minIntervalSeconds,slots:[{id:'legacy-daytime',start:'09:00',end:'21:00',limit:policy.dailyLimit}]};
}
const dayStart=at=>Math.floor((at+OFFSET)/DAY)*DAY-OFFSET;
function occurrence(slot,anchor){const start=anchor+minutes(slot.start)*MINUTE;let end=anchor+minutes(slot.end,true)*MINUTE;if(end<=start)end+=DAY;return {slot,start,end}}
function active(rule,at){const today=dayStart(at);for(const slot of rule.slots)for(const anchor of [today-DAY,today]){const span=occurrence(slot,anchor);if(at>=span.start&&at<span.end)return span}return null}
function nextWindow(rule,at){const open=active(rule,at);if(open)return open;const today=dayStart(at),future=[];for(const slot of rule.slots)for(const anchor of [today,today+DAY]){const span=occurrence(slot,anchor);if(span.start>=at)future.push(span)}return future.sort((a,b)=>a.start-b.start)[0]||null}
function stamp(task){const values=task.resolution==='sent'?[task.sendStartedAt,task.claimedAt,task.sentAt,task.updatedAt]:[task.sentAt,task.sendStartedAt,task.claimedAt,task.updatedAt];for(const value of values){const at=Date.parse(value);if(Number.isFinite(at))return at}return null}
function reservations(rows,account,excludeId){return rows.filter(task=>task.account===account&&task.id!==excludeId&&['sent','unknown','leased'].includes(task.status)).map(task=>({task,at:stamp(task)})).filter(row=>row.at!==null)}
const count=(rows,start,end)=>rows.filter(row=>row.task.kind==='first'&&row.at>=start&&row.at<end).length;
function evaluate({policy,account,kind='first',rows=[],at=Date.now(),excludeId,notBefore=0}){
 const rule=accountRule(policy,account);
 if(!policy.enabled)return {ready:false,retryAt:'',reason:'后台发送开关未启用'};
 if(!rule.enabled)return {ready:false,retryAt:'',reason:'该账号发送已暂停'};
 const used=reservations(rows,account,excludeId),last=Math.max(0,...used.map(row=>row.at));
 let candidate=Math.max(at,last+rule.minIntervalSeconds*1000,Number.isFinite(notBefore)?notBefore:0),reason=candidate>at?(notBefore>at?'跟进提醒尚未到期':'尚未达到账号发送间隔'):'';
 if(kind==='reply')return {ready:candidate===at,retryAt:candidate>at?new Date(candidate).toISOString():'',reason:reason||'可发送'};
 if(kind==='first'&&rule.slots.every(slot=>slot.limit===0))return {ready:false,retryAt:'',reason:'该账号所有时段首信上限均为0'};
 for(let attempt=0;attempt<100;attempt++){
  const span=nextWindow(rule,candidate);if(!span)return {ready:false,retryAt:'',reason:'没有可用发送时段'};
  if(candidate<span.start){candidate=span.start;reason ||= rule.configured?'当前不在账号发送时段':'当前不在账号发送时段（北京时间09:00-21:00）'};
  if(kind==='first'){
   const today=dayStart(candidate);
   if(count(used,today,today+DAY)>=rule.dailyLimit){candidate=today+DAY;reason ||= '达到账号今日首次私信上限';continue}
   if(count(used,span.start,span.end)>=span.slot.limit){candidate=span.end;reason ||= '达到当前时段首次私信上限';continue}
  }
  return {ready:candidate===at,retryAt:candidate>at?new Date(candidate).toISOString():'',reason:reason||'可发送',slotId:span.slot.id};
 }
 return {ready:false,retryAt:'',reason:reason||'暂无可用首信时段'};
}
function usage({policy,account,rows=[],at=Date.now()}){
 const rule=accountRule(policy,account),saved=reservations(rows,account),today=dayStart(at),used=count(saved,today,today+DAY),dispatch=evaluate({policy,account,rows,at});
 return {account,configured:rule.configured,enabled:rule.enabled,dailyLimit:rule.dailyLimit,used,remaining:Math.max(0,rule.dailyLimit-used),minIntervalSeconds:rule.minIntervalSeconds,
  slots:rule.slots.map(slot=>{let span=occurrence(slot,today);const previous=occurrence(slot,today-DAY);if(at>=previous.start&&at<previous.end)span=previous;const used=count(saved,span.start,span.end);return {...slot,used,remaining:Math.max(0,slot.limit-used),active:at>=span.start&&at<span.end,windowStart:new Date(span.start).toISOString(),windowEnd:new Date(span.end).toISOString()}}),
  nextFirstAt:dispatch.ready?new Date(at).toISOString():dispatch.retryAt,reason:dispatch.reason};
}
module.exports={normalizeRules,accountRule,evaluate,usage,dayStart,active,stamp};
