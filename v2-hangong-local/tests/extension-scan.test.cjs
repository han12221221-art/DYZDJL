'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

for(const mode of ['通过','超期','未知日期','近期已查'])test(`关键词扫描标签回收及日期/历史门槛：${mode}`,async()=>{
  const values={token:'test-token',stopped:false,stopEpoch:0};
  const counts={create:0,update:0,remove:0,capture:0};
  let handler,tab;
  const chrome={
    storage:{local:{
      async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(key=>[key,values[key]]));},
      async set(input){Object.assign(values,input);}
    }},
    runtime:{onMessage:{addListener(fn){handler=fn;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},
    alarms:{create(){},onAlarm:{addListener(){}}},
    tabs:{
      async create({url}){counts.create++;tab={id:7,url,status:'complete'};return tab;},
      async update(id,{url}){assert.equal(id,7);counts.update++;tab={id,url,status:'complete'};return tab;},
      async get(id){assert.equal(id,7);return tab;},
      async sendMessage(id,message){assert.equal(id,7);if(message.type==='searchResults')return {links:['https://www.douyin.com/video/123']};if(message.type==='videoMeta')return {url:tab.url,title:'工程案例',published:'2026-11-01'};counts.capture++;return {found:2,created:1,complete:true};},
      async remove(id){assert.equal(id,7);counts.remove++;},
      onRemoved:{addListener(){}}
    }
  };
  const context=vm.createContext({chrome,importScripts(){},EngineeringKeywords:{sample:()=>['四川消防','机电安装'],term:x=>x,group:()=> '技术'},URL,AbortSignal,setTimeout:fn=>fn(),fetch:async(url,options)=>({ok:true,json:async()=>{if(url.endsWith('/api/scan/plan'))return {candidates:mode==='近期已查'?[]:[{url:'https://www.douyin.com/video/123',source:'技术：机电安装'}],skipped:mode==='近期已查'?1:0};if(url.endsWith('/api/scan/video-progress'))return {workflowVersion:2,videoHistoryVersion:1,pending:0,autoOutreach:false};if(url.endsWith('/api/scan/check'))return {pass:mode==='通过',status:mode==='超期'?'排除':'待核实',published:'2026-11-01',reason:'测试门槛'};if(url.endsWith('/api/scan/report')){assert.equal(JSON.parse(options.body).status,mode==='通过'?'已采集':mode==='超期'?'超期':'待核实');return {};};return {keywords:'',seedUrls:'',autoScan:true,scanHours:24};}})});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
  const result=await new Promise(resolve=>handler({type:'scan'},{},resolve));
  assert.equal(result.ok,true);
  assert.equal(result.videos,mode==='通过'?1:0);
  assert.equal(result.found,mode==='通过'?2:0);
  assert.equal(result.created,mode==='通过'?1:0);
  assert.equal(counts.create,mode==='近期已查'?1:2);
  assert.equal(counts.update,1);
  assert.equal(counts.capture,mode==='通过'?1:0);
  assert.equal(counts.remove,mode==='近期已查'?1:2);
  assert.match(values.scanStatus,/已检查/);
  await vm.runInContext('autoScan()',context);assert.equal(counts.create,mode==='近期已查'?1:2,'周期未到，不重复自动扫描');
});

