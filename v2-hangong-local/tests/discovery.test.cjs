'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core.cjs'),{createScanStore}=require('../scan-store.cjs');
const {parseDate,timeFilter}=require('../comment-time.cjs');
const {sample,group}=require('../extension/keywords.js');
const {classify}=require('../ai.cjs');
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-'));const core=createCore(dir);return {core,close(){core.close();fs.rmSync(dir,{recursive:true,force:true});}};}
test('分组抽8个，按3/2/2/1分配，类别缺额补齐且不重复',()=>{
 const words=['案例：工程纠纷','案例：工程结算','案例：工程亏损','案例：合同纠纷','日常：工地段子','日常：工程老板','日常：包工头','技术：消防验收','技术：安装预算','技术：竣工资料','本地：四川工程'];
 const selected=sample(words.join('\n'),()=>0.5);assert.equal(selected.length,8);
 const counts={};for(const w of selected)counts[group(w)]=(counts[group(w)]||0)+1;
 assert.deepEqual(counts,{案例:3,日常:2,技术:2,本地:1});
 assert.equal(sample(Array.from({length:15},(_,i)=>'安装'+i).join('\n')).length,8);
});
test('周、月、年相对日期保守解析，不把缺年份日期当今年',()=>{
 const clock=new Date('2026-11-16T02:00:00Z');
 assert.equal(parseDate('2周前·四川',clock),'2026-10-26');
 assert.equal(parseDate('3月前·四川',clock),'2026-07-16');
 assert.equal(parseDate('1年前·四川',clock),'2024-11-16');
 assert.equal(parseDate('11月15日',clock),'');
 assert.equal(timeFilter({comment_date:parseDate('11月前',clock)},180,clock).pass,false);
});
test('视频日期门槛，关键词5天和重点账号3天分别去重，来源轮换及历史持久化',()=>{
 const f=fixture();try{
  f.core.saveSettings({videoDays:180});const store=createScanStore(f.core);
  assert.equal(store.check({published:'2020-01-01'}).status,'排除');assert.equal(store.check({}).status,'待核实');
  const url='https://www.douyin.com/video/123';store.report({url,status:'已采集',found:4,created:2,source:'案例'});
  assert.equal(store.plan([{url,source:'案例：工程'}]).candidates.length,0);
  const scannedAt=Date.parse(store.history()[0].lastAt);
  assert.equal(store.plan([{url,source:'案例：工程'}],scannedAt+5*86400000-1).candidates.length,0);
  assert.equal(store.plan([{url,source:'案例：工程'}],scannedAt+5*86400000).candidates.length,1);
  assert.equal(store.plan([{url,source:'重点账号 https://www.douyin.com/user/x'}],scannedAt+1000).candidates.length,1);
  store.report({url,status:'部分采集',source:'重点账号 https://www.douyin.com/user/x'});
  const seedAt=Date.parse(store.history()[0].lastAt);
  assert.equal(store.plan([{url,source:'重点账号 https://www.douyin.com/user/x'}],seedAt+3*86400000-1).candidates.length,0);
  assert.equal(store.plan([{url,source:'重点账号 https://www.douyin.com/user/x'}],seedAt+3*86400000).candidates.length,1);
  const lead=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),profileUrl:'https://www.douyin.com/user/test',comment:'我们做机电分包',ip:'四川',videoUrl:url}).lead;
  f.core.updateLead(lead.id,'合作候选',90,'测试');
  assert.equal(store.plan([{url,source:'案例：工程'}],scannedAt+5*86400000-1).candidates.length,0);
  store.report({url,status:'失败',source:'案例：工程'});assert.equal(store.plan([{url,source:'案例：工程'}],Date.now()+2*3600000).candidates.length,0);
  store.report({url,status:'超期'});assert.equal(store.plan([{url}],Date.now()+365*86400000).candidates.length,1);
  const candidates=[{url:'https://www.douyin.com/video/1',source:'A'},{url:'https://www.douyin.com/video/2',source:'A'},{url:'https://www.douyin.com/video/3',source:'B'}];
  assert.deepEqual(store.plan(candidates).candidates.map(x=>x.source),['A','B','A']);
  assert.equal(store.history()[0].totalCreated,2);assert.equal(store.history()[0].useful,1);
 }finally{f.close();}
});
test('线索页保存自定义复查天数后按新间隔计算历史视频',()=>{
 const f=fixture();try{
  const store=createScanStore(f.core),url='https://www.douyin.com/video/987';
  store.report({url,source:'技术：消防',status:'部分采集'});
  const at=Date.parse(store.history()[0].lastAt);
  f.core.saveSettings({keywordRecheckDays:7,seedRecheckDays:4});
  assert.equal(store.plan([{url,source:'技术：消防'}],at+6*86400000).candidates.length,0);
  assert.equal(store.plan([{url,source:'技术：消防'}],at+7*86400000).candidates.length,1);
  store.report({url,source:'重点账号 https://www.douyin.com/user/x',status:'部分采集'});
  const seedAt=Date.parse(store.history()[0].lastAt);
  assert.equal(store.plan([{url,source:'重点账号 https://www.douyin.com/user/x'}],seedAt+3*86400000).candidates.length,0);
  assert.equal(store.plan([{url,source:'重点账号 https://www.douyin.com/user/x'}],seedAt+4*86400000).candidates.length,1);
 }finally{f.close();}
});
test('合作同行达标后进入关注首信队列，视频超期不调用AI',async()=>{
 const f=fixture(),original=global.fetch;let calls=0;try{
  f.core.saveSettings({videoDays:180,commentDays:180,autoOutreach:true});f.core.setSecret('deepseekKey','test-only');
  global.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({score:90,qualified:true,type:'潜在合作同行',reason:'自述做机电分包'})}}]})};};
  const input={profileUrl:'https://www.douyin.com/user/test',comment:'我们做机电分包，结算也很难',ip:'四川',commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),videoTitle:'工程结算案例'};
  const a=f.core.ingest(input).lead;const result=await classify(f.core,a.id);assert.equal(result.status,'合作候选');assert.equal(result.lead_type,'潜在合作同行');assert.equal(f.core.tasks().length,1);assert.equal(f.core.tasks()[0].kind,'关注');
  const b=f.core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...input,profileUrl:'https://www.douyin.com/user/old',videoTime:'2020-01-01'}).lead;assert.equal((await classify(f.core,b.id)).status,'排除');assert.equal(calls,1);
 }finally{global.fetch=original;f.close();}
});
