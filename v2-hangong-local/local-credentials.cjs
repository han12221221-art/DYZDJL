'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');

const generate=()=>randomBytes(32).toString('hex');
function loadCredentials(directory) {
  const file=path.join(directory,'credentials.json');
  if(!fs.existsSync(file)){
    const fresh={admin:generate(),extension:generate()};
    fs.writeFileSync(file,JSON.stringify(fresh,null,2),{mode:0o600,flag:'wx'});
    return fresh;
  }
  let current;
  try {current=JSON.parse(fs.readFileSync(file,'utf8'));}
  catch {throw Error('本机凭据文件无法读取，请从可信备份恢复');}
  if(!current||typeof current.extension!=='string'||current.extension.length<24)
    throw Error('本机插件凭据无效，请从可信备份恢复');
  if(typeof current.admin!=='string'||current.admin.length<24||current.admin===current.extension){
    // Legacy installations stored a short shared admin password. Retain the paired browser.
    current.admin=generate();
    const temp=path.join(directory,'.credentials-'+randomBytes(8).toString('hex')+'.tmp');
    fs.writeFileSync(temp,JSON.stringify(current,null,2),{mode:0o600,flag:'wx'});
    fs.renameSync(temp,file);
  }
  return current;
}
module.exports={loadCredentials};