test('关键词搜索落到验证码中间页时停止并明确提示，不当成普通页面失败',async()=>{
 const values={token:'test-token',stopped:false,stopEpoch:0};let handler,removed=0;
 const tab={id:7,url:'https://www.douyin.com/search/%E5%B7%A5%E7%A8%8B?type=video',status:'complete',title:'验证码中间页'};
 const chrome={storage:{local:{async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(key=>[key,values[key]]));},async set(x){Object.assign(values,x);}}},runtime:{onMessage:{addListener(f){handler=f;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{create(){},onAlarm:{addListener(){}}},tabs:{async create(){return tab;},async get(){return tab;},async remove(){removed++;},onRemoved:{addListener(){}}}};
 const context=vm.createContext({chrome,importScripts(){},EngineeringKeywords:{sample:()=>['工程'],term:x=>x,group:()=> '案例'},URL,AbortSignal,setTimeout:f=>f(),fetch:async()=>({ok:true,json:async()=>({keywords:'',seedUrls:'',autoScan:true,scanHours:24})})});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
 const result=await new Promise(resolve=>handler({type:'scan'},{},resolve));
 assert.equal(result.ok,false);assert.match(result.error,/人工完成验证/);assert.match(values.scanStatus,/扫描停止.*人工完成验证/);assert.equal(removed,1);
});

test('重点账号与关键词交替查找，30个视频名额按搜索21、重点9分配',async()=>{
 const values={token:'test-token',stopped:false,stopEpoch:0};let handler,tab;
 const visits=[],captured=[],steps=[];let progressWaits=0;
 const seed='https://www.douyin.com/user/seed';
 const keyword='https://www.douyin.com/search/%E5%B7%A5%E7%A8%8B?type=video';
 const links=(start)=>Array.from({length:30},(_,i)=>`https://www.douyin.com/video/${start+i}`);
 const chrome={storage:{local:{async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(k=>[k,values[k]]));},async set(x){Object.assign(values,x);}}},runtime:{onMessage:{addListener(f){handler=f;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{create(){},onAlarm:{addListener(){}}},tabs:{async create({url}){tab={id:7,url,status:'complete'};visits.push(url);return tab;},async update(id,{url}){tab={id,url,status:'complete'};visits.push(url);return tab;},async get(){return tab;},async sendMessage(id,m){if(m.type==='searchResults')return {links:links(tab.url===seed?100:200)};if(m.type==='videoMeta'){steps.push('meta:'+tab.url);return {url:tab.url,title:'工程案例',published:Number(tab.url.split('/').at(-1))<200?'2026-11-18':'2026-11-17'};}steps.push('capture:'+tab.url);return {found:1,created:1,complete:true};},async remove(){},onRemoved:{addListener(){}}}};
 let openedTabs=0,closedTabs=0;
 const originalCreate=chrome.tabs.create,originalRemove=chrome.tabs.remove;
 chrome.tabs.create=async args=>{openedTabs++;return originalCreate(args);};
 chrome.tabs.remove=async id=>{closedTabs++;return originalRemove(id);};
 const context=vm.createContext({chrome,importScripts(){},EngineeringKeywords:{sample:()=>['工程'],term:x=>x,group:()=> '案例'},URL,AbortSignal,setTimeout:f=>f(),fetch:async(url,options)=>({ok:true,json:async()=>{if(url.endsWith('/api/scan/plan'))return {candidates:JSON.parse(options.body).candidates,skipped:0};if(url.endsWith('/api/scan/video-progress')){const {url:video,since}=JSON.parse(options.body);assert.match(since,/^\d{4}-\d\d-\d\dT/);steps.push('progress:'+video);const phase=progressWaits++%3;return phase===0?{workflowVersion:2,videoHistoryVersion:1,pending:1,autoOutreach:true}:phase===1?{workflowVersion:2,videoHistoryVersion:1,pending:0,autoOutreach:true,outreachPending:1}:{workflowVersion:2,videoHistoryVersion:1,pending:0,autoOutreach:true,outreachPending:0,outreachDone:2,outreachTotal:2};}if(url.endsWith('/api/scan/check'))return {pass:true,published:JSON.parse(options.body).published};if(url.endsWith('/api/scan/report')){const row=JSON.parse(options.body);if(row.workflow==='处理完成')captured.push(row.source);return {};};return {keywords:'案例：工程',seedUrls:seed,autoScan:true,scanHours:24};}})});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
 const result=await new Promise(resolve=>handler({type:'scan'},{},resolve));
 assert.equal(result.ok,true);assert.equal(result.videos,30);assert.equal(result.seedVideos,9);assert.equal(result.keywordVideos,21);
 assert.equal(visits[0],seed);assert.equal(visits[1],keyword);
 assert.equal(captured.filter(x=>x.startsWith('重点账号')).length,9);
 assert.equal(captured.filter(x=>x.startsWith('案例：')).length,21);
 assert.match(captured[0],/^案例：/);assert.match(captured[1],/^重点账号/);
 assert.match(values.scanStatus,/搜索关键词 21/);
 assert.equal(openedTabs,31,'每条视频使用新临时标签，避免持续累积内存');
 assert.equal(closedTabs,31,'处理后回收之前的临时标签');
 assert.deepEqual(steps.slice(0,7),['meta:https://www.douyin.com/video/200','capture:https://www.douyin.com/video/200','progress:https://www.douyin.com/video/200','progress:https://www.douyin.com/video/200','progress:https://www.douyin.com/video/200','meta:https://www.douyin.com/video/100','capture:https://www.douyin.com/video/100']);
});
