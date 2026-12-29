'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCore,defaults}=require('../core.cjs');
const {makePreset,file,applyPreset}=require('../confirmed-preset.cjs');
test('迁移到空库后一键恢复配置与凭据，不暴露密钥，普通保存不改固定配置包',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'confirmed-preset-'));const core=createCore(dir);
 try{
  const preset=makePreset({...defaults,firstMessage:'已经确认的首信',keywords:'案例：工程签证',autoOutreach:true,autoReply:true,autoScan:true},{deepseekKey:'private-test-key',pushToken:'private-test-push'});
  fs.writeFileSync(file(dir),JSON.stringify(preset));
  const result=applyPreset(core,dir);
  assert.equal(result.settings.firstMessage,preset.settings.firstMessage);assert.equal(result.settings.commentScoringRules,defaults.commentScoringRules);
  assert.equal(result.settings.autoOutreach,true);assert.equal(result.settings.minScore,60);assert.equal(result.settings.hasDeepseekKey,true);
  assert.equal(core.secret('deepseekKey'),'private-test-key');assert.equal(core.secret('pushToken'),'private-test-push');
  assert.ok(!JSON.stringify(result).includes('private-test-'));assert.equal(core.tasks().length,0);
  core.saveSettings({firstMessage:'临时修改'});assert.equal(JSON.parse(fs.readFileSync(file(dir))).settings.firstMessage,'已经确认的首信');
  applyPreset(core,dir);assert.equal(core.settings().firstMessage,'已经确认的首信');
  assert.equal(core.getKv('beforeConfirmedPreset').settings.firstMessage,'临时修改');
  applyPreset(core,dir,{minScore:60});assert.equal(core.settings().minScore,60);
  for(const minScore of ['',null,false,0,131,75.5,'abc'])assert.throws(()=>core.saveSettings({minScore}),/整数/);
  assert.equal(core.settings().minScore,60);
 }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('缺失或损坏配置包不修改设置，凭据写入失败回滚全部配置',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'confirmed-invalid-'));const core=createCore(dir);
 try{
  const before=core.settings();assert.throws(()=>applyPreset(core,dir),/未找到/);
  fs.writeFileSync(file(dir),'{}');assert.throws(()=>applyPreset(core,dir),/格式不完整/);
  const preset=makePreset({...defaults,firstMessage:'不应部分保存'},{deepseekKey:'test',pushToken:'test'});
  fs.writeFileSync(file(dir),JSON.stringify(preset));
  const old=core.setSecret;core.setSecret=()=>{throw Error('模拟写入失败');};
  assert.throws(()=>applyPreset(core,dir),/模拟写入失败/);core.setSecret=old;
  assert.deepEqual(core.settings(),before);assert.equal(core.getKv('beforeConfirmedPreset'),null);
  preset.settings.commentScoringRules='无效规则';fs.writeFileSync(file(dir),JSON.stringify(preset));assert.throws(()=>applyPreset(core,dir));assert.deepEqual(core.settings(),before);
 }finally{core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
