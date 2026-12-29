'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createCore,profile}=require('../core.cjs');
const {classify,planReply}=require('../ai.cjs');
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'leads-test-'));const core=createCore(dir);core.saveSettings({autoOutreach:true,autoReply:true});return{core,cleanup(){core.close();fs.rmSync(dir,{recursive:true,force:true});}};}
test('公开版首次启动默认关闭自动任务，手动设置后重启仍保留',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'leads-default-'));let core=createCore(dir);
  try{
    assert.equal(core.settings().autoOutreach,false);
    assert.equal(core.settings().autoReply,false);
    assert.equal(core.settings().autoScan,false);
    core.saveSettings({autoOutreach:true});core.close();core=createCore(dir);
    assert.equal(core.settings().autoOutreach,true);
    core.saveSettings({autoOutreach:false});core.close();core=createCore(dir);
    assert.equal(core.settings().autoOutreach,false);
  }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('固定备注且旧线索迁移后保留任务关联和去重',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'leads-account-test-'));
  let core=createCore(dir);
  try {
    const input={profileUrl:'https://www.douyin.com/user/test',comment:'需要核量',ip:'四川',account:'随意备注'};
    const lead=core.ingest(input).lead;
    assert.equal(lead.account,'抖音号');
    assert.equal(core.saveSettings({account:'另一个名字'}).account,'抖音号');
    const task=core.createTask(lead.id,'关注');
    core.db.prepare('UPDATE leads SET account=?,fingerprint=? WHERE id=?').run('旧备注','old-fingerprint',lead.id);
    core.putKv('settings',{...core.settings(),account:'旧备注'});
    core.close();core=createCore(dir);
    assert.equal(core.rowLead(lead.id).account,'抖音号');
    assert.equal(core.rowTask(task.id).lead_id,lead.id);
    assert.equal(core.ingest(input).created,false);
    assert.equal(core.settings().account,'抖音号');
  } finally { core.close();fs.rmSync(dir,{recursive:true,force:true}); }
});
test('主页链接校验与重复评论去重',()=>{const f=fixture();try{
  assert.equal(profile('https://evil.example/user/abc'),'');
  assert.equal(profile('https://www.douyin.com/user/abc?x=1'),'https://www.douyin.com/user/abc');
  const lead={name:'测试客户',profileUrl:'https://www.douyin.com/user/abc',comment:'请问怎么核量',ip:'四川·成都',videoUrl:'https://www.douyin.com/video/123'};
  assert.equal(f.core.ingest(lead).created,true);assert.equal(f.core.ingest(lead).created,false);assert.equal(f.core.leads().length,1);
}finally{f.cleanup();}});
test('关注完成后只排一条指定首信，跨评论不重复',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程量核对',firstMessage:'你好，我提供工程量核对服务。',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const base={profileUrl:'https://www.douyin.com/user/abc',ip:'四川',videoUrl:'https://www.douyin.com/video/123'};
  const a=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...base,comment:'需要算量'}).lead,b=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...base,comment:'还有造价问题'}).lead;
  f.core.updateLead(a.id,'待触达',90,'测试');f.core.updateLead(b.id,'待触达',90,'测试');
  assert.ok(f.core.createTask(a.id,'关注'));assert.equal(f.core.createTask(b.id,'关注'),null);
  const task=f.core.lease('主账号');assert.equal(task.kind,'关注');
  f.core.finishTask(task.id,'已完成');assert.equal(f.core.tasks().filter(x=>x.kind==='首信').length,1);
  assert.equal(f.core.createTask(b.id,'首信','重复'),null);
}finally{f.cleanup();}});
test('关注完成后优先执行对应首信，再关注下一位客户',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程协作',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  for(const name of ['first','second']){
    const lead=f.core.ingest({profileUrl:`https://www.douyin.com/user/${name}`,comment:'我做机电工程',ip:'四川'}).lead;
    f.core.updateLead(lead.id,'合作候选',80,'同行');f.core.createTask(lead.id,'关注');
  }
  const follow=f.core.lease('抖音号');assert.equal(follow.kind,'关注');
  f.core.finishTask(follow.id,'已完成');
  const next=f.core.lease('抖音号');assert.equal(next.kind,'首信');assert.equal(next.lead_id,follow.lead_id);
}finally{f.cleanup();}});
test('逐条采集时优先领取当前视频的新任务，历史视频留在队列',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程量核对',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const older=f.core.ingest({profileUrl:'https://www.douyin.com/user/older',comment:'需要核量',videoUrl:'https://www.douyin.com/video/100'}).lead;
  f.core.updateLead(older.id,'待触达',90,'测试');f.core.createTask(older.id,'关注');
  const since=new Date(Date.now()-1000).toISOString();
  const current=f.core.ingest({profileUrl:'https://www.douyin.com/user/current',comment:'需要预算',videoUrl:'https://www.douyin.com/video/200'}).lead;
  f.core.updateLead(current.id,'待触达',90,'测试');f.core.createTask(current.id,'关注');
  const target={url:'https://www.douyin.com/video/200',since};
  const task=f.core.lease('抖音号',target);assert.equal(task.lead_id,current.id);
  f.core.finishTask(task.id,'已完成');
  const first=f.core.lease('抖音号',target);assert.equal(first.kind,'首信');assert.equal(first.lead_id,current.id);
  f.core.finishTask(first.id,'已完成');
  assert.equal(f.core.lease('抖音号',target),null);
  assert.equal(f.core.lease('抖音号').lead_id,older.id);
}finally{f.cleanup();}});
test('关闭自动回复取消未发任务，转人工阻止后续派发',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程量核对',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/abc',comment:'咨询',ip:'四川'}).lead;
  f.core.createTask(lead.id,'AI回复1','您好');f.core.saveSettings({autoReply:false});
  assert.equal(f.core.tasks()[0].status,'已取消');
  f.core.createTask(lead.id,'关注');f.core.handoff(lead.id,'测试');assert.equal(f.core.lease('主账号'),null);
}finally{f.cleanup();}});
test('AI 判断四川线索并生成有限回复',async()=>{const f=fixture();const oldFetch=global.fetch;try{
  f.core.saveSettings({service:'图纸、算量服务',approvedFacts:'可提供工程量核对',firstMessage:'您好',autoOutreach:true});
  f.core.setSecret('deepseekKey','test-key');
  const lead=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/abc',comment:'想核一下工程量',ip:'四川·成都',commentLikes:11,commentReplies:5}).lead;
  let count=0;global.fetch=async(url,options)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(JSON.parse(options.body).model,'deepseek-flash');count++;return{ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:count===1?'{"score":88,"qualified":true,"type":"明确需求","reason":"询问核量"}':'{"handoff":false,"reply":"您好，可以先说说需要核对哪部分工程量？","reason":"询问范围"}'}}],usage:{prompt_tokens:10,completion_tokens:5}})};};
  const ranked=await classify(f.core,lead.id);assert.equal(ranked.status,'待触达');assert.equal(f.core.tasks()[0].kind,'关注');
  f.core.addMessage({leadId:lead.id,role:'customer',text:'能帮忙核量吗',platformId:'m1'});
  const reply=await planReply(f.core,lead.id);assert.equal(reply.handoff,false);assert.match(reply.reply,/工程量/);
}finally{global.fetch=oldFetch;f.cleanup();}});
test('执行前核对开关与转人工，未知结果由人工确认',()=>{const f=fixture();try{
  f.core.saveSettings({service:'核量服务',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/guard',comment:'需要核量',ip:'四川'}).lead;
  f.core.updateLead(lead.id,'待触达',90,'需要服务');
  f.core.createTask(lead.id,'关注');const first=f.core.lease('抖音号');assert.equal(f.core.checkTask(first.id).ready,true);
  f.core.saveSettings({autoOutreach:false});assert.equal(f.core.checkTask(first.id).ready,false);
  f.core.finishTask(first.id,'待核对','页面状态不明');
  assert.equal(f.core.lease('抖音号'),null);
  f.core.reviewTask(first.id,'确认未发送');assert.equal(f.core.rowTask(first.id).status,'待执行');
  f.core.saveSettings({autoOutreach:true});const retry=f.core.lease('抖音号');assert.equal(retry.id,first.id);
  f.core.finishTask(retry.id,'待核对','再次未确认');
  f.core.reviewTask(retry.id,'已发送');assert.equal(f.core.tasks().some(x=>x.kind==='首信'&&x.status==='待执行'),true);
  assert.equal(f.core.rowLead(lead.id).status,'待触达');
  const firstMessage=f.core.lease('抖音号');assert.equal(firstMessage.kind,'首信');assert.equal(f.core.checkTask(firstMessage.id).ready,true);
  f.core.handoff(lead.id,'人工接管');assert.equal(f.core.lease('抖音号'),null);
}finally{f.cleanup();}});

test('插件停止时未操作任务重新入队，不产生关注或首信结果',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程服务',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/pause',comment:'需要算量',ip:'四川'}).lead;
  f.core.updateLead(lead.id,'待触达',90,'测试');
  f.core.createTask(lead.id,'关注');
  const leased=f.core.lease('抖音号');
  assert.equal(f.core.finishTask(leased.id,'待执行','插件已手动停止，尚未操作').status,'待执行');
  assert.equal(f.core.tasks().some(x=>x.kind==='首信'),false);
  assert.equal(f.core.rowLead(lead.id).status,'待触达');
  const again=f.core.lease('抖音号');assert.equal(again.id,leased.id);
}finally{f.cleanup();}});

