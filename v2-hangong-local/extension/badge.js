'use strict';
(()=>{
  if(document.getElementById('engineering-leads-status'))return;
  const host=document.createElement('div');host.id='engineering-leads-status';
  host.style.cssText='position:fixed!important;left:16px!important;bottom:20px!important;z-index:2147483647!important;display:block!important;';
  const shadow=host.attachShadow({mode:'closed'});
  shadow.innerHTML=`<style>:host{all:initial}section{font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;background:#17384b;color:#fff;border:1px solid #698391;border-radius:10px;padding:10px 14px;box-shadow:0 3px 16px #0004;max-width:250px}header{font-size:12px;color:#cadde6;margin-bottom:5px}main{display:flex;align-items:center;gap:8px;font-weight:600}i{width:9px;height:9px;border-radius:50%;background:#94a3b8;flex:none}small{display:block;color:#cadde6;margin-top:4px;font-size:11px;overflow-wrap:anywhere}</style><section aria-label="工程获客插件状态"><header></header><main role="status"><i></i><span>正在检查连接…</span></main><small></small></section>`;
  shadow.querySelector('header').textContent=`工程获客助手 · v${chrome.runtime.getManifest().version}`;
  document.documentElement.appendChild(host);
  const colors={running:'#4ade80',idle:'#38bdf8',paused:'#fbbf24',disconnected:'#fb7185'};
  function render(state,label,detail){shadow.querySelector('i').style.background=colors[state]||colors.disconnected;shadow.querySelector('span').textContent=label;shadow.querySelector('small').textContent=detail;}
  const scan=document.createElement('button');
  scan.type='button';scan.textContent='立即扫描';scan.hidden=true;
  scan.style.cssText='margin-top:6px;padding:3px 8px;cursor:pointer';
  shadow.querySelector('section').appendChild(scan);
  scan.onclick=async event=>{
    if(!event.isTrusted)return;
    scan.hidden=true;
    render('running','正在启动扫描','正在检查重点账号和关键词');
    try{
      const result=await chrome.runtime.sendMessage({type:'scan'});
      if(!result?.ok)render('paused','扫描未启动或已中断',result?.error||'请打开插件查看详情');
      else await update();
    }catch(error){render('disconnected','无法启动扫描',error.message);}
  };
  let checking=false;
  async function update(){
    if(checking)return;checking=true;
    try{
      const result=await Promise.race([chrome.runtime.sendMessage({type:'runtimeStatus'}),new Promise((_,reject)=>setTimeout(()=>reject(Error('状态读取超时')),7000))]);
      if(!result?.state)throw Error(result?.error||'无法读取运行状态');
      scan.hidden=!result.canScan||!!globalThis.__ENGINEERING_CAPTURE_ACTIVE__;
      if(result.state!=='disconnected'&&globalThis.__ENGINEERING_CAPTURE_ACTIVE__)render('running','运行中',globalThis.__ENGINEERING_CAPTURE_PROGRESS__||'正在采集当前页面评论');
      else render(result.state,result.label,result.detail);
    }catch(error){scan.hidden=true;render('disconnected','未连接',chrome.runtime?.id?error.message:'插件已更新，请刷新抖音网页');}
    finally{checking=false;}
  }
  const whenVisible=()=>{if(!document.hidden)update();};
  whenVisible();setInterval(whenVisible,8000);document.addEventListener('visibilitychange',whenVisible);
})();
