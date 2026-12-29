const test=require('node:test'),assert=require('node:assert/strict');
const {parseDate,timeFilter}=require('../comment-time.cjs');
const {createCore}=require('../core.cjs');
const {classify}=require('../ai.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('评论日期边界、跨年、非法日期和缺少年份',()=>{
 const clock=new Date('2026-11-16T02:00:00Z');
 assert.equal(parseDate('2025年11月16日 · 四川',clock),'2025-11-16');
 assert.equal(parseDate('昨天 · 四川',clock),'2026-11-15');
 assert.equal(parseDate('11-16 · 四川',clock),'');
 assert.equal(parseDate('2026-02-30',clock),'');
 assert.equal(parseDate('2027-01-01',clock),'');
 for(const days of [30,90,180]){
  const boundary=new Date(new Date('2026-11-16T12:00:00+08:00').getTime()-days*86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const previous=new Date(new Date(boundary+'T12:00:00+08:00').getTime()-86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  assert.equal(timeFilter({comment_date:boundary},days,clock).pass,true);
  assert.equal(timeFilter({comment_date:previous},days,clock).pass,false);
  assert.equal(timeFilter({},days,clock).status,'待核实');
 }
 assert.equal(timeFilter({},0,clock).pass,false);
 assert.equal(timeFilter({comment_date:'2024-02-29'},30,new Date('2024-03-30T12:00:00+08:00')).pass,true);
});
test('历史线索缺日期拦截、重采补齐且不重复入库、设置持久化',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'comment-time-'));let core=createCore(dir);
 try{
  core.saveSettings({commentDays:180});
  assert.throws(()=>core.saveSettings({commentDays:7}));
  const input={profileUrl:'https://www.douyin.com/user/test',comment:'消防预算需要帮忙',ip:'四川'};
  const row=core.ingest(input).lead;
  assert.equal((await classify(core,row.id)).status,'待核实');
  const again=core.ingest({...input,commentTime:'2020-01-01'});
  assert.equal(again.created,false);assert.equal(again.updated,true);
  assert.equal((await classify(core,row.id)).status,'排除');
  assert.equal(core.leads().length,1);
  assert.equal(core.leads()[0].comment_date,'2020-01-01');
  core.close();core=createCore(dir);assert.equal(core.settings().commentDays,180);
 }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('旧月份配置迁移180天，三档独立保存且拒绝旧页面设置',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'days-migrate-'));let core=createCore(dir);
 try{
 core.putKv('settings',{commentMonths:12,videoMonths:6,firstMessage:'原首信',autoReply:true,autoOutreach:true});core.close();core=createCore(dir);
 assert.equal(core.settings().commentDays,180);assert.equal(core.settings().videoDays,180);assert.equal(core.settings().firstMessage,'原首信');assert.equal(core.settings().autoReply,true);
 for(const days of [30,90,180]){core.saveSettings({commentDays:days,videoDays:days});assert.equal(core.settings().commentDays,days);assert.equal(core.settings().videoDays,days);}
 for(const days of [0,6,12,365])assert.throws(()=>core.saveSettings({commentDays:days}));
 assert.throws(()=>core.saveSettings({commentMonths:12}));
 core.saveSettings({commentDays:30,videoDays:90});core.close();core=createCore(dir);assert.equal(core.settings().commentDays,30);assert.equal(core.settings().videoDays,90);
 }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