test('关注待核对超时只结束等待，不伪造关注成功或发送首信',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程服务',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({profileUrl:'https://www.douyin.com/user/timeout',comment:'需要算量',ip:'四川'}).lead;
  f.core.updateLead(lead.id,'待触达',90,'测试');f.core.createTask(lead.id,'关注');
  const task=f.core.lease('抖音号');f.core.finishTask(task.id,'待核对','关注后状态未确认');
  const old=new Date(Date.now()-6*60*1000).toISOString();
  f.core.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(old,task.id);
  assert.equal(f.core.autoCompleteExpiredReviews(),1);
  assert.equal(f.core.rowTask(task.id).status,'未核实');
  assert.equal(f.core.rowLead(lead.id).status,'关注未核实');
  assert.equal(f.core.tasks().some(x=>x.kind==='首信'),false);
  assert.equal(f.core.createTask(lead.id,'关注'),null);
}finally{f.cleanup();}});
test('AI 回复超时不写虚假消息，保留原因并转人工',()=>{
  const f=fixture();
  try {
    const lead=f.core.ingest({profileUrl:'https://www.douyin.com/user/review-ai',comment:'消防工程'}).lead;
    f.core.updateLead(lead.id,'已发首信',90,'测试');
    const task=f.core.createTask(lead.id,'AI回复1','你好');
    f.core.db.prepare("UPDATE tasks SET status='执行中' WHERE id=?").run(task.id);
    f.core.finishTask(task.id,'待核对','未读到回执');
    assert.equal(f.core.autoCompleteExpiredReviews(),0);
    f.core.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(new Date(Date.now()-300000).toISOString(),task.id);
    assert.equal(f.core.autoCompleteExpiredReviews(),1);
    assert.equal(f.core.autoCompleteExpiredReviews(),0);
    assert.equal(f.core.messages(lead.id).length,0);
    assert.equal(f.core.rowLead(lead.id).status,'人工接管');
    assert.match(f.core.rowTask(task.id).reason,/未读到回执/);
    assert.equal(f.core.aiReplyCount(lead.id),0);
    assert.equal(f.core.createTask(lead.id,'AI回复2','收到'),null);
    f.core.saveSettings({sendFrom:'00:00',sendTo:'23:59'});
    assert.equal(f.core.lease('抖音号',null,true),null);
  } finally {f.cleanup();}
});

