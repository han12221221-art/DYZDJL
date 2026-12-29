'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {analyzeSpecialty,parseLexicon,DEFAULT_MECHANICAL,DEFAULT_CIVIL}=require('../specialty-lexicon.cjs');
const {scoreComment,DEFAULT_RULES}=require('../comment-score.cjs');
const {createCore}=require('../core.cjs'),{classify}=require('../ai.cjs');
const points=(comment,settings={})=>scoreComment({comment},DEFAULT_RULES,new Date(),settings).parts[4].points;
test('补齐机电与土建各子专业，重叠词只取同类最高分',()=>{
 for(const word of ['防火阀','抗震支架','消防水炮','母线槽','风机盘管','湿式报警阀','等电位','气体灭火','综合布线','沟槽管件'])assert.equal(points(word+'怎么安装'),20,word);
 for(const word of ['基坑支护','筏板','剪力墙','高支模','后浇带','加气块','防水卷材','高强螺栓','水稳层'])assert.equal(points(word+'怎么施工'),10,word);
 assert.equal(points('钢筋和消防水炮的工程量都算不对'),20);
 const found=analyzeSpecialty('消防水炮的消防水炮');assert.equal(found.mechanical.filter(x=>x.word==='消防水炮').length,1);
});
test('歧义词需要同句施工语境，不借用远处专业词加分',()=>{
 for(const text of ['这个软件模板不错','项目软件模板挺好','简历模板和资料','基础教程很好','公司主体变更','手机防水','开窗通风','家里水管坏了','空调真凉快','混凝土施工，软件模板不错']){
  const s=analyzeSpecialty(text);assert.equal(s.civil.some(x=>x.word==='模板'),false,text);
  if(!text.includes('混凝土'))assert.equal(points(text),0,text);
 }
 for(const text of ['工地模板拆不了','混凝土模板怎么支','这个基础施工怎么处理','主体结构封顶','屋面防水验收'])assert.equal(points(text),10,text);
 for(const text of ['地下室通风设计有问题','水管安装怎么试压','机房空调工程验收','电气接地电阻不合格'])assert.equal(points(text),20,text);
 assert.match(analyzeSpecialty('软件模板不错').explanation,/未计分.*非施工语境/);
});
test('否定从业与改行不加分，技术困难和真实求助保留',()=>{
 for(const text of ['我不做消防','消防我不做了','消防不是我做的','我不做消防水炮','以前做消防，现在改行了','我不做消防和机电'])assert.equal(points(text),0,text);
 for(const text of ['消防预算不会做，想找人帮忙','消防验收不过怎么办','我不懂消防预算','防火阀装不合格需要返工','以前做土建，现在改行，但项目需要消防水炮安装'])assert.equal(points(text),20,text);
 assert.equal(points('我不做消防，但做土建'),10);
 assert.equal(points('我做消防，不做土建'),20);
});
test('通用业务词不单独归专业，可编辑词库按字面匹配且校验歧义标签',()=>{
 assert.equal(points('预算结算签证资料算量清单投标'),0);
 assert.throws(()=>parseLexicon('预算'),/通用词/);
 assert.throws(()=>parseLexicon('.*'),/专业词/);
 assert.equal(points('消防',{mechanicalLexicon:'专用设备',civilLexicon:''}),0);
 assert.equal(points('专用设备',{mechanicalLexicon:'专用设备',civilLexicon:''}),20);
 assert.equal(points('定制设备',{mechanicalLexicon:'语境：定制设备',civilLexicon:''}),0);
 assert.equal(points('定制设备安装',{mechanicalLexicon:'语境：定制设备',civilLexicon:''}),20);
 assert.equal(points('软件模板',{mechanicalLexicon:'',civilLexicon:'模板'}),0);
 assert.ok(parseLexicon(DEFAULT_MECHANICAL).length>80);assert.ok(parseLexicon(DEFAULT_CIVIL).length>60);
});
test('新词库设置持久化，缓存复用时仍按最新词库重算，并拦截不再达标的任务',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'specialty-test-'));let core=createCore(dir);const old=global.fetch;let calls=0;
 global.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({score:99,qualified:true,type:'明确需求',reason:'需要协助'})}}]})};};
 try{
  core.setSecret('deepseekKey','test-only');core.saveSettings({minScore:75,autoOutreach:true,firstMessage:'测试',sendFrom:'00:00',sendTo:'23:59',mechanicalLexicon:'专用设备',civilLexicon:''});
  const l=core.ingest({profileUrl:'https://www.douyin.com/user/lexicon',comment:'专用设备施工的工程量需要找人核对',ip:'四川',commentTime:new Date().toISOString(),videoTime:new Date().toISOString()}).lead;
  assert.equal((await classify(core,l.id)).score,80);
  const task=core.lease();assert.equal(core.checkTask(task.id).ready,true);
  core.saveSettings({mechanicalLexicon:'消防水炮'});assert.equal(core.checkTask(task.id).ready,false);
  assert.equal((await classify(core,l.id)).score,60);assert.equal(calls,1);
  assert.throws(()=>core.saveSettings({civilLexicon:'预算'}));assert.equal(core.settings().civilLexicon,'');
  core.close();core=createCore(dir);assert.equal(core.settings().mechanicalLexicon,'消防水炮');assert.equal(core.settings().civilLexicon,'');assert.equal(core.publicSettings().scoringVersion,2);
 }finally{global.fetch=old;core.close();fs.rmSync(dir,{recursive:true,force:true});}
});
