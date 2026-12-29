'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {createCore}=require('../core.cjs');
const {createScanStore}=require('../scan-store.cjs');

test('重置先备份并清空采集数据，保留设置和凭据；执行中任务阻止重置',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'leads-reset-'));const core=createCore(dir);
 try{
  core.saveSettings({keywordRecheckDays:7,seedRecheckDays:4,minScore:60});core.setSecret('deepseekKey','test-only-key');
  const url='https://www.douyin.com/video/123';
  const lead=core.ingest({profileUrl:'https://www.douyin.com/user/test',comment:'消防资料怎么办',ip:'四川',videoUrl:url,commentTime:new Date().toISOString(),videoTime:new Date().toISOString()}).lead;
  const task=core.createTask(lead.id,'关注');core.addMessage({leadId:lead.id,role:'customer',text:'你好',platformId:'m1'});
  createScanStore(core).report({url,source:'案例：消防',status:'部分采集',found:1,created:1});
  core.db.prepare("UPDATE tasks SET status='执行中' WHERE id=?").run(task.id);
  assert.throws(()=>core.resetCollected(),/任务正在执行/);
  core.db.prepare("UPDATE tasks SET status='待执行' WHERE id=?").run(task.id);
  const result=core.resetCollected();assert.equal(result.counts.leads,1);assert.equal(result.counts.tasks,1);assert.equal(result.counts.messages,1);
  assert.equal(core.state().counts.all,0);assert.equal(core.tasks().length,0);assert.equal(core.messages(lead.id).length,0);
  assert.equal(createScanStore(core).history().length,0);assert.equal(core.getKv('commentTime:'+lead.id),null);
  assert.equal(core.settings().keywordRecheckDays,7);assert.equal(core.settings().seedRecheckDays,4);assert.equal(core.secret('deepseekKey'),'test-only-key');
  const backup=new DatabaseSync(result.backup,{readOnly:true});try{assert.equal(backup.prepare('SELECT COUNT(*) n FROM leads').get().n,1);assert.equal(backup.prepare('SELECT COUNT(*) n FROM messages').get().n,1);}finally{backup.close();}
 }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
