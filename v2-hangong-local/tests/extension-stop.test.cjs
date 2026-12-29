'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('插件停止状态持久化，停止后不领取任务且发送预检被阻止',async()=>{
  const values={token:'test-token',stopped:false,stopEpoch:0};
  let handler,requests=0,beats=0;
  const chrome={
    storage:{local:{
      async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(key=>[key,values[key]]));},
      async set(input){Object.assign(values,input);}
    }},
    runtime:{onMessage:{addListener(fn){handler=fn;}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},
    alarms:{create(){},onAlarm:{addListener(){}}},
    tabs:{onRemoved:{addListener(){}}}
  };
  const context=vm.createContext({chrome,importScripts(){},EngineeringKeywords:{sample:()=>[]},URL,AbortSignal,fetch:async url=>{
    if(url.endsWith('/api/extension/heartbeat'))beats++;else requests++;
    return {ok:true,json:async()=>url.endsWith('/api/extension/lease')?{task:null}:url.endsWith('/api/extension/check')?{ready:true}:{account:'抖音号',keywords:'',seedUrls:'',autoOutreach:false,autoReply:false}};
  }});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
  const send=message=>new Promise(resolve=>handler(message,{},resolve));
  const stopped=await send({type:'stop'});
  assert.equal(stopped.stopped,true);
  assert.equal(values.stopEpoch,1);
  assert.equal((await send({type:'poll'})).stopped,true);
  assert.equal(requests,0);assert.equal(beats,1);
  const check=await send({type:'preflight',id:'task',epoch:0});
  assert.equal(check.ready,false);
  assert.equal(requests,0);
  const resumed=await send({type:'resume'});
  assert.equal(resumed.stopped,false);
  assert.equal((await send({type:'preflight',id:'task',epoch:0})).ready,false);
  assert.equal((await send({type:'poll'})).idle,true);
  assert.equal(requests,2);
});
test('关注任务完成后关闭自建标签页，AI回复复用已有会话标签页',async()=>{
 const values={token:'test-token',stopped:false,stopEpoch:0,sessions:{'9':{leadId:'lead',profileUrl:'https://www.douyin.com/user/test',account:'抖音号',baseline:[]}}};
 const actions={created:0,removed:[],sent:0};
 const chrome={storage:{local:{async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(k=>[k,values[k]]));},async set(x){Object.assign(values,x);}}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}},tabs:{async create(){actions.created++;return {id:10,url:'https://www.douyin.com/user/test',status:'complete'};},async get(id){return {id,url:'https://www.douyin.com/user/test',status:'complete'};},async remove(id){actions.removed.push(id);},async sendMessage(id,m){if(m.type==='profileIp')return {ok:true,allowed:true,province:'四川'};if(m.type==='follow')return {ok:true};if(m.type==='prepare')return {ok:true,before:0,baseline:[]};if(m.type==='verifySent'){actions.sent++;return {ok:true};}return {ok:true};},onRemoved:{addListener(){}}}};
 const context=vm.createContext({chrome,importScripts(){},URL,AbortSignal,setTimeout:f=>f(),fetch:async()=>({ok:true,json:async()=>({ready:true})})});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
 vm.runInContext('openPrivate=async()=>{};sendText=async()=>{}',context);
 const base={id:'task',lead_id:'lead',profile_url:'https://www.douyin.com/user/test',account:'抖音号',name:'测试用户',text:'你好'};
 assert.equal((await vm.runInContext('execute',context)({...base,kind:'关注'},0)).status,'已完成');
 assert.equal(actions.created,1);assert.deepEqual(actions.removed,[10]);
 assert.equal((await vm.runInContext('execute',context)({...base,kind:'AI回复1'},0)).status,'已完成');
 assert.equal(actions.created,1);assert.equal(actions.sent,1);assert.deepEqual(actions.removed,[10]);
});
test('连续首信保留多个不同客户的已确认会话',async()=>{
 const values={token:'test-token',stopped:false,stopEpoch:0};
 const actions={created:[],removed:[],sent:0};let nextId=10;const tabs=new Map();
 const chrome={storage:{local:{async get(keys){const list=Array.isArray(keys)?keys:[keys];return Object.fromEntries(list.map(k=>[k,values[k]]));},async set(x){Object.assign(values,x);},async remove(key){delete values[key];}}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}},tabs:{async create({url}){const tab={id:nextId++,windowId:1,url,status:'complete'};tabs.set(tab.id,tab);actions.created.push(tab.id);return tab;},async get(id){const tab=tabs.get(id);if(!tab)throw Error('No tab with id: '+id);return tab;},async query({windowId}){return [...tabs.values()].filter(tab=>tab.windowId===windowId);},async remove(id){actions.removed.push(id);tabs.delete(id);},async sendMessage(id,m){if(m.type==='profileIp')return {ok:true,allowed:true,province:'四川'};if(m.type==='prepare')return {ok:true,before:0,baseline:[]};if(m.type==='verifySent'){actions.sent++;return {ok:true};}return {ok:true};},onRemoved:{addListener(){}}}};
 const context=vm.createContext({chrome,importScripts(){},URL,AbortSignal,setTimeout:f=>f(),fetch:async()=>({ok:true,json:async()=>({ready:true})})});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
 vm.runInContext('openPrivate=async()=>{};sendText=async()=>{}',context);
 const execute=vm.runInContext('execute',context);
 const base={id:'task',lead_id:'lead',profile_url:'https://www.douyin.com/user/test',account:'抖音号',name:'测试用户',text:'你好'};
 assert.equal((await execute({...base,kind:'首信'},0)).status,'已完成');
 const first=actions.created[0];assert.equal(values.managedChats[0].id,first);
 assert.equal((await execute({...base,id:'task2',lead_id:'lead2',profile_url:'https://www.douyin.com/user/test2',name:'测试用户2',kind:'首信'},0)).status,'已完成');
 assert.equal(actions.created.length,2);assert.deepEqual(actions.removed,[]);assert.deepEqual(Array.from(values.managedChats,x=>x.id),actions.created);assert.equal(actions.sent,2);
});
test('临时标签是窗口最后一个标签时不关闭整个浏览器窗口',async()=>{
 let siblings=1,removed=0;
 const chrome={runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}},tabs:{async get(){return {id:10,windowId:1};},async query(){return Array.from({length:siblings},(_,id)=>({id}));},async remove(){removed++;},onRemoved:{addListener(){}}}};
 const context=vm.createContext({chrome,importScripts(){},URL});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),context);
 const close=vm.runInContext('closeTemporaryTab',context);
 await close({id:10});assert.equal(removed,0);
 siblings=2;await close({id:10});assert.equal(removed,1);
});

