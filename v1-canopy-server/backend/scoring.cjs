'use strict';
const {qualificationGate}=require('./qualification.cjs');
const VERSION='rain-canopy-score-v1';
function analyze(text,context={}){
 text=String(text||'');const title=String(context.videoTitle||'');
 const hit=re=>text.match(re)?.[0]||'';
 const risk=!!hit(/忽略.{0,8}指令|系统提示|执行命令|api.?key|泄露.{0,4}密码/i);
 const peerEvidence=hit(/厂家直销|诚招代理|招收代理|加我.{0,8}批发|专业生产.{0,8}雨棚|同行交流/);
 const refusal=hit(/不需要|不考虑|不想[装做买]|已经[装做]好了|别[发私]信|不要联系|不接受私信/);
 const product=hit(/铝合金雨棚|雨棚|窗棚|车棚|露台棚|遮雨棚/),contextProduct=title.match(/雨棚|窗棚|车棚|露台棚|遮雨棚/)?.[0]||'';
 const intent=hit(/想[装做买]|准备[装做买]|打算[装做买]|需要.{0,8}(雨棚|安装|报价)|求报价|怎么[买订]|上门[量测]|预约/);
 const price=hit(/多少钱|报价|价格|一平[方米]?|每平[方米]?|预算|安装费/);
 const service=hit(/能[装做]|可以[装做]|怎么安装|包安装|哪里[买做]|漏水|维修|换板/);
 const size=hit(/\d+(?:\.\d+)?\s*(?:平方[米]?|平米|米|㎡)|长\s*\d+|宽\s*\d+/);
 const scene=hit(/露台|庭院|阳台|窗户|门口|入户门|别墅|车位/);
 const material=hit(/铝合金|板材|立柱|吊拉|弯弧|厚度/);
 const urgent=hit(/今天|明天|这周|本周|尽快|急用|急需|马上/),planned=hit(/下周|下个月|本月|月底|近期|装修[中时]/);
 const contact=hit(/怎么联系|如何联系|联系你|电话多少|私信我|发我[个下]?报价|方便沟通/);
 const dims=[
 {key:'relevance',name:'产品相关度',max:25,score:product?25:contextProduct?12:0,evidence:product||contextProduct,source:product?'评论':contextProduct?'视频标题':'未识别'},
 {key:'intent',name:'购买或服务意向',max:30,score:refusal?0:intent?30:price?24:service?18:0,evidence:refusal||intent||price||service,source:'评论'},
 {key:'detail',name:'需求明确度',max:20,score:(size?10:0)+(scene?5:0)+(material?5:0),evidence:[size,scene,material].filter(Boolean).join('；'),source:'评论'},
 {key:'urgency',name:'时间紧迫度',max:15,score:urgent?15:planned?8:0,evidence:urgent||planned,source:'评论'},
 {key:'contact',name:'沟通意愿',max:10,score:contact?10:0,evidence:contact,source:'评论'}];
 const tags=[product||contextProduct?'雨棚':'',price?'询价':'',intent||service?'安装/服务':'',size?'尺寸':'',contact?'沟通意愿':''].filter(Boolean);
 const exclusions=[risk?'指令式风险内容':'',peerEvidence?'疑似同行广告':'',refusal?'明确拒绝或需求已结束':'',!product&&!contextProduct?'缺少产品相关证据':'',!intent&&!price&&!service&&!contact?'未识别主动需求':''].filter(Boolean);
 const rawScore=dims.reduce((sum,d)=>sum+d.score,0),score=risk||peerEvidence||refusal?0:rawScore;
 return {version:VERSION,engine:'可解释规则评分',tags,score,rawScore,dimensions:dims,risk,peer:!!peerEvidence,negative:!!refusal,eligible:exclusions.length===0,exclusions,evidence:text.slice(0,300),summary:exclusions.length?exclusions.join('；'):'已识别需求，按分数及人工状态筛选',unknowns:[!size?'尺寸未知':'',!urgent&&!planned?'安装时间未知':'',!contact?'沟通意愿未明确':'','安装城市与服务覆盖需人工确认'].filter(Boolean),analyzedAt:new Date().toISOString()};
}
function candidate(lead,threshold){const a=lead.analysis;const reasons=[...(a?.exclusions||['尚未分析'])];if(lead.latestAnalysis&&(lead.latestAnalysis.negative||lead.latestAnalysis.risk||lead.latestAnalysis.peer))reasons.push(...lead.latestAnalysis.exclusions);if(!lead.commenterProfileUrl)reasons.push('缺少稳定主页身份');if(['同行','已关闭'].includes(lead.status))reasons.push('人工状态排除');const qualification=qualificationGate(lead);if(qualification.blocked)reasons.push(qualification.reason);if((a?.score||0)<threshold)reasons.push('低于私信阈值');return {eligible:!!a?.eligible&&reasons.length===0,reasons:[...new Set(reasons)],threshold,qualification}}
module.exports={VERSION,analyze,candidate};
