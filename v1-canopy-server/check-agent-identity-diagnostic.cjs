'use strict';
// VM-only transport checks. Every platform/backend response is an offline mock.
const assert=require('node:assert/strict'),path=require('node:path'),vm=require('node:vm');
const {makeRuntime,until,pause}=require('./tests/agent-plugin/mock-runtime.cjs');
const extension=path.resolve(process.env.RX_AGENT_EXTENSION||path.join(__dirname,'dist/canopy-agent'));
const envelope=(module,message)=>({rxAgent:1,module,message});
async function command(r,module,message){const result=await r.message(envelope(module,message));assert.equal(result.responses.length,1);return result.value}
async function fixture(){
 const r=makeRuntime(extension);await until(()=>vm.runInContext('!!globalThis.RXAgentReady',r.context),'bootstrap');
 await vm.runInContext('globalThis.RXAgentReady',r.context);await vm.runInContext('RXAgent.boot',r.context);await pause(20);
 const paired=await command(r,'control',{type:'pair',base:'http://127.0.0.1:18991',code:'123456789012',deviceMark:'离线身份诊断'});assert(!paired.error,JSON.stringify(paired));return r;
}
(async()=>{
 const safe={identityVersion:1,identityReason:'header_replaced',bindingSource:'profileNameAvatar',bindingPresent:true,bindingClicked:true,bindingInvalidated:true,bindingMaterialized:true,operationActive:false,operationMatches:true,routeMatchesTarget:true,ownerNodeMatches:true,profileImageNodeMatches:true,layerNodeMatches:true,titleNodeMatches:false,headerNodeMatches:false,headerImageNodeMatches:false,profileAssetKnown:true,headerAssetKnown:true,assetsMatch:true,headerProfilesTargetMatch:false,ownerTitleCount:1,matchingOwnerCount:1,userInfoCount:1,profileImageCount:1,headerImageCount:1,headerProfileCount:0,interactiveEditorCount:1};
 for(const transport of ['receipt','error']){
  const r=await fixture(),diagnostic={...safe,customerName:'PRIVATE_NAME',profileUrl:'PRIVATE_PROFILE',messageText:'PRIVATE_BODY',avatarAsset:'PRIVATE_ASSET',token:'PRIVATE_TOKEN',receiptRows:-1,expectedLength:'PRIVATE_LENGTH'};
  r.setDomHandler(async(_id,m)=>m.type==='RX_SEND'?(transport==='receipt'?{data:{status:'failed',attempted:false,error:'离线身份失效',diagnostic}}:{error:'离线身份失效',diagnostic,stage:'conversation_identity'}):m.type==='RX_READ_CONVERSATION'?{data:{profileUrl:r.task.profileUrl,name:r.task.name,messages:[],orderVerified:true}}:{data:{opened:true}});
  const response=await command(r,'reception',{type:'execute',taskId:r.task.id});
  assert.equal(!!response.error,transport==='error');
  const saved=r.stored['reception:lastDiagnostic'];assert.equal(saved.openStage,'conversation_identity');assert.deepEqual(saved.details,safe);
  assert(!JSON.stringify(r.stored).includes('PRIVATE_'),'Only structural identity fields may persist');
  assert.equal(r.stored['reception:running'],false);
  assert(!r.calls.some(c=>c.kind==='debugger-command'||c.kind==='dom'&&c.message.type==='RX_TYPE_TASK_EDITOR'));
  const results=r.calls.filter(c=>c.endpoint==='/api/outreach/result');assert.equal(results.length,1);
  if(transport==='receipt'){assert.equal(results[0].body.status,'failed');assert.equal(results[0].body.attempted,false)}
  console.log('PASS identity diagnostic '+transport+' retains structural proof and drops private fields');
 }
 const r=await fixture();r.setDomHandler(async(_id,m)=>m.type==='RX_SEND'?{data:{status:'failed',attempted:false,error:'离线诊断过滤',diagnostic:{identityVersion:1,identityReason:'PRIVATE_REASON',bindingSource:'PRIVATE_SOURCE',ownerTitleCount:-2,profileImageCount:1e9,headerImageCount:1.5,bindingPresent:'PRIVATE_BOOL'}}}:m.type==='RX_READ_CONVERSATION'?{data:{profileUrl:r.task.profileUrl,name:r.task.name,messages:[],orderVerified:true}}:{data:{opened:true}});
 await command(r,'reception',{type:'execute',taskId:r.task.id});assert.deepEqual(r.stored['reception:lastDiagnostic'].details,{identityVersion:1});assert(!JSON.stringify(r.stored).includes('PRIVATE_'));
 console.log('PASS identity enums, integer bounds and boolean types are allowlisted');
 console.log('PASS 3 identity diagnostic transport checks (no real network, typing or sending)');
})().catch(error=>{console.error(error);process.exitCode=1});
