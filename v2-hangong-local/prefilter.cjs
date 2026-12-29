'use strict';
const normalize=text=>String(text||'').normalize('NFKC').replace(/\s+/g,' ').trim();
function prefilter(lead){
  const ip=normalize(lead.ip).replace(/^IP(?:属地)?\s*[:：]?\s*/i,'');
  if(!ip||/未知|未显示/.test(ip))return {pass:false,status:'待核实',reason:'未显示明确 IP 属地，暂不调用 AI'};
  const text=normalize(lead.comment);
  const meaningful=text.replace(/\[[^\]]{1,20}\]/g,'').replace(/[^\p{L}\p{N}]/gu,'');
  if(!meaningful)return {pass:false,status:'排除',reason:'纯表情或符号，不调用 AI'};
  if(/^(?:哈哈+|呵呵+|点赞|赞|支持|路过|打卡|沙发|漂亮|好看|早上好|晚上好|早安|晚安|666+|谢谢|感谢分享|学习了|说得好|收到)$/.test(meaningful))return {pass:false,status:'排除',reason:'只有寒暄或互动用语，不调用 AI'};
  const engineering=/工程|消防|机电|安装|施工|图纸|预算|算量|核量|造价|资料|验收|结算|签证|变更|投标|清单|报价|工地|项目|承包|分包|劳务|工程款|进度款|审计|竣工|水电|管道|桥架|弱电|强电|配电|暖通|通风|排烟|喷淋|消火栓|泵房|设备/.test(text);
  const possibleNeed=/怎么|如何|谁|找|需要|帮|咨询|怎么办|处理|解决|问题|卡住|不会|没人|做不了|能不能|可以吗|请问|费用|多少钱/.test(text);
  if(!engineering&&!possibleNeed&&/美食|菜谱|口红|穿搭|追剧|明星|歌曲|宠物|减肥|游戏皮肤|娱乐八卦/.test(text))return {pass:false,status:'排除',reason:'明显无关的话题，不调用 AI'};
  return {pass:true,reason:'通过本地初筛，交给 AI 判断'};
}
module.exports={prefilter,normalize};
