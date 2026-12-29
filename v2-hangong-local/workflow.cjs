'use strict';

// Keep original task rows intact. A finished workflow alone is not a delivery receipt.
function createWorkflow(db, getKv, putKv) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS leads_profile_idx ON leads(account,profile_url,status);
    CREATE INDEX IF NOT EXISTS leads_video_idx ON leads(video_url);
    CREATE INDEX IF NOT EXISTS leads_status_idx ON leads(status,created_at);
    CREATE INDEX IF NOT EXISTS tasks_lead_idx ON tasks(lead_id,kind,status);
    CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status,updated_at);
    CREATE TABLE IF NOT EXISTS task_outcomes (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      result TEXT NOT NULL, recorded_at TEXT NOT NULL
    );
    CREATE TEMP VIEW task_results AS
      SELECT t.*, COALESCE(o.result, CASE
        WHEN t.reason LIKE '超时默认完成%' THEN '历史未核实'
        WHEN t.status='已完成' AND t.reason LIKE '人工核对%' THEN '人工已确认'
        WHEN t.status='已完成' THEN '历史完成'
        WHEN t.status='待核对' THEN '待核实'
        WHEN t.status='失败' THEN '失败待复核'
        WHEN t.status='已取消' THEN '已取消'
        ELSE t.status END) AS delivery
      FROM tasks t LEFT JOIN task_outcomes o ON o.task_id=t.id;
    CREATE TEMP VIEW lead_visibility AS
      SELECT l.*, CASE
        WHEN l.status='人工接管' THEN l.status
        WHEN l.status='已发首信' AND EXISTS(
          SELECT 1 FROM task_results t WHERE t.lead_id=l.id AND t.kind='首信' AND t.delivery='历史未核实'
        ) THEN '首信未核实'
        WHEN l.status NOT IN ('待触达','合作候选') THEN l.status
        WHEN EXISTS(SELECT 1 FROM leads p WHERE p.account=l.account AND p.profile_url=l.profile_url AND p.status IN ('人工接管','待人工核对')) THEN '同主页已接管或待核对'
        WHEN EXISTS(SELECT 1 FROM leads p JOIN kv k ON k.key='profileGate:'||p.id
            WHERE p.account=l.account AND p.profile_url=l.profile_url AND json_extract(k.value,'$.code')='OUTSIDE_SICHUAN') THEN '主页非四川'
        WHEN EXISTS(SELECT 1 FROM leads p JOIN kv k ON k.key='profileGate:'||p.id
            WHERE p.account=l.account AND p.profile_url=l.profile_url) THEN '属地待核实'
        WHEN EXISTS(SELECT 1 FROM leads p JOIN tasks t ON t.lead_id=p.id
            WHERE p.account=l.account AND p.profile_url=l.profile_url AND t.kind IN ('关注','首信')
            AND (t.status IN ('未执行','未核实','失败','待核对') OR t.reason LIKE '超时默认完成%' OR (t.kind='首信' AND t.status='已完成')
            OR (p.id<>l.id AND t.status IN ('待执行','执行中')))) THEN '同主页已处理或待核对'
        WHEN EXISTS(SELECT 1 FROM leads p WHERE p.account=l.account AND p.profile_url=l.profile_url AND p.status='已发首信') THEN '同主页已处理或待核对'
        WHEN EXISTS(SELECT 1 FROM leads p JOIN kv k ON k.key='reviewHold:'||p.id
            WHERE p.account=l.account AND p.profile_url=l.profile_url) THEN '待复核入队'
        WHEN EXISTS(SELECT 1 FROM leads p JOIN tasks t ON t.lead_id=p.id
            WHERE p.account=l.account AND p.profile_url=l.profile_url AND t.kind IN ('关注','首信')
            AND t.status='已取消' AND t.reason NOT IN ('本地评分低于入围门槛','重新判分后不满足触达条件')
            AND NOT EXISTS(SELECT 1 FROM tasks a WHERE a.lead_id=l.id AND a.status IN ('待执行','执行中')))
            THEN '历史任务已取消'
        ELSE l.status END AS effective_status FROM leads l;
  `);
  const record = db.prepare(`INSERT INTO task_outcomes VALUES(?,?,?) ON CONFLICT(task_id)
    DO UPDATE SET result=excluded.result, recorded_at=excluded.recorded_at`);
  const outcome = (id, result) => record.run(id, result, new Date().toISOString());
  const task = db.prepare('SELECT * FROM task_results WHERE id=?');
  const byLead = db.prepare('SELECT * FROM lead_visibility WHERE id=?');
  const currentTask = db.prepare("SELECT kind,status FROM tasks WHERE lead_id=? AND status IN ('待执行','执行中') ORDER BY created_at LIMIT 1");
  const decorate = row => {
    if (!row) return row;
    const {effective_status:status,...raw}=row;
    const active = ['待触达','合作候选','待复核入队'].includes(status) ? currentTask.get(row.id) : null;
    return {...raw,status,source_status:raw.status,queued:active?active.kind+' · '+active.status:'',
      reviewReason:status==='待复核入队'?getKv('reviewHold:'+row.id)?.reason||'同一主页有待复核线索':''};
  };
  const human=db.prepare("SELECT 1 FROM leads WHERE account=? AND profile_url=? AND status='人工接管' LIMIT 1");
  const handedOff = lead => !!lead && !!human.get(lead.account,lead.profile_url);
  const aiCount = db.prepare(`SELECT count(*) n FROM task_results WHERE lead_id=? AND kind LIKE 'AI回复%'
    AND status='已完成' AND delivery IN ('页面已回显','人工已确认','历史完成')`);
  const reviewHold = (id, reason) => putKv('reviewHold:'+id,{reason});
  const metrics = () => {
    const rows=db.prepare(`SELECT delivery,COUNT(*) n FROM task_results WHERE kind='首信' GROUP BY delivery`).all();
    const first=Object.fromEntries(rows.map(r=>[r.delivery,r.n]));
    const counts=Object.fromEntries(db.prepare('SELECT effective_status status,count(*) n FROM lead_visibility GROUP BY effective_status').all().map(x=>[x.status,x.n]));
    const totals=db.prepare(`SELECT COUNT(*) queued, SUM(kind='首信') firstQueued FROM tasks WHERE status='待执行'`).get();
    const blocked=Object.keys(counts).filter(k=>blockedStatuses.includes(k)).reduce((n,k)=>n+counts[k],0);
    return {all:Object.values(counts).reduce((n,v)=>n+v,0),analysis:counts['待分析']||0,ready:counts['待触达']||0,
      partners:counts['合作候选']||0,handoff:counts['人工接管']||0,review:counts['待复核入队']||0,blocked,
      queued:totals.queued,firstQueued:totals.firstQueued||0,first};
  };
  return {outcome, rowTask:id=>task.get(id), rowLead:id=>decorate(byLead.get(id)),decorate,
    handedOff, aiReplyCount:id=>aiCount.get(id).n,reviewHold,metrics};
}
const blockedStatuses=['同主页已接管或待核对','主页非四川','属地待核实','同主页已处理或待核对','历史任务已取消'];
const isConfirmed = result => result==='页面已回显'||result==='人工已确认';
module.exports={createWorkflow,blockedStatuses,isConfirmed};
