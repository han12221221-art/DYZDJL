'use strict';
const fs=require('node:fs'),path=require('node:path');
const FIELDS=['service','keywords','seedUrls','firstMessage','approvedFacts','commentScoringRules','mechanicalLexicon','civilLexicon','sendFrom','sendTo','videoDays','commentDays','scanHours','keywordRecheckDays','seedRecheckDays','minScore','autoScan','autoOutreach','autoReply','outsideSichuanZero'];
const file=directory=>path.join(directory,'confirmed-preset.json');
function makePreset(settings,secrets){
 return {schema:1,createdAt:new Date().toISOString(),settings:Object.fromEntries(FIELDS.map(k=>[k,settings[k]])),secrets:{deepseekKey:secrets.deepseekKey||'',pushToken:secrets.pushToken||''}};
}
function readPreset(directory){
 const filename=file(directory);
 if(!fs.existsSync(filename))throw Error('未找到已确认配置包，请连同 data 文件夹一起拷贝工作台');
 if(fs.statSync(filename).size>100000)throw Error('已确认配置包过大');
 let preset;try{preset=JSON.parse(fs.readFileSync(filename,'utf8'));}catch{throw Error('已确认配置包损坏，无法录入');}
 if(preset?.schema!==1||!preset.settings||!preset.secrets||FIELDS.filter(k=>k!=='outsideSichuanZero').some(k=>!Object.hasOwn(preset.settings,k)))throw Error('已确认配置包格式不完整');
 // Presets created before the region switch existed remain valid and use the switch's off state.
 if(!Object.hasOwn(preset.settings,'outsideSichuanZero'))preset.settings.outsideSichuanZero=false;
 for(const k of ['deepseekKey','pushToken'])if(typeof preset.secrets[k]!=='string'||preset.secrets[k].length>1000)throw Error('已确认配置包凭据格式无效');
 for(const k of ['autoScan','autoOutreach','autoReply','outsideSichuanZero'])if(typeof preset.settings[k]!=='boolean')throw Error('已确认配置包开关格式无效');
 for(const k of FIELDS.filter(k=>!['videoDays','commentDays','scanHours','keywordRecheckDays','seedRecheckDays','minScore','autoScan','autoOutreach','autoReply','outsideSichuanZero'].includes(k)))if(typeof preset.settings[k]!=='string')throw Error('已确认配置包文本格式无效');
 if(!Number.isInteger(preset.settings.minScore)||preset.settings.minScore<1||preset.settings.minScore>130)throw Error('已确认配置包分数无效');
 for(const k of ['keywordRecheckDays','seedRecheckDays'])if(!Number.isInteger(preset.settings[k])||preset.settings[k]<1||preset.settings[k]>365)throw Error('已确认配置包复查间隔无效');
 return makePreset(preset.settings,preset.secrets);
}
function applyPreset(core,directory,overrides={}){
 const preset=readPreset(directory);
 // One transaction: failed validation must not cancel tasks or partly overwrite credentials.
 core.db.exec('BEGIN IMMEDIATE');
 try{
  core.putKv('beforeConfirmedPreset',{settings:core.settings(),deepseekKey:core.secret('deepseekKey'),at:new Date().toISOString()});
  core.saveSettings({...preset.settings,...(Object.hasOwn(overrides,'minScore')?{minScore:overrides.minScore}:{})});
  core.setSecret('deepseekKey',preset.secrets.deepseekKey);
  core.setSecret('pushToken',preset.secrets.pushToken);
  core.event('preset','已一键录入并保存已确认配置，恢复原自动开关与连接凭据');
  core.db.exec('COMMIT');
 }catch(error){core.db.exec('ROLLBACK');throw error;}
 return {ok:true,settings:core.publicSettings()};
}
module.exports={FIELDS,file,makePreset,readPreset,applyPreset};
