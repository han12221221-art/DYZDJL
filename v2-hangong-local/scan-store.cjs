'use strict';
const {createHash}=require('node:crypto');
const {parseDate,timeFilter}=require('./comment-time.cjs');
const canonical=value=>{try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='www.douyin.com'&&/^\/video\/\d+\/?$/.test(u.pathname)?u.origin+u.pathname.replace(/\/$/,''):'';}catch{return '';}};
function createScanStore(core){
 const key=url=>'videoScan:'+createHash('sha256').update(url).digest('hex');
 const sourceKind=source=>/^(案例|日常|技术|本地)(?:：|$)/.test(String(source||''))?'keyword':'seed';
 const useful=url=>core.db.prepare("SELECT count(*) n FROM lead_visibility WHERE video_url=? AND effective_status IN ('待触达','合作候选','已发首信','人工接管')").get(url).n;
const policy=()=>JSON.stringify(["comment-score-v2",core.settings().mechanicalLexicon,core.settings().civilLexicon,core.settings().commentScoringRules,core.settings().outsideSichuanZero,core.settings().minScore,core.settings().videoDays,core.settings().commentDays,core.settings().service]);
 const recheckDays=kind=>kind==='keyword'?core.settings().keywordRecheckDays:core.settings().seedRecheckDays;
 function history(){const settings=core.settings();return core.db.prepare("SELECT value FROM kv WHERE key LIKE 'videoScan:%'").all().map(x=>JSON.parse(x.value)).map(x=>({...x,useful:useful(x.url),nextCheckAt:x.workflow==='处理中'?null:new Date(Date.parse(x.lastAt)+(sourceKind(x.source)==='keyword'?settings.keywordRecheckDays:settings.seedRecheckDays)*86400000).toISOString()})).sort((a,b)=>b.lastAt.localeCompare(a.lastAt)).slice(0,200);}
 function plan(candidates,clock=Date.now()){
  if(!Array.isArray(candidates))throw Error('视频候选格式无效');
  const unique=new Map();let skipped=0;for(const c of candidates.slice(0,1000)){
   const url=canonical(c.url),source=String(c.source||'').slice(0,500);if(!url)continue;
   const prior=core.getKv(key(url)),kind=sourceKind(source);
   const lastAt=prior?.lastBySource?.[kind]||(prior&&sourceKind(prior.source)===kind?prior.lastAt:null);
   const days=recheckDays(kind);
   if(lastAt&&clock-Date.parse(lastAt)<days*86400000){skipped++;continue;}
   if(!unique.has(url))unique.set(url,{url,source,recheck:!!prior});
  }
  const eligible=[];
  for(const c of unique.values()){
   const prior=core.getKv(key(c.url)),good=useful(c.url);
   eligible.push({...c,priority:prior?good?1:2:0});
  }
  const out=[];for(const priority of [0,1,2]){const groups=new Map();for(const c of eligible.filter(x=>x.priority===priority)){if(!groups.has(c.source))groups.set(c.source,[]);groups.get(c.source).push(c);}while([...groups.values()].some(x=>x.length)){for(const list of groups.values())if(list.length)out.push(list.shift());}}
  return {candidates:out.slice(0,60),skipped};
 }
 function report(input){
  const url=canonical(input.url);if(!url)throw Error('视频链接无效');
  const prior=core.getKv(key(url))||{},num=x=>Math.max(0,Math.min(100000,Number(x)||0));
  const visitId=input.visitId||'';
  const workflow=input.workflow;
  if(workflow&&!['处理中','处理完成'].includes(workflow))throw Error('无效视频处理状态');
  if(workflow&&(!visitId||!Number.isFinite(Date.parse(visitId))))throw Error('视频处理缺少有效批次时间');
  const sameVisit=!!visitId&&prior.visitId===visitId;
  if(sameVisit&&(prior.workflow==='处理完成'||workflow===prior.workflow))return prior;
  const source=String(input.source||prior.source||'').slice(0,500),lastAt=new Date().toISOString();
  const row={url,source,title:String(input.title||prior.title||'').slice(0,500),published:parseDate(input.published)||prior.published||'',status:['已采集','部分采集','超期','待核实','失败','不相关'].includes(input.status)?input.status:'失败',reason:String(input.reason||'').slice(0,500),found:num(input.found),created:num(input.created),visits:(prior.visits||0)+(sameVisit?0:1),totalCreated:(prior.totalCreated||0)+(sameVisit?0:num(input.created)),lastAt,lastBySource:{...prior.lastBySource,[sourceKind(source)]:lastAt},policy:policy()};
  if(workflow){
    Object.assign(row,{visitId,workflow,rounds:num(input.rounds),expanded:num(input.expanded),switched:num(input.switched),skipped:num(input.skipped)});
    if(input.resultVersion===41)Object.assign(row,{resultVersion:41,firstMessagesDone:num(input.firstMessagesDone),firstMessagesUnknown:num(input.firstMessagesUnknown)});
  }
  core.putKv(key(url),row);core.event('videoScan',`${row.status} 新增${row.created} ${row.reason} ${url}`);return row;
 }
 function check(meta){const gate=timeFilter({comment_date:parseDate(meta.published)},core.settings().videoDays);if(gate.pass){const relevant=require('./video-relevance.cjs').relevance(meta.title);if(!relevant.pass)return {...relevant,published:parseDate(meta.published)};}return {...gate,published:parseDate(meta.published),reason:gate.reason?.replace('评论','视频')};}
 return {plan,report,history,check};
}
module.exports={createScanStore,canonical};
