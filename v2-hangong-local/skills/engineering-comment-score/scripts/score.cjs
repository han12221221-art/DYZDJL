'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const args=process.argv.slice(2);
const projectIndex=args.indexOf('--project');
if(projectIndex>=0&&!args[projectIndex+1])throw Error('--project 需要工作台目录');
const root=projectIndex>=0?path.resolve(args[projectIndex+1]):path.resolve(__dirname,'../../..');
if(!fs.existsSync(path.join(root,'comment-score.cjs')))throw Error('未找到工作台源码；请用 --project 指定工作台目录');
const input=JSON.parse(fs.readFileSync(0,'utf8'));
if(!input||typeof input.comment!=='string')throw Error('输入需包含 comment 文本');
const db=new DatabaseSync(path.join(root,'data','leads.sqlite'),{readOnly:true});
let settings;
try{settings=JSON.parse(db.prepare("SELECT value FROM kv WHERE key='settings'").get()?.value||'{}');}
finally{db.close();}
const {scoreComment}=require(path.join(root,'comment-score.cjs'));
const {parseDate}=require(path.join(root,'comment-time.cjs'));
const lead={comment:input.comment,ip:input.ip||'',comment_date:parseDate(input.commentTime||''),comment_likes:input.likes??null,comment_replies:input.replies??null};
const result=scoreComment(lead,settings.commentScoringRules,new Date(),settings);
process.stdout.write(JSON.stringify({score:result.score,max:result.max,minScore:settings.minScore,meetsLocalThreshold:result.score>=settings.minScore,parts:result.parts,pureEmoji:result.pureEmoji},null,2)+'\n');
