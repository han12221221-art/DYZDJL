'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');

async function isolated(t){
  const root=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(root,'hangong-http-'));
  const src=path.resolve(__dirname,'..');
  // Copy program files individually. The server must create its own empty data directory.
  const files=[...fs.readdirSync(src).filter(x=>x.endsWith('.cjs')),
    'package.json','web/index.html','extension/keywords.js'];
  for(const name of files){
    fs.mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});
    fs.copyFileSync(path.join(src,name),path.join(dir,name));
  }
  const {server,credentials,core}=require(path.join(dir,'server.cjs'));
  t.after(async()=>{
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    core.close();
    if(path.dirname(fs.realpathSync(dir))!==root||!path.basename(dir).startsWith('hangong-http-'))throw Error('unexpected fixture path');
    fs.rmSync(dir,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(role,url,data,expected=200)=>{
    const response=await fetch(base+'/api/'+url,{
      method:data===undefined?'GET':'POST',
      headers:{Authorization:'Bearer '+credentials[role],'Content-Type':'application/json'},
      body:JSON.stringify(data)
    });
    const json=await response.json();
    assert.equal(response.status,expected,url+' '+(json.error||''));
    return json;
  };
  core.saveSettings({firstMessage:'模拟首信',service:'本地测试',autoOutreach:true,sendFrom:'00:00',sendTo:'23:59'});
  const url='https://www.douyin.com/video/123456';
  const makeTask=()=>{
    const l=core.ingest({name:'演示',comment:'模拟评论',profileUrl:'https://www.douyin.com/user/demo',
      videoUrl:url,videoTime:'今天',commentTime:'今天'}).lead;
    core.updateLead(l.id,'待触达',87,'测试');
    const task=core.createTask(l.id,'首信',core.settings().firstMessage);
    core.db.prepare("UPDATE tasks SET status='执行中',lease_until=? WHERE id=?").run(new Date(Date.now()+90000).toISOString(),task.id);
    return task;
  };
  return {core,base,url,makeTask,request};
}

test('本机接口核对插件版本和运行状态，旧插件不能领取任务',async t=>{
  const {base,request}=await isolated(t);
  const version=require('../package.json').version;
  assert.equal(require('../extension/manifest.json').version,version);
  const page=await (await fetch(base+'/')).text();
  assert.ok(page.includes('v'+version));
  assert.equal((await request('admin','state')).runtime.online,false);
  const beat=await request('extension','extension/heartbeat',{version,watches:2,unwatched:1});
  assert.equal(beat.version,version);
  const {runtime}=await request('admin','state');
  assert.equal(runtime.online,true);assert.equal(runtime.watches,2);assert.equal(runtime.unwatched,1);
  await request('extension','extension/lease',{version:'0.2.40'},400);
  assert.equal((await request('extension','extension/lease',{version})).task,null);
});
test('限流回执、核对超时及首信筛选在视频与工作台接口保持一致',async t=>{
  const {core,url,request,makeTask}=await isolated(t);
  const {id,lead_id}=makeTask();
  const result=await request('extension','extension/complete',{id,code:'RATE_LIMIT',attempted:true,status:'待执行',reason:'频率限制'});
  assert.equal(result.status,'待核对');
  const progress=()=>request('extension','scan/video-progress',{url});
  assert.equal((await progress()).outreachReviewPending,1);
  core.db.prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(new Date(Date.now()-301000).toISOString(),id);
  const data=await progress();
  assert.equal(data.outreachPaused.code,'RATE_LIMIT');
  assert.equal(data.firstMessagesDone,0);assert.equal(data.firstMessagesUnknown,1);
  assert.equal(data.outreachPending,0);assert.equal(core.messages(lead_id).length,0);
  const state=await request('admin','state?tasks=unverified');
  assert.equal(state.tasks[0].delivery,'未核实');
  assert.equal(state.counts.first['未核实'],1);
  await request('admin','review-task/'+id,{decision:'确认未发送',firstMessage:'过期话术'},400);
  assert.equal(core.rowTask(id).status,'未核实');
  await request('admin','review-task/'+id,{decision:'取消'});
  assert.equal(core.rowLead(lead_id).status,'人工接管');
});
test('人工接管时晚到的真实回显只保留一份会话记录，不恢复自动接待',async t=>{
  const {core,url,request,makeTask}=await isolated(t);
  const {id,lead_id}=makeTask();
  await request('admin','handoff/'+lead_id,{});
  const receipt={id,status:'已完成',platformId:'demo-1'};
  await request('extension','extension/complete',receipt);
  await request('extension','extension/complete',receipt,400);
  const progress=await request('extension','scan/video-progress',{url});
  assert.equal(progress.firstMessagesDone,1);assert.equal(progress.firstMessagesUnknown,0);
  const l=core.rowLead(lead_id);
  await request('extension','extension/message',{leadId:l.id,profileUrl:l.profile_url,text:'模拟回复',platformId:'demo-2'});
  assert.equal(core.rowLead(l.id).status,'人工接管');
  assert.deepEqual(core.messages(l.id).map(x=>x.role).sort(),['assistant','customer']);
  assert.equal(core.aiReplyCount(l.id),0);assert.equal(core.tasks().length,1);
});
