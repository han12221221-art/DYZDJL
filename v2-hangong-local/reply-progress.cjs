'use strict';
async function afterReply(core,leadId,notify){
  const sent=core.messages(leadId).filter(x=>x.role==='assistant').length;
  const threshold=sent>=15?15:sent>=3?3:0;
  if(!threshold)return;
  const key=`replyNotice:${leadId}:${threshold}`;
  if(core.getKv(key))return;
  // Persist before awaiting transport so concurrent reports cannot duplicate alerts.
  core.putKv(key,{at:new Date().toISOString(),sent});
  await notify(leadId,threshold===15?'AI 已回复15轮，已达上限':'AI 已回复3轮，请关注该客户；自动接待继续',{handoff:threshold===15});
}
module.exports={afterReply};
