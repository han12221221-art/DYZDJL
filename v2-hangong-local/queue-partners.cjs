'use strict';
const path=require('node:path');
const {createCore}=require('./core.cjs');
const {timeFilter}=require('./comment-time.cjs');
const {scoreComment}=require('./comment-score.cjs');

function queuePartners(core,{execute=false}={}){
  const settings=core.settings();
  if(!settings.autoOutreach)throw Error('自动触达未开启，未排队');
  if(!settings.firstMessage)throw Error('未设置首信话术，未排队');
  const rows=core.db.prepare("SELECT id FROM leads WHERE status='合作候选' ORDER BY created_at").all();
  const counts={candidates:rows.length,eligible:0,queued:0,alreadyTasked:0,belowScore:0,expired:0};
  const ready=[];
  for(const {id} of rows){
    const lead=core.rowLead(id);
    if(!timeFilter(lead,settings.commentDays).pass||!timeFilter({comment_date:lead.video_date},settings.videoDays).pass){counts.expired++;continue;}
    if(scoreComment(lead,settings.commentScoringRules,new Date(),settings).score<settings.minScore){counts.belowScore++;continue;}
    const prior=core.db.prepare("SELECT t.id FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.profile_url=? AND t.kind IN ('关注','首信') LIMIT 1").get(lead.profile_url);
    if(prior){counts.alreadyTasked++;continue;}
    ready.push(lead.id);
  }
  counts.eligible=ready.length;
  if(!execute)return counts;
  core.db.exec('BEGIN IMMEDIATE');
  try{
    for(const id of ready)if(core.createTask(id,'关注'))counts.queued++;
    core.db.exec('COMMIT');
  }catch(error){core.db.exec('ROLLBACK');throw error;}
  return counts;
}

if(require.main===module){
  const core=createCore(path.join(__dirname,'data'));
  try{console.log(JSON.stringify(queuePartners(core,{execute:process.argv.includes('--execute')})));}
  finally{core.close();}
}
module.exports={queuePartners};
