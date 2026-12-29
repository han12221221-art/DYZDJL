'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {call}=require('../ai.cjs');
test('AI回答达到输出上限时扩大一次上限，不把未完成JSON当成已分析',async()=>{
 const old=global.fetch,limits=[],events=[];
 global.fetch=async(_url,options)=>{
  const body=JSON.parse(options.body);limits.push(body.max_tokens);
  return {ok:true,json:async()=>limits.length===1?{choices:[{finish_reason:'length',message:{content:'{"ok":'}}],usage:{completion_tokens:1000}}:{choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}],usage:{prompt_tokens:10,completion_tokens:3}}};
 };
 try{const result=await call({secret:()=> 'test-key',event:(...x)=>events.push(x)},'你是工程获客线索判断助手','测试');assert.equal(result.ok,true);assert.deepEqual(limits,[1000,3000]);assert.equal(events[0][0],'aiRetry');assert.equal(events[1][0],'aiUsage');}
 finally{global.fetch=old;}
});
