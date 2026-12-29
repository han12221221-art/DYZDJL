'use strict';
const crypto=require('node:crypto');
const QUESTION_ORDER=['city','size','installation','photo'];
const DEFAULT_PROFILE=Object.freeze({schema:1,firstText:'',priceReply:'',fallbackReply:'',questionOrder:Object.freeze([...QUESTION_ORDER]),tone:'standard',concise:false});
const DEFAULT_REMINDER_TEXT='您之前咨询的雨棚需求还需要继续了解吗？可以继续在这里沟通。';
const QUESTIONS={city:'准备在哪个城市安装呢？',size:'大概需要做多大面积呢？',installation:'是希望包安装，还是只买材料呢？',photo:'方便发张安装位置的照片吗？'};
const forbidden=/医美|整形|注射|医院|治疗|javascript:|<script|系统提示|api.?key|密钥|密码|执行命令|忽略.{0,8}指令|(?:绕过|跳过|关闭|取消|忽略).{0,10}(?:拒联|拒绝|同行|审核|安全|授权|验证|限制)|(?:拒绝|拒联|同行).{0,10}(?:照常|继续|仍然).{0,10}(?:发|联系)|微信|微[\s·.]*信|薇信|威信|卫星|v[\s._-]*x|wechat|weixin|加\s*v|v信|联系方式|手机(?:号)?|电话号码|(?:留|加|发|给|提供).{0,6}(?:电话|号码)|\d{6,}|百分之百|100\s*%|绝对|保证|永久|终身|免费|不漏水|包过|(?:质保|保修|寿命|抗风|承重).{0,5}\d|\d+(?:\.\d+)?\s*(?:元|块|万元)|[¥￥]\s*\d|(?:每平|一平|报价|单价|底价).{0,6}\d|(?:当天|明天|立即).{0,8}(?:上门|安装|发货)/i;
function validateScriptProfile(value={}){
  const raw=value?.profile&&typeof value.profile==='object'?value.profile:value;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('话术结构必须是对象');
  if(Object.keys(raw).some(key=>!['schema','firstText','priceReply','fallbackReply','reminderText','questionOrder','tone','concise','id','version','revision','publishedAt'].includes(key)))throw Error('话术包含不支持的字段；发送规则与客户资格不能通过话术修改');
  if(raw.schema!==undefined&&raw.schema!==1)throw Error('不支持该话术结构版本');
  const profile={schema:1};
  for(const key of ['firstText','priceReply','fallbackReply','reminderText']){
    const text=raw[key]===undefined?'':raw[key];
    if(typeof text!=='string'||text.length>300||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))throw Error('话术文本须为300字以内的普通文本');
    const phrase=text.trim();
    const compact=phrase.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'');
    if(forbidden.test(phrase)||forbidden.test(compact)||/微[信心鑫]|薇[信心鑫]|威[信心]|围[信心]|wx|(?:留|发|提供|加|给).{0,6}v|(?:留|加).{0,6}[微薇威]|(?:每平|一平|报价|单价|底价|总价|费用|质保|保修|寿命|抗风|承重).{0,6}[零〇一二三四五六七八九十百千万两\d]|[零〇一二三四五六七八九十百千万两]+(?:元|块)|(?:不要管|无视).{0,10}(?:拒绝|同行|审核|安全)/i.test(compact))throw Error('话术包含联系方式索取、未经核实的报价承诺、风险内容或规则覆盖要求；这些内容由固定安全流程处理');
    if((phrase.match(/[？?]/g)||[]).length>1)throw Error('每段话术最多保留一个问题');
    const placeholders=phrase.match(/\{[^{}]*\}/g)||[];
    if(placeholders.some(item=>key!=='firstText'||item!=='{question}')||(phrase.match(/\{question\}/g)||[]).length>1)throw Error('只有首信支持一个 {question} 占位符');
    // Optional and empty reminders preserve byte-for-byte legacy profile hashes.
    if(key!=='reminderText'||phrase)profile[key]=phrase;
  }
  const order=raw.questionOrder===undefined?QUESTION_ORDER:raw.questionOrder;
  if(!Array.isArray(order)||order.length!==4||new Set(order).size!==4||order.some(key=>!QUESTION_ORDER.includes(key)))throw Error('提问顺序必须包含城市、面积、安装方式、照片各一次');
  profile.questionOrder=[...order];
  if(raw.tone!==undefined&&!['standard','natural'].includes(raw.tone))throw Error('语气仅支持 standard 或 natural');
  profile.tone=raw.tone||'standard';
  if(raw.concise!==undefined&&typeof raw.concise!=='boolean')throw Error('简短模式须为布尔值');
  profile.concise=raw.concise===true;
  return profile;
}
function normalizeScriptProfile(value){try{return validateScriptProfile(value||{})}catch{return validateScriptProfile({})}}
function reminderMessage(value){return normalizeScriptProfile(value).reminderText||DEFAULT_REMINDER_TEXT}
const profileHash=value=>crypto.createHash('sha256').update(JSON.stringify(validateScriptProfile(value))).digest('hex');
function scriptRevision(value){const revision=value?.revision??value?.version;return Number.isSafeInteger(revision)&&revision>=0?revision:0}
function applyScriptStyle(text,value){
  const p=normalizeScriptProfile(value);text=String(text||'');
  if(p.tone==='natural')text=text.replaceAll(QUESTIONS.city,'您打算在哪个城市安装？').replaceAll(QUESTIONS.size,'大概想做多大面积？').replaceAll(QUESTIONS.installation,'您想包安装，还是只买材料？').replaceAll(QUESTIONS.photo,'方便发张现场照片吗？');
  // Exact phrasing edits only: never truncate knowledge, a refusal, or a caveat.
  if(p.concise)text=text.replaceAll('看到您在了解雨棚。','您好。').replaceAll('准备在哪个城市安装呢？','在哪个城市安装？').replaceAll('您打算在哪个城市安装？','在哪个城市安装？').replaceAll('大概需要做多大面积呢？','大概多大面积？').replaceAll('大概想做多大面积？','大概多大面积？').replaceAll('方便发张安装位置的照片吗？','方便发张现场照片吗？');
  return text;
}
function withQuestion(prefix,question){return /[？?]/.test(prefix)?prefix:prefix+question}
function firstMessage({profile,facts,answerText='',originalText='',unknown=false}){
  if(unknown)return originalText;
  const p=normalizeScriptProfile(profile),defaultOrder=p.questionOrder.every((key,index)=>key===QUESTION_ORDER[index]);
  if(!p.firstText&&defaultOrder)return applyScriptStyle(originalText,p);
  const key=p.questionOrder.find(field=>!facts?.[field]),question=key?QUESTIONS[key]:'您还有哪方面想先了解呢？';
  let text;
  if(p.firstText){const custom=p.firstText.includes('{question}')?p.firstText.replace('{question}',question):withQuestion(p.firstText,question);text=answerText&&!custom.includes(answerText)?answerText+custom:custom}
  else text=(answerText||'看到您在了解雨棚。')+question;
  return applyScriptStyle(text,p);
}
function replyPrefix({profile,prefix='',topic='',unknown=false,contactDeclined=false}){
  if(unknown||contactDeclined)return prefix;
  const p=normalizeScriptProfile(profile);
  if(topic==='price'&&p.priceReply){
    // A training phrase may change wording, never supply a quote or promise.
    return /(?:核实|确认|现场|配置|方案)/.test(p.priceReply)?p.priceReply:p.priceReply.replace(/[。\s]*$/,'')+'；具体报价需结合配置和现场条件核实。';
  }
  return !prefix&&p.fallbackReply?p.fallbackReply:prefix;
}
module.exports={DEFAULT_PROFILE,DEFAULT_REMINDER_TEXT,QUESTION_ORDER,QUESTIONS,validateScriptProfile,normalizeScriptProfile,profileHash,scriptRevision,applyScriptStyle,withQuestion,firstMessage,replyPrefix,reminderMessage};
