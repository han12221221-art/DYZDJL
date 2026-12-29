'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const js=fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8');
const worker=fs.readFileSync(path.join(__dirname,'../extension/worker.js'),'utf8');
const box={isConnected:true,getClientRects:()=>[{}]};
function content(document,pathname,sendMessage){
  let handle,tick;
  const chrome={runtime:{id:'offline',onMessage:{addListener(f){handle=f;}},sendMessage}};
  const location={href:'https://www.douyin.com'+pathname,pathname,origin:'https://www.douyin.com'};
  vm.runInNewContext(js,{document,chrome,location,URL,getComputedStyle:()=>({visibility:'visible',overflowY:'auto'}),
    setTimeout:f=>f(),setInterval:f=>{tick=f;}});
  return {call:m=>new Promise(resolve=>handle(m,{},resolve)),tick:()=>tick()};
}
function capture(root){
  const item={parentElement:root};
  const document={body:{},title:'消防施工',querySelector:s=>s.includes('comment-item')?item:null,querySelectorAll:()=>[]};
  return content(document,'/video/123',async m=>m.type==='videoCheck'?{ok:true,pass:true}:{stopped:false}).call({type:'captureDeep'});
}
const marker={...box,textContent:'没有更多评论了'};
function scrollable(){
  return {...box,scrollHeight:1000,clientHeight:100,scrollTop:0,
    querySelectorAll(selector){return selector==='span,p,div'&&this.scrollTop>=900?[marker]:[];},
    scrollBy({top}){this.scrollTop=Math.min(this.scrollTop+top,900);}};
}
test('滚动位置仍变化时不因连续 6 轮评论重复而提前退出',async()=>{
  const out=await capture(scrollable());
  assert.equal(out.complete,true);assert.ok(out.rounds>6);
});
test('内层滚动区域卡住后切换至另一个评论容器，等待明确到底',async()=>{
  const stuck=scrollable();stuck.scrollBy=()=>{};stuck.parentElement=scrollable();
  const result=await capture(stuck);
  assert.equal(result.switched,1);assert.equal(result.complete,true);
});
test('仅展开明确的折叠回复按钮，无法展开的部分保持未完成',async()=>{
  for(const responds of [true,false]){
    const r=scrollable();r.scrollTop=900;let folded=true,clicks=0;
    const btn={...box,textContent:'展开3条回复',closest:s=>s.includes('comment-item')?r:null,
      click(){clicks++;if(responds)folded=false;}};
    r.querySelectorAll=s=>s==='span,p,div'?[marker]:folded?[btn]:[];
    const report=await capture(r);assert.equal(report.complete,responds);assert.equal(clicks,1);
  }
});
test('平台频率限制在打开会话、发送前、点击后均可辨认',async()=>{
  const doc={body:{innerText:'给陌生人发送消息过于频繁'},querySelectorAll:()=>[],querySelector:()=>null};
  const page=content(doc,'/user/test',async()=>({}));
  for(const type of ['privateEntry','conversationEntry','prepare','verifyRecipient','verifySent']){
    const result=await page.call({type,task:{profile_url:'https://www.douyin.com/user/test',text:'测试'}});
    assert.equal(result.code,'RATE_LIMIT');
  }
});
test('两位客户的延迟回复分别归入对应线索，不跨会话或重复入库',async()=>{
  const received=[],beats=[];
  function client(name){
    const profileUrl='https://www.douyin.com/user/'+name;
    const title={...box,textContent:name};
    const messages=[];
    const scope={...box,querySelectorAll:s=>s.includes('chat-title')?[title]:s.includes('im-message')?messages:[]};
    const editor={...box,closest:s=>s.startsWith('#im-entry')?null:scope};
    const doc={body:{},querySelectorAll:s=>s.includes('msg-input')?[editor]:[],querySelector:()=>null};
    const page=content(doc,'/user/'+name,async m=>{
      if(m.type==='session')return {session:{name,leadId:name,profileUrl,baseline:[]}};
      if(m.type==='watchActive')beats.push(m.profileUrl);
      if(m.type==='incoming')received.push(m.data);
      return {ok:true};
    });
    const write=()=>messages.push({...box,textContent:name+' 消息',className:'incoming',getAttribute:k=>k==='data-message-id'?'demo':null});
    return {...page,write,title};
  }
  const a=client('A'),b=client('B');await a.tick();await b.tick();b.write();await b.tick();a.write();await a.tick();await b.tick();await a.tick();
  assert.deepEqual(received.map(x=>x.leadId),['B','A']);assert.equal(new Set(beats).size,2);
  a.title.textContent='不同客户';assert.equal((await a.call({type:'canReleaseChat',profileUrl:'https://www.douyin.com/user/A'})).safe,false);assert.equal((await a.call({type:'verifyRecipient',task:{profile_url:'https://www.douyin.com/user/A',name:'A'}})).ok,false);
});
test('旧会话的标签已被改用时禁止关闭，正在输入的草稿也会保留',async()=>{
  const pages=Array.from({length:8},(_,i)=>({id:i+1,windowId:1,url:'https://www.douyin.com/user/p'+i}));
  const store={managedChats:pages.slice(0,7).map(p=>({...p,profileUrl:p.url}))};
  pages[0].url='https://example.org/';
  const closed=[],listeners={addListener(){}};
  const chrome={runtime:{onMessage:listeners,onStartup:listeners,onInstalled:listeners},alarms:{onAlarm:listeners},
    storage:{session:{get:async()=>store,set:async x=>Object.assign(store,x)}},
    tabs:{onRemoved:listeners,get:async id=>pages[id-1],remove:async id=>closed.push(id),query:async()=>pages,
      sendMessage:async id=>({safe:id!==2})}};
  const ctx=vm.createContext({chrome,importScripts(){},URL});
  vm.runInContext(worker,ctx);await vm.runInContext('keepConversation',ctx)({id:pages[7].id},pages[7].url);
  assert.deepEqual(closed,[3]);assert.equal(store.managedChats.length,6);
});
