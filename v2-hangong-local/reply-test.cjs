'use strict';
const {planReply,MODEL}=require('./ai.cjs');
async function replyTest(core,input){
 const question=typeof input.question==='string'?input.question.trim():'';
 if(!question||question.length>2000)throw Error('模拟客户问题需为1至2000字');
 const history=input.history??[];
 if(!Array.isArray(history)||history.length>30||history.length%2)throw Error('测试记录格式无效，请开始新测试');
 for(const [i,m] of history.entries())if(!m||m.role!==(i%2?'assistant':'customer')||typeof m.text!=='string'||!m.text.trim()||m.text.length>2000)throw Error('测试记录格式无效');
 const count=history.filter(m=>m.role==='assistant').length;
 if(count>=15)return {handoff:true,reason:'模拟AI已回复15轮，请开始新测试',round:count,model:MODEL};
 // A narrow adapter shares production reply rules without access to real conversations/tasks.
 const adapter={aiReplyCount:()=>count,settings:()=>({...core.settings(),autoReply:true}),rowLead:()=>({id:'simulation'}),messages:()=>[...history,{role:'customer',text:question}],secret:key=>core.secret(key),event:(type,detail)=>core.event('replyTestUsage',detail)};
 const answer=await planReply(adapter,'simulation');
 const round=count+(answer.handoff?0:1);
 return {...answer,round,model:MODEL,notice:!answer.handoff&&round===3?'模拟第3轮提醒：正式运行时会提醒韩工。':!answer.handoff&&round===15?'模拟已达15轮，后续转人工。':''};
}
module.exports={replyTest};
