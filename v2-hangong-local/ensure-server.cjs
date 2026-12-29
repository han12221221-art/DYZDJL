'use strict';
const http=require('node:http');
const path=require('node:path');
const {spawn}=require('node:child_process');

function ready(){
  return new Promise(resolve=>{
    const req=http.get('http://127.0.0.1:4319/',res=>{
      let html='';
      res.on('data',chunk=>{if(html.length<4096)html+=chunk;});
      res.on('end',()=>resolve(res.statusCode===200&&html.includes('<title>工程获客工作台</title>')));
      res.on('error',()=>resolve(false));
    });
    req.setTimeout(2000,()=>req.destroy());
    req.on('error',()=>resolve(false));
  });
}

(async()=>{
  if(await ready())return;
  const child=spawn(process.execPath,[path.join(__dirname,'server.cjs')],{
    cwd:__dirname,detached:true,windowsHide:true,stdio:'ignore'
  });
  child.unref();
  for(let i=0;i<20;i++){
    await new Promise(resolve=>setTimeout(resolve,500));
    if(await ready())return;
  }
  throw Error('工作台未能在 4319 端口启动，请检查端口占用或 data 目录');
})().catch(error=>{console.error(error.message);process.exitCode=1;});
