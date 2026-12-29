'use strict';
document.getElementById('version').textContent='插件版本 v'+chrome.runtime.getManifest().version;
const token=document.getElementById('token');
const status=document.getElementById('status');
const toggle=document.getElementById('runToggle');
const capture=document.getElementById('capture');
const scan=document.getElementById('scan');
const selected=document.createElement('p');status.after(selected);
const restoreTarget=document.getElementById('restoreTarget');
chrome.storage.local.get(null,values=>{
  const sessions=new Map();
  for(const session of Object.values(values.sessions||{}))sessions.set(session.profileUrl,session);
  for(const [key,session] of Object.entries(values))if(key.startsWith('chat:'))sessions.set(session.profileUrl,session);
  for(const [url,session] of sessions){
    const option=document.createElement('option');option.value=url;option.textContent=session.name||url;
    restoreTarget.appendChild(option);
  }
  document.getElementById('restorePanel').hidden=!sessions.size;
});
document.getElementById('restoreChat').onclick=async()=>{
  try{
    const result=await chrome.runtime.sendMessage({type:'restoreChat',profileUrl:restoreTarget.value});
    status.textContent=result?.restored?'会话已打开，正在监听客户回复':result?.error||'会话恢复失败';
  }catch(error){status.textContent=error.message;}
};
async function showWatches(){
  try{
    const report=await chrome.runtime.sendMessage({type:'watchCounts'});
    document.getElementById('watchStatus').textContent=report?.ok?
      `正在监听 ${report.watches} 个会话，另有 ${report.unwatched} 个保存的会话未检测到监听。可在高级工具逐个恢复。`:'暂时无法核实监听状态';
  }catch{}
}
void showWatches();setInterval(showWatches,5000);
let stopped=false;
function showKeywords(words){selected.textContent=words?.length?`本轮分组抽查：${words.join('、')}`:'本轮尚未抽取关键词';}
function showPause(paused){
  stopped=paused===true;
  toggle.textContent=stopped?'继续运行':'停止运行';
  toggle.classList.toggle('secondary',!stopped);
  capture.disabled=stopped;scan.disabled=stopped;
  if(stopped)status.textContent='已手动停止：扫描和自动任务暂停';
}
chrome.storage.local.get(['token','scanStatus','selectedKeywords','stopped'],x=>{
  token.value=x.token||'';
  showPause(x.stopped);
  if(!stopped)status.textContent=x.scanStatus||(x.token?'已保存本机令牌':'尚未连接');
  showKeywords(x.selectedKeywords);
  if(!stopped&&x.scanStatus?.startsWith('正在'))chrome.runtime.sendMessage({type:'scanState'}).then(result=>{
    if(result?.ok&&!result.scanning&&!stopped){status.textContent='上次扫描已中断。中断前：'+x.scanStatus;}
  }).catch(()=>{});
});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes.stopped)showPause(changes.stopped.newValue);
  if(changes.scanStatus&&!stopped)status.textContent=changes.scanStatus.newValue||'';
  if(changes.selectedKeywords)showKeywords(changes.selectedKeywords.newValue);
});
toggle.onclick=async()=>{
  toggle.disabled=true;
  try{
    const result=await chrome.runtime.sendMessage({type:stopped?'resume':'stop'});
    if(!result?.ok)throw Error(result?.error||'状态切换失败');
    showPause(result.stopped);
    if(!stopped)status.textContent='已恢复运行';
  }catch(e){status.textContent=`操作失败：${e.message}`;}
  finally{toggle.disabled=false;}
};
document.getElementById('save').onclick=async()=>{
  try{
    await chrome.storage.local.set({token:token.value.trim()});
    const result=await chrome.runtime.sendMessage({type:'check'});
    status.textContent=result?.ok?'已连接本地工作台':result?.error||'连接失败';
    if(result?.ok&&!stopped)chrome.runtime.sendMessage({type:'poll'}).catch(()=>{});
  }catch(e){status.textContent=`连接失败：${e.message}`;}
};
capture.onclick=async()=>{
  if(stopped)return;
  status.textContent='采集中…';
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!tab?.url?.includes('douyin.com')){status.textContent='请先打开抖音评论页';return;}
  try{
    const result=await chrome.tabs.sendMessage(tab.id,{type:'captureDeep'});
    if(!stopped)status.textContent=result?.error||`已识别 ${result.found} 条，新增 ${result.created} 条。${result.complete?'已到评论区底部。':`采集未完成：${result.reason||'请核对页面'}`} 请到工作台查看。`;
  }catch(e){if(!stopped)status.textContent=`采集失败：${e.message}`;}
};
scan.onclick=async()=>{
  if(stopped)return;
  status.textContent='正在按关键词查找视频…';
  try{
    const result=await chrome.runtime.sendMessage({type:'scan'});
    if(!stopped)status.textContent=result?.error||`已检查 ${result.videos} 个视频（重点账号/指定视频 ${result.seedVideos||0} 个，搜索关键词 ${result.keywordVideos||0} 个；部分采集 ${result.partial||0} 个），识别 ${result.found} 条评论，新增 ${result.created} 条。跳过 ${result.skipped} 个近期已查；超期 ${result.expired} 个；不相关 ${result.irrelevant||0} 个；日期待核实 ${result.unknown} 个；失败 ${result.failed} 个。`;
  }catch(e){if(!stopped)status.textContent=`扫描失败：${e.message}`;}
};

document.getElementById('diagnoseChat').onclick=async()=>{
 try{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});if(!tab?.url?.startsWith('https://www.douyin.com/user/'))throw Error('请先打开客户主页及私信窗口');const r=await chrome.tabs.sendMessage(tab.id,{type:'diagnoseChat'});status.textContent=r?.recognized?`已识别${r.modern?'新版':'旧版'}聊天框；本次未输入或发送消息`:'未识别唯一聊天框，请打开私信窗口或刷新页面';}catch(e){status.textContent=e.message;}
};
