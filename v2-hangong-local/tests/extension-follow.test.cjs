'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

test('主页资料容器外的唯一关注按钮仍可识别并核实结果',async()=>{
  let handler,clicked=0;
  const button={isConnected:true,textContent:'关注',getClientRects:()=>[{}],closest:()=>null,click(){clicked++;this.textContent='已关注';}};
  const root={querySelectorAll:()=>[]};
  const document={
    body:{},
    querySelector(selector){return selector==='[data-e2e="user-info"]'?root:null;},
    querySelectorAll(selector){return selector.includes('button,[role="button"]')?[button]:[];}
  };
  const chrome={runtime:{onMessage:{addListener(fn){handler=fn;}},sendMessage:async()=>({ready:true})}};
  const context=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:fn=>fn(),setInterval(){}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),context);
  const result=await new Promise(resolve=>handler({type:'follow',task:{id:'task',profile_url:'https://www.douyin.com/user/test'},epoch:0},{},resolve));
  assert.equal(result.ok,true);
  assert.equal(clicked,1);
});
test('发送前复核主页IP属地，只允许四川且未知时拦截',async()=>{
  let handler;
  const make=ipText=>{
    const ip={isConnected:true,innerText:ipText,textContent:ipText,getClientRects:()=>[{}]};
    const body={querySelectorAll:selector=>selector==='body *'?[ip]:[],innerText:ipText};
    const document={body,querySelectorAll:selector=>selector==='body *'?[ip]:[],querySelector:()=>null};
    const chrome={runtime:{onMessage:{addListener(fn){handler=fn;}},sendMessage:async()=>({})}};
    const context=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:fn=>fn(),setInterval(){}});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),context);
    return message=>new Promise(resolve=>handler(message,{},resolve));
  };
  let call=make('IP属地：四川·成都');
  assert.equal((await call({type:'profileIp',profile_url:'https://www.douyin.com/user/test'})).allowed,true);
  call=make('IP属地：河北·沧州');
  const outside=await call({type:'profileIp',profile_url:'https://www.douyin.com/user/test'});
  assert.equal(outside.allowed,false);assert.equal(outside.code,'OUTSIDE_SICHUAN');assert.match(outside.error,/非四川/);
  call=make('');
  const unknown=await call({type:'profileIp',profile_url:'https://www.douyin.com/user/test'});
  assert.equal(unknown.allowed,false);assert.equal(unknown.code,'PROFILE_IP_UNKNOWN');
});
test('关注按钮延迟变成已关注时等待确认且只点击一次',async()=>{
  let handler,clicked=0,waits=0;
  const button={isConnected:true,textContent:'关注',getClientRects:()=>[{}],closest:()=>null,click(){clicked++;}};
  const root={querySelectorAll:()=>[]};
  const document={body:{},querySelector:s=>s==='[data-e2e="user-info"]'?root:null,querySelectorAll:s=>s.includes('button,[role="button"]')?[button]:[]};
  const chrome={runtime:{onMessage:{addListener(fn){handler=fn;}},sendMessage:async()=>({ready:true,stopped:false})}};
  const context=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:fn=>{if(++waits===5)button.textContent='已关注';fn();},setInterval(){}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),context);
  const result=await new Promise(resolve=>handler({type:'follow',task:{id:'task',profile_url:'https://www.douyin.com/user/test'},epoch:0},{},resolve));
  assert.equal(result.ok,true);assert.equal(clicked,1);assert.ok(waits>=5);
});

test('私信编辑器零宽占位符不是草稿，真实文字仍阻止发送',async()=>{
  let handler;
  const box={isConnected:true,getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,top:0,width:100,height:20})};
  const title={...box,textContent:'测试用户'};
  const outgoing={...box,className:'outgoing',textContent:'你好',getAttribute:()=>null};
  let messages=[];
  const scope={...box,textContent:'',querySelectorAll(selector){return selector.includes('ChatHeadertitle')?[title]:selector.includes('im-message')?messages:[];}};
  const editor={...box,textContent:'\u200b',closest:s=>s==='#im-entry-vmok-popup-portal'?null:scope};
  const privateButton={...box,textContent:'私信',closest:()=>null,click(){}};
  const document={
    body:{},
    querySelector:()=>null,
    querySelectorAll(selector){if(selector.includes('msg-input'))return [editor];if(selector.includes('button,[role="button"]'))return [privateButton];return [];}
  };
  const chrome={runtime:{onMessage:{addListener(fn){handler=fn;}},sendMessage:async()=>({ready:true})}};
  const context=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:fn=>fn(),setInterval(){}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),context);
  const task={id:'task',name:'测试用户',profile_url:'https://www.douyin.com/user/test',text:'你好'};
  const call=()=>new Promise(resolve=>handler({type:'prepare',task},{},resolve));
  assert.equal((await call()).ok,true);
  editor.textContent='真实草稿';
  assert.match((await call()).error,/已有草稿/);
  editor.textContent='\u200b';scope.textContent='你好';
  assert.match((await call()).error,/已有相同私信/);
  const verified=await new Promise(resolve=>handler({type:'verifySent',task,before:0},{},resolve));
  assert.equal(verified.ok,false);
  messages=[outgoing];
  assert.equal((await new Promise(resolve=>handler({type:'verifySent',task,before:0},{},resolve))).ok,true);
  scope.textContent='你好 对方设置了仅和他互关的人可发消息，由于你不在范围内，暂无法给对方发送消息';
  const restricted=await new Promise(resolve=>handler({type:'verifySent',task,before:0},{},resolve));
  assert.equal(restricted.ok,false);
  assert.match(restricted.error,/仅互关可发消息/);
});

