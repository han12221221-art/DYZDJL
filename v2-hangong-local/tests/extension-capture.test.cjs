'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
for(const marker of ['', '没有更多评论了','暂时没有更多评论'])test(`评论无新增时${marker||'保留部分采集'}`,async()=>{
 const end=!!marker;
 let handler,scrolls=0,waited=0;const progress=[];
 const node={isConnected:true,getClientRects:()=>[{}]};
 const root={...node,scrollHeight:200,clientHeight:100,scrollTop:100,querySelectorAll:s=>end&&s==='span,p,div'?[{...node,textContent:marker}]:[],scrollBy(){scrolls++;}};
 const item={parentElement:root};
 const document={body:{},title:'工程施工',querySelector:s=>s.includes('comment-item')?item:s==='[data-e2e="video-desc"],h1'?{textContent:'工程施工'}:null,querySelectorAll:()=>[]};
 const chrome={runtime:{onMessage:{addListener:f=>handler=f},sendMessage:async m=>{if(m.type==='scanProgress')progress.push(m.text);return m.type==='videoCheck'?{ok:true,pass:true}:{stopped:false};}}};
 const c=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/video/123',origin:'https://www.douyin.com',pathname:'/video/123'},URL,getComputedStyle:()=>({visibility:'visible',overflowY:'auto'}),setTimeout:(f,ms)=>{waited+=ms;f();},setInterval(){}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),c);
 const r=await new Promise(resolve=>handler({type:'captureDeep'},{},resolve));
 assert.equal(r.complete,end);assert.ok(progress.length>=2);assert.ok(scrolls>=1);
 if(!end){assert.match(r.reason,/部分采集/);assert.ok(waited>=10000);}
});
test('未显示到底但连续六轮没有新评论时及时结束并标记部分采集',async()=>{
 let handler,scrolls=0;const progress=[];
 const node={isConnected:true,getClientRects:()=>[{}]};
 const root={...node,scrollHeight:1000,clientHeight:100,scrollTop:0,querySelectorAll:()=>[],scrollBy(){scrolls++;}};
 const item={parentElement:root};
 const document={body:{},title:'工程施工',querySelector:s=>s.includes('comment-item')?item:s==='[data-e2e="video-desc"],h1'?{textContent:'工程施工'}:null,querySelectorAll:()=>[]};
 const chrome={runtime:{onMessage:{addListener:f=>handler=f},sendMessage:async m=>{if(m.type==='scanProgress')progress.push(m.text);return m.type==='videoCheck'?{ok:true,pass:true}:{stopped:false};}}};
 const c=vm.createContext({document,chrome,location:{href:'https://www.douyin.com/video/123',origin:'https://www.douyin.com',pathname:'/video/123'},URL,getComputedStyle:()=>({visibility:'visible',overflowY:'auto'}),setTimeout:f=>f(),setInterval(){}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/content.js'),'utf8'),c);
 const result=await new Promise(resolve=>handler({type:'captureDeep'},{},resolve));
 assert.equal(result.complete,false);assert.match(result.reason,/连续6轮/);assert.equal(scrolls,5);assert.equal(progress.length,6);
});
