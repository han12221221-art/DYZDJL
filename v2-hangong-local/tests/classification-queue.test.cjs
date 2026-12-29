'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createClassificationQueue}=require('../classification-queue.cjs');

test('线索判断串行执行，瞬时网络错误重试，同一线索不重复排队',async()=>{
  let active=0,maxActive=0,attempts=0;
  const completed=[];
  let done;
  const finished=new Promise(resolve=>{done=resolve;});
  const errors=[];
  const queue=createClassificationQueue(async id=>{
    active++;maxActive=Math.max(maxActive,active);
    try{
      if(id==='a'&&++attempts===1)throw Error('fetch failed');
      completed.push(id);
      if(completed.length===2)done();
    }finally{active--;}
  },(id,error)=>errors.push([id,error.message]),{retryDelayMs:1});
  assert.equal(queue.add('a'),true);
  assert.equal(queue.add('a'),false);
  assert.equal(queue.add('b'),true);
  await Promise.race([finished,new Promise((_,reject)=>setTimeout(()=>reject(Error('queue timeout')),1000))]);
  assert.deepEqual(completed,['a','b']);
  assert.equal(attempts,2);
  assert.equal(maxActive,1);
  assert.deepEqual(errors,[]);
});
test('判分失败可查询，重新入队后清除旧错误',async()=>{
  let reject=true;
  const queue=createClassificationQueue(async()=>{if(reject)throw Error('AI 判断失败');},()=>{}, {maxAttempts:1});
  assert.equal(queue.add('lead'),true);
  assert.equal(queue.has('lead'),true);
  for(let i=0;i<10&&queue.has('lead');i++)await new Promise(resolve=>setTimeout(resolve,0));
  assert.match(queue.error('lead'),/AI 判断失败/);
  reject=false;assert.equal(queue.add('lead'),true);assert.equal(queue.error('lead'),'');
});