test('平台提示今日陌生人私信上限时返回专用日上限结果',async()=>{
 let handler;const body={innerText:'给陌生人发送消息已达到今日上限，请明天再发送陌生人消息'};
 const box={isConnected:true,getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,top:0,width:100,height:20})};
 const document={body,querySelector:()=>null,querySelectorAll:()=>[]};
 const chrome={runtime:{onMessage:{addListener(f){handler=f;}},sendMessage:async()=>({})}};
 const context=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:f=>f(),setInterval(){}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),context);
 const task={name:'测试用户',profile_url:'https://www.douyin.com/user/test',text:'你好'};
 const result=await new Promise(resolve=>handler({type:'prepare',task},{},resolve));
 assert.equal(result.ok,false);assert.equal(result.code,'DAILY_LIMIT');assert.match(result.error,/明天再发送/);
});

test('新版编辑器同时匹配旧选择器时隔离其他会话预览，校验昵称并拒绝歧义',async()=>{
 let handler,multiple=false;const box={isConnected:true,getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,top:0,width:100,height:30})};
 const name={...box,textContent:'✨测试用户'};const header={...box,parentElement:{querySelectorAll:()=>[name]}};
 const portal={...box,textContent:'其他客户 你好',querySelectorAll:()=>multiple?[editor,{...editor}]:[editor]};
 const scope={...box,textContent:'',parentElement:portal,querySelectorAll:s=>s==='#ei-conversation-header-title-bar'?[header]:[]};
 const editor={...box,textContent:'\u200b',parentElement:scope,closest:s=>s==='#im-entry-vmok-popup-portal'?portal:s.includes('dialog')?portal:null};
 const button={...box,textContent:'私信',closest:()=>null,click(){}};
 const document={body:{},querySelector:s=>s==='#im-entry-vmok-popup-portal'?portal:null,querySelectorAll:s=>s.includes('msg-input')?[editor]:s.includes('button,[role="button"]')?[button]:[]};
 const chrome={runtime:{onMessage:{addListener(f){handler=f;}},sendMessage:async()=>({ready:true})}};
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:f=>f(),setInterval(){}}));
 const call=m=>new Promise(r=>handler(m,{},r));const task={name:'测试用户',profile_url:'https://www.douyin.com/user/test',text:'你好'};
 assert.equal((await call({type:'prepare',task})).ok,true);assert.equal((await call({type:'sendPoint'})).keyboard,true);
 name.textContent='另一个人';assert.match((await call({type:'prepare',task})).error,/昵称不匹配/);
 multiple=true;assert.equal((await call({type:'diagnoseChat'})).recognized,false);
});

test('评论昵称缺少主页装饰符时，只匹配唯一会话客户',async()=>{
 let handler;const name={isConnected:true,textContent:'✨小青年，',children:[],getClientRects:()=>[{}],getBoundingClientRect:()=>({left:0,top:0,width:80,height:20}),scrollIntoView(){}};
 const portal={querySelectorAll:s=>s==='span,div'?[name]:[]};
 const document={body:{},querySelector:s=>s==='#im-entry-vmok-popup-portal'?portal:null,querySelectorAll:()=>[],elementFromPoint:()=>name};
 const chrome={runtime:{onMessage:{addListener(f){handler=f;}},sendMessage:async()=>({ready:true})}};
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:f=>f(),setInterval(){}}));
 const result=await new Promise(r=>handler({type:'conversationEntry',task:{name:'小青年，',profile_url:'https://www.douyin.com/user/test'}},{},r));
 assert.equal(result.ok,true);
 assert.equal(result.point.x,40);
});

test('现场ace-line多段首信读回匹配，缺字和多字仍拒绝',async()=>{
 let handler;const text='您好，这是模拟问答。\n请补充演示项目类型。\n联系人为韩工。\n这是测试文本。\n是否需要示例？';
 const lines=text.split('\n').map(s=>({textContent:s+'\u200b'}));
 const box={isConnected:true,getClientRects:()=>[{}]};
 const scope={...box,textContent:'',querySelectorAll:()=>[]};
 const editor={...box,textContent:lines.map(n=>n.textContent).join(''),innerText:lines.map(n=>n.textContent).join('\n'),querySelectorAll:()=>lines,closest:s=>s==='#im-entry-vmok-popup-portal'?null:scope};
 const document={body:{},querySelector:()=>null,querySelectorAll:s=>s.includes('msg-input')?[editor]:[]};
 const chrome={runtime:{onMessage:{addListener(f){handler=f;}},sendMessage:async()=>({ready:true})}};
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),vm.createContext({document,chrome,location:{href:'https://www.douyin.com/user/test'},URL,getComputedStyle:()=>({visibility:'visible'}),setTimeout:f=>f(),setInterval(){}}));
 const check=text=>new Promise(r=>handler({type:'editorCheck',text},{},r));
 assert.equal((await check(text)).ok,true);
 assert.equal((await check(text+'多余')).ok,false);
 assert.equal((await check(text.slice(0,-1))).ok,false);
 assert.equal((await check(text.replace('韩工','李工'))).ok,false);
 lines[1].textContent='';assert.equal((await check(text)).ok,false);
});
