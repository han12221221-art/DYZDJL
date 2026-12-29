'use strict';
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {parse:parseKeywords}=require('./extension/keywords.js');

const uid = () => randomBytes(12).toString('hex');
const now = () => new Date().toISOString();
const hash = value => createHash('sha256').update(String(value)).digest('hex');
const clean = (value, max = 10000) => String(value ?? '').trim().slice(0, max);
const checkedText = (value, max, label) => { const text=String(value??'').trim();if(text.length>max)throw Error(`${label}最多 ${max} 字，请删减后保存`);return text; };
const profile = value => {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || !/(^|\.)douyin\.com$/.test(u.hostname) || !/^\/user\/[\w-]+\/?$/.test(u.pathname)) return '';
    return `https://www.douyin.com${u.pathname.replace(/\/$/, '')}`;
  } catch { return ''; }
};
const {parseDate,timeFilter}=require('./comment-time.cjs');
const defaults = {
  commentDays: 180, videoDays: 180, autoScan: false, scanHours: 24, keywordRecheckDays: 5, seedRecheckDays: 3,
  service: '示例服务包括消防及机电项目的图纸整理、工程量复核和工程资料整理。请按自身业务更新，实际服务范围由人工确认。',
  keywords: '四川消防工程\n成都机电安装\n消防工程算量\n安装工程预算\n消防竣工资料\n消防验收整改\n工程结算争议\n施工图纸问题',
  seedUrls: '', firstMessage: '您好，请问您想了解哪一类工程服务？',
  approvedFacts: '仅回答已确认的服务内容。报价、工期、资质、专业判断或不确定问题转人工。客户要求停止时不再跟进。',
  sendFrom: '09:00', sendTo: '21:00', autoOutreach: false, autoReply: false, outsideSichuanZero: false,
  mechanicalLexicon:require('./specialty-lexicon.cjs').DEFAULT_MECHANICAL,
  civilLexicon:require('./specialty-lexicon.cjs').DEFAULT_CIVIL,
  commentScoringRules: require('./comment-score.cjs').DEFAULT_RULES,
  minScore: 60, pushToken: '', account: '抖音号'
};

