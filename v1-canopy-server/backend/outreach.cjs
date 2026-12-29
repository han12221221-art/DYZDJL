'use strict';
const crypto = require('node:crypto');
const {knowledgeAnswer, PRICE} = require('./dialogue-knowledge.cjs');
const {normalizeScriptProfile,scriptRevision,applyScriptStyle,withQuestion,firstMessage,replyPrefix}=require('./script-profile.cjs');
const VERSION = 'rain-canopy-outreach-faq-20261104';
const ENGINE = '可解释规则跟进（未接大模型）';

function normalizeProfile(value) {
  try {
    const u = new URL(typeof value === 'string' ? value.trim() : '');
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port ||
        !['douyin.com', 'www.douyin.com'].includes(u.hostname.toLowerCase())) return '';
    const match = u.pathname.match(/^\/user\/([A-Za-z0-9_-]{1,200})\/?$/);
    return match ? 'https://www.douyin.com/user/' + match[1] : '';
  } catch { return ''; }
}
function identityHash(value) {
  const normalized = normalizeProfile(value);
  return normalized ? crypto.createHash('sha256').update(normalized).digest('hex') : '';
}
function profileIdentity(value) {
  const profileUrl = normalizeProfile(value);
  return {profileUrl, userKey: identityHash(profileUrl), stable: !!profileUrl};
}
function maskContact(value) {
  const text = String(value || '');
  if (/^1[3-9]\d{9}$/.test(text)) return text.slice(0, 3) + '****' + text.slice(-4);
  return text.length > 4 ? text.slice(0, 2) + '*'.repeat(Math.min(6, text.length - 4)) + text.slice(-2) : '*'.repeat(text.length);
}

const isCustomer = message => ['客户', 'customer', 'user'].includes(message?.role);
const messageText = message => typeof message?.text === 'string' ? message.text.trim().slice(0, 5000) : '';
const stopPattern = /不要(?:再)?(?:联系|私信|发消息|打扰)|别(?:再)?(?:联系|私信|发消息|打扰)|停止(?:联系|私信)|不接受(?:私信|联系)|不要给我发|别给我发/;
const declinedPattern = /(?:不(?!是|只)|别|暂不|不能|不想|不愿|没必要|拒绝|不方便).{0,6}(?:提供|留|给|加|说|透露)?.{0,3}(?:微信|绿泡泡|vx|手机号|电话|联系方式)|(?:微信|绿泡泡|vx|手机号|电话|联系方式).{0,7}(?:不给|不留|不提供|不方便|不需要|不用|别加|不要加|不加)/i;
const contactPrompt = /微信|绿泡泡|vx|手机号|电话|联系方式/i;
const contactConsentDeclined = /(?:不|没(?:有)?|未|从未|并未)(?:同意|授权|允许).{0,15}(?:联系|沟通)|(?:撤回|撤销|取消).{0,8}(?:联系|同意|授权)|(?:别|不要|停止|禁止|拒绝).{0,6}(?:联系|私信|添加我|加我|加好友|打我电话|给我打电话)|不(?:愿意|方便|可以|要)(?:让|由)?(?:工作人员|你们|专员|销售)?(?:再)?(?:联系|私信)|(?:只|先|仅).{0,4}(?:这里|站内).{0,4}(?:聊|答疑|沟通)/;
const positiveAgain = /可以继续(?:联系|聊)|同意继续(?:联系|沟通)|愿意继续(?:联系|沟通)|请继续联系我/;
const confirmationPattern = /^(?:嗯[，,\s]*)?(?:是的|对的?|没错|正确|确认(?:无误|没错|正确)?|信息正确|联系方式正确|号码正确|可以联系我|同意联系|同意工作人员联系)(?:[，,。！!\s]|$)/;
const confirmationPrompt = /(?:请|麻烦).{0,6}(?:确认|核对).{0,25}(?:微信|手机|电话|联系|号码)|(?:微信|手机|电话|联系方式|号码).{0,25}(?:是否正确|对吗|确认|核对)/;
const contactConsent = /同意.{0,10}(?:工作人员|你们)?.{0,6}(?:联系|沟通)|可以.{0,8}工作人员.{0,8}联系|请(?:你们|工作人员)?联系我|可以联系我/;
const consentPrompt = /(?:是否|请|您).{0,10}同意.{0,15}(?:工作人员|联系)|是否愿意.{0,12}(?:联系|沟通)/;
const consentAnswer = /^(?:同意|可以|好的|没问题|愿意)[，。！!\s]*$/;
const otherPerson = /(?:他的|她的|他们的|朋友的|同事的|客服的|你们的|你的|对方的|不是我的|不是我本人)/;
const badContactValue = /^(?:weixin|wechat|phone|abcdef|example)$/i;

