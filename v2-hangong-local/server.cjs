'use strict';
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,timingSafeEqual}=require('node:crypto');
const {createCore}=require('./core.cjs');
const ai=require('./ai.cjs');
const {createClassificationQueue}=require('./classification-queue.cjs');

const root=__dirname, directory=path.join(root,'data');
fs.mkdirSync(directory,{recursive:true,mode:0o700});
const credPath=path.join(directory,'credentials.json');
if (!fs.existsSync(credPath)) {
  const fresh={admin:randomBytes(32).toString('hex'),extension:randomBytes(32).toString('hex')};
  fs.writeFileSync(credPath,JSON.stringify(fresh,null,2),{mode:0o600,flag:'wx'});
}
const credentials=JSON.parse(fs.readFileSync(credPath,'utf8'));
if (![credentials.admin,credentials.extension].every(v=>typeof v==='string' && v.length>=24) ||
    credentials.admin===credentials.extension) throw Error('本机凭据缺失或强度不足，请使用独立的公开版数据目录。');
const core=createCore(directory);
const scanStore=require('./scan-store.cjs').createScanStore(core);
const classificationQueue=createClassificationQueue(id=>ai.classify(core,id),(id,error)=>core.event('aiError',`${id}: ${error.message}`),{concurrency:3});
const enqueuePending=()=>{for(const row of core.db.prepare("SELECT id FROM leads WHERE status='待分析' ORDER BY created_at").all())classificationQueue.add(row.id);};
const port=Number(process.env.LEADS_PORT||4319);
const safeEqual=(a,b)=>{const aa=Buffer.from(String(a||'')),bb=Buffer.from(String(b||''));return aa.length===bb.length&&timingSafeEqual(aa,bb)};
const respond=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
const textError=(res,error)=>respond(res,400,{error:error.message||String(error)});
const body=async req=>{let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1000000)throw Error('请求过大');}return raw?JSON.parse(raw):{};};
function authorize(req){const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,'');return safeEqual(token,credentials.admin)?'admin':safeEqual(token,credentials.extension)?'extension':'';}
function guardOrigin(req,role){const origin=req.headers.origin||'';if(role==='admin'&&origin&&origin!==`http://127.0.0.1:${port}`&&origin!==`http://localhost:${port}`)throw Error('来源不匹配');if(role==='extension'&&origin&&!origin.startsWith('chrome-extension://')&&!origin.startsWith('moz-extension://'))throw Error('来源不匹配');}
function staticFile(req,res){const url=new URL(req.url,'http://127.0.0.1');const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};const name=files[url.pathname];if(!name){res.writeHead(404);res.end();return;}const file=path.join(root,'web',name);const type=name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8';res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});fs.createReadStream(file).pipe(res);}
async function sendPush(title,content){
  const token=core.secret('pushToken');if(!token)throw Error('请先保存 PushPlus Token');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try{
    const response=await fetch('https://www.pushplus.plus/send',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({token,title,content,channel:'wechat',template:'txt'})});
    const result=await response.json();
    if(!response.ok||result.code!==200)throw Error(result.msg||`HTTP ${response.status}`);
    return {accepted:true,delivery:'待验证'};
  }finally{clearTimeout(timer);}
}
async function notify(leadId,reason,{handoff=true}={}){
  if(handoff)core.handoff(leadId,reason);
  else core.event('replyReminder',`${leadId}: ${reason}`);
  if(!core.secret('pushToken')){core.event('alert','未配置微信提醒 Token，工作台已记录');return;}
  const lead=core.rowLead(leadId);
  try{
    await sendPush(handoff?'工程获客：请人工接管':'工程获客：AI已回复3轮，请关注',`客户：${lead.name||'未命名'}\n原因：${reason}\n${handoff?'请在抖音工作台核对后回复。':'AI会继续接待，最多15轮；第15轮后转人工，可随时在工作台人工接管。'}`);
    core.event('alert','微信提醒请求已提交；送达待验证');
  }catch(e){core.event('alert',`微信提醒异常：${e.message}`);}
}
async function route(req,res,pathname,role){
  const method=req.method;
  if(method==='GET'&&pathname==='/api/scans'&&role==='admin')return respond(res,200,scanStore.history());
  if(method==='POST'&&pathname==='/api/scan/plan'&&role)return respond(res,200,scanStore.plan((await body(req)).candidates));
  if(method==='POST'&&pathname==='/api/scan/video-progress'&&role){
    const input=await body(req),url=require('./scan-store.cjs').canonical(input.url);
    if(!url)throw Error('视频链接无效');
    // Release stale external-result holds before reporting progress. This
    // lets the scanner continue after the five-minute automatic confirmation
    // window without requiring a dashboard visit.
    core.autoCompleteExpiredReviews();
    const since=input.since===undefined?'':String(input.since);
    if(since&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(since)||!Number.isFinite(Date.parse(since))))throw Error('开始时间无效');
    const leads=core.db.prepare("SELECT id,status FROM leads WHERE video_url=?").all(url);
    const tasks=core.db.prepare("SELECT t.status,t.kind,t.updated_at,COUNT(*) n FROM tasks t JOIN leads l ON l.id=t.lead_id WHERE l.video_url=? AND (t.status IN ('待执行','执行中','待核对','失败') OR t.updated_at>=?) AND t.kind IN ('关注','首信') GROUP BY t.status,t.kind,t.updated_at").all(url,since);
    const taskCount=status=>tasks.filter(x=>x.status===status).reduce((sum,x)=>sum+x.n,0);
    const reviewRows=tasks.filter(x=>x.status==='待核对'||x.status==='失败');
    return respond(res,200,{workflowVersion:2,videoHistoryVersion:1,firstMessagesDone:tasks.filter(x=>x.kind==='首信'&&x.status==='已完成').reduce((sum,x)=>sum+x.n,0),pending:leads.filter(x=>x.status==='待分析'||classificationQueue.has(x.id)).length,analysisProblems:leads.filter(x=>classificationQueue.error(x.id)).length,total:leads.length,autoOutreach:core.settings().autoOutreach,outreachPaused:core.outreachPauseState(),outreachPending:taskCount('待执行')+taskCount('执行中')+taskCount('待核对')+taskCount('失败'),outreachProblems:0,outreachReviewPending:reviewRows.reduce((sum,x)=>sum+x.n,0),outreachReviewOldestAt:reviewRows.map(x=>x.updated_at).sort()[0]||null,outreachDone:taskCount('已完成'),outreachTotal:tasks.reduce((n,x)=>n+x.n,0)});
  }
  if(method==='POST'&&pathname==='/api/scan/report'&&role)return respond(res,200,scanStore.report(await body(req)));
  if(method==='POST'&&pathname==='/api/scan/check'&&role)return respond(res,200,scanStore.check(await body(req)));
  if(method==='GET'&&pathname==='/api/state'&&role==='admin'){const status=new URL(req.url,'http://127.0.0.1').searchParams.get('status')||'';if(!['','待分析','待触达','合作候选','人工接管'].includes(status))throw Error('未知线索状态');return respond(res,200,core.state(status));}
  if(method==='GET'&&pathname==='/api/credentials'&&role==='admin')return respond(res,200,{extension:credentials.extension});
  if(method==='GET'&&pathname.startsWith('/api/messages/')&&role==='admin')return respond(res,200,core.messages(pathname.split('/').at(-1)));
  if(method==='POST'&&pathname==='/api/settings/apply-preset'&&role==='admin'){const result=require('./confirmed-preset.cjs').applyPreset(core,directory,await body(req));return respond(res,200,result);}
  if(method==='POST'&&pathname==='/api/settings'&&role==='admin')return respond(res,200,core.saveSettings(await body(req)));
  if(method==='POST'&&pathname==='/api/reset-collected'&&role==='admin'){const input=await body(req);if(input.confirmation!=='清空全部采集数据')throw Error('请先确认清空范围');return respond(res,200,core.resetCollected());}
  if(method==='POST'&&pathname==='/api/secret'&&role==='admin'){const input=await body(req);core.setSecret(input.key,input.value);if(input.key==='deepseekKey'&&input.value)enqueuePending();return respond(res,200,core.publicSettings());}
  if(method==='POST'&&pathname==='/api/reply-test'&&role==='admin')return respond(res,200,await require('./reply-test.cjs').replyTest(core,await body(req)));
  if(method==='POST'&&pathname==='/api/ai/test'&&role==='admin'){const result=await ai.call(core,'只输出 JSON：{"ok":true}。这是连接测试，不回答其他问题。','返回 JSON 连接测试结果');return respond(res,200,result);}
  if(method==='POST'&&pathname==='/api/notify/test'&&role==='admin'){const result=await sendPush('工程获客工作台测试提醒','这是一条工作台连接测试消息。收到后即可确认微信提醒通道可用。');core.event('alert','微信测试提醒请求已提交；请在手机微信查看');return respond(res,200,result);}
  if(method==='POST'&&pathname==='/api/leads'&&role){const input=await body(req),result=core.ingest(input);if(result.created||result.updated||input.recheck===true)classificationQueue.add(result.lead.id);return respond(res,200,result);}
  if(method==='POST'&&pathname.startsWith('/api/classify/')&&role==='admin'){const lead=await ai.classify(core,pathname.split('/').at(-1));return respond(res,200,lead);}
  if(method==='POST'&&pathname.startsWith('/api/test-one/')&&role==='admin')return respond(res,200,core.startSingleTest(pathname.split('/').at(-1)));
  if(method==='POST'&&pathname==='/api/test-stop'&&role==='admin'){core.stopSingleTest();return respond(res,200,{ok:true});}
  if(method==='POST'&&pathname.startsWith('/api/queue/')&&role==='admin'){const leadId=pathname.split('/').at(-1),lead=core.rowLead(leadId);if(!lead||lead.status!=='待触达')throw Error('只有待触达线索可进入队列');if(!core.settings().firstMessage)throw Error('请填写首信话术');const followed=core.tasks().some(t=>t.lead_id===leadId&&t.kind==='关注'&&t.status==='已完成');const task=core.createTask(leadId,followed?'首信':'关注',followed?core.settings().firstMessage:'');if(!task)throw Error('该客户已有有效任务，请先核对任务状态');return respond(res,200,task);}
  if(method==='POST'&&pathname.startsWith('/api/handoff/')&&role==='admin'){await notify(pathname.split('/').at(-1),'人工指定接管');return respond(res,200,{ok:true});}
  if(method==='POST'&&pathname.startsWith('/api/review-task/')&&role==='admin'){const input=await body(req);return respond(res,200,core.reviewTask(pathname.split('/').at(-1),input.decision));}
  if(method==='GET'&&pathname==='/api/extension/settings'&&role==='extension'){const s=core.settings();return respond(res,200,{account:s.account,keywords:s.keywords,seedUrls:s.seedUrls,videoDays:s.videoDays,autoScan:s.autoScan,scanHours:s.scanHours,autoOutreach:s.autoOutreach,autoReply:s.autoReply,outreachPaused:core.outreachPauseState()});}
  if(method==='POST'&&pathname==='/api/extension/session-identity'&&role==='extension'){
    const input=await body(req);
    // A manually confirmed first message can complete without the extension
    // having persisted its chat session. Reconstruct that identity from the
    // stable profile URL so reply monitoring can resume after a reload.
    const lead=input.id
      ? core.rowLead(input.id)
      : core.db.prepare("SELECT l.* FROM leads l JOIN tasks t ON t.lead_id=l.id WHERE l.profile_url=? AND t.kind='首信' AND t.status='已完成' ORDER BY t.updated_at DESC LIMIT 1").get(input.profileUrl);
    const valid=lead?.profile_url===input.profileUrl;
    return respond(res,200,{id:valid?lead.id:null,name:valid?lead.name:null,account:valid?lead.account:null});
  }
  if(method==='POST'&&pathname==='/api/extension/lease'&&role==='extension'){
    const input=await body(req);let video='';
    if(input.video){const url=require('./scan-store.cjs').canonical(input.video.url),since=String(input.video.since||'');if(!url||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(since)||!Number.isFinite(Date.parse(since)))throw Error('当前视频任务范围无效');video={url,since};}
    return respond(res,200,{task:core.lease(String(input.account||''),video,input.repliesOnly===true)});
  }
  if(method==='POST'&&pathname==='/api/extension/check'&&role==='extension'){const input=await body(req);return respond(res,200,core.checkTask(String(input.id||'')));}
  if(method==='POST'&&pathname==='/api/extension/complete'&&role==='extension'){
    const input=await body(req),task=core.rowTask(input.id);if(!task)throw Error('任务不存在');
    const done=core.finishTask(input.id,input.status,input.reason);
    if(input.code==='DAILY_LIMIT'||input.code==='RATE_LIMIT'){
      core.pauseOutreach(input.reason||'平台提示发送过于频繁，今天停止自动发送，明天恢复',input.code);
    }
    if(done.status==='已完成'&&done.kind==='首信'){
      core.addMessage({leadId:done.lead_id,role:'assistant',text:done.text,platformId:String(input.platformId||done.id)});
    }
    if(done.status==='已完成'&&done.kind.startsWith('AI回复')){
      core.addMessage({leadId:done.lead_id,role:'assistant',text:done.text,platformId:String(input.platformId||done.id)});
      await require('./reply-progress.cjs').afterReply(core,done.lead_id,notify);
    }
    if(['待核对','失败'].includes(done.status)&&done.kind.startsWith('AI回复'))core.event('replyReview','AI 回复结果待自动确认 '+done.id);
    return respond(res,200,done);
  }
  if(method==='POST'&&pathname==='/api/extension/message'&&role==='extension'){
    // Resolve stale send results before deciding whether a reply is active.
    // This keeps a five-minute auto-confirmed reply from blocking or being
    // mistaken for an active send when the customer writes again.
    core.autoCompleteExpiredReviews();
    const input=await body(req),lead=core.rowLead(input.leadId);
    if(!lead||lead.profile_url!==input.profileUrl)throw Error('会话身份与线索不一致');
    const added=core.addMessage({leadId:lead.id,role:'customer',text:input.text,platformId:input.platformId});
    if(added.created&&lead.status!=='人工接管'){
      if(core.activeReply(lead.id))await notify(lead.id,'客户在 AI 正在发送时又发来新消息，请人工核对');
      else {
        core.cancelQueuedReplies(lead.id);
        const anchor=core.messages(lead.id).filter(x=>x.role==='customer').at(-1)?.id;
        try{
          const plan=await ai.planReply(core,lead.id);
          const latest=core.messages(lead.id).filter(x=>x.role==='customer').at(-1)?.id;
          if(latest!==anchor||core.rowLead(lead.id).status==='人工接管')return respond(res,200,{...added,skipped:'客户又发来新消息，旧回复未入队'});
          if(plan.handoff)await notify(lead.id,plan.reason);
          else core.createTask(lead.id,`AI回复${core.messages(lead.id).filter(x=>x.role==='assistant').length+1}`,plan.reply);
        }catch(e){await notify(lead.id,`AI 无法可靠回复：${e.message}`);}
      }
    }
    return respond(res,200,added);
  }
  return respond(res,404,{error:'接口不存在'});
}
const server=http.createServer(async(req,res)=>{
  try{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(!pathname.startsWith('/api/'))return staticFile(req,res);
    const role=authorize(req);if(!role)return respond(res,401,{error:'访问令牌无效'});guardOrigin(req,role);
    await route(req,res,pathname,role);
  }catch(e){textError(res,e);}
});
server.on('listening',()=>{
  const sweep=()=>{try{core.autoCompleteExpiredReviews();}catch(error){console.error('任务自动核对异常',error.message);}};
  sweep();
  const timer=setInterval(sweep,1000);
  timer.unref();
  server.once('close',()=>clearInterval(timer));
});
if(require.main===module)server.listen(port,'127.0.0.1',()=>{console.log(`工程获客工作台 http://127.0.0.1:${port}/`);console.log('管理员登录凭据仅在本机 data/credentials.json 中查看。');console.log('只监听本机。按 Ctrl+C 停止。');enqueuePending();});
module.exports={server,core,credentials,notify};
