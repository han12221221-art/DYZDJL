"use strict";
function relevance(title){
 const t=String(title||'').trim();
 if(!t)return {pass:false,status:'待核实',reason:'视频标题缺失，暂不采集评论'};
 if(/儿童动画|少儿动画|早教|小黄鸭|亲子|参观消防|走进消防队|消防员和小朋友|小小消防员/.test(t))return {pass:false,status:'不相关',reason:'儿童、亲子或消防体验内容，不是工程业务话题'};
 if(/工程|工地|施工|建筑|造价|预算|结算|审计|机电|暖通|给排水|电气|水电|消防|算量|投标|招标|清单|签证|包工头|甲方|乙方|分包|总包|装修|建房|厂房|工程款|城市更新|旧城改造|CAD|BIM|Revit|电缆|配电|弱电/i.test(t))return {pass:true};
 return {pass:false,status:'待核实',reason:'标题未显示工程关联，暂不采集；可查看视频后补充判断'};
}
module.exports={relevance};
