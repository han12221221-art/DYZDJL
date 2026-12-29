'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {scoreComment,DEFAULT_RULES,parseRules}=require('../comment-score.cjs');
const {createCore}=require('../core.cjs');
const {classify}=require('../ai.cjs');
const metrics=require('../extension/comment-metrics.js');
const clock=new Date('2026-11-18T12:00:00+08:00');
const base={comment:'消防土建'+ '字'.repeat(26),ip:'四川',comment_date:'2026-11-18',comment_likes:11,comment_replies:11};
const score=l=>scoreComment({...base,...l},DEFAULT_RULES,clock);
test('六类累计130；同类不重复；纯表情覆盖全部分值',()=>{
 assert.equal(score({}).score,130);
 assert.equal(score({ip:'广东'}).score,110);
 assert.equal(score({ip:'广东'}).parts[0].points,0);
 assert.equal(score({ip:''}).parts[0].points,0);
 for(const comment of ['😂👍','[赞][比心]','！ ...'])assert.equal(score({comment}).score,0);
 assert.equal(score({}).parts[4].points,20);
 for(const [length,expected] of [[10,10],[11,20],[29,20],[30,30],[31,30]])assert.equal(score({comment:'字'.repeat(length)+' [赞] , '}).parts[2].points,expected);
});
test('日期与互动数量边界；未识别不加分',()=>{
 for(const [age,expected] of [[0,20],[90,20],[91,10],[180,10],[181,0]]){
  const date=new Date(clock-age*86400000).toISOString().slice(0,10);
  assert.equal(score({comment_date:date}).parts[1].points,expected);
 }
 for(const [n,expected] of [[null,0],[0,0],[4,0],[5,10],[10,10],[11,20]]){
  const s=score({comment_likes:n,comment_replies:n});
  assert.equal(s.parts[3].points,expected);assert.equal(s.parts[5].points,expected);
 }
 assert.match(score({comment_likes:null}).summary,/获赞0（未识别）/);
 assert.equal(score({comment_date:''}).parts[1].points,0);
});
test('规则可修改分值，非法格式与超过130拒绝',()=>{
 assert.equal(scoreComment(base,DEFAULT_RULES.replace('四川外0分','四川外15分'),clock).max,130);
 assert.equal(scoreComment({...base,ip:'广东'},DEFAULT_RULES.replace('四川外0分','四川外15分'),clock).score,125);
 assert.throws(()=>parseRules(DEFAULT_RULES.replace('四川内20分','四川内200分')));
 assert.throws(()=>parseRules('随便给100分'));
 assert.throws(()=>parseRules(DEFAULT_RULES.replace('纯表情：0分','纯表情：10分')));
});
test('四川省外0分可由设置开关强制，取消时沿用规则分值',()=>{
 const custom=DEFAULT_RULES.replace('四川外0分','四川外15分');
 const outside={...base,ip:'广东'};
 assert.equal(scoreComment(outside,custom,clock,{outsideSichuanZero:false}).parts[0].points,15);
 const forced=scoreComment(outside,custom,clock,{outsideSichuanZero:true});
 assert.equal(forced.parts[0].points,0);
 assert.match(forced.parts[0].evidence,/开关已置0分/);
 assert.equal(scoreComment({...base,ip:'四川成都'},custom,clock,{outsideSichuanZero:true}).parts[0].points,20);
 assert.equal(scoreComment({...base,ip:''},custom,clock,{outsideSichuanZero:true}).parts[0].points,0);
});
test('评论指标读取只取本评论控件，不取正文或子评论',()=>{
 assert.equal(metrics.parseCount('1.2万'),12000);assert.equal(metrics.parseCount('5'),5);assert.equal(metrics.parseCount(''),null);
 const item={querySelectorAll:s=>s.includes('comment-like')?[child,like]:s.startsWith('[data-e2e="comment-reply')?[]:s==='button,span,a'?[reply]:[]};
 const node=(text,owner=item)=>({textContent:text,getAttribute:()=>null,closest:()=>owner});
 const child=node('999',{}),like=node('11'),reply=node('展开5条回复');
 assert.deepEqual(metrics.read(item),{commentLikes:11,commentReplies:5});
 assert.deepEqual(metrics.read({querySelectorAll:()=>[]}),{commentLikes:null,commentReplies:null});
});
test('四川外不加地区分；重采补指标、零值覆盖、缓存重算、规则与门槛持久化',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'comment-score-'));let core=createCore(dir);const old=global.fetch;let calls=0;
 global.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({score:1,qualified:true,type:'明确需求',reason:'消防预算求助'})}}]})};};
 try{
  core.setSecret('deepseekKey','test-only');core.saveSettings({minScore:65,autoOutreach:true,firstMessage:'测试',sendFrom:'00:00',sendTo:'23:59'});
  const input={profileUrl:'https://www.douyin.com/user/scoretest',comment:'消防预算怎么做请帮我解决这个问题',ip:'广东',commentTime:new Date().toISOString(),videoTime:new Date().toISOString()};
  const lead=core.ingest(input).lead;
  assert.equal((await classify(core,lead.id)).score,60);assert.equal(core.tasks().length,0);
  core.saveSettings({minScore:60});assert.equal((await classify(core,lead.id)).status,'待触达');
  core.saveSettings({minScore:61});assert.equal((await classify(core,lead.id)).status,'排除');
  core.saveSettings({minScore:65});
  assert.equal(core.ingest({...input,commentLikes:5}).updated,true);
  const ranked=await classify(core,lead.id);assert.equal(ranked.score,70);assert.equal(ranked.status,'待触达');assert.equal(core.tasks()[0].kind,'关注');assert.equal(calls,1);
  core.ingest({...input,commentLikes:null});assert.equal(core.rowLead(lead.id).comment_likes,5);
  core.ingest({...input,commentLikes:0});assert.equal(core.rowLead(lead.id).comment_likes,0);
  assert.equal((await classify(core,lead.id)).score,60);assert.equal(core.tasks()[0].status,'已取消');
  core.saveSettings({minScore:130});assert.equal(core.settings().minScore,130);
  core.close();core=createCore(dir);assert.equal(core.settings().minScore,130);assert.equal(core.rowLead(lead.id).comment_likes,0);assert.equal(core.rowLead(lead.id).comment_score.score,60);
 }finally{global.fetch=old;core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('60分含边界：普通互动、分类失败或无密钥均入队，同一主页首信去重',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'score-outreach-'));
  const core=createCore(dir),original=global.fetch;
  try{
    core.saveSettings({autoOutreach:true});
    const now=new Date().toISOString();
    const input={comment:'谢谢',ip:'浙江',commentTime:now,videoTime:now,commentLikes:5,commentReplies:11};
    const lead=(name,video='1')=>core.ingest({...input,profileUrl:'https://www.douyin.com/user/'+name,videoUrl:'https://www.douyin.com/video/'+video}).lead;
    const first=lead('ordinary');
    let ranked=await classify(core,first.id);
    assert.equal(ranked.score,60);
    assert.equal(ranked.status,'待触达');
    core.setSecret('deepseekKey','test-only');
    global.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({qualified:false,type:'普通互动',score:0,reason:'寒暄'})}}]})});
    ranked=await classify(core,first.id);
    assert.equal(ranked.status,'待触达');
    assert.equal(ranked.lead_type,'普通互动');
    const [follow]=core.tasks();
    core.db.prepare("UPDATE tasks SET status='执行中' WHERE id=?").run(follow.id);
    core.finishTask(follow.id,'已完成');
    await classify(core,lead('ordinary','2').id);
    assert.equal(core.tasks().filter(t=>t.kind==='首信').length,1);
    assert.equal(core.tasks().filter(t=>t.kind==='关注').length,1);
    global.fetch=async()=>{throw Error('模型暂不可用');};
    const other=lead('error');
    assert.equal((await classify(core,other.id)).status,'待触达');
    assert.equal(core.tasks().filter(t=>t.lead_id===other.id).length,1);
    const low=core.ingest({...input,profileUrl:'https://www.douyin.com/user/low',commentReplies:5}).lead;
    assert.equal((await classify(core,low.id)).status,'排除');
    assert.equal(core.tasks().filter(t=>t.lead_id===low.id).length,0);
  } finally {global.fetch=original;core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
