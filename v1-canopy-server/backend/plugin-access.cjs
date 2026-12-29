'use strict';
const crypto = require('node:crypto');
const {ACCOUNT_BINDING}=require('./qualification.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const clean = (value,max=100) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const collectorPaths = new Set([
  '/api/plugin/keywords',
  '/cwApi/douyin/jieliu/round/start','/cwApi/douyin/jieliu/comment/batch',
  '/cwApi/douyin/jieliu/round/complete','/cwApi/douyin/jieliu/round/analyze',
  '/cwApi/douyin/jieliu/round/retry','/cwApi/douyin/jieliu/round/status',
  '/cwApi/douyin/jieliu/peer/users','/cwApi/douyin/jieliu/peer/report','/cwApi/plugin/heartbeat',
  '/cwApi/plugin/error','/cwApi/plugin/captcha-alert'
]);
const receptionPaths = new Set(['/api/outreach/queue','/api/outreach/claim',
  '/api/outreach/preflight','/api/outreach/result','/api/conversation/import',
  '/cwApi/plugin/heartbeat','/cwApi/plugin/error','/cwApi/plugin/captcha-alert']);

module.exports = function createPluginAccess({db,get,put,now,id,event}) {
  const clock = () => Date.parse(now());
  const rows = kind => db.prepare('SELECT value FROM records WHERE kind=?').all(kind).map(row=>JSON.parse(row.value));
  const attempts = new Map();
  function create(body) {
    const account=clean(body.account,80);
    if(!account)throw Error('请填写插件绑定的运营账号标记');
    const code='RX-'+crypto.randomBytes(9).toString('hex').toUpperCase(),key=digest(code);
    const row={id:key,account,createdAt:now(),expiresAt:new Date(clock()+10*60*1000).toISOString(),used:false};
    put('plugin_pairings',key,row);event('生成统一插件配对码',{account,expiresAt:row.expiresAt});
    return {code,account,expiresAt:row.expiresAt};
  }
  function redeem(body,remote='local') {
    const time=clock(),last=attempts.get(remote);
    const bucket=last&&time-last.start<10*60*1000?last:{start:time,count:0};
    attempts.set(remote,bucket);bucket.count++;
    if(attempts.size>2000)for(const [key,value] of attempts)if(time-value.start>=10*60*1000)attempts.delete(key);
    if(bucket.count>20)throw Error('配对尝试过于频繁，请稍后重试');
    const code=clean(body.code,80).toUpperCase(),deviceId=clean(body.deviceId,100),deviceMark=clean(body.deviceMark,100);
    if(!/^RX-[A-F0-9]{18}$/.test(code)||!deviceId||!/[A-Za-z0-9]/.test(deviceId))throw Error('配对码或设备标记无效');
    const key=digest(code),pair=get('plugin_pairings',key);
    if(!pair||pair.used||Date.parse(pair.expiresAt)<=time)throw Error('配对码无效、已使用或已过期，请在工作台重新生成');
    const expiresAt=new Date(time+30*24*60*60*1000).toISOString(),tokens={};
    db.exec('BEGIN IMMEDIATE');
    try {
      // The transaction also makes issuing both role credentials all-or-nothing.
      const current=get('plugin_pairings',key);
      if(!current||current.used||Date.parse(current.expiresAt)<=time)throw Error('配对码已失效');
      for(const role of ['collector','sixin']) {
        const token='rxp_'+crypto.randomBytes(32).toString('base64url');
        put('plugin_access_tokens',digest(token),{id:digest(token),grantId:key,role,account:pair.account,deviceId,deviceMark,issuedAt:now(),expiresAt,revoked:false});
        tokens[role==='collector'?'collectorToken':'sixinToken']=token;
      }
      put('plugin_pairings',key,{...pair,used:true,usedAt:now(),deviceId});
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error}
    event('统一插件配对成功',{account:pair.account,deviceId});
    return {account:pair.account,deviceId,expiresAt,...tokens};
  }
  function resolve(token) {
    if(typeof token!=='string'||!token.startsWith('rxp_')||token.length>100)return null;
    const record=get('plugin_access_tokens',digest(token));
    if(!record||record.revoked||Date.parse(record.expiresAt)<=clock())return null;
    return record;
  }
  function authorize(binding,path,body) {
    const allowed=binding.role==='collector'?collectorPaths:receptionPaths;
    if(!allowed.has(path))throw Error('此设备令牌无权访问该接口');
    if(path==='/cwApi/douyin/jieliu/comment/batch'&&binding.role==='collector'){body[ACCOUNT_BINDING]=binding.account;body.account=binding.account;body.deviceId=binding.deviceId;}
    if(path.startsWith('/cwApi/douyin/jieliu/peer/')){body.deviceId=binding.deviceId;body.account=binding.account;body[ACCOUNT_BINDING]=binding.account;}
    if(path.startsWith('/api/outreach/')||path==='/api/conversation/import') {
      if(clean(body.account,80)!==binding.account)throw Error('此设备令牌与运营账号不匹配');
    }
    if(path==='/cwApi/plugin/heartbeat') {
      body.deviceId=binding.deviceId;body.deviceMark=binding.account;
      body.instanceId=binding.role+':'+binding.deviceId;
    }
  }
  function list() {
    const devices=new Map();
    for(const token of rows('plugin_access_tokens')) {
      if(!devices.has(token.grantId))devices.set(token.grantId,{id:token.grantId,account:token.account,deviceId:token.deviceId,deviceMark:token.deviceMark,issuedAt:token.issuedAt,expiresAt:token.expiresAt,roles:[],revoked:true});
      const device=devices.get(token.grantId);device.roles.push(token.role);
      if(!token.revoked&&Date.parse(token.expiresAt)>clock())device.revoked=false;
    }
    return [...devices.values()].sort((a,b)=>b.issuedAt.localeCompare(a.issuedAt));
  }
  function revoke(body) {
    const grantId=clean(body.id,100);if(!grantId)throw Error('缺少设备授权标识');
    let count=0;
    for(const token of rows('plugin_access_tokens'))if(token.grantId===grantId&&!token.revoked){put('plugin_access_tokens',token.id,{...token,revoked:true,revokedAt:now()});count++}
    if(!count)throw Error('设备授权不存在或已失效');
    event('吊销统一插件设备授权',{id:grantId});return {revoked:count};
  }
  return {create,redeem,resolve,authorize,list,revoke};
};