test('平台日上限暂停陌生人首信并保留待执行任务',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程服务',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({profileUrl:'https://www.douyin.com/user/daily-limit',comment:'需要算量',ip:'四川'}).lead;
  f.core.updateLead(lead.id,'待触达',90,'测试');f.core.createTask(lead.id,'首信','你好');
  const task=f.core.lease('抖音号');assert.equal(task.kind,'首信');
  f.core.finishTask(task.id,'待执行','平台提示今日陌生人私信已达上限，请明天再发送陌生人消息');
  const pause=f.core.pauseOutreach('平台提示今日陌生人私信已达上限，请明天再发送陌生人消息');
  assert.equal(pause.code,'PLATFORM_LIMIT');assert.equal(f.core.rowTask(task.id).status,'待执行');assert.equal(f.core.lease('抖音号'),null);
  assert.equal(f.core.state().settings.outreachPaused,true);
}finally{f.cleanup();}});
test('主页IP复核失败的省外任务标记排除且不会重复领取',()=>{const f=fixture();try{
  f.core.saveSettings({service:'工程服务',firstMessage:'你好',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const lead=f.core.ingest({profileUrl:'https://www.douyin.com/user/hebei',comment:'需要算量',ip:'四川'}).lead;
  f.core.updateLead(lead.id,'待触达',90,'测试');f.core.createTask(lead.id,'首信','你好');
  const task=f.core.lease('抖音号');
  f.core.finishTask(task.id,'已取消','主页IP属地为河北·沧州，非四川，未执行触达');
  assert.equal(f.core.rowTask(task.id).status,'已取消');
  assert.equal(f.core.rowLead(lead.id).status,'排除');
  assert.equal(f.core.createTask(lead.id,'首信','你好'),null);
  assert.equal(f.core.lease('抖音号'),null);
}finally{f.cleanup();}});
