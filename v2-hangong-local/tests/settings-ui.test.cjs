const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');

test('后台刷新保留输入，顶部保存提交所有设置与新密钥，失败保留草稿',async()=>{
  const elements=new Map();
  const element=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',hidden:false,className:'',elements:{},addEventListener(){},classList:{toggle(){}}});return elements.get(id);};
  for(const key of ['service','keywords','seedUrls','firstMessage','approvedFacts','commentScoringRules','mechanicalLexicon','civilLexicon','sendFrom','sendTo','minScore','commentDays','videoDays','scanHours','autoScan','autoOutreach','autoReply','outsideSichuanZero'])element('settingsForm').elements[key]={value:'',checked:false};
  for(const key of ['keywordRecheckDays','seedRecheckDays'])element('recheckForm').elements[key]={value:''};
  let saved={scoringVersion:2,presetVersion:1,recheckVersion:1,resetVersion:1,videoDays:180,commentDays:180,service:'旧服务',keywords:'旧关键词',sendFrom:'09:00',sendTo:'21:00',minScore:75,autoReply:true};
  const secrets=[];let fail=false,confirmed=false,resets=0;
  const context=vm.createContext({document:{getElementById:element,querySelectorAll:()=>[]},sessionStorage:{getItem:()=>'',setItem(){},removeItem(){}},setInterval(){},navigator:{clipboard:{}},alert(){},confirm:()=>confirmed,fetch:async(url,options)=>{
    if(url==='/api/state')return {ok:true,json:async()=>({settings:{...saved},leads:[],tasks:[],counts:{all:0,analysis:0,ready:0,handoff:0},events:[]})};
    if(fail)return {ok:false,json:async()=>({error:'连接失败'})};
    if(url==='/api/reset-collected'){resets++;return {ok:true,json:async()=>({counts:{leads:2},backup:'backup.sqlite'})};}
    const body=JSON.parse(options.body);
    if(url==='/api/settings/apply-preset'){saved={...saved,firstMessage:'已确认首信',minScore:75,autoOutreach:true,autoReply:true};return {ok:true,json:async()=>({ok:true,settings:saved})};}
    if(url==='/api/settings')saved={...saved,...body,scoringVersion:2,presetVersion:1};
    if(url==='/api/secret')secrets.push(body);
    return {ok:true,json:async()=>saved};
  }});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8'),context);
  await vm.runInContext('refresh()',context);
  element('settingsForm').elements.service.value='正在填写的新服务';
  await vm.runInContext('refresh()',context);
  assert.equal(element('settingsForm').elements.service.value,'正在填写的新服务');
  element('settingsForm').elements.commentScoringRules.value='同类取高分';
  element('settingsForm').elements.mechanicalLexicon.value='消防水炮\n语境：通风';
  element('settingsForm').elements.civilLexicon.value='钢筋\n语境：模板';
  element('settingsForm').elements.outsideSichuanZero.checked=true;
  element('deepseekKey').value='test-only-key';
  element('settingsForm').requestSubmit=()=>element('settingsForm').onsubmit({preventDefault(){}});
  await vm.runInContext('saveAllSettings()',context);
  assert.equal(saved.service,'正在填写的新服务');
  assert.equal(saved.commentScoringRules,'同类取高分');
  assert.equal(saved.outsideSichuanZero,true);
  assert.equal(saved.mechanicalLexicon,'消防水炮\n语境：通风');
  assert.equal(saved.civilLexicon,'钢筋\n语境：模板');
  assert.equal(secrets.length,1);
  assert.equal(element('deepseekKey').value,'');
  assert.equal(element('saveStatus').textContent,'已保存到本机');
  fail=true;element('settingsForm').elements.service.value='失败后保留';
  await vm.runInContext('saveAllSettings()',context);
  assert.equal(element('settingsForm').elements.service.value,'失败后保留');
  assert.match(element('saveStatus').textContent,/保存未完成/);
  assert.equal(element('saveSettingsTop').disabled,false);
  fail=false;await vm.runInContext('applyConfirmedPreset()',context);
  assert.equal(element('settingsForm').elements.firstMessage.value,'已确认首信');
  assert.equal(element('settingsForm').elements.autoOutreach.checked,true);
  assert.equal(element('saveStatus').textContent,'已录入并保存已确认配置');
  assert.equal(element('applyConfirmedPreset').disabled,false);
  await element('resetCollected').onclick();assert.equal(resets,0,'未确认不能重置');assert.match(element('resetStatus').textContent,/已取消/);
  confirmed=true;await element('resetCollected').onclick();assert.equal(resets,1,'确认后只重置一次');assert.match(element('resetStatus').textContent,/已重置/);
  saved.resetVersion=undefined;await vm.runInContext('refresh()',context);await element('resetCollected').onclick();
  assert.equal(resets,1,'旧后台不能执行重置');assert.match(element('resetStatus').textContent,/重启工作台后台/);
});
