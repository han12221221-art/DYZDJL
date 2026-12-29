'use strict';
const {timeFilter}=require('./comment-time.cjs');
const {scoreComment}=require('./comment-score.cjs');
const {blockedStatuses}=require('./workflow.cjs');
const now=()=>new Date().toISOString();
const candidates=['待触达','合作候选'];
const pending=['待执行','执行中','失败','待核对','未核实','未执行'];
function createReview({db,workflow,getKv,putKv,settings,rowLead,updateLead,handoff,event,createTask}){
  const {handedOff}=workflow;
  const byProfile=db.prepare(`SELECT t.* FROM task_results t JOIN leads p ON t.lead_id=p.id
    WHERE p.account=? AND p.profile_url=? AND t.kind IN ('关注','首信') ORDER BY t.created_at DESC`);
  const history=l=>byProfile.all(l.account,l.profile_url);
  const uncertain=t=>pending.includes(t.status)||t.delivery==='历史未核实';

  // Migration is additive. No task is queued merely by starting the new release.
  if(!getKv('workflowVersion41')){
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const t of db.prepare("SELECT DISTINCT lead_id FROM tasks WHERE kind='首信' AND status='已取消' AND reason='首信话术已修改'").all()){
        const l=rowLead(t.lead_id);
        if(l&&candidates.includes(l.source_status)&&!history(l).some(x=>x.kind==='首信'&&x.status!=='已取消'))
          workflow.reviewHold(l.id,'原首信已取消，请复核新话术');
      }
      putKv('workflowVersion41',true);db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function settingsChanged(before,next){
    if(next.firstMessage!==before.firstMessage){
      for(const t of db.prepare("SELECT lead_id FROM tasks WHERE kind='首信' AND status='待执行'").all())
        workflow.reviewHold(t.lead_id,'首信话术已修改，请核对新话术');
      db.prepare("UPDATE tasks SET status='已取消',reason='首信话术已修改',updated_at=? WHERE kind='首信' AND status='待执行'").run(now());
    }
    if(!before.autoOutreach&&next.autoOutreach){
      for(const l of db.prepare("SELECT * FROM lead_visibility WHERE effective_status IN ('待触达','合作候选')").all()){
        if(!history(l).some(uncertain))workflow.reviewHold(l.id,'自动触达关闭期间留下的候选，请逐条复核');
      }
    }
  }
  function blocked(lead,kind,reviewed){
    if(handedOff(lead)||getKv('profileGate:'+lead.id))return true;
    if(kind.startsWith('AI回复'))return ['待人工核对','首信未核实'].includes(lead.status)||
      !!db.prepare("SELECT 1 FROM tasks WHERE lead_id=? AND kind LIKE 'AI回复%' AND status IN ('待核对','失败','未核实','未执行')").get(lead.id);
    if(!['关注','首信'].includes(kind))return false;
    const rows=history(lead);
    if(rows.some(uncertain))return true;
    if(blockedStatuses.includes(lead.status)){
      return !(reviewed&&lead.status==='历史任务已取消'&&rows.every(t=>t.status!=='已取消'||t.reason==='首信话术已修改'));
    }
    return ['待复核入队','首信未核实','已发首信','待人工核对'].includes(lead.status);
  }
  function queueReviewed(id) {
    const l=rowLead(id),s=settings();
    if(!l||![...candidates,'待复核入队'].includes(l.status)||handedOff(l))throw Error('主页已处理、已接管或仍需核对');
    if(!s.firstMessage)throw Error('请填写首信话术');
    if(l.status==='待复核入队'&&!getKv('reviewHold:'+id))throw Error('请复核同一主页原来的线索');
    if(!timeFilter(l,s.commentDays).pass||!timeFilter({comment_date:l.video_date},s.videoDays).pass)throw Error('评论或视频已超期或时间未知');
    const score=scoreComment(l,s.commentScoringRules,new Date(),s);
    if(score.score<s.minScore)throw Error('当前评论未达到入围门槛');
    const rows=history(l);
    if(rows.some(t=>uncertain(t)||(t.kind==='首信'&&t.status==='已完成')))throw Error('已有任务或待核实记录，禁止重复入队');
    const followed=rows.some(t=>t.kind==='关注'&&t.status==='已完成');
    db.exec('SAVEPOINT review_lead');
    try{
      db.prepare("DELETE FROM kv WHERE key=?").run('reviewHold:'+id);
      const task=createTask(id,followed?'首信':'关注',followed?s.firstMessage:'',true);
      if(!task)throw Error('当前主页不可加入队列，请核对记录');
      putKv('commentScore:'+id,score);
      db.exec('RELEASE review_lead');return task;
    }catch(error){db.exec('ROLLBACK TO review_lead; RELEASE review_lead');throw error;}
  }

  // Five minutes ends the wait, never the verification requirement.
  function expire(){
    const cutoff=new Date(Date.now()-300000).toISOString();
    db.prepare("UPDATE tasks SET status='待核对',lease_until=NULL,reason='执行超时，未收到回执',updated_at=? WHERE status='执行中' AND lease_until<?").run(now(),now());
    const expired=db.prepare("SELECT * FROM task_results WHERE status IN ('待核对','失败') AND updated_at<=? ORDER BY updated_at").all(cutoff);
    if(!expired.length)return 0;
    let count=0;
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const t of expired){
        const result=t.delivery==='未执行'?'未执行':'未核实';
        const reason='核对超时，流程结束（'+result+'）：'+(t.reason||t.status);
        if(!db.prepare("UPDATE tasks SET status=?,reason=?,lease_until=NULL,updated_at=? WHERE id=? AND status=? AND updated_at=?").run(result,reason,now(),t.id,t.status,t.updated_at).changes)continue;
        workflow.outcome(t.id,result);
        const l=rowLead(t.lead_id);
        if(l&&!handedOff(l)){
          if(t.kind.startsWith('AI回复'))handoff(l.id,reason);
          else updateLead(l.id,t.kind+result,l.score,reason);
        }
        event('taskReview',t.kind+' '+reason+' '+t.id);count++;
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return count;
  }
  return {expire,settingsChanged,blocked,queueReviewed};
}
module.exports={createReview};
