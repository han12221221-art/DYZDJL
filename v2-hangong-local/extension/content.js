'use strict';
(()=>{
  if(globalThis.__ENGINEERING_LEADS__)return;globalThis.__ENGINEERING_LEADS__=true;
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  async function scanPause(ms){for(let n=0;n<ms;n+=500){if((await chrome.runtime.sendMessage({type:'isStopped'}))?.stopped)throw Error('插件已手动停止');if(blocked())throw Error('页面出现验证或操作限制，采集已暂停');await sleep(Math.min(500,ms-n));}}
  const progress=text=>{globalThis.__ENGINEERING_CAPTURE_PROGRESS__=text;return chrome.runtime.sendMessage({type:'scanProgress',text}).catch(()=>{});};
  const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const sameName=(a,b)=>clean(a).replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu,'')===clean(b).replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu,'');
  const cleanEditor=s=>clean(String(s||'').replace(/[\u200B-\u200D\uFEFF]/g,''));
  const visibleText=e=>e?(e.value??e.innerText??e.textContent??''):'';
  const editorText=e=>{const lines=[...(e.querySelectorAll?.('.ace-line')||[])];return lines.length?lines.map(n=>n.textContent).join('\n'):visibleText(e);};
  const cleanComment=s=>clean(s).replace(/\[\[([^\[\]]+)\]\]/g,'[$1]').replace(/\[\s*\]/g,'').replace(/(?:\s*作者赞过\s*)+$/,'').trim();
  const userUrl=value=>{try{const u=new URL(value,location.href);return u.hostname.endsWith('douyin.com')&&/^\/user\/[\w-]+\/?$/.test(u.pathname)?`https://www.douyin.com${u.pathname.replace(/\/$/,'')}`:'';}catch{return '';}};
  const point=e=>{const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};};
  const clickTarget=e=>{
    e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const p=point(e),hit=document.elementFromPoint(p.x,p.y);
    if(!hit||!(hit===e||e.contains(hit)))return {ok:false,error:'目标按钮被遮挡或位于可点击区域之外'};
    return {ok:true,point:p};
  };
  const unique=nodes=>[...new Set(nodes)].filter(visible);
  const buttons=(root,text)=>unique([...root.querySelectorAll('button,[role="button"]')].filter(e=>clean(e.textContent)===text));
  const dailyLimit=scope=>/今日(?:陌生人)?(?:私信|消息)(?:发送)?已达(?:上限|今日上限)|给陌生人发送消息已达到今日上限|明天再发送陌生人消息/.test(clean(visibleText(scope)));
  const rateLimit=scope=>/给陌生人发送消息过于频繁|发送消息过于频繁|请稍后再发送陌生人消息/.test(clean(visibleText(scope)));
  const blocked=()=>unique(document.querySelectorAll('[id*="captcha"],[class*="captcha"],[data-e2e="captcha"]')).length>0||/操作频繁|私信功能.*限制|发送失败/.test(unique(document.querySelectorAll('[role="alert"]')).map(e=>e.textContent).join(''));
  function platformLimit(){
    if(dailyLimit(document.body))return {ok:false,code:'DAILY_LIMIT',error:'平台提示今日陌生人私信已达上限，请明天再发送陌生人消息'};
    if(rateLimit(document.body))return {ok:false,code:'RATE_LIMIT',error:'平台提示陌生人消息发送过于频繁，请稍后再发送'};
    return null;
  }
  const sendRestriction=scope=>/对方设置了仅和他互关的人可发消息|仅和.{0,12}互关.{0,12}可发消息|暂无法给对方发送消息|你不在范围内|消息发送失败/.test(clean(visibleText(scope)));
  const strangerNotice=scope=>/对方回复或关注之前，只能发一条文字消息/.test(clean(visibleText(scope)));
  const chatUnavailableReason=portal=>{
    const editorCount=unique(portal?.querySelectorAll?.('[contenteditable="true"],textarea')||[]).length;
    const base=`消息面板已加载，可见编辑器 ${editorCount} 个`;
    if(editorCount===0&&strangerNotice(portal))return `${base}；平台显示陌生人首条消息提示，但当前未提供可见输入框`;
    return base;
  };
  const chat=()=>{
    const legacy=unique(document.querySelectorAll('[data-e2e="msg-input"] textarea,[data-e2e="msg-input"] [contenteditable="true"]'));
    // Modern editors also match msg-input. Their outer dialog includes the
    // conversation list, so it must never serve as the current chat scope.
    if(legacy.length===1&&!legacy[0].closest('#im-entry-vmok-popup-portal')){const editor=legacy[0],scope=editor.closest('.StackLayoutpagespageRoot,.StackLayoutpageslayer,[data-e2e="im-dialog"],[role="dialog"]');if(scope&&visible(scope))return {scope,editor};}
    // New Douyin messenger renders a contenteditable without msg-input in its portal.
    const portal=document.querySelector('#im-entry-vmok-popup-portal');
    if(!portal)return null;
    const editors=unique(portal.querySelectorAll('[contenteditable="true"],textarea'));
    if(editors.length!==1)return null;
    const editor=editors[0];let scope=editor.parentElement;
    while(scope&&scope!==portal){
      const headers=unique(scope.querySelectorAll('#ei-conversation-header-title-bar'));
      if(headers.length===1)return {scope,editor,modern:true,header:headers[0].parentElement};
      scope=scope.parentElement;
    }
    return null;
  };
  const messageBoxes=scope=>unique(scope.querySelectorAll('.messageMessageBoxmessageBox,[data-e2e="im-message"]'));
  const role=box=>{
    // The current Douyin messenger puts `messageMessageBoxisFromMe` on the
    // contentBox child rather than on the message box itself. Inspect the
    // message subtree so self messages do not get mistaken for customer
    // messages and incoming messages remain observable to the reply listener.
    const descendants=box.querySelectorAll?.('[class],[data-direction]')||[];
    const marker=[box.className,box.parentElement?.className,box.getAttribute?.('data-direction'),...Array.from(descendants).map(e=>`${e.className||''} ${e.getAttribute?.('data-direction')||''}`)].join(' ');
    if(/isfromme|isself|selfmessage|outgoing/i.test(marker))return 'self';
    if(/isSystemCardMessage|isFullRowCenterMessage|systemnormal/i.test(marker))return '';
    if(/incoming|receive|othermessage/i.test(marker))return 'customer';
    // New inbound text messages carry the sender avatar card. Keep
    // avatar-less platform greetings/system notices out of the customer
    // stream when the site omits an explicit direction marker.
    return box.querySelector?.('.commonIMAvataravatarContainer,[data-apm-action="个人页卡片"]') ? 'customer' : '';
  };
  function matchesChat(state,profileUrl,name){
    if(userUrl(location.href)!==profileUrl||!name)return false;
    const titles=state.modern?[...state.header.querySelectorAll('span,div')]:
      unique(state.scope.querySelectorAll('.StackLayoutStackChatHeadertitle,[data-e2e="chat-title"],[data-testid="chat-title"]'));
    return (state.modern||titles.length===1)&&titles.some(title=>sameName(title.textContent,name));
  }
  function commentText(node){
    if(!node)return '';
    const read=current=>{
      if(current.nodeType===Node.TEXT_NODE)return current.textContent;
      if(current.nodeType===Node.ELEMENT_NODE&&current.tagName==='IMG'){
        const alt=current.getAttribute('alt')||'';
        return !alt?'':/^\[[^\]]+\]$/.test(alt)?alt:`[${alt}]`;
      }
      return [...current.childNodes].map(read).join('');
    };
    return cleanComment(read(node));
  }
  function commentIp(value){
    const text=clean(value);
    return (text.match(/IP(?:属地)?\s*[:：]?\s*([\u4e00-\u9fa5]{2,10}(?:[·•][\u4e00-\u9fa5]{2,10})?)/i)||[])[1]
      ||(text.match(/[·•]\s*([\u4e00-\u9fa5]{2,10}(?:[·•][\u4e00-\u9fa5]{2,10})?)\s*$/)||[])[1]||'';
  }
  function profileIp(){
    const extract=value=>{
      const text=clean(value);
      const match=text.match(/IP\s*属地\s*[:：]?\s*([\u4e00-\u9fa5]{2,12}(?:[·•][\u4e00-\u9fa5]{2,12})?)/i);
      if(!match)return null;
      const location=match[1].replace(/•/g,'·');
      return {location,province:location.split('·')[0]};
    };
    const preferred=unique(document.querySelectorAll('[data-e2e="user-info"],[data-e2e="user-info-container"],[class*="UserInfo"],[class*="user-info"],header'))
      .map(e=>extract(visibleText(e))).find(Boolean);
    if(preferred)return preferred;
    const matches=unique(document.querySelectorAll('body *')).map(e=>({e,result:extract(visibleText(e))}))
      .filter(x=>x.result).sort((a,b)=>visibleText(a.e).length-visibleText(b.e).length);
    return matches[0]?.result||null;
  }
  function videoMeta(){
    if(!/^\/video\/\d+\/?$/.test(location.pathname))return {url:'',title:'',published:'',error:'请打开具体视频详情页后采集'};
    const title=clean(document.querySelector('[data-e2e="video-desc"],h1')?.textContent||document.querySelector('meta[property="og:title"]')?.content||document.title).slice(0,500);
    const meta=document.querySelector('meta[property="article:published_time"],meta[itemprop="datePublished"]');
    const dates=unique(document.querySelectorAll('[data-e2e="video-publish-time"],[data-e2e="video-create-time"],[class*="video-publish-time"],time')).filter(e=>!e.closest('[data-e2e="comment-item"],[data-comment-id],.comment-item,aside'));
    let published=meta?.content||dates[0]?.getAttribute('datetime')||dates[0]?.textContent||'';
    if(!published){
      const labels=unique(document.querySelectorAll('span,p')).filter(e=>!e.closest('[data-e2e="comment-item"],[data-comment-id],.comment-item')&&/^发布时间\s*[:：]/.test(clean(e.textContent))&&clean(e.textContent).length<80);
      if(labels.length===1)published=labels[0].textContent;
    }
    return {url:location.origin+location.pathname.replace(/\/$/,''),title,published:clean(published).replace(/^发布时间\s*[:：]\s*/,'')};
  }
  let captureMeta={},captureSource='手动采集';
  function captureItems(){
    const selectors='[data-e2e="comment-item"],[data-comment-id],.comment-item,[class*="CommentItem"]';
    const items=unique(document.querySelectorAll(selectors));
    const seen=new Set(),output=[];
    for(const item of items){
      const author=item.querySelector('.comment-item-info-wrap a[href*="/user/"]')||item.querySelector('a[href*="/user/"]');
      const link=userUrl(author?.href);if(!link)continue;
      const name=clean(author.querySelector('[data-click-from="title"]')?.textContent||author.textContent).replace(/\s*作者$/,'');
      const info=item.querySelector('.comment-item-info-wrap');
      const oldContent=item.querySelector('[data-e2e*="comment-content"],[data-e2e*="comment-text"],[class*="comment-content"],[class*="CommentContent"],[class*="comment-text"]');
      const body=oldContent||info?.nextElementSibling;
      const content=commentText(body);
      if(!content)continue;
      const ip=commentIp(info?.nextElementSibling?.nextElementSibling?.textContent||item.querySelector('[data-e2e*="ip-location"],[class*="comment-ip"]')?.textContent);
      const video=document.querySelector('a[href*="/video/"]');
      const videoUrl=/^https:\/\/www\.douyin\.com\/video\/\d+/.test(location.href)?location.origin+location.pathname:video?.href||location.href;
      const timeNode=item.querySelector('time,[data-e2e="comment-time"],[class*="comment-time"],[class*="CommentTime"]');
      const commentTime=clean(timeNode?.getAttribute('datetime')||timeNode?.textContent||info?.nextElementSibling?.nextElementSibling?.textContent);
      const data={...globalThis.CommentMetrics?.read(item),name,profileUrl:link,comment:content,commentTime,ip,videoUrl,videoTime:captureMeta.published,videoTitle:captureMeta.title,discoverySource:captureSource,source:'浏览器插件当前可见评论'};
      const key=[link,content,data.videoUrl].join('|');if(seen.has(key))continue;seen.add(key);output.push(data);
    }
    return {rows:output,visible:items.length,skipped:items.length-output.length};
  }
  async function openComments(){
    if(document.querySelector('[data-e2e="comment-item"]'))return;
    const triggers=unique(document.querySelectorAll('[data-e2e="feed-comment-icon"],[aria-label="评论"]'));
    if(triggers.length===1)triggers[0].click();
    for(let i=0;i<20;i++){
      if(document.querySelector('[data-e2e="comment-item"]'))return;
      await sleep(250);
    }
  }
  function commentScrollRoots(){
    const itemSelector='[data-e2e="comment-item"],[data-comment-id],.comment-item,[class*="CommentItem"]';
    const listSelector='[data-e2e="comment-list"],[class*="CommentList"],[class*="comment-list"]';
    const pick=q=>unique(document.querySelectorAll(q))[0]||document.querySelector(q);
    const list=pick(listSelector),item=pick(itemSelector);
    const roots=new Set();
    for(let seed of [item,list]){
      for(let node=seed;node&&node!==document.body&&node!==document.documentElement;node=node.parentElement){
        if(node.clientHeight>0&&node.scrollHeight>node.clientHeight+2&&/auto|scroll|overlay/.test(getComputedStyle(node).overflowY))roots.add(node);
      }
    }
    if(!roots.size&&list&&visible(list)&&list.clientHeight>0)roots.add(list);
    return [...roots];
  }
  function foldedReplies(root){
    return unique(root.querySelectorAll('span,button,[role="button"]')).filter(e=>
      /^(?:展开|查看)(?:更多|全部|剩余)?\s*(?:\d+\s*条?)?\s*(?:回复|条回复)(?:\s*[（(]?\d+[)）]?)?$/.test(clean(e.textContent)));
  }
  async function follow(task,epoch){
    if(userUrl(location.href)!==task.profile_url)return{ok:false,error:'当前主页与任务客户不一致'};
    if(blocked())return{ok:false,error:'页面出现验证或操作限制'};
    const root=document.querySelector('[data-e2e="user-info"]')||document;
    const profileButtons=text=>{
      const scoped=buttons(root,text);
      return scoped.length===1?scoped:buttons(document,text).filter(e=>!e.closest('nav,aside,[role="dialog"]'));
    };
    if(profileButtons('已关注').length===1||profileButtons('互相关注').length===1)return{ok:true,already:true};
    const targets=profileButtons('关注');if(targets.length!==1)return{ok:false,error:`关注按钮${targets.length?'不唯一':'未显示'}`};
    const checked=await chrome.runtime.sendMessage({type:'preflight',id:task.id,epoch});if(!checked?.ready)return{ok:false,error:checked?.reason||'任务已停止'};
    targets[0].click();
    for(let i=0;i<20;i++){
      await sleep(500);
      if(profileButtons('已关注').length===1||profileButtons('互相关注').length===1)return{ok:true};
      if(blocked())return{ok:false,attempted:true,error:'关注后页面出现验证或操作限制，需人工核对'};
      if((await chrome.runtime.sendMessage({type:'isStopped'}))?.stopped)return{ok:false,attempted:true,error:'已手动停止，关注结果需人工核对'};
    }
    return{ok:false,attempted:true,error:'关注后状态未确认，需人工核对'};
  }
  function privateEntry(task){
    const limit=platformLimit();if(limit)return limit;
    if(userUrl(location.href)!==task.profile_url)return {ok:false,error:'当前主页与任务客户不一致'};
    if(blocked())return {ok:false,error:'页面出现验证或操作限制'};
    const list=buttons(document,'私信').concat(buttons(document,'发私信')).filter(e=>!e.closest('aside,[role="dialog"],[data-e2e="im-dialog"]'));
    if(list.length!==1)return {ok:false,error:'私信入口不唯一或未显示'};
    return clickTarget(list[0]);
  }
  function conversationEntry(task){
    const limit=platformLimit();if(limit)return limit;
    if(userUrl(location.href)!==task.profile_url||blocked())return {ok:false,error:'主页不匹配或存在操作限制'};
    const current=chat();
    if(current&&matchesChat(current,task.profile_url,task.name))return {ok:true,ready:true};
    const portal=document.querySelector('#im-entry-vmok-popup-portal');
    if(!portal)return {ok:false,error:'消息面板尚未加载'};
    const names=unique(portal.querySelectorAll('span,div')).filter(e=>!current||!current.scope.contains(e)).filter(e=>sameName(e.textContent,task.name)&&![...e.children].some(c=>sameName(c.textContent,task.name)));
    if(names.length!==1)return {ok:false,error:`消息面板已加载，匹配客户昵称 ${names.length} 处；${chatUnavailableReason(portal)}`};
    return clickTarget(names[0]);
  }
  async function prepare(task,opened=false){
    if(userUrl(location.href)!==task.profile_url)return{ok:false,error:'当前主页与任务客户不一致'};
    if(dailyLimit(document.body))return{ok:false,code:'DAILY_LIMIT',error:'平台提示今日陌生人私信已达上限，请明天再发送陌生人消息'};
    if(rateLimit(document.body))return{ok:false,code:'RATE_LIMIT',error:'平台提示陌生人消息发送过于频繁，请稍后再发送'};
    if(blocked())return{ok:false,error:'页面出现验证或操作限制'};
    const candidates=buttons(document,'私信').concat(buttons(document,'发私信')).filter(e=>!e.closest('aside,[role="dialog"],[data-e2e="im-dialog"]'));
    if(candidates.length!==1)return{ok:false,error:'私信入口不唯一或未显示'};
    if(!opened)candidates[0].click();let state=null;
    for(let i=0;i<(opened?75:20);i++){await sleep(200);state=chat();if(state)break;}
    if(!state){const p=document.querySelector('#im-entry-vmok-popup-portal');return{ok:false,error:p?`未识别唯一的私信输入框（${chatUnavailableReason(p)}）`:'未识别唯一的私信输入框（消息面板未加载，可见编辑器 0 个）'};}
    if(cleanEditor(editorText(state.editor)))return{ok:false,error:'输入框已有草稿，请先人工处理'};
    if(!matchesChat(state,task.profile_url,task.name))return{ok:false,error:'私信会话标题与客户昵称不匹配'};
    const links=unique(state.scope.querySelectorAll('a[href*="/user/"]')).map(x=>userUrl(x.href)).filter(Boolean);
    if(links.length && !links.every(x=>x===task.profile_url))return{ok:false,error:'会话中出现不同客户主页'};
    if(cleanEditor(visibleText(state.scope)).includes(cleanEditor(task.text)))return{ok:false,error:'会话中已有相同私信，请先人工核对'};
    const before=messageBoxes(state.scope).filter(b=>role(b)==='self'&&cleanEditor(visibleText(b))===cleanEditor(task.text)).length;
    return{ok:true,editor:point(state.editor),before,baseline:messageBoxes(state.scope).filter(b=>role(b)==='customer').map(messageKey)};
  }
  const editorCheck=text=>{const c=chat();if(!c)return{ok:false,error:'核对文字时未识别唯一聊天输入框'};const actual=cleanEditor(editorText(c.editor)),expected=cleanEditor(text);if(actual===expected)return{ok:true};let index=0;while(index<Math.min(actual.length,expected.length)&&actual[index]===expected[index])index++;return{ok:false,error:`编辑器文字未匹配（期望${expected.length}字，实际${actual.length}字，首个差异位置${index+1}）`};};
  const sendPoint=()=>{const c=chat();if(!c)return{ok:false,error:'私信会话已关闭'};const target=c.editor.closest('[data-e2e="msg-input"]')||c.scope;const targets=unique([...target.querySelectorAll('.e2e-send-msg-btn,.messageMsgInputpublishBtn,[data-e2e="send-msg-btn"],button[aria-label*="发送"],button,[role="button"]')].filter(e=>e.matches('.e2e-send-msg-btn,.messageMsgInputpublishBtn,[data-e2e="send-msg-btn"],button[aria-label*="发送"]')||clean(e.textContent)==='发送'));if(!targets.length&&c.modern)return {ok:true,keyboard:true};return targets.length===1&&!targets[0].disabled?{ok:true,point:point(targets[0])}:{ok:false,error:'发送按钮不唯一或不可用'};};
  async function verifySent(task,before){
    const text=task.text;
    for(let i=0;i<75;i++){
      await sleep(200);const limit=platformLimit();if(limit)return limit;
      const c=chat();if(!c)return{ok:false,error:'发送后会话消失'};
      if(dailyLimit(c.scope)||dailyLimit(document.body))return{ok:false,code:'DAILY_LIMIT',error:'平台提示今日陌生人私信已达上限，请明天再发送陌生人消息'};
      if(rateLimit(c.scope)||rateLimit(document.body))return{ok:false,code:'RATE_LIMIT',error:'平台提示陌生人消息发送过于频繁，请稍后再发送'};
      if(blocked())return{ok:false,error:'平台提示限制或发送失败'};
      if(sendRestriction(c.scope))return{ok:false,error:'平台提示对方仅互关可发消息或发送失败，首信未确认送达'};
      if(!matchesChat(c,task.profile_url,task.name))return {ok:false,error:'发送后会话身份发生变化'};
      if(cleanEditor(editorText(c.editor)))continue;
      const matches=messageBoxes(c.scope).filter(b=>role(b)==='self'&&cleanEditor(visibleText(b))===cleanEditor(text));
      if(matches.length>before){const box=matches.at(-1);return{ok:true,platformId:box.getAttribute('data-message-id')||box.getAttribute('data-msg-id')||''};}
    }
    return{ok:false,error:'未确认新消息出现在会话中'};
  }
  chrome.runtime.onMessage.addListener((message,sender,send)=>{
    const isCapture=['capture','captureDeep'].includes(message.type);
    if(isCapture&&globalThis.__ENGINEERING_CAPTURE_ACTIVE__){send({error:'当前页面正在采集'});return;}
    if(isCapture)globalThis.__ENGINEERING_CAPTURE_ACTIVE__=true;
    (async()=>{
      if(message.type==='canReleaseChat'){
        const c=chat();
        return {safe:!!c&&message.profileUrl===userUrl(location.href)&&!reading&&!!lastSession&&
          lastSession.profileUrl===message.profileUrl&&matchesChat(c,message.profileUrl,lastSession.name)&&
          !cleanEditor(editorText(c.editor))&&!messageBoxes(c.scope).some(b=>role(b)==='customer'&&!seen.has(messageKey(b)))};
      }
      if(message.type==='verifyRecipient'){
        const c=chat(),limit=platformLimit();
        if(limit)return limit;
        if(!c||blocked()||!matchesChat(c,message.task.profile_url,message.task.name)||
          cleanEditor(editorText(c.editor))!==cleanEditor(message.task.text))return {ok:false,error:'会话或草稿发生变化，未发送'};
        return {ok:true};
      }
      if(message.type==='videoMeta')return videoMeta();
      if(message.type==='profileIp'){
        const current=userUrl(location.href);
        if(current!==message.profile_url)return {ok:false,allowed:false,code:'PROFILE_MISMATCH',error:'当前主页与任务客户不一致'};
        const ip=profileIp();
        if(!ip)return {ok:false,allowed:false,code:'PROFILE_IP_UNKNOWN',error:'主页未识别到IP属地，未执行触达'};
        if(ip.province!=='四川')return {ok:false,allowed:false,code:'OUTSIDE_SICHUAN',location:ip.location,error:`主页IP属地为${ip.location}，非四川，未执行触达`};
        return {ok:true,allowed:true,location:ip.location,province:ip.province};
      }
      if(isCapture){
        captureMeta=videoMeta();captureSource=message.source||'手动采集';
        if(captureMeta.error)throw Error(captureMeta.error);
        const gate=await chrome.runtime.sendMessage({type:'videoCheck',data:captureMeta});
        if(!gate?.ok||!gate.pass)throw Error(gate?.reason||gate?.error||'视频日期未核实');
      }
      if(message.type==='capture'){
        await openComments();
        const {rows,visible,skipped}=captureItems();let created=0;
        for(const data of rows){const response=await chrome.runtime.sendMessage({type:'lead',data});if(response?.created)created++;}
        return{found:rows.length,created,visible,skipped,complete:false,reason:'仅采集当前已加载的评论'};
      }
      if(message.type==='searchResults'){
        const links=new Set();let unchanged=0;
        const account=/^\/user\//.test(location.pathname),rounds=account?10:3;
        for(let i=0;i<rounds;i++){
          if((await chrome.runtime.sendMessage({type:'isStopped'}))?.stopped)throw Error('插件已手动停止');
          if(blocked())throw Error('页面出现验证或操作限制');
          const before=links.size;
          for(const a of unique(document.querySelectorAll('a[href*="/video/"]'))){try{const u=new URL(a.href);if(u.hostname==='www.douyin.com'&&/^\/video\/\d+\/?$/.test(u.pathname))links.add(u.origin+u.pathname.replace(/\/$/,''));}catch{}}
          unchanged=links.size===before?unchanged+1:0;
          if(links.size>=(account?40:12)||unchanged>=2)break;
          let root=document.scrollingElement;
          const a=unique(document.querySelectorAll('a[href*="/video/"]'))[0];
          for(let e=a?.parentElement;e&&e!==document.body;e=e.parentElement)if(e.scrollHeight>e.clientHeight+50&&/auto|scroll/.test(getComputedStyle(e).overflowY)){root=e;break;}
          if(root)root.scrollTop+=Math.max(400,root.clientHeight*.8);
          await scanPause(2000);
        }
        if(!links.size)throw Error('未识别视频链接，请核对登录状态或页面是否加载');
        return {links:[...links].slice(0,account?40:12)};
      }
      if(message.type==='captureDeep'){
        await openComments();
        const all=new Map();
        let visibleCount=0,skipped=0,complete=false,reason='';
        let unchanged=0,rounds=0,switched=0,expanded=0;
        let last=null,selected=null,hadFold=false,unreadable=false;
        const clicked=new WeakSet();
        await scanPause(2500);
        for(let i=0;i<60;i++){
          if((await chrome.runtime.sendMessage({type:'isStopped'}))?.stopped)return {error:'插件已手动停止'};
          if(blocked())throw Error('页面出现验证或操作限制，采集已暂停');
          if(videoMeta().url!==captureMeta.url)throw Error('视频已经切换，采集已停止');
          rounds=i+1;
          const batch=captureItems();visibleCount=Math.max(visibleCount,batch.visible);skipped=Math.max(skipped,batch.skipped);
          const before=all.size;
          for(const row of batch.rows)all.set([row.profileUrl,row.comment,row.videoUrl].join('|'),row);
          const roots=commentScrollRoots();
          if(!roots.length){
            if(i<2){await scanPause(1500);continue;}
            reason='未识别评论区滚动容器，只采到当前已加载的评论';break;
          }
          if(!roots.includes(selected))selected=roots[0];
          let root=selected;
          const moved=last&&last.root===root&&(Math.abs(root.scrollTop-last.top)>1||root.scrollHeight!==last.height);
          unchanged=all.size===before&&!moved?unchanged+1:0;
          await progress(`正在翻评论：第 ${rounds}/60 轮，已识别 ${all.size} 条，已展开 ${expanded} 处回复`);
          const atBottom=root.scrollTop+root.clientHeight>=root.scrollHeight-8;
          const end=atBottom&&[...root.querySelectorAll('span,p,div')].some(e=>!e.children?.length&&
            /^(?:暂时没有更多(?:评论)?了?|没有更多(?:评论)?了?|已经到底了?|暂无评论|已展示全部评论|没有更多内容了)[~～。!！]?$/.test(clean(e.textContent))&&
            !e.closest?.('[data-e2e="comment-item"],[data-comment-id],.comment-item')&&visible(e));
          const folds=foldedReplies(root);
          const button=folds.find(e=>!clicked.has(e)&&!e.closest?.('form,[contenteditable="true"]')&&
            e.closest?.('[data-e2e="comment-item"],[data-comment-id],.comment-item')&&typeof e.click==='function');
          if(button&&expanded<30&&i<59){
            clicked.add(button);button.click();expanded++;unchanged=0;
            await scanPause(1500);continue;
          }
          if(folds.length)hadFold=true;
          if(batch.visible&&batch.rows.length===0&&unchanged>=2)unreadable=true;
          if(end&&unchanged>=2){
            complete=!hadFold&&!unreadable;
            reason=hadFold?'主评论已到底，仍有折叠回复未展开':unreadable?'页面有未识别的评论，保留为部分采集':'页面明确显示到底，仅限已加载评论';
            break;
          }
          if(atBottom&&unchanged>=4){reason='连续等待仍无新评论，未看到明确到底提示，保留为部分采集';break;}
          if(unchanged>=3&&roots.indexOf(root)+1<roots.length&&switched<3){
            selected=root=roots[roots.indexOf(root)+1];switched++;unchanged=0;
          }
          if(unchanged>=6){reason='连续6轮未识别新评论或滚动进展，保留为部分采集';break;}
          if(i===59){reason='已达到60轮滚动上限，保留为部分采集';break;}
          last={root,top:root.scrollTop,height:root.scrollHeight};
          const step=Math.max(50,Math.floor(root.clientHeight*0.7));
          if(unchanged>=2&&typeof root.scrollTo==='function')root.scrollTo({top:root.scrollTop+step,behavior:'instant'});
          else if(typeof root.scrollBy==='function')root.scrollBy({top:step,behavior:'smooth'});
          else root.scrollTop+=step;
          await scanPause(unchanged>=2?3500:2500);
        }
        let created=0;for(const data of all.values()){if((await chrome.runtime.sendMessage({type:'isStopped'}))?.stopped)return {error:'插件已手动停止'};const response=await chrome.runtime.sendMessage({type:'lead',data:{...data,recheck:message.recheck===true}});if(!response?.ok)throw Error(response?.error||'评论入库未收到回执');if(response.created)created++;}
        return{found:all.size,created,visible:visibleCount,skipped,complete,reason,rounds,expanded,switched};
      }
      if(message.type==='follow')return await follow(message.task,message.epoch);
      if(message.type==='checkSession'){const c=chat();return {ok:!!c&&matchesChat(c,message.task.profile_url,message.task.name)};}
      if(message.type==='diagnoseChat'){const c=chat();return {recognized:!!c,modern:!!c?.modern,editors:c?1:0};}
      if(message.type==='privateEntry')return privateEntry(message.task);
      if(message.type==='conversationEntry')return conversationEntry(message.task);
      if(message.type==='prepare')return await prepare(message.task,message.opened===true);
      if(message.type==='editorCheck')return editorCheck(message.text);
      if(message.type==='sendPoint')return sendPoint();
      if(message.type==='verifySent')return await verifySent(message.task,message.before);
      return{error:'未知动作'};
    })().then(send).catch(e=>send({ok:false,error:e.message})).finally(()=>{if(isCapture)globalThis.__ENGINEERING_CAPTURE_ACTIVE__=false;});return true;
  });
  let seen=new Set(),lastSession=null,reading=false;
  setInterval(async()=>{
    if(reading||!userUrl(location.href)||!chrome.runtime?.id)return;
    reading=true;
    try{
      const r=await chrome.runtime.sendMessage({type:'session'}),session=r.session;
      if(!session||userUrl(location.href)!==session.profileUrl)return;
      const c=chat();if(!c||!matchesChat(c,session.profileUrl,session.name))return;
      await chrome.runtime.sendMessage({type:'watchActive',profileUrl:session.profileUrl});
      if(session.leadId!==lastSession?.leadId)seen=new Set(session.baseline||[]);
      lastSession=session;
      for(const b of messageBoxes(c.scope)){
        if(!matchesChat(c,session.profileUrl,session.name))break;
        if(role(b)!=='customer')continue;const id=messageKey(b);if(seen.has(id))continue;
        const text=clean(b.textContent);if(!text)continue;
        const result=await chrome.runtime.sendMessage({type:'incoming',data:{leadId:session.leadId,profileUrl:session.profileUrl,account:session.account,text,platformId:id}});
        if(result?.ok)seen.add(id);
      }
    }catch{}finally{reading=false;}
  },4000);
  function messageKey(box){const explicit=box.getAttribute('data-message-id')||box.getAttribute('data-msg-id');if(explicit)return explicit;const index=box.closest('[data-index]')?.getAttribute('data-index');return [index||'',clean(box.textContent)].join('|').slice(0,300);}
})();
