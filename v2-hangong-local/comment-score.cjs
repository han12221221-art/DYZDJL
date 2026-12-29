'use strict';
const {parseDate}=require('./comment-time.cjs');
const DEFAULT_RULES='同一类别命中多档时取高分，不重复累计。\n纯表情：0分。\n地区：四川外0分；四川内20分。\n评论时间：90天内20分；91至180天内10分。\n评论字数：30字以上30分；11至30字20分；10字以内10分。\n评论获赞：5至10个赞10分；11个赞及以上20分。\n专业相关：与机电有关词20分；与土建有关词10分。\n评论回复：5至10个回复10分；11个回复及以上20分。';
function parseRules(text=DEFAULT_RULES){
  const shape=s=>String(s).replace(/\d+分/g,'#分').replace(/[\s：:；;。，,]/g,'');
  if(shape(text)!==shape(DEFAULT_RULES))throw Error('评论区判分标准请保留类别和区间格式，仅修改“分”前的分值；纯表情须为0分');
  const v=[...text.matchAll(/(\d+)分/g)].map(m=>Number(m[1]));
  const max=Math.max(v[1],v[2])+Math.max(v[3],v[4])+Math.max(...v.slice(5,8))+Math.max(v[8],v[9])+Math.max(v[10],v[11])+Math.max(v[12],v[13]);
  if(v.length!==14||v[0]!==0||v.some(n=>n>130)||max>130)throw Error('纯表情须为0分，各类别最高分之和不得超过130分');
  return {v,max};
}
const countValue=v=>v!==null&&v!==undefined&&v!==''&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
function scoreComment(lead,rules=DEFAULT_RULES,clock=new Date(),settings={}){
  const {v,max}=parseRules(rules);
  const text=String(lead.comment||'').normalize('NFKC').replace(/\[[^\]]{1,20}\]/g,'');
  const length=[...text.replace(/[^\p{L}\p{N}]/gu,'')].length;
  const ip=String(lead.ip||'').replace(/^IP(?:属地)?\s*[:：]?\s*/i,'').trim();
  const region=!ip||/未知|未显示/.test(ip)?null:!(/非四川|不是四川|四川以外|不在四川/.test(ip))&&/^四川(?:省)?(?:$|[\s·・,，/\-]|[\u4e00-\u9fff]{2,})/.test(ip)?'四川内':'四川外';
  const date=parseDate(lead.comment_date,clock),today=new Date(clock).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const age=date?Math.round((Date.parse(today)-Date.parse(date))/86400000):null;
  const likes=countValue(lead.comment_likes),replies=countValue(lead.comment_replies);
  const specialty=require('./specialty-lexicon.cjs').analyzeSpecialty(text,settings);
  const mechanical=specialty.mechanical,civil=specialty.civil;
  const part=(category,points,evidence)=>({category,points:length?points:0,evidence});
  const outsidePoints=region==='四川外'&&settings.outsideSichuanZero===true?0:v[1];
  const parts=[
    part('地区',region==='四川内'?v[2]:region==='四川外'?outsidePoints:0,region==='四川外'&&settings.outsideSichuanZero===true?'四川外（开关已置0分）':region||'未识别'),
    part('时间',age!==null&&age<=90?v[3]:age!==null&&age<=180?v[4]:0,age===null?'未识别':age+'天前'),
    part('字数',Math.max(length>=30?v[5]:0,length>=11&&length<=30?v[6]:0,length>0&&length<=10?v[7]:0),length+'字'),
    part('获赞',likes>=11?v[9]:likes>=5?v[8]:0,likes===null?'未识别':likes+'赞'),
    part('专业',Math.max(mechanical.length?v[10]:0,civil.length?v[11]:0),specialty.explanation),
    part('回复',replies>=11?v[13]:replies>=5?v[12]:0,replies===null?'未识别':replies+'个')
  ];
  const score=parts.reduce((n,p)=>n+p.points,0);
  return {score,max,parts,pureEmoji:!length,specialty,version:2,summary:!length?'纯表情或符号，整条0分':parts.map(p=>`${p.category}${p.points}（${p.evidence}）`).join('＋')+`＝${score}/${max}分`};
}
module.exports={DEFAULT_RULES,parseRules,scoreComment,countValue};
