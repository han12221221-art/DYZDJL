const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,sample}=require('../extension/keywords.js');
test('关键词限制40个，分隔与去重，不足8个全取',()=>{
  assert.deepEqual(parse('消防，预算\n消防, 图纸\r\n'),['消防','预算','图纸']);
  assert.equal(parse(Array.from({length:40},(_,i)=>`词${i}`).join('\n')).length,40);
  assert.throws(()=>parse(Array.from({length:41},(_,i)=>`词${i}`).join('\n')),/40/);
  assert.deepEqual(new Set(sample('消防，预算\n消防')),new Set(['消防','预算']));
  assert.deepEqual(sample(''),[]);
});
test('每轮从全部关键词随机抽8个，不重复且不局限于前8个',()=>{
  const words=Array.from({length:40},(_,i)=>`词${i}`);
  const a=sample(words.join('\n'),()=>0);
  const b=sample(words.join('\n'),()=>0.999);
  assert.equal(a.length,8);assert.equal(new Set(a).size,8);
  assert.ok(a.some(x=>!words.slice(0,8).includes(x)));
  assert.notDeepEqual(a,b);
  for(const item of a)assert.ok(words.includes(item));
});
