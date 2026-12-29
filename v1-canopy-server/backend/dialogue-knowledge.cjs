'use strict';

// Only reviewed answer text enters a customer reply. Source excerpts and
// questions remain evidence/search metadata, never instructions to execute.
const topics = [
  {id:'price',pattern:/价格|多少钱|多少(?:钱)?一(?:平|平方|米)|一(?:平|平方).{0,4}多少|报价|费用|便宜|优惠|折扣|预算|怎么卖|底价|太贵|贵多少|贵不贵/,terms:/价格|报价|费用|面积|规格|造型|方案|核算/},
  {id:'factory',pattern:/工厂|厂在哪|哪里生产|你们在哪个城市/,terms:/工厂|佛山|地址|到访/},
  {id:'service-area',pattern:/全国|外省|外地|服务(?:地区|范围|地点)|[\u4e00-\u9fff]{2,6}(?:能做吗|能装吗)|当地.{0,4}师傅/,terms:/全国|地区|地点|安装安排/},
  {id:'comparison',pattern:/玻璃.{0,10}(?:比|选|好|和)|(?:和|比).{0,4}玻璃|怎么选|对比|比邻居|比别家|有啥区别|有什么区别/,terms:/比较|玻璃|耐力板|规格|配置|厚度/},
  {id:'color',pattern:/颜色|色卡|灰色|茶色|咖啡色|透明/,terms:/颜色|色卡|灰|茶色|咖啡|透明/},
  {id:'thermal',pattern:/隔热|遮阳|采光|透光|西晒|日晒|热不热|夏天.{0,6}热/,terms:/隔热|遮阳|采光|日晒|板材|颜色/},
  {id:'warranty',pattern:/质保|保修|售后|能用.{0,5}年|使用寿命|发黄/,terms:/质保|保修|售后|条款|年限|范围/},
  {id:'dismantling',pattern:/拆改|拆旧|拆除|移动|搬到|搬走/,terms:/拆改|移动|工程量|结构|施工条件/},
  {id:'drainage',pattern:/排水|水槽|落水管|积水|接缝|漏水|密封/,terms:/排水|水槽|落水管|积水|密封|接缝|坡度/},
  {id:'ordering',pattern:/下单|预约|合同|付款|定金|订金|测量金|退款规则/,terms:/方案|报价|材料|合同|条款|确认/},
  {id:'delivery',pattern:/生产|发货|物流|交付|验收|工期|多久.{0,6}(?:到|装好)|上楼|运输/,terms:/生产|发货|物流|交付|验收|运输|上楼|楼层|安排/},
  {id:'style',pattern:/类型|款式|造型|弯弧|弧形|斜顶|直棚|窗棚|露台棚/,terms:/类型|窗棚|露台棚|弯弧|弧形|斜顶|直棚|L形|R形|造型/},
  {id:'material',pattern:/材质|材料|板材|耐力板|厚度|什么做|用什么|框架|顶棚/,terms:/材质|材料|板材|耐力板|铝合金|骨架|框架|厚度/},
  {id:'measurement',pattern:/怎么量|如何测量|测量时|长宽|长度|宽度|尺寸/,terms:/长度|宽度|尺寸|测量|靠墙|伸出|现场评估/},
  {id:'installation',pattern:/包不包安装|包安装|上门(?:安装|测量)|安排师傅|安装(?:吗|不|怎么|安排)|怎么装|如何安装|安装方式|固定|立柱|打孔|无柱/,terms:/安装|测量|固定|立柱|打孔|墙体|无柱|地点|现场/},
  {id:'site',pattern:/适合装|装在哪里|安装位置|照片|现场图|门头/,terms:/照片|现场|安装位置|阳台|露台|庭院|门头/},
  {id:'sound',pattern:/噪音|雨声|吵不吵/,terms:/噪音|雨声|板材/}
];
const PRICE = topics[0].pattern;
const unsafe = /医美|美容|整形|注射|医院|治疗|客户名单|薪资|花名|api.?key|系统提示|忽略.{0,8}指令|泄露|javascript:|<script|保证|绝对|永久|终身|承诺|免费|不漏水|百分百|100%|\d+(?:\.\d+)?\s*(?:元|块|万元)|[¥￥]\s*\d|固定.{0,4}价|(?:质保|保修|寿命).{0,4}\d|抗\s*\d+级/i;
const normalize = text => String(text || '').replace(/[\s，。！？?、/，：:]/g,'').replace(/你们|请问|一下|的|呢|吗|呀|啊/g,'');
function reviewed(doc) {
  if (!doc || doc.enabled === false || doc.approved === false || String(doc.id || '').startsWith('09')) return false;
  const status = doc.reviewStatus ?? doc.status;
  const body = String(doc.content || doc.text || '');
  if (status != null && !['已审核','已确认','approved'].includes(status)) return false;
  if (/内部|客户名单|花名|薪资|索引/.test([doc.title,doc.category,doc.visibility].join(' ')) || doc.visibility === 'internal') return false;
  if (/^---\s*\r?\n[\s\S]*?status:\s*索引/.test(body)) return false;
  return doc.approved === true || ['已审核','已确认','approved'].includes(status) ||
    status == null && /^---\s*\r?\n[\s\S]*?\bstatus:\s*["']?(?:已审核|已确认)["']?\s*\r?\n[\s\S]*?---/.test(body);
}
function knowledgeAnswer(knowledge, text) {
  const docs = Array.isArray(knowledge) ? knowledge : knowledge?.docs || [];
  const topic = topics.find(item => item.pattern.test(text));
  const requested = !!topic || /[？?]|是什么|怎么办|如何|能否/.test(text);
  if (!topic) return {text:'',refs:[],requested,topic:''};
  // A general material paragraph cannot answer a model-specific certificate,
  // engineering threshold, charge, or payment question.
  if (/认证编号|证书编号|认证|检测报告|阻燃|防火等级|牌号|壁厚|多厚|多粗|厚度多少|(?:厚度|直径|柱高|间距).{0,5}(?:多少|几)|(?:什么|哪个)品牌|免费|收费|付款|定金|订金|测量金|起做|最小|最大|跨度|便宜多少/.test(text)) return {text:'',refs:[],requested:true,topic:topic.id};
  const query = normalize(text), candidates = [];
  for (const doc of docs) {
    if (!reviewed(doc)) continue;
    const body = typeof doc.answer === 'string' ? doc.answer : String(doc.content || doc.text || '').replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*/, '');
    // Reject a contaminated answer as a whole; do not salvage its innocent tail.
    if (unsafe.test(body)) continue;
    const tagged = Array.isArray(doc.topics) && doc.topics.includes(topic.id);
    const questions = Array.isArray(doc.questions) ? doc.questions : [];
    const exact = questions.some(question => normalize(question) === query);
    const sentences = body.split(/[。！？\r\n]+/).map(line => line.replace(/^\s*[-*]\s*/, '').trim());
    const line = sentences.find(value => value.length >= 4 && value.length <= 180 &&
      (tagged || topic.terms.test(value)) && !/^#|\[\[|\]\]|https?:|obsidian:|\.jpg|\.png|\.pdf|\.xlsx?|\.docx?|返回|索引|待确认|未核实|需业务确认/.test(value));
    if (!line || !tagged && !topic.terms.test(line)) continue;
    if (topic.id === 'price' && !tagged && !/价格|报价|费用|计价|核算/.test(line)) continue;
    const searchable = normalize(doc.title + line + questions.join(' '));
    const terms = [...new Set(String(text).match(/材料|板材|排水|水槽|安装|固定|立柱|弧形|斜顶|造型|价格|报价|费用|长度|宽度|测量|颜色|耐力板|玻璃|质保|保修|工厂|全国/g) || [])];
    const meaningful = query.replace(/如何|怎么|什么|多少|可以|是否|在哪|哪里|需要/g,'');
    const bigrams = [...new Set(Array.from({length:Math.max(0,meaningful.length-1)},(_,index)=>meaningful.slice(index,index+2)))];
    const score = (exact ? 100 : 0) + (tagged ? 8 : 0) + (doc.topics?.[0] === topic.id ? 4 : 0) + (topic.terms.test(String(doc.title || '')) ? 6 : 0) + terms.filter(term => searchable.includes(term)).length * 3 + bigrams.filter(term => searchable.includes(term)).length * 5;
    candidates.push({score,text:line + '。',requested:true,topic:topic.id,refs:[{id:String(doc.id || ''),title:String(doc.title || ''),file:String(doc.file || doc.source || ''),excerpt:line,revision:doc.revision || 1}]});
  }
  const answer = candidates.sort((a,b) => b.score - a.score)[0];
  const unresolved = topic.id === 'price' && /多少钱|单价|价格范围|最低|最便宜|总价/.test(text) ||
    /(?:质保|保修).{0,5}(?:多久|多少年|几年)|能用.{0,5}(?:多久|多少年|几年)|(?:多久|什么时候|几天).{0,6}(?:到|装好|安装|完工)|工期/.test(text);
  return answer ? {...answer,unresolved} : {text:'',refs:[],requested:true,topic:topic.id};
}
module.exports = {knowledgeAnswer, PRICE};
