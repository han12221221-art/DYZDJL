'use strict';
// Literal words only: editable dictionaries never execute regular expressions.
const DEFAULT_MECHANICAL=`机电 消防 电气 给排水 暖通 水电 弱电 强电 喷淋 消火栓 桥架 配电 泵房 风管 电缆
防火阀 排烟阀 排烟防火阀 防火排烟阀 送风口 排烟口 风机盘管 新风机组 空调机组 冷却塔 冷水机组 风机箱
消防水炮 消防炮 消防泵 喷淋泵 稳压泵 消防水池 消防水箱 消防报警 火灾报警 烟感 温感 感烟探测器 感温探测器
气体灭火 泡沫灭火 消防联动 应急照明 疏散指示 消防广播 防火卷帘 防火门 消防电源
抗震支架 综合支吊架 管道支架 综合管线 管综 喷头 报警阀 水流指示器 湿式报警阀 末端试水
配电箱 配电柜 开关柜 母线槽 电缆敷设 电缆头 电气接地 防雷接地 等电位 电伴热 变压器
综合布线 楼宇自控 门禁系统 安防监控 视频监控 智能化系统
给水管 排水管 污水管 雨水管 消防管 冷凝水管 冷冻水管 冷却水管 循环泵 潜水泵 污水泵
沟槽管件 卡箍连接 丝扣连接 水压试验 管道试压 风管漏风量 正压送风 防排烟
语境：通风
语境：排烟
语境：水管
语境：空调
语境：照明
语境：接地`.replace(/ /g,'\n');
const DEFAULT_CIVIL=`土建 混凝土 钢筋 砌体 桩基 土方 钢结构 市政 路基 房建 砌筑
土石方 基坑 基坑支护 围护桩 灌注桩 管桩 承台 地梁 筏板 独立基础 桩承台 冠梁
框架梁 框架柱 构造柱 圈梁 剪力墙 楼板 现浇 预制构件 叠合板 钢筋绑扎 钢筋下料 钢筋翻样
植筋 植筋胶 后浇带 施工缝 沉降缝 伸缩缝 钢筋搭接 钢筋锚固 保护层垫块 马凳筋
铝模 木模 支模 拆模 高支模 满堂架 脚手架 扣件式脚手架 盘扣架
加气块 砌块 砌筑砂浆 抹灰 找平层 防水卷材 防水涂料 外墙保温 外墙真石漆
幕墙 钢梁 钢柱 钢檩条 檩条 钢网架 高强螺栓 预埋件
路面 沥青 水稳层 道路基层 管涵 箱涵 桥台 桥墩 挡土墙 边坡护坡
语境：模板
语境：基础
语境：主体
语境：防水
语境：装修`.replace(/ /g,'\n');
const generic=/预算|结算|签证|资料|算量|造价|清单|对量|报价|审计|投标/g;
const genericOnly=new Set(['预算','结算','签证','资料','算量','造价','清单','对量','报价','审计','投标','工程','施工','安装','项目']);
const anchors={
 模板:/支模|拆模|浇筑|混凝土|钢筋|铝模|木模|木工|工地|楼板|砼/,
 基础:/桩基|承台|筏板|地基|混凝土|钢筋|浇筑|土建|基坑|施工/,
 主体:/土建|结构|封顶|钢筋|混凝土|楼板|施工|工地/,
 防水:/屋面|地下室|卷材|涂膜|卫生间|工程|施工|验收/,
 装修:/工程|施工|工地|图纸|验收|项目经理/,
 通风:/风管|风机|机房|暖通|地下室|消防|施工|安装|验收|设计|工程|排烟/,
 排烟:/风管|风机|防火|消防|机房|地下室|施工|安装|验收|设计|工程/,
 水管:/管径|试压|打压|给水|排水|消防|施工|安装|工程|预算|算量|改造|验收/,
 空调:/暖通|风管|风机|水系统|多联机|机组|施工|工程|安装|图纸|验收/,
 照明:/电气|配电|回路|应急|疏散|施工|工程|图纸|验收/,
 接地:/电气|防雷|配电|等电位|电阻|施工|工程|验收/
};
const commonContext=/工程|施工|安装|工地|图纸|验收|管径|试压|浇筑|支模|混凝土|钢筋|消防|暖通|电气/;
function parseLexicon(value){
 if(typeof value!=='string'||value.length>16000)throw Error('专业词库需为文本，最多16000字');
 const rows=value.normalize('NFKC').split(/[\n\r,，;；、]+/).map(s=>s.trim()).filter(Boolean);
 if(rows.length>500)throw Error('每类专业词库最多500个词');
 const map=new Map();
 for(const row of rows){
  const contextual=row.startsWith('语境:'),word=contextual?row.slice(3).trim():row;
  if(!/^[\p{L}\p{N}][\p{L}\p{N} +/.-]{1,29}$/u.test(word))throw Error('专业词须为2至30字；每行一个，歧义词前加“语境：”');
  if(genericOnly.has(word))throw Error(`“${word}”是跨专业通用词，请改为“消防预算”等明确专业词`);
  // Known ambiguous terms cannot silently lose their context check through editing.
  map.set(word,{word,contextual:contextual||Object.hasOwn(anchors,word)});
 }
 return [...map.values()].sort((a,b)=>b.word.length-a.word.length);
}
function analyzeSpecialty(raw,settings={}){
 const text=String(raw||'').normalize('NFKC').replace(/\[[^\]]{1,20}\]/g,'');
 const clauses=text.split(/[，,。！？!?；;\n]|但是|不过|但|而是/).map(s=>s.trim()).filter(Boolean);
 const accepted={mechanical:[],civil:[]},excluded=[];
 const exited=/(?:现在|已经|早就|目前|后来).{0,3}(?:改行|转行)|(?:已|早)改行|不干工程了/.test(text);
 const requested=/需要|求助|找人|帮忙|请问|怎么办|怎么做|不会做|做不了|过不了|不通过|不合格|返工|漏项|漏算|核减/;
 for(const [kind,value] of [['mechanical',settings.mechanicalLexicon??DEFAULT_MECHANICAL],['civil',settings.civilLexicon??DEFAULT_CIVIL]]){
  const lexicon=parseLexicon(value);
  for(const clause of clauses){
   const covered=[];
   for(const entry of lexicon){
    let start=0,index;
    while((index=clause.toLowerCase().indexOf(entry.word.toLowerCase(),start))>=0){
     start=index+entry.word.length;
     if(covered.some(([a,b])=>index>=a&&start<=b))continue;
     covered.push([index,start]);
     const before=clause.slice(0,index),after=clause.slice(start);
     const negative=/(?:不做|不干|不接|不搞|不从事|不承接|不负责|不是做|不是干|没做过|没干过)(?:.{0,12}[和及与、])?\s*$/.test(before)&&!requested.test(clause)
       ||/^\s*(?:我|我们)?(?:不做|不干|不接|不搞|不负责|不承接|已经不做)(?:了|的|业务|工程|$)/.test(after)
       ||/^(?:的)?(?:业务|工程|项目)?(?:已经|早就|现在)?不(?:做|干|接)了/.test(after)
       ||/^不是(?:我|我们)(?:做|干|负责|承接)/.test(after);
     let reason='';
     if(negative)reason='明确否定从业或承接';
     else if(exited&&!requested.test(clause))reason='已说明改行，缺少当前工程需求';
     else if(entry.contextual){
      const rest=clause.slice(0,index)+clause.slice(start);
      if(/软件|PPT|Word|Excel|文档|简历|网页|视频|剪映|编程|代码|教程|课程|穿搭/i.test(clause)&&!/(支模|浇筑|混凝土|钢筋|试压|工地)/.test(rest))reason='软件、文档或其他非施工语境';
      else if(!(anchors[entry.word]||commonContext).test(rest))reason='缺少同句工程语境';
     }
     const evidence={word:entry.word,clause,reason:reason||(entry.contextual?'同句工程语境':'专业词命中')};
     if(reason)excluded.push({...evidence,category:kind});else accepted[kind].push(evidence);
    }
   }
  }
 }
 const unique=list=>list.filter((x,i)=>list.findIndex(y=>y.word===x.word&&y.reason===x.reason)===i);
 accepted.mechanical=unique(accepted.mechanical);accepted.civil=unique(accepted.civil);
 const business=[...new Set(text.match(generic)||[])];
 const hit=[...accepted.mechanical,...accepted.civil].map(x=>`${x.word}：${x.reason}`).join('、');
 const ignored=unique(excluded).map(x=>`${x.word}：${x.reason}`).join('、');
 return {...accepted,excluded:unique(excluded),business,explanation:(hit||'未命中有效专业词')+(ignored?'；未计分 '+ignored:'')+(business.length?'；通用业务词 '+business.join('、')+'不单独归类':'')};
}
module.exports={DEFAULT_MECHANICAL,DEFAULT_CIVIL,parseLexicon,analyzeSpecialty};
