'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {createCore}=require('../core.cjs');
const {createScanStore}=require('../scan-store.cjs');
const yes={addListener(){}};
function worker(values={}){
  const chrome={runtime:{onInstalled:yes,onStartup:yes,onMessage:yes},alarms:{onAlarm:yes},tabs:{onRemoved:yes},
    storage:{local:{get:async keys=>Object.fromEntries([].concat(keys).map(k=>[k,values[k]])),set:async x=>Object.assign(values,x)}}};
  const context=vm.createContext({chrome,URL,importScripts(){}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
  return context;
}
test('待命显示下一次北京时间，中断和任务错误显示原因',()=>{
  const status=vm.runInContext('idleStatus',worker()),t=Date.parse('2026-11-22T11:00:00Z');
  assert.match(status({autoScan:true,scanHours:24},{lastScanAt:t},t+1000).detail,/11\/23.*19:00/);
  assert.match(status({autoScan:true},{scanStatus:'扫描停止：平台要求验证'},t).detail,/平台要求验证/);
  assert.equal(status({},{scanStatus:'正在翻阅评论'},t).label,'上次扫描中断');
  assert.equal(status({},{pollError:'服务超时'},t).label,'任务检查失败');
});
test('扫描不允许普通轮询并发，领取任务期间禁止启动扫描',async()=>{
  const c=worker();
  assert.equal((await vm.runInContext('scanning=true;poll()',c)).busy,true);
  await assert.rejects(vm.runInContext('scanning=false;running=true;runScan()',c),/联系任务/);
});
test('已保存会话重开新标签时按完整主页恢复，其他主页不匹配',async()=>{
  const url='https://www.douyin.com/user/test',session={profileUrl:url,name:'测试',leadId:'one'};
  const values={sessions:{12:session}};
  const lookup=vm.runInContext('lookupSession',worker(values));
  assert.equal((await lookup(19,url)).leadId,'one');
  delete values.sessions;
  assert.equal((await lookup(20,url+'?from=chat')).name,'测试');
  assert.equal(await lookup(12,url+'2'),null);
  assert.equal(await lookup(12,url.replace('www.douyin.com','example.com')),null);
});
test('插件已移除顶层评论发布接口',()=>{
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../extension/content.js'),'utf8');
  assert.doesNotMatch(source,/topComment|publishTopComment|claimComment|commentCheck/);
  const workerSource=require('node:fs').readFileSync(require('node:path').join(__dirname,'../extension/worker.js'),'utf8');
  assert.doesNotMatch(workerSource,/autoFirstComment|comment-result|comment-claim|comment-check/);
});