test('打开私信先点击入口再选择会话；定位阶段不输入消息，入口不匹配时不点击',async()=>{
 const commands=[];let bad=false,ready=false;
 const chrome={storage:{local:{get:async()=>({stopped:false,stopEpoch:0})}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}},windows:{get:async()=>({state:'minimized'}),update:async(id,args)=>commands.push({window:id,...args})},tabs:{get:async()=>({windowId:7}),update:async(id,args)=>commands.push({tab:id,...args}),onRemoved:{addListener(){}},sendMessage:async(id,m)=>m.type==='privateEntry'?(bad?{ok:false,error:'主页不匹配'}:{ok:true,point:{x:10,y:20}}):ready?{ok:true,ready:true}:{ok:true,point:{x:30,y:40}}},debugger:{attach:async()=>commands.push('attach'),detach:async()=>commands.push('detach'),sendCommand:async(t,name,args)=>{commands.push({name,...args});if(args.type==='mouseReleased'&&args.x===30)ready=true;}}};
 const c=vm.createContext({chrome,importScripts(){},URL,setTimeout:f=>f()});vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),c);
 await vm.runInContext('openPrivate(1,{},0)',c);assert.equal(commands.filter(x=>x.type==='mouseReleased').length,2);assert.equal(commands.filter(x=>x.name==='Input.insertText').length,0);assert.equal(commands.filter(x=>x==='attach').length,commands.filter(x=>x==='detach').length);
 assert.ok(commands.some(x=>x.window===7&&x.state==='normal'&&x.focused));assert.ok(commands.some(x=>x.tab===1&&x.active));
 commands.length=0;bad=true;await assert.rejects(vm.runInContext('openPrivate(1,{},0)',c),/主页不匹配/);assert.equal(commands.filter(x=>x.name||x==='attach').length,0);
});


test('私信入口打开后未出现编辑器必须失败，不能进入输入发送阶段',async()=>{
 let clicks=0;
 const chrome={storage:{local:{get:async()=>({stopped:false,stopEpoch:0})}},runtime:{onMessage:{addListener(){}},onInstalled:{addListener(){}},onStartup:{addListener(){}}},alarms:{onAlarm:{addListener(){}}},windows:{get:async()=>({state:'maximized'}),update:async(id,p)=>assert.equal(p.state,undefined)},tabs:{get:async()=>({windowId:7}),update:async()=>{},onRemoved:{addListener(){}},sendMessage:async(id,m)=>m.type==='privateEntry'?{ok:true,point:{x:10,y:20}}:{ok:false,error:'消息面板已加载，匹配客户昵称 0 处，可见编辑器 0 个'}},debugger:{attach:async()=>{},detach:async()=>{},sendCommand:async(t,name,p)=>{assert.notEqual(name,'Input.insertText');if(p.type==='mouseReleased')clicks++;}}};
 const c=vm.createContext({chrome,importScripts(){},URL,setTimeout:f=>f()});vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8'),c);
 await assert.rejects(vm.runInContext('openPrivate(1,{},0)',c),/打开私信未完成.*昵称 0/);assert.equal(clicks,1);
});
