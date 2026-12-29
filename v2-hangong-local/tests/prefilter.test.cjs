const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core.cjs');
const {classify}=require('../ai.cjs');
const {prefilter}=require('../prefilter.cjs');
test('本地拦截明确无关内容，含糊需求和工程问题仍交给AI',()=>{
  for(const [ip,comment] of [['','需要核量'],['四川','👍👍😂'],['四川','[赞][比心]'],['四川','[黄脸干杯][黄脸干杯]'],['四川','谢谢'],['四川','今天的口红很好看']])assert.equal(prefilter({ip,comment}).pass,false,`${ip}: ${comment}`);
  assert.equal(prefilter({ip:'广东',comment:'需要工程预算'}).pass,true);
  for(const comment of ['消防资料没人做','这种情况该怎么办','图纸真难看懂','宠物店消防验收过不了','工程量算不清','谢谢，消防预算能帮我做吗'])assert.equal(prefilter({ip:'IP属地：四川·成都',comment}).pass,true,comment);
});
test('过滤项零API调用；跨视频重复与并发共用判断，重启后复用，服务变化重新判断',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'leads-filter-'));let core=createCore(dir);
  const original=global.fetch;let calls=0;
  global.fetch=async()=>{calls++;await new Promise(r=>setTimeout(r,5));return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({score:90,qualified:true,type:"明确需求",reason:'需要核量'})}}],usage:{prompt_tokens:10,completion_tokens:5}})};};
  try{
    for(const [i,input] of [{ip:'四川',comment:'👍'},{ip:'四川',comment:'这首歌曲很好听'}].entries()){
      const l=core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...input,profileUrl:`https://www.douyin.com/user/filter${i}`}).lead;
      assert.equal((await classify(core,l.id)).status,'排除');
    }
    assert.equal(calls,0);assert.equal(core.tasks().length,0);
    core.setSecret('deepseekKey','test-only-key');
    const low=core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),ip:'山东',comment:'需要核量',profileUrl:'https://www.douyin.com/user/low'}).lead;
    assert.equal((await classify(core,low.id)).status,'排除');
    assert.equal(calls,0,'本地分数不足门槛不能调用 AI');
    assert.match(core.rowLead(low.id).reason,/未调用 AI/);
    const input={ip:'四川',comment:'四川项目消防安装预算结算资料需要核量，工程量和图纸对不上，怎么处理？',profileUrl:'https://www.douyin.com/user/customer'};
    const a=core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...input,videoUrl:'https://www.douyin.com/video/1'}).lead;
    const b=core.ingest({commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),...input,videoUrl:'https://www.douyin.com/video/2'}).lead;
    await Promise.all([classify(core,a.id),classify(core,b.id)]);assert.equal(calls,1);
    await classify(core,a.id);assert.equal(calls,1);
    core.close();core=createCore(dir);await classify(core,b.id);assert.equal(calls,1);
    core.saveSettings({service:'更新后的工程算量服务范围'});await classify(core,a.id);assert.equal(calls,2);
  }finally{global.fetch=original;core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
