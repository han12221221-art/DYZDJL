'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {createCore}=require('../core.cjs');
const {classify}=require('../ai.cjs');
const {runtimeStatus}=require('../runtime-status.cjs');
const {loadCredentials}=require('../local-credentials.cjs');
const {createScanStore}=require('../scan-store.cjs');

function fixture(t,close){
  const root=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(root,'hangong-qa-'));
  t.after(()=>{
    close?.();
    if(path.dirname(fs.realpathSync(dir))!==root||!path.basename(dir).startsWith('hangong-qa-'))throw Error('unexpected fixture path');
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}
function fresh(t){
  const dir=fixture(t,()=>core.close()),core=createCore(dir);
  core.saveSettings({autoOutreach:true,autoReply:true,sendFrom:'00:00',sendTo:'23:59',service:'模拟',firstMessage:'模拟首信'});
  return core;
}
function lead(c,name='one',comment='消防安装喷淋工程需要怎样核算工程量和预算'){
  return c.ingest({comment,ip:'四川',commentTime:'今天',videoTime:'今天',videoUrl:'https://www.douyin.com/video/123',profileUrl:'https://www.douyin.com/user/'+name}).lead;
}
function running(c,task){
  assert.ok(task);
  assert.equal(c.db.prepare("UPDATE tasks SET status='执行中',lease_until=? WHERE id=? AND status='待执行'").run(new Date(Date.now()+90000).toISOString(),task.id).changes,1);
  return task;
}
function first(c,name='one'){
  const l=lead(c,name);
  c.updateLead(l.id,'待触达',80,'模拟');
  return running(c,c.createTask(l.id,'首信',c.settings().firstMessage));
}
function expire(c,id){
  c.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(new Date(Date.now()-310000).toISOString(),id);
  return c.autoCompleteExpiredReviews();
}

test('迁移保留旧线索、任务、设置与消息，历史超时独立计数，重启不补发',t=>{
  const dir=fixture(t);let c=createCore(dir);
  const l=lead(c);
  c.saveSettings({minScore:67,scanHours:10/60,autoReply:true,firstMessage:'本机测试话术'});
  c.setSecret('deepseekKey','offline-fixture');
  const settings=c.settings();
  c.addMessage({leadId:l.id,role:'customer',text:'模拟',platformId:'in1'});
  const task=c.createTask(l.id,'首信','旧文案');
  c.db.prepare("UPDATE tasks SET status='已完成',reason='超时默认完成（平台结果未核实）：测试' WHERE id=?").run(task.id);
  c.updateLead(l.id,'已发首信',80,'旧状态');
  c.db.exec("DELETE FROM kv WHERE key='workflowVersion41';DROP TABLE task_outcomes");
  c.close();
  for(let i=0;i<2;i++){
    c=createCore(dir);
    try{
      assert.deepEqual(c.settings(),settings);
      assert.equal(c.secret('deepseekKey'),'offline-fixture');
      assert.equal(c.rowLead(l.id).status,'首信未核实');
      assert.equal(c.state().counts.first['历史未核实'],1);
      assert.equal(c.messages(l.id).length,1);
      assert.equal(c.tasks().length,1);
      assert.equal(c.createTask(l.id,'首信','重复'),null);
      assert.equal(c.state().counts.queued,0);
    }finally{c.close();}
  }
});
test('旧版短密码仅轮换一次，保留插件配对，不在网页或标准输出中包含凭据',t=>{
  const dir=fixture(t),extension='synthetic-local-credential-for-tests';
  fs.writeFileSync(path.join(dir,'credentials.json'),JSON.stringify({admin:'short',extension}));
  const a=loadCredentials(dir),b=loadCredentials(dir);
  assert.deepEqual(a,b);assert.equal(b.extension,extension);assert.equal(b.admin.length,64);
  assert.notEqual(b.admin,loadCredentials(fixture(t)).admin);
  for(const name of ['web/index.html','server.cjs']){
    const src=fs.readFileSync(path.join(__dirname,'..',name),'utf8');
    assert.doesNotMatch(src,/id="adminToken"[^>]+value=|console\.log\([^)]*credentials\.admin/);
  }
});
test('同主页排除和已处理的线索再次达标也不会进入待执行数',async t=>{
  const c=fresh(t),a=lead(c);await classify(c,a.id);
  c.finishTask(running(c,c.tasks()[0]).id,'已取消','主页非四川',{code:'OUTSIDE_SICHUAN'});
  await classify(c,a.id);
  const b=lead(c,'one','四川消防工程工程量怎么核对呢？');
  await classify(c,b.id);
  assert.equal(c.rowLead(a.id).status,'主页非四川');
  assert.equal(c.rowLead(b.id).status,'主页非四川');
  const sent=first(c,'other');c.finishTask(sent.id,'已完成');
  const d=lead(c,'other','工程量需要核对消防机电安装的内容吗');
  await classify(c,d.id);
  assert.equal(c.state().counts.blocked,3);
  assert.equal(c.state().counts.ready,0);
  assert.equal(c.leads('已拦截').length,3);
  assert.throws(()=>c.queueReviewed(d.id));
  assert.equal(c.state().counts.queued,0);
});
test('首信话术修改后只允许人工复核当前内容，重分析不会自动发出或重复入队',async t=>{
  const c=fresh(t),l=lead(c);
  await classify(c,l.id);
  c.finishTask(running(c,c.tasks()[0]).id,'已完成');
  c.saveSettings({firstMessage:'新话术'});
  await classify(c,l.id);
  assert.equal(c.rowLead(l.id).status,'待复核入队');
  assert.equal(c.state().counts.review,1);
  assert.equal(c.state().counts.queued,0);
  const newTask=c.queueReviewed(l.id);
  assert.equal(newTask.kind,'首信');assert.equal(newTask.text,'新话术');
  assert.throws(()=>c.queueReviewed(l.id));assert.equal(c.state().counts.firstQueued,1);
});
test('重启自动触达不回填已采集候选，复核时重新计算门槛',async t=>{
  const c=fresh(t);c.saveSettings({autoOutreach:false});
  const l=lead(c);await classify(c,l.id);
  c.saveSettings({autoOutreach:true});
  assert.equal(c.state().counts.review,1);assert.equal(c.tasks().length,0);
  c.saveSettings({minScore:130});assert.throws(()=>c.queueReviewed(l.id),/门槛/);
  c.saveSettings({minScore:60});assert.equal(c.queueReviewed(l.id).kind,'关注');
});
for(const code of ['RATE_LIMIT','DAILY_LIMIT']){
  for(const attempted of [true,false])test(code+(attempted?' 操作后等待核对，不重试':' 操作前保留任务')+'，并立即暂停所有其他发送',t=>{
    const c=fresh(t),a=first(c),b=first(c,'other');
    const done=c.finishTask(a.id,'待执行','模拟限制提示',{code,attempted});
    assert.equal(done.status,attempted?'待核对':'待执行');
    assert.equal(c.outreachPauseState()?.code,code);
    assert.equal(c.checkTask(b.id).ready,false);
    assert.equal(c.lease(),null);
    if(attempted){
      expire(c,a.id);
      assert.equal(c.rowTask(a.id).status,'未核实');
      c.putKv('outreachPause',null);
      assert.equal(c.lease(),null);
    }
  });
}
for(const status of ['已完成','待核对','失败','待执行'])test('人工接管不受迟到的'+status+'回执覆盖',t=>{
  const c=fresh(t),a=first(c),other=lead(c,'one','同一主页的另一条评论');
  c.handoff(a.lead_id,'手动接管');
  c.finishTask(a.id,status,status==='待执行'?'插件已手动停止，尚未操作':'离线');
  expire(c,a.id);
  assert.equal(c.rowLead(a.lead_id).status,'人工接管');
  assert.equal(c.createTask(other.id,'AI回复1','不应触发'),null);
  assert.equal(c.createTask(other.id,'关注'),null);
  assert.equal(c.lease(),null);
});
test('私信窗口未打开标记为未执行，不写虚假消息，也能人工复核',t=>{
  const c=fresh(t),a=first(c);
  c.finishTask(a.id,'失败','未打开聊天',{attempted:false});
  assert.equal(expire(c,a.id),1);
  assert.equal(c.rowTask(a.id).delivery,'未执行');assert.equal(c.messages(a.lead_id).length,0);
  assert.equal(c.state().counts.first['未执行'],1);
  assert.equal(c.state('',true).tasks.length,1);
  c.reviewTask(a.id,'已发送');
  assert.equal(c.state().counts.first['人工已确认'],1);assert.equal(c.aiReplyCount(a.lead_id),0);
});
test('心跳区分离线、停止、在采集、逾期与恢复，不依赖工作台刷新',t=>{
  const c=fresh(t);c.saveSettings({autoScan:true,scanHours:10/60});
  let now=Date.now();const runtime=runtimeStatus(c,()=>now),version=require('../package.json').version;
  assert.equal(runtime.read().online,false);
  runtime.receive({version,scanning:true,watches:2});assert.equal(runtime.read().status,'正在采集');
  assert.equal(runtime.read().watches,2);now+=91000;assert.equal(runtime.read().online,false);
  runtime.receive({version,stopped:true});assert.equal(runtime.read().status,'插件已手动停止');
  runtime.receive({version,lastStart:now-700000});assert.equal(runtime.read().status,'扫描已逾期');
  runtime.receive({version,lastStart:now});assert.equal(runtime.read().status,'待命');
  runtime.receive({version:'0.2.40'});assert.equal(runtime.read().status,'插件版本不匹配');
});
test('最新扫描按回执和未知结果分开保存，历史统计不追认',t=>{
  const c=fresh(t),store=createScanStore(c),visitId=new Date().toISOString();
  store.report({url:'https://www.douyin.com/video/123',visitId,workflow:'处理完成',status:'部分采集',resultVersion:41,firstMessagesDone:1,firstMessagesUnknown:2,rounds:7,expanded:3,switched:1});
  const [video]=store.history();assert.equal(video.firstMessagesDone,1);assert.equal(video.firstMessagesUnknown,2);
  assert.equal(video.rounds,7);assert.equal(video.switched,1);assert.equal(video.status,'部分采集');
});
