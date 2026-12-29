'use strict';
const {version}=require('./package.json');
const clean=x=>typeof x==='string'?x.trim().slice(0,160):'';
function runtimeStatus(core,clock=Date.now){
  let latest=null;
  const lastVideo=core.db.prepare("SELECT created_at FROM events WHERE type='videoScan' ORDER BY created_at DESC LIMIT 1");
  function receive(data){
    const at=clock();
    latest={at,version:clean(data.version),stopped:data.stopped===true,scanning:data.scanning===true,
      busy:data.busy===true,detail:clean(data.detail),error:clean(data.error),
      lastStart:Number.isFinite(data.lastStart)&&data.lastStart<=at?data.lastStart:0,
      watches:Math.max(0,Math.floor(Number(data.watches)||0)),unwatched:Math.max(0,Math.floor(Number(data.unwatched)||0))};
    return {ok:true,version};
  }
  function read(){
    const settings=core.settings(),at=clock();
    const lastVideoAt=lastVideo.get()?.created_at||null;
    const next=latest?.lastStart?latest.lastStart+settings.scanHours*3600000:null;
    const online=!!latest&&at-latest.at<=90000;
    let status='待命';
    if(!online)status=latest?'插件离线':'未收到插件心跳';
    else if(latest.version!==version)status='插件版本不匹配';
    else if(latest.stopped)status='插件已手动停止';
    else if(core.outreachPauseState())status='平台限制，发送已暂停';
    else if(latest.error)status='运行异常';
    else if(latest.scanning)status='正在采集';
    else if(latest.busy)status='正在处理任务';
    else if(!settings.autoScan)status='定时采集关闭';
    else if(next&&at-next>90000)status='扫描已逾期';
    else if(!next||next<=at)status='等待定时检查';
    return {...(latest||{}),online,status,lastVideoAt,nextScanAt:settings.autoScan?next:null,serverVersion:version};
  }
  return {receive,read};
}
module.exports={runtimeStatus};
