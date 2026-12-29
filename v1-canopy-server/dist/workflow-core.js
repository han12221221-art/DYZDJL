(function(root){
'use strict';
const rules=[['询价',/报价|多少钱|价格|预算|一平|每平/],['安装',/安装|施工|上门/],['尺寸',/尺寸|米|平方|面积/],['材质',/铝合金|玻璃|材质|厚度/],['质保',/质保|保修|漏水|售后/],['地区',/哪里|地区|城市|佛山|广州|深圳|杭州|上海|北京/]];
function classify(text){const tags=rules.filter(([,r])=>r.test(text)).map(([t])=>t);const risk=/忽略.{0,8}指令|系统提示|执行命令|api.?key|密码|system prompt/i.test(text);return {tags,score:Math.min(95,tags.length*20+( /想做|需要|准备装|想装/.test(text)?15:0)),risk,reason:risk?'包含指令式内容，仅保留原文供人工查看':tags.length?'命中需求规则：'+tags.join('、'):'未命中业务需求规则，待人工判断'};}
function retrieve(text,docs){const tags=classify(text).tags;return docs.filter(d=>!d.id.startsWith('09')).map(d=>({id:d.id,title:d.title,file:d.file,content:d.content,rank:tags.reduce((n,t)=>n+(d.content.includes(t)?1:0),0)})).filter(d=>d.rank>0).sort((a,b)=>b.rank-a.rank).slice(0,3).map(d=>{const lines=d.content.split('\n').filter(l=>l.trim()&&!l.startsWith('---'));return {id:d.id,title:d.title,file:d.file,excerpt:(lines.find(l=>tags.some(t=>l.includes(t)))||lines[0]||'').slice(0,280)}});}
function draft(text,docs){const c=classify(text),evidence=retrieve(text,docs);let body=c.risk?'这条消息需要人工查看，暂不生成业务回复。':'您好，请问雨棚计划安装在哪个城市、什么位置？方便提供大致长宽或现场照片吗？';if(!c.risk&&c.tags.includes('询价'))body+=' 收到尺寸、材质和安装条件后，我们请人工核实报价。';if(!c.risk&&c.tags.includes('质保'))body+=' 您关心的质保范围和售后条件需要人工确认后再答复。';return {text:body,evidence,blocked:c.risk,engine:'规则模板 v1 · 未连接大模型',warning:'资料为导航快照，仅供人工查阅；草稿未据此作价格、质保或服务承诺。'};}
const api={classify,retrieve,draft};if(typeof module!=='undefined')module.exports=api;else root.RXEngine=api;
})(globalThis);