function createCore(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, 'leads.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS leads (id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, account TEXT NOT NULL, name TEXT, profile_url TEXT, comment TEXT NOT NULL, ip TEXT, video_url TEXT, source TEXT, status TEXT NOT NULL, score INTEGER, reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, lease_until TEXT, reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, platform_id TEXT, created_at TEXT NOT NULL, UNIQUE(lead_id,role,platform_id));
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, type TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);`);
  const getKv = key => { const row = db.prepare('SELECT value FROM kv WHERE key=?').get(key); return row ? JSON.parse(row.value) : null; };
  const putKv = (key, value) => db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  if (!getKv('settings')) putKv('settings', defaults);
  const priorTimeSettings=getKv('settings');
  if(![30,90,180].includes(priorTimeSettings.commentDays)||![30,90,180].includes(priorTimeSettings.videoDays)){
    putKv('settings',{...priorTimeSettings,commentDays:[30,90,180].includes(priorTimeSettings.commentDays)?priorTimeSettings.commentDays:180,videoDays:[30,90,180].includes(priorTimeSettings.videoDays)?priorTimeSettings.videoDays:180});
  }
  // Remove retired public-comment settings while preserving all lead history.
  const migratedSettings=getKv('settings');
  if(Object.hasOwn(migratedSettings,'autoFirstComment')||Object.hasOwn(migratedSettings,'firstCommentText')){
    delete migratedSettings.autoFirstComment;
    delete migratedSettings.firstCommentText;
    putKv('settings',migratedSettings);
  }
  // Single-machine label; preserve lead IDs and their linked tasks/messages.
  db.exec('BEGIN IMMEDIATE');
  try {
    putKv('settings', { ...getKv('settings'), account: defaults.account });
    db.prepare('UPDATE leads SET account=? WHERE account!=?').run(defaults.account, defaults.account);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  const settings = () => ({ ...defaults, ...getKv('settings'), account: defaults.account });
  const event = (type, detail) => db.prepare('INSERT INTO events VALUES(?,?,?,?)').run(uid(), type, clean(detail, 1000), now());
  const withDate = row => row ? {...row,...(getKv('commentTime:'+row.id)||{}),lead_type:getKv('leadType:'+row.id)||'',comment_score:getKv('commentScore:'+row.id)} : row;
  const rowLead = id => withDate(db.prepare('SELECT * FROM leads WHERE id=?').get(id));
  // A task whose external result could not be confirmed is held for a short
  // review window. After that window the requested default is success so the
  // queue can continue without requiring an operator to unblock it.
  const manualReviewTimeoutMs = 5 * 60 * 1000;
  const nextBeijingMidnight = () => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric'
    }).formatToParts(new Date()).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day + 1) - 8 * 60 * 60 * 1000;
  };
  const outreachPauseState = () => {
    const pause = getKv('outreachPause');
    if (!pause) return null;
    if (pause.resumeAt && pause.resumeAt <= Date.now()) {
      putKv('outreachPause', null);
      event('outreachResume', '陌生人私信日上限恢复时间已到，允许继续发送');
      return null;
    }
    return pause;
  };
  const pauseOutreach = (reason, code = 'PLATFORM_LIMIT') => {
    const current = outreachPauseState();
    if (current) return current;
    const pause = { code, reason: clean(reason, 500), pausedAt: now(), resumeAt: nextBeijingMidnight() };
    putKv('outreachPause', pause);
    event('outreachPause', `${pause.reason}；预计 ${new Date(pause.resumeAt).toISOString()} 恢复`);
    return pause;
  };
  const autoCompleteExpiredReviews = () => {
    const cutoff = new Date(Date.now() - manualReviewTimeoutMs).toISOString();
    const expired = db.prepare("SELECT * FROM tasks WHERE status IN ('待核对','失败') AND updated_at<=? ORDER BY updated_at").all(cutoff);
    if (!expired.length) return 0;
    let completed = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const task of expired) {
        const reason = '超时默认完成（平台结果未核实）：' + (task.reason || task.status);
        const changed = db.prepare("UPDATE tasks SET status='已完成',reason=?,lease_until=NULL,updated_at=? WHERE id=? AND status=? AND updated_at=?").run(reason, now(), task.id, task.status, task.updated_at);
        if (!changed.changes) continue;
        const lead = rowLead(task.lead_id);
        if (task.kind.startsWith('AI回复') && task.text) {
          db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?) ON CONFLICT(lead_id,role,platform_id) DO NOTHING').run(uid(), lead.id, 'assistant', task.text, task.id, now());
        }
        if (lead.status !== '人工接管') {
          if (task.kind === '关注') {
            db.prepare('UPDATE leads SET status=?,updated_at=? WHERE id=?').run('待触达', now(), lead.id);
            const single = getKv('singleTask:'+task.id);
            if (settings().firstMessage && (!single || testSession()?.leadId === lead.id)) {
              const next = createTask(lead.id, '首信', settings().firstMessage);
              if (next && single) putKv('singleTask:'+next.id, true);
            }
          } else if (task.kind === '首信' || (task.kind.startsWith('AI回复') && lead.status === '待人工核对')) {
            db.prepare('UPDATE leads SET status=?,updated_at=? WHERE id=?').run('已发首信', now(), lead.id);
          }
        }
        event('taskReview', `${task.kind} ${reason} ${task.id}`);
        completed++;
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return completed;
  };
  const rowTask = id => db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  const tasks = () => { autoCompleteExpiredReviews(); return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT 300').all(); };
  const leads = (status='') => status?db.prepare('SELECT * FROM leads WHERE status=? ORDER BY created_at DESC').all(status).map(withDate):db.prepare('SELECT * FROM leads ORDER BY created_at DESC LIMIT 500').all().map(withDate);
  const messages = leadId => db.prepare('SELECT * FROM messages WHERE lead_id=? ORDER BY created_at,id').all(leadId);
  const saveSettings = input => {
    if('commentMonths' in input||'videoMonths' in input)throw Error('时间范围已改为天数，请刷新工作台后保存');
    if('commentDays' in input && ![30,90,180].includes(Number(input.commentDays))) throw Error('评论时间范围无效');
    const before = settings();
    const next = { ...before };
    if('videoDays' in input){if(![30,90,180].includes(Number(input.videoDays)))throw Error('视频时间范围无效');next.videoDays=Number(input.videoDays);}
    if('scanHours' in input){if(![10 / 60,6,12,24,48].includes(Number(input.scanHours)))throw Error('检查周期无效');next.scanHours=Number(input.scanHours);}
    for(const key of ['keywordRecheckDays','seedRecheckDays'])if(key in input){const days=Number(input[key]);if(!Number.isInteger(days)||days<1||days>365)throw Error('视频复查间隔请填写1至365天');next[key]=days;}
    if('commentDays' in input) next.commentDays=Number(input.commentDays);
    for (const key of ['service','keywords','seedUrls','firstMessage','approvedFacts','commentScoringRules','sendFrom','sendTo']) if (key in input) next[key] = checkedText(input[key], ['approvedFacts','commentScoringRules'].includes(key) ? 10000 : 3000, key);
    require('./comment-score.cjs').parseRules(next.commentScoringRules);
    for(const key of ['mechanicalLexicon','civilLexicon']){
      if(key in input)next[key]=checkedText(input[key],16000,key);
      require('./specialty-lexicon.cjs').parseLexicon(next[key]);
    }
    next.keywords=parseKeywords(next.keywords).join('\n');
    for (const key of ['autoOutreach','autoReply','autoScan']) if (key in input) next[key] = input[key] === true;
    if ('outsideSichuanZero' in input) next.outsideSichuanZero = input.outsideSichuanZero === true;
    if ('minScore' in input) {
      const score=Number(input.minScore);
      if(!['number','string'].includes(typeof input.minScore)||!String(input.minScore).trim()||!Number.isInteger(score)||score<1||score>130)throw Error('首信门槛请填写1至130的整数');
      next.minScore=score;
    }
    if (!/^\d{2}:\d{2}$/.test(next.sendFrom) || !/^\d{2}:\d{2}$/.test(next.sendTo) || next.sendFrom >= next.sendTo) throw Error('发送时间必须为同一天内的有效区间');
    if((next.autoOutreach||next.autoReply)&&testSession())throw Error('请先停止单人测试，再开启全局自动任务');
    if (next.autoOutreach && (!next.service || !next.firstMessage)) throw Error('请先填写筛选标准手册和指定首信话术');
    if (next.firstMessage !== before.firstMessage) {
      db.prepare("UPDATE tasks SET status='已取消',reason='首信话术已修改',updated_at=? WHERE kind='首信' AND status='待执行'").run(now());
    }
    if (!next.autoReply) db.prepare("UPDATE tasks SET status='已取消',reason='自动回复已关闭',updated_at=? WHERE kind LIKE 'AI回复%' AND status='待执行'").run(now());
    putKv('settings', next); event('settings', '设置已更新'); return publicSettings();
  };
  const publicSettings = () => { const s = settings(); return { ...s, scoringVersion:2, presetVersion:1, replyTestVersion:1, recheckVersion:1, resetVersion:1, pushToken: s.pushToken ? '已配置' : '', hasDeepseekKey: !!getKv('deepseekKey') }; };
  const setSecret = (key, value) => { if (!['deepseekKey','pushToken'].includes(key)) throw Error('未知密钥'); const v = clean(value, 1000); if (key === 'pushToken') putKv('settings', { ...settings(), pushToken: v }); else putKv(key,v); event('secret', `${key} ${v ? '已配置' : '已清除'}`); };
  const secret = key => key === 'pushToken' ? settings().pushToken : getKv(key);
  const ingest = input => {
    const account = defaults.account;
    const name = clean(input.name, 120), url = profile(input.profileUrl);
    const comment = clean(input.comment, 2000), ip = clean(input.ip, 100), videoUrl = clean(input.videoUrl, 500);
    if (!comment || !url) throw Error('评论和稳定的抖音主页链接必填');
    const incomingMeta={comment_likes:require('./comment-score.cjs').countValue(input.commentLikes),comment_replies:require('./comment-score.cjs').countValue(input.commentReplies),comment_date:parseDate(input.commentTime),comment_time_raw:clean(input.commentTime,120),video_date:parseDate(input.videoTime),video_time_raw:clean(input.videoTime,120),video_title:clean(input.videoTitle,500),discovery_source:clean(input.discoverySource,500)};
    const fp = hash([account,url,comment,videoUrl].join('|'));
    let row = db.prepare('SELECT * FROM leads WHERE fingerprint=? OR (account=? AND profile_url=? AND comment=? AND video_url=?) LIMIT 1').get(fp,account,url,comment,videoUrl);
    if (row) {
      const prior=getKv('commentTime:'+row.id)||{};
      const meta={...prior,...Object.fromEntries(Object.entries(incomingMeta).filter(([,v])=>v!==null&&v!==undefined&&v!==''))};
      const updated=JSON.stringify(prior)!==JSON.stringify(meta);
      if(updated){putKv('commentTime:'+row.id,meta);db.prepare('UPDATE leads SET updated_at=? WHERE id=?').run(now(),row.id);}
      return {lead:rowLead(row.id),created:false,updated};
    }
    const id = uid(), time = now();
    db.prepare('INSERT INTO leads VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,fp,account,name,url,comment,ip,videoUrl,clean(input.source,100),'待分析',null,'',time,time);
    putKv('commentTime:'+id,incomingMeta);
    row = rowLead(id); event('lead', `${name || url} 已采集`); return { lead: row, created: true };
  };
  const updateLead = (id, status, score, reason) => {
    if (!rowLead(id)) throw Error('线索不存在');
    db.prepare('UPDATE leads SET status=?,score=?,reason=?,updated_at=? WHERE id=?').run(status,score,clean(reason,1000),now(),id);
    return rowLead(id);
  };
  const createTask = (leadId, kind, textValue='') => {
    const lead = rowLead(leadId); if (!lead) throw Error('线索不存在');
    if (getKv('profileGate:'+leadId)) return null;
    if (db.prepare("SELECT id FROM tasks WHERE lead_id=? AND kind=? AND status IN ('待执行','执行中','已完成','待核对')").get(leadId,kind)) return null;
    if (['关注','首信'].includes(kind) && db.prepare("SELECT t.id FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.account=? AND l.profile_url=? AND t.kind IN ('关注','首信') AND t.status IN ('待执行','执行中','已完成','待核对') AND (t.kind=? OR ?='关注') LIMIT 1").get(lead.account,lead.profile_url,kind,kind)) return null;
    const id=uid(), time=now(); db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?)').run(id,leadId,kind,clean(textValue,2000),'待执行',null,'',time,time);
    event('task', `${kind} ${leadId}`); return rowTask(id);
  };
  const canSend = () => { const s=settings(); const hhmm=new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,hour:'2-digit',minute:'2-digit'}); return hhmm>=s.sendFrom && hhmm<s.sendTo; };
  const testSession=()=>{const x=getKv('singleOutreach');if(x&&x.expiresAt<=Date.now()){db.prepare("UPDATE tasks SET status='已取消',reason='单人测试已到期',updated_at=? WHERE lead_id=? AND status='待执行' AND kind IN ('关注','首信')").run(now(),x.leadId);putKv('singleOutreach',null);return null;}return x;};
  const outreachAllowed=id=>{const x=testSession();return x?x.leadId===id:settings().autoOutreach;};
  const startSingleTest=id=>{
    if(settings().autoOutreach||settings().autoReply)throw Error('单人测试前请关闭自动触达和自动回复');
    if(testSession())throw Error('已有单人测试，请先停止或等待结束');
    if(tasks().some(t=>t.status==='执行中'))throw Error('有任务正在执行，请等待完成');
    const lead=rowLead(id);if(!lead||!['待触达','合作候选'].includes(lead.status))throw Error('仅可选择待触达或合作候选');
    const cg=timeFilter(lead,settings().commentDays),vg=timeFilter({comment_date:lead.video_date},settings().videoDays);
    if(!cg.pass||!vg.pass)throw Error(cg.reason||vg.reason);
    if(!settings().firstMessage)throw Error('请先保存首信');
    if(db.prepare("SELECT t.id FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.profile_url=? AND t.status IN ('待执行','执行中','待核对')").get(lead.profile_url))throw Error('该账号有未完成任务，请先核对');
    const sent=db.prepare("SELECT t.id FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.profile_url=? AND t.kind='首信' AND t.status='已完成'").get(lead.profile_url);if(sent)throw Error('该账号已发首信，禁止重复测试');
    const followed=db.prepare("SELECT t.id FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.profile_url=? AND t.kind='关注' AND t.status='已完成'").get(lead.profile_url);
    const task=createTask(id,followed?'首信':'关注',followed?settings().firstMessage:'');if(!task)throw Error('该账号已有任务');
    putKv('singleTask:'+task.id,true);putKv('singleOutreach',{leadId:id,expiresAt:Date.now()+300000});event('singleTest','只测试 '+id+'，五分钟后失效');return task;
  };
  const stopSingleTest=()=>{const x=getKv('singleOutreach');if(x)db.prepare("UPDATE tasks SET status='已取消',reason='单人测试已停止',updated_at=? WHERE lead_id=? AND status='待执行' AND kind IN ('关注','首信')").run(now(),x.leadId);putKv('singleOutreach',null);event('singleTest','单人测试已停止');};
  const lease = (account,video='',repliesOnly=false) => {
    account = defaults.account;
    if (!canSend() || outreachPauseState()) return null;
    autoCompleteExpiredReviews();
    const prior = db.prepare("SELECT * FROM tasks WHERE status='执行中' AND lease_until<?").all(now());
    for (const t of prior) db.prepare("UPDATE tasks SET status='待核对',reason='执行超时，禁止自动重试',updated_at=? WHERE id=?").run(now(),t.id);
    const test=testSession();
    const target=video&&video.url&&video.since?video:null;
    const sql="SELECT t.*,l.name,l.profile_url,l.account FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE t.status='待执行' AND l.account=? AND l.status NOT IN ('人工接管','待人工核对')"+(repliesOnly?" AND t.kind LIKE 'AI回复%'":'')+(target?" AND l.video_url=? AND t.kind IN ('关注','首信')":'')+" ORDER BY CASE WHEN t.kind LIKE 'AI回复%' THEN 0 WHEN t.kind='首信' THEN 1 ELSE 2 END,t.created_at";
    const task=db.prepare(sql).all(...(target?[account,target.url]:[account])).find(t=>test?t.lead_id===test.leadId&&['关注','首信'].includes(t.kind):(!getKv('singleTask:'+t.id)&&(t.kind.startsWith('AI回复')?settings().autoReply:settings().autoOutreach)));
    if (!task) return null;
    const until=new Date(Date.now()+90000).toISOString();
    db.prepare("UPDATE tasks SET status='执行中',lease_until=?,updated_at=? WHERE id=? AND status='待执行'").run(until,now(),task.id);
    return { ...task, status:'执行中', lease_until:until };
  };
  const checkTask = id => {
    autoCompleteExpiredReviews();
    const task=rowTask(id);
    if(!task||task.status!=='执行中'||!task.lease_until||task.lease_until<=now())return {ready:false,reason:'任务未在有效执行期'};
    if(getKv('singleTask:'+task.id)&&testSession()?.leadId!==task.lead_id)return {ready:false,reason:'此单人测试已结束'};
    const lead=rowLead(task.lead_id),s=settings();
    if(!lead||lead.status==='人工接管'||lead.status==='待人工核对')return {ready:false,reason:'线索已转人工或待核对'};
    if(['关注','首信'].includes(task.kind)){const gate=timeFilter(lead,s.commentDays),vg=timeFilter({comment_date:lead.video_date},s.videoDays);if(!gate.pass)return {ready:false,reason:gate.reason};if(!vg.pass)return {ready:false,reason:vg.reason.replace('评论','视频')};}
    if(['关注','首信'].includes(task.kind)&&lead.comment_score&&!getKv('singleTask:'+task.id)){const scored=require('./comment-score.cjs').scoreComment(lead,s.commentScoringRules,new Date(),s);if(scored.score<s.minScore)return {ready:false,reason:'当前评论得分低于入围门槛，请重新分析'};}
    if(testSession()&&(testSession().leadId!==task.lead_id||!['关注','首信'].includes(task.kind)))return {ready:false,reason:'单人测试范围不匹配'};
    if(!canSend())return {ready:false,reason:'不在发送时间段'};
    if(task.kind.startsWith('AI回复')&&messages(task.lead_id).filter(x=>x.role==='assistant').length>=15)return {ready:false,reason:'AI 已回复15轮，已达上限'};
    if(task.kind.startsWith('AI回复')&&!s.autoReply)return {ready:false,reason:'自动回复已关闭'};
    if(!task.kind.startsWith('AI回复')&&!outreachAllowed(task.lead_id))return {ready:false,reason:'自动触达已关闭'};
    if(task.kind==='首信'&&task.text!==s.firstMessage)return {ready:false,reason:'首信话术已变化'};
    return {ready:true};
  };
  const cancelQueuedReplies=leadId=>db.prepare("UPDATE tasks SET status='已取消',reason='客户发送了更新的消息',updated_at=? WHERE lead_id=? AND kind LIKE 'AI回复%' AND status='待执行'").run(now(),leadId).changes;
  const activeReply=leadId=>db.prepare("SELECT * FROM tasks WHERE lead_id=? AND kind LIKE 'AI回复%' AND status='执行中' LIMIT 1").get(leadId);
  const finishTask = (id, status, reason='') => {
    const task=rowTask(id); if (!task) throw Error('任务不存在');
    if (task.status!=='执行中') throw Error('任务状态已变化');
    if (!['已完成','待核对','失败','待执行','已取消'].includes(status)) throw Error('无效任务结果');
    if(status==='待执行'&&reason!=='插件已手动停止，尚未操作'&&!String(reason).startsWith('平台提示今日陌生人私信已达上限'))throw Error('只有未操作或平台日上限任务可重新入队');
    db.prepare('UPDATE tasks SET status=?,reason=?,lease_until=NULL,updated_at=? WHERE id=?').run(status,clean(reason,500),now(),id);
    if(status==='已取消' && (reason.includes('非四川')||reason.includes('未识别到IP属地'))){
      putKv('profileGate:'+task.lead_id,{code:reason.includes('非四川')?'OUTSIDE_SICHUAN':'PROFILE_IP_UNKNOWN',reason:clean(reason,500),updatedAt:now()});
      updateLead(task.lead_id,'排除',rowLead(task.lead_id).score,reason);
    }
    if (status==='已完成' && task.kind==='关注' && (!getKv('singleTask:'+task.id)||testSession()?.leadId===task.lead_id)){const next=createTask(task.lead_id,'首信',settings().firstMessage);if(next&&getKv('singleTask:'+task.id))putKv('singleTask:'+next.id,true);}
    if (status==='已完成' && task.kind==='首信') updateLead(task.lead_id,'已发首信',rowLead(task.lead_id).score,rowLead(task.lead_id).reason);
    if (status==='待核对') updateLead(task.lead_id,'待人工核对',rowLead(task.lead_id).score,reason);
    if(testSession()?.leadId===task.lead_id&&(task.kind==='首信'||['失败','待核对'].includes(status)))stopSingleTest();
    event('taskResult', `${task.kind} ${status} ${reason}`); return rowTask(id);
  };
  const reviewTask=(id,decision)=>{
    const task=rowTask(id);if(!task||!['待核对','失败'].includes(task.status))throw Error('只有待核对或失败任务可人工处理');
    if(!['已发送','确认未发送','取消'].includes(decision))throw Error('无效核对结果');
    const lead=rowLead(task.lead_id);
    if(decision==='确认未发送'){
      if(lead.status==='人工接管')throw Error('客户已转人工，不能重新入队');
      if(task.kind==='首信'&&!settings().firstMessage)throw Error('请先填写首信话术');
      db.prepare("UPDATE tasks SET status='待执行',text=?,reason='人工核对未发送，待重新执行',lease_until=NULL,updated_at=? WHERE id=?").run(task.kind==='首信'?settings().firstMessage:task.text,now(),id);
      updateLead(lead.id,'待触达',lead.score,lead.reason);
    }else if(decision==='已发送'){
      db.prepare("UPDATE tasks SET status='已完成',reason='人工核对已完成',updated_at=? WHERE id=?").run(now(),id);
      if(task.kind==='关注'&&lead.status!=='人工接管'){
        updateLead(lead.id,'待触达',lead.score,lead.reason);
        if(settings().firstMessage)createTask(lead.id,'首信',settings().firstMessage);
      }
      if(task.kind==='首信')updateLead(lead.id,'已发首信',lead.score,lead.reason);
      if(task.kind.startsWith('AI回复'))handoff(lead.id,'AI 回复由人工确认，后续人工接管');
    }else db.prepare("UPDATE tasks SET status='已取消',reason='人工取消',updated_at=? WHERE id=?").run(now(),id);
    event('taskReview',`${task.kind} ${decision} ${id}`);return rowTask(id);
  };
  const addMessage = (input) => {
    const lead=rowLead(input.leadId); if (!lead) throw Error('线索不存在');
    const role=input.role; if (!['customer','assistant','human'].includes(role)) throw Error('消息角色错误');
    const content=clean(input.text,3000), platformId=clean(input.platformId,200);
    if (!content || !platformId) throw Error('消息和平台消息标识必填');
    const id=uid();
    try { db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(id,lead.id,role,content,platformId,now()); }
    catch(e) { if (/UNIQUE/.test(e.message)) return { created:false, message:null }; throw e; }
    event('message', `${lead.id} ${role}`); return { created:true, message:db.prepare('SELECT * FROM messages WHERE id=?').get(id) };
  };
  const handoff = (leadId, reason) => { const lead=rowLead(leadId); if (!lead) return; db.prepare("UPDATE tasks SET status='已取消',reason='转人工',updated_at=? WHERE lead_id=? AND status='待执行'").run(now(),leadId); updateLead(leadId,'人工接管',lead.score,reason); event('handoff',`${lead.name || lead.profile_url}: ${reason}`); };
  const resetCollected = () => {
    if(db.prepare("SELECT 1 FROM tasks WHERE status='执行中' LIMIT 1").get())throw Error('有任务正在执行，请先停止插件并等待任务结束');
    const counts={leads:db.prepare('SELECT COUNT(*) n FROM leads').get().n,tasks:db.prepare('SELECT COUNT(*) n FROM tasks').get().n,messages:db.prepare('SELECT COUNT(*) n FROM messages').get().n};
    const backupDir=path.join(directory,'backups');fs.mkdirSync(backupDir,{recursive:true});
    const backup=path.join(backupDir,`leads-before-reset-${new Date().toISOString().replace(/[:.]/g,'-')}-${uid()}.sqlite`);
    db.exec(`VACUUM INTO '${backup.replace(/'/g,"''")}'`);
    const check=new DatabaseSync(backup,{readOnly:true});try{if(check.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('重置前备份校验失败');}finally{check.close();}
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec("DELETE FROM messages; DELETE FROM tasks; DELETE FROM leads; DELETE FROM events; DELETE FROM kv WHERE key LIKE 'commentTime:%' OR key LIKE 'commentScore:%' OR key LIKE 'leadType:%' OR key LIKE 'leadAi:%' OR key LIKE 'videoScan:%' OR key LIKE 'profileGate:%' OR key LIKE 'singleTask:%' OR key LIKE 'replyNotice:%' OR key IN ('singleOutreach','outreachPause');");
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return {ok:true,counts,backup};
  };
  const state = (status='') => ({ settings:{...publicSettings(),outreachPaused:!!outreachPauseState(),outreachPause:outreachPauseState()}, leads:leads(status), tasks:tasks(), counts:{all:db.prepare('SELECT count(*) AS n FROM leads').get().n,analysis:db.prepare("SELECT count(*) AS n FROM leads WHERE status='待分析'").get().n,ready:db.prepare("SELECT count(*) AS n FROM leads WHERE status='待触达'").get().n,partners:db.prepare("SELECT count(*) AS n FROM leads WHERE status='合作候选'").get().n,handoff:db.prepare("SELECT count(*) AS n FROM leads WHERE status='人工接管'").get().n}, events:db.prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 80').all() });
  return { startSingleTest,stopSingleTest,testSession, db, getKv, putKv, settings, publicSettings, saveSettings, setSecret, secret, ingest, rowLead, rowTask, leads, tasks, messages, updateLead, createTask, canSend, lease, checkTask, cancelQueuedReplies, activeReply, finishTask, reviewTask, autoCompleteExpiredReviews, addMessage, handoff, resetCollected, state, event, pauseOutreach, outreachPauseState, close:()=>db.close() };
}
module.exports = { createCore, profile, clean, hash, defaults };