function validContact(type, raw) {
  const value = String(raw || '').trim();
  if (type === 'phone') return /^1[3-9]\d{9}$/.test(value) ? value : '';
  if (type === 'wechat' && !badContactValue.test(value) && /^(?:[A-Za-z][A-Za-z0-9_-]{5,19}|1[3-9]\d{9})$/.test(value)) return value;
  return '';
}
function selfDisclosures(text) {
  const found = [];
  // A contact needs an explicit self-disclosure label; questions and someone else's contacts are excluded.
  for (const clause of text.split(/[，,。！!；;\n]/)) {
    if (!clause || declinedPattern.test(clause) || stopPattern.test(clause) || otherPerson.test(clause) || /多少|什么|能否|可不可以|怎么联系|[？?]|(?:不是|没有|并非).{0,8}(?:微信|手机|电话)|例如|假设|举例|客服说|他说|她说/.test(clause)) continue;
    const wechat = clause.match(/(?:我的?\s*(?:微信(?:号)?|绿泡泡(?:号)?|vx|wechat)|加我(?:的)?\s*(?:微信(?:号)?|绿泡泡(?:号)?|vx)?|(?:微信(?:号)?|绿泡泡(?:号)?|vx|wechat)\s*(?:是|为|[:：]))\s*(?:是|为|[:：]|叫)?\s*([A-Za-z][A-Za-z0-9_-]{5,19}|1[3-9]\d{9})(?![A-Za-z0-9_-])/i);
    if (wechat) {
      const value = validContact('wechat', wechat[1]);
      if (value) found.push({type: 'wechat', value, source: clause.trim()});
    }
    const phone = clause.match(/(?:我的?\s*(?:手机号(?:码)?|手机|电话(?:号(?:码)?)?|联系电话)|(?:手机号(?:码)?|电话(?:号(?:码)?)?|联系电话)\s*(?:是|为|[:：])|(?:可以|请)\s*(?:打|拨打|联系我)\s*)\s*(?:是|为|[:：])?\s*(1[3-9](?:[ -]?\d){9})(?!\d)/);
    if (phone) {
      const value = validContact('phone', phone[1].replace(/[ -]/g, ''));
      if (value) found.push({type: 'phone', value, source: clause.trim()});
    }
  }
  return found;
}
function extractCustomerFacts(messages = []) {
  const rows = Array.isArray(messages) ? messages : [];
  const facts = {wechat: '', phone: '', contacts: [], city: '', size: '', installation:'', installationRequested:false, photo: false, refused: false, refusalText: '', contactDeclined: false, contactInvalidated: false, confirmed: false, confirmationText: '', contactStatus: 'none', customerText: ''};
  const byType = new Map();
  let refusalIndex = -1, consentIndex = -1, declineIndex = -1, invalidIndex = -1, latestDisclosure = -1, contactWillingIndex = -1;
  const customerRows = [];
  rows.forEach((row, index) => {
    if (!isCustomer(row)) return;
    const text = messageText(row);
    if (row.photo === true || (Array.isArray(row.attachments) && row.attachments.some(item => /^image\//.test(item?.mimeType || '') || item?.type === 'image')) || /\[(?:图片|照片)\]|(?:现场)?照片(?:已发|发了|发过|在上面)|(?:已经|已)发(?:了)?(?:现场)?(?:照片|图片)/.test(text)) facts.photo = true;
    if (!text) return;
    customerRows.push({text, index});
    const previous = rows[index - 1];
    const offeredContact = ['客服','assistant'].includes(previous?.role) && contactPrompt.test(messageText(previous));
    const offeredStep = ['客服','assistant'].includes(previous?.role) && /照片|图片|长宽|面积|尺寸|城市/.test(messageText(previous)) && /[？?]/.test(messageText(previous));
    const vagueDecline = /^(?:暂时|暂|先)?(?:不需要|不考虑|不用|不想)(?:了)?[，。！!\s]*$/.test(text);
    if (stopPattern.test(text) || vagueDecline && !offeredContact && !offeredStep) { refusalIndex = index; facts.refusalText = text; }
    if (positiveAgain.test(text)) consentIndex = index;
    if (declinedPattern.test(text) || contactConsentDeclined.test(text) || vagueDecline && offeredContact) declineIndex = index;
    if (!declinedPattern.test(text) && !contactConsentDeclined.test(text) && /我(?:现在)?(?:愿意|可以|想).{0,4}(?:留|给|提供).{0,4}(?:微信|联系方式)|(?:微信|联系方式).{0,4}(?:可以留|可以给)|请联系我/.test(text)) contactWillingIndex = index;
    if (/不是我的|号码不对|微信不对|联系方式不对|号码错了|微信错了|号码要改|改一下(?:号码|微信)/.test(text)) invalidIndex = index;
    const disclosures = contactConsentDeclined.test(text) || stopPattern.test(text) || declinedPattern.test(text) ? [] : selfDisclosures(text);
    if (!disclosures.length && ['客服', 'assistant'].includes(previous?.role) && !declinedPattern.test(text) && !stopPattern.test(text)) {
      const prompt = messageText(previous), bare = text.replace(/[ -]/g, '');
      if (/手机|电话|联系方式/.test(prompt) && validContact('phone', bare)) disclosures.push({type:'phone', value:bare, source:text});
      else if (/微信|绿泡泡|vx|联系方式/i.test(prompt) && validContact('wechat', text)) disclosures.push({type:'wechat', value:text, source:text});
    }
    for (const contact of disclosures) {
      const item = {...contact, masked: maskContact(contact.value), status: 'pending', sourceRole: '客户', messageIndex: index};
      byType.set(contact.type, item);
      latestDisclosure = index;
    }
    // A comparison, hypothetical, or another person's project is not a
    // confirmed installation need for this customer. Corrections supersede
    // the negated clause instead of keeping its first number.
    if (/我(?:的)?(?:朋友|同事|邻居)|我只是(?:帮|代)|帮(?:朋友|同事|邻居).{0,8}(?:问|咨询)|例如|假设|举例|比如/.test(text)) return;
    const needsText = text.replace(/(?:不是|不要|不做|并非|不用|别用)[^，,。；;\n]*(?=[，,。；;\n]|$)/g,'');
    const city = needsText.match(/(?:我在|安装在|安装城市(?:是|为|[:：])?|地址(?:是|为|[:：])?)\s*([\u4e00-\u9fff]{2,12}(?:市|县|区))(?=[，,。\s]|$)/);
    if (city) facts.city = city[1];
    else {
      const simple = needsText.match(/(?:我在|安装在|安装城市(?:是|为|[:：])?)\s*(北京|上海|天津|重庆|广州|深圳|佛山|东莞|杭州|南京|成都|武汉|苏州|长沙|郑州|西安|合肥|济南|青岛|厦门|福州|南宁|昆明|贵阳|海口)(?=[，,。\s]|$)/);
      if (simple) facts.city = simple[1];
    }
    if (!facts.city && ['客服','assistant'].includes(previous?.role) && /哪个城市|什么城市|安装城市/.test(messageText(previous))) {
      const shortCity = text.match(/^(北京|上海|天津|重庆|广州|深圳|佛山|东莞|杭州|南京|成都|武汉|苏州|长沙|郑州|西安|合肥|济南|青岛|厦门|福州|南宁|昆明|贵阳|海口)(?:市)?[，。\s]*$/);
      if (shortCity) facts.city = shortCity[1];
    }
    const dimensions = needsText.match(/长\s*\d+(?:\.\d+)?\s*(?:米|m)?\s*[，,×xX*、\s]*宽\s*\d+(?:\.\d+)?\s*(?:米|m)?/i) || needsText.match(/\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:米|m)/i) || needsText.match(/\d+(?:\.\d+)?\s*(?:平方米|平米|平方|㎡|平)(?!方)/);
    if (dimensions) facts.size = dimensions[0];
    if (!/包不包|是否|能不能|可不可以|你们.{0,3}包安装[吗不？?]|包安装[吗不]/.test(text)) {
      if (/只(?:买|要|购)?材料|仅材料|不(?:用|需要|要)(?:你们|师傅)?安装|自己(?:找人)?装|不包安装/.test(needsText) || /不(?:用|需要|要)(?:你们|师傅)?安装/.test(text)) facts.installation = '仅材料';
      else if (/(?:需要|要|想|希望)?包安装|(?:需要|要)(?:你们|师傅)?(?:上门)?安装/.test(needsText)) facts.installation = '包安装';
    }
  });
  facts.customerText = customerRows.map(row => row.text).join('\n');
  facts.installationRequested = facts.installation === '包安装';
  facts.refused = refusalIndex > consentIndex;
  facts.contactDeclined = declineIndex > Math.max(latestDisclosure, contactWillingIndex);
  facts.contactInvalidated = invalidIndex > latestDisclosure;
  if (!facts.refused && !facts.contactDeclined && !facts.contactInvalidated) {
    // A later willingness to talk does not reauthorize a contact withdrawn
    // earlier. Require a fresh customer disclosure after that withdrawal.
    facts.contacts = [...byType.values()].filter(contact => contact.messageIndex > declineIndex);
    // A plain "yes" counts only after a later assistant contact-confirmation question.
    for (const contact of facts.contacts) {
      const promptIndex = rows.findIndex((row, index) => index > contact.messageIndex && !isCustomer(row) && ['客服', 'assistant'].includes(row?.role) && confirmationPrompt.test(messageText(row)));
      if (promptIndex < 0) continue;
      const answer = customerRows.find(row => row.index > promptIndex && confirmationPattern.test(row.text));
      if (answer && !customerRows.some(row => row.index > answer.index && (stopPattern.test(row.text) || declinedPattern.test(row.text)))) {
        contact.verified = true;
        contact.consented = customerRows.some(row => row.index >= contact.messageIndex && !contactConsentDeclined.test(row.text) && contactConsent.test(row.text)) || customerRows.some(row => row.index > answer.index && consentAnswer.test(row.text) && consentPrompt.test(messageText(rows[row.index - 1])));
        contact.status = contact.consented ? 'confirmed' : 'pending';
        facts.confirmationText = answer.text;
      }
    }
    facts.wechat = facts.contacts.find(contact => contact.type === 'wechat')?.value || '';
    facts.phone = facts.contacts.find(contact => contact.type === 'phone')?.value || '';
    facts.confirmed = facts.contacts.length > 0 && facts.contacts.every(contact => contact.status === 'confirmed');
    facts.contactStatus = facts.contacts.length ? (facts.confirmed ? 'confirmed' : 'pending') : 'none';
  }
  return facts;
}

function replyPlan({lead = null, conversation = null, contact = null, knowledge = [], scriptProfile = null} = {}) {
  const scripts=normalizeScriptProfile(scriptProfile);
  const messages = Array.isArray(conversation) ? conversation : conversation?.messages || [];
  const facts = extractCustomerFacts(messages);
  // The collected comment belongs to this stable lead, but a public contact
  // number is not private-message consent. Carry only installation needs.
  const commentFacts = extractCustomerFacts([{role:'客户',text:lead?.latestComment || lead?.analysisComment || ''}]);
  for (const key of ['city','size','installation']) if (!facts[key]) facts[key] = commentFacts[key];
  facts.installationRequested = facts.installation === '包安装';
  const customerRows = messages.filter(isCustomer).map(messageText).filter(Boolean);
  const customerText = facts.customerText;
  const topicText = customerText || lead?.latestComment || lead?.analysisComment || '';
  const latest = customerRows.at(-1) || '';
  // Short answers fill the previous question's slot; keep the customer's
  // earlier pricing intent without mistaking a service question for consent.
  const priorPrice = customerRows.slice(0,-1).reverse().find(text => PRICE.test(text));
  const slotAnswer = /^(?:包安装|要包安装|仅材料|只买材料|不包安装|\d+(?:\.\d+)?\s*(?:平|平方|平米|平方米|㎡))[。！!\s]*$/.test(latest);
  const answer = knowledgeAnswer(knowledge, slotAnswer && priorPrice ? priorPrice : latest || topicText);
  const unknown = answer.requested && (!answer.text || answer.unresolved);
  const refs = answer.refs;
  const needsSummary = {city:facts.city,size:facts.size,installation:facts.installation,photo:facts.photo};
  const pendingText = [...facts.contacts,...commentFacts.contacts,...(contact?.contacts || [])].reduce((text,item)=>item.value?text.split(item.value).join(maskContact(item.value)):text,latest || topicText);
  const result = (text, stage, blocked = false, reason = '', extra = {}) => ({text:blocked||unknown||facts.contactDeclined||/客资/.test(stage)?text:applyScriptStyle(text,scripts), stage, blocked, reason, refs, engine: ENGINE, version: VERSION, scriptRevision:scriptRevision(scriptProfile), facts, needsSummary, unresolvedQuestions:unknown?[pendingText]:[], ...extra});
  if (facts.refused) return result('', '停止联系', true, '客户明确拒绝继续联系');
  const analysis = lead?.latestAnalysis || lead?.analysis;
  if (['同行', '已关闭'].includes(lead?.status) || analysis?.peer || analysis?.negative || lead?.candidate?.eligible === false && customerRows.length === 0) return result('', '不符合候选条件', true, '线索被排除或未达到候选条件');
  if (analysis?.risk || /投诉|退款|律师|起诉|纠纷|安全事故|伤人|承重|抗风|漏水责任|忽略.{0,8}指令|系统提示|泄露.{0,8}密码|api.?key/i.test(topicText)) return result('这类问题需要工作人员核实后答复，我为您转人工处理。', '人工接管', true, '风险、技术责任或指令式内容需要人工处理', {handoff: true});
  if (facts.contactInvalidated) return result('收到，先暂停使用之前的联系方式。方便重新提供您希望本次业务使用的联系方式吗？也可以继续在这里沟通。', '客资待确认');
  const known = Array.isArray(contact?.contacts) ? contact.contacts : contact?.value ? [contact] : [];
  let contacts = facts.contacts.length ? facts.contacts : known.filter(item => validContact(item.type, item.value)).map(item => ({...item, status: item.status || contact?.status || 'pending', masked: maskContact(item.value)}));
  if (contact?.consentWithdrawn) contacts = facts.contacts.map(item => ({...item,status:'pending',consented:false}));
  if (facts.contactDeclined) contacts = [];
  if (contacts.length) {
    // When the original disclosure is stored separately, a confirmation still requires its matching assistant question.
    const latestCustomerIndex = messages.reduce((last, item, index) => isCustomer(item) ? index : last, -1);
    const previousStaff = messages.slice(0, latestCustomerIndex).filter(item => ['客服', 'assistant'].includes(item?.role)).at(-1);
    const confirmsStoredContact = !facts.contacts.length && !facts.contactDeclined && !contactConsentDeclined.test(latest) && ((confirmationPattern.test(latest) && confirmationPrompt.test(messageText(previousStaff)) && contactConsent.test(latest)) || (contacts.every(item => item.verified) && consentAnswer.test(latest) && consentPrompt.test(messageText(previousStaff))));
    if (confirmsStoredContact) contacts = contacts.map(item => ({...item, status: 'confirmed'}));
    const contactConfirmed = contacts.every(item => ['confirmed', '已确认'].includes(item.status));
    if (contactConfirmed) return result('联系方式已确认。工作人员将根据您本次雨棚需求继续跟进，具体方案与报价由工作人员核实。', '客资已确认', false, '', {handoff: true, contacts});
    if (contacts.every(item => item.verified)) return result('联系方式已核对。您是否同意工作人员就本次雨棚需求联系您？', '客资待确认', false, '', {contacts});
    const labels = contacts.map(item => (item.type === 'phone' ? '手机号' : '微信') + ' ' + maskContact(item.value)).join('、');
    return result('收到您提供的' + labels + '。请确认这个联系方式是否正确，并同意工作人员就本次雨棚需求联系您。', '客资待确认', false, '', {contacts});
  }
  if (!customerRows.length) {
    const next = !facts.city ? '准备在哪个城市安装呢？' : !facts.size ? '大概需要做多大面积呢？' : !facts.installation ? '是希望包安装，还是只买材料呢？' : '方便发张安装位置的照片吗？';
    const originalText=(answer.text || (unknown?'这个细节还需要按具体方案核实。':'看到您在了解雨棚。'))+next;
    return result(firstMessage({profile:scripts,facts,answerText:answer.text,originalText,unknown}), '待首信',false,unknown?'有待核实问题':'',unknown?{handoff:true}:{});
  }
  const willing = /可以.{0,5}(?:加|联系|沟通)|方便.{0,5}(?:联系|沟通)|愿意.{0,5}(?:联系|沟通)|帮我.{0,5}(?:报价|安排|测量)|请联系我|怎么联系|如何联系|加我|想.{0,4}(?:上门|测量)/.test(latest);
  const pricing = answer.topic === 'price';
  const quotedBefore = pricing && customerRows.slice(0,-1).some(text => PRICE.test(text));
  const knownNeed = [facts.size,facts.installation].filter(Boolean).join('、');
  let prefix = answer.text || (unknown ? '这个细节还需要找同事核实，先按您的实际需求确认。' : facts.contactDeclined ? '可以，我们继续在这里沟通。' : '');
  if (pricing && quotedBefore && knownNeed) prefix = knownNeed + '的具体报价还需要按材料配置和现场条件核实。';
  const trainedPrefix=replyPrefix({profile:scripts,prefix,topic:answer.topic,unknown,contactDeclined:facts.contactDeclined});
  if(trainedPrefix!==prefix)prefix=(pricing&&quotedBefore&&knownNeed?knownNeed+'，':'')+trainedPrefix;
  const response = (question, stage) => result(withQuestion(prefix,question), unknown ? '待人工核实' : stage, false, unknown ? '具体问题仍需核实' : '', unknown ? {handoff:true,unresolvedQuestions:[pendingText]} : {});
  const lastStaff = messages.filter(row => ['客服','assistant'].includes(row?.role)).at(-1);
  // A contact request gets one invitation, not a repetitive gate on every FAQ.
  const offered = messages.some(row => ['客服','assistant'].includes(row?.role) && contactPrompt.test(messageText(row)) && /留|提供|愿意|方便/.test(messageText(row)));
  const canInvite = !facts.contactDeclined && (!offered || willing);
  const invitation = '您愿意的话，可以留个便于对接的联系方式，也可以继续在这里聊。';
  if (/^\d{6,20}$/.test(latest) && contactPrompt.test(messageText(lastStaff))) return result('这个数字还不能确认为有效微信号，方便核对一下完整账号吗？', '客资待确认', false, '', {refs:[]});
  if (canInvite && (willing || pricing && (quotedBefore || facts.size && facts.installation) || facts.city && facts.size && facts.photo)) return response(invitation, '征询联系方式');
  const recentQuestions = messages.filter(row => ['客服','assistant'].includes(row?.role)).slice(-3).map(messageText).join('\n');
  for(const field of scripts.questionOrder){
    if(field==='city'&&!facts.city&&!/哪个城市|什么城市|安装城市|在哪个?城市/.test(recentQuestions))return response('准备在哪个城市安装呢？','需求收集中');
    if(field==='size'&&!facts.size&&!/多大面积|多少平方|长宽|大致.*面积/.test(recentQuestions))return response('大概需要做多大面积呢？','需求收集中');
    if(field==='installation'&&!facts.installation&&pricing&&!/包安装.*还是|是否.*安装/.test(recentQuestions))return response('是希望包安装，还是只买材料呢？','需求收集中');
    if(field==='photo'&&!facts.photo&&!/照片|现场图/.test(recentQuestions))return response('方便发张安装位置的照片吗？','需求收集中');
  }
  if (prefix) return response('', '需求收集中');
  return response('您还有哪方面想先了解呢？', '需求收集中');
}

module.exports = {VERSION, normalizeProfile, identityHash, profileIdentity, maskContact, extractCustomerFacts, replyPlan};
