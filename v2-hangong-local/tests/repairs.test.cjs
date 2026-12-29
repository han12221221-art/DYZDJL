"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core.cjs');
function fixture(fn){const d=fs.mkdtempSync(path.join(os.tmpdir(),'repair-'));const c=createCore(d);try{c.saveSettings({autoOutreach:false,autoReply:false,sendFrom:'00:00',sendTo:'23:59'});return fn(c);}finally{c.close();fs.rmSync(d,{recursive:true,force:true});}}
const add=(c,n)=>{const l=c.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),name:n,profileUrl:'https://www.douyin.com/user/'+n,comment:'我做工程',ip:'四川'}).lead;c.updateLead(l.id,'合作候选',20,'待核实');return l;};
test('单人测试不打开全局开关，不领取其他客户，首信完成即停止并防重复',()=>fixture(c=>{
 const other=add(c,'other'),chosen=add(c,'chosen');c.createTask(other.id,'关注');c.startSingleTest(chosen.id);
 assert.equal(c.settings().autoOutreach,false);assert.throws(()=>c.saveSettings({autoOutreach:true}),/停止单人/);
 const f=c.lease();assert.equal(f.lead_id,chosen.id);assert.equal(c.checkTask(f.id).ready,true);c.finishTask(f.id,'已完成');
 const m=c.lease();assert.equal(m.kind,'首信');assert.equal(m.lead_id,chosen.id);c.finishTask(m.id,'已完成');assert.equal(c.testSession(),null);assert.equal(c.lease(),null);
 assert.throws(()=>c.startSingleTest(chosen.id));
}));
test('测试到期取消待执行任务；停止后执行中的任务不能通过发送预检',()=>fixture(c=>{
 const a=add(c,'expired');c.startSingleTest(a.id);c.putKv('singleOutreach',{leadId:a.id,expiresAt:1});assert.equal(c.lease(),null);assert.equal(c.tasks()[0].status,'已取消');
 const b=add(c,'stopped');c.startSingleTest(b.id);const t=c.lease();c.stopSingleTest();assert.equal(c.checkTask(t.id).ready,false);
}));
test('同行证据保留从业和计量经历，排除改行与普通围观',()=>{
 const {peerEvidence:p}=require('../peer-evidence.cjs');
 assert.ok(p('我也是做建筑行业相关服务的，感觉身边的圈子最近几年都是把以前挣的钱全给吐出来了。'));
 assert.ok(p('我是做电缆的，我觉得这两年房建的款项是最好的。'));
 assert.ok(p('我们做门窗百叶这块，工地上的活可以聊聊。'));
 assert.ok(p('还可以这样哈，原来我以为预留的不计算系数的已经够离谱了，想想预留*系数没多少就没纠结。。。'));
 assert.equal(p('我们做工程的已经改行了'),'');assert.equal(p('欠债还钱天经地义'),'');assert.equal(p('我做工程预算，联系我接单'),'');assert.equal(p('我干的时候真是这样'),'');
});
test('视频内容先筛选，保留工程段子案例，儿童消防体验及缺标题不采集',()=>{
 const {relevance:r}=require('../video-relevance.cjs');for(const t of ['工程老板包工头的笑话','告错人3000万打水漂 #工程款纠纷','电缆预留长度审计扣减','城市更新的三种类别','旧城改造如何签合同'])assert.equal(r(t).pass,true);
 for(const t of ['儿童动画小黄鸭回家','走进消防队 #成都消防 #小小消防员','今天吃什么',''])assert.equal(r(t).pass,false);
});

test('停止测试时关注仍在执行，晚到完成回执不能排首信；重开全局不能复活测试',()=>fixture(c=>{
 const a=add(c,'late');c.startSingleTest(a.id);const t=c.lease();c.stopSingleTest();c.finishTask(t.id,'已完成');assert.equal(c.tasks().filter(x=>x.kind==='首信').length,0);
 const b=add(c,'timeout');c.startSingleTest(b.id);c.putKv('singleOutreach',{leadId:b.id,expiresAt:1});c.saveSettings({autoOutreach:true});assert.equal(c.lease(),null);
}));
