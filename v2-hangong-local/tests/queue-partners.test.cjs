'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore}=require('../core.cjs');
const {queuePartners}=require('../queue-partners.cjs');

test('合作候选批量入队只处理达标且未联系账号，重复执行不重复排队',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'queue-partners-')),core=createCore(dir);
  try{
    core.saveSettings({autoOutreach:true,minScore:60,firstMessage:'你好',commentDays:180,videoDays:180});
    const input={commentTime:new Date().toISOString(),videoTime:new Date().toISOString(),comment:'我们做消防工程预算结算，项目需要核量',ip:'四川',videoUrl:'https://www.douyin.com/video/123'};
    const eligible=core.ingest({...input,profileUrl:'https://www.douyin.com/user/peer'}).lead;
    core.updateLead(eligible.id,'合作候选',90,'测试');
    const expired=core.ingest({...input,profileUrl:'https://www.douyin.com/user/old',commentTime:'2020-01-01'}).lead;
    core.updateLead(expired.id,'合作候选',90,'测试');
    assert.deepEqual(queuePartners(core),{candidates:2,eligible:1,queued:0,alreadyTasked:0,belowScore:0,expired:1});
    assert.equal(queuePartners(core,{execute:true}).queued,1);
    assert.equal(core.tasks()[0].kind,'关注');
    assert.equal(queuePartners(core,{execute:true}).queued,0);
    assert.equal(core.tasks().length,1);
  }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
