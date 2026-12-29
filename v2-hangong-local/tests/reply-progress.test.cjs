const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core.cjs');const {planReply}=require('../ai.cjs');const {afterReply}=require('../reply-progress.cjs');
test('3轮提醒一次且继续，15轮停止；重启仍保留提醒记录',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reply15-'));let core=createCore(dir);const oldFetch=global.fetch;
 try{
 core.saveSettings({autoReply:true,service:'工程协作',approvedFacts:'可核对工程量',sendFrom:'00:00',sendTo:'23:59'});core.setSecret('deepseekKey','test');
 const lead=core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/reply15',ip:'四川',comment:'测试'}).lead;
 const notices=[];const notify=async(id,reason,options)=>{notices.push({reason,...options});if(options.handoff)core.handoff(id,reason);};
 let calls=0;global.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({handoff:false,reply:'请说具体情况',reason:'了解需求'})}}]})};};
 const first=core.createTask(lead.id,'首信','初次问候');
 core.db.prepare("UPDATE tasks SET status='执行中' WHERE id=?").run(first.id);
 core.finishTask(first.id,'已完成');
 core.addMessage({leadId:lead.id,role:'assistant',text:'初次问候',platformId:'greeting'});
 assert.equal(core.aiReplyCount(lead.id),0);
 for(let i=1;i<=15;i++){
  assert.equal((await planReply(core,lead.id)).handoff,false);
  const task=core.createTask(lead.id,'AI回复'+i,'回复'+i);
  core.db.prepare("UPDATE tasks SET status='执行中' WHERE id=?").run(task.id);
  core.finishTask(task.id,'已完成');
  assert.equal(core.aiReplyCount(lead.id),i);
  core.addMessage({leadId:lead.id,role:'assistant',text:'回复'+i,platformId:'reply-'+i});
  await afterReply(core,lead.id,notify);await afterReply(core,lead.id,notify);
  if(i===2)assert.equal(notices.length,0);
  if(i===3){assert.equal(notices.length,1);assert.equal(notices[0].handoff,false);assert.notEqual(core.rowLead(lead.id).status,'人工接管');core.close();core=createCore(dir);await afterReply(core,lead.id,notify);assert.equal(notices.length,1);}
 }
 assert.equal(notices.length,2);assert.equal(notices[1].handoff,true);assert.equal(core.rowLead(lead.id).status,'人工接管');
 assert.equal((await planReply(core,lead.id)).handoff,true);assert.equal(calls,15);
 }finally{global.fetch=oldFetch;core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
