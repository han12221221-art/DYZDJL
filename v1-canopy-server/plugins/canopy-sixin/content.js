/* The adapter deliberately stops when Douyin identity, direction or delivery cannot be verified. */
(()=>{
  // Programmatic recovery may inject this module into an already open document.
  // Keep its original attempt/cancellation state and listener for that document.
  if(globalThis.__RX_RECEPTION_CONTENT__)return;
  const adapterVersion=String(chrome.runtime.getManifest?.().version||'4.0.0');
  const visible=e=>!!e&&e.getClientRects().length>0;
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const cancelledOperations=new Set();
  const operationKey=task=>task&&task.id&&task.operationId?String(task.id)+'|'+String(task.operationId):'';
  const wasCancelled=task=>{const key=operationKey(task);return !!key&&cancelledOperations.has(key)};
  function assertNotCancelled(task){if(wasCancelled(task)){const error=Error('任务已停止，未触发消息发送');error.stage='cancelled';throw error}}

  const hash=s=>{let h=2166136261;for(const c of s){h^=c.charCodeAt(0);h=Math.imul(h,16777619)}return (h>>>0).toString(16)};
  const clean=s=>String(s||'').replace(/\r\n/g,'\n').trim();
  // List navigation never grants the old route+nickname fallback. A linkless
  // chat needs a separate, document-local binding to all three avatar assets.
  let listNavigation=null;
  function profile(value){if(!value)return '';try{const u=new URL(value,location.href);if(u.protocol!=='https:'||u.hostname!=='www.douyin.com'||!/^\/user\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))return '';return u.origin+u.pathname.replace(/\/$/,'')}catch{return ''}}
  function blocked(){
    const challenge=[...document.querySelectorAll('[id*="captcha"],[class*="captcha"],[data-e2e="captcha"],[data-testid="captcha"]')].some(visible);
    const warning=[...document.querySelectorAll('[role="alert"],[role="dialog"],[class*="Toast"],[class*="toast"]')].filter(visible).map(x=>x.textContent).join(' ');
    return challenge?'平台验证出现，请人工处理':/发送频繁|操作频繁|私信功能.*限制|无法发送私信|已被禁言|发送失败/.test(warning)?'平台限制或发送失败，请人工检查':'';
  }
  function conversationEditors(scope,legacy=false){
    const usable=nodes=>[...nodes].filter(openVisible).filter(readyProfileButton).filter(e=>!e.disabled&&e.getAttribute('aria-disabled')!=='true');
    const scoped=usable(scope.querySelectorAll('[data-e2e="msg-input"] textarea,[data-e2e="msg-input"] [contenteditable="true"]'));
    return scoped.length||!legacy?scoped:usable(scope.querySelectorAll('textarea,[contenteditable="true"]'));
  }
  function conversationHeader(title,layer){
    const semantic=title.closest('header,[data-e2e="chat-header"]');
    if(semantic&&layer.contains(semantic))return semantic;
    let header=null;
    for(let node=title.parentElement;node&&node!==layer;node=node.parentElement){
      const classes=[...node.classList];
      if(classes.some(value=>/ChatHeader/.test(value)&&!/ChatHeadertitle/i.test(value))){
        if(node.querySelector('[data-e2e="msg-input"],[data-e2e="conversation-item"],.messageMessageBoxmessageBox'))break;
        header=node;
      }
    }
    return header||title.parentElement;
  }
  function headerProfiles(header,title){
    const urls=[...header.querySelectorAll('a[href*="/user/"]')].map(node=>profile(node.href)).filter(Boolean);
    if(title.matches('a'))urls.push(profile(title.href));
    for(const node of [header,...header.querySelectorAll('[data-sec-uid],[sec-uid]')]){
      for(const attribute of ['data-sec-uid','sec-uid']){
        const id=clean(node.getAttribute(attribute));
        if(id&&id!=='self'&&/^[A-Za-z0-9_-]+$/.test(id))urls.push('https://www.douyin.com/user/'+id);
      }
    }
    return [...new Set(urls.filter(Boolean))];
  }
  function headerAvatarEvidence(header,title){
    const images=[...header.querySelectorAll('img')].filter(openVisible).filter(image=>!title.contains(image));
    return {images,image:images.length===1?images[0]:null,asset:images.length===1?knownAvatarAsset(images[0]):''};
  }
  function headerAvatarAsset(header,title){return headerAvatarEvidence(header,title).asset}
  function avatarBindingReason(binding,layer,title,header,name){
    if(binding.invalidated)return binding.invalidatedReason||'binding_invalidated';
    if(!binding.clicked)return 'binding_unconfirmed';
    if(!binding.asset)return 'asset_unknown';
    if(cancelledOperations.has(binding.key))return 'cancelled';
    if(profile(location.href)!==binding.target)return 'route_changed';
    if(name!==binding.name)return 'name_changed';
    const owners=profileOwners().filter(node=>clean(node.textContent)===binding.name);
    const info=[...document.querySelectorAll('[data-e2e="user-info"]')].filter(openVisible);
    const images=profileAvatarImages(info).images;
    if(!binding.owner?.isConnected||owners.length===1&&owners[0]!==binding.owner)return 'owner_replaced';
    if(owners.length!==1)return 'owner_ambiguous';
    if(info.length!==1)return 'profile_region_ambiguous';
    if(!binding.profileImage?.isConnected||images.length===1&&images[0]!==binding.profileImage)return 'profile_avatar_replaced';
    if(images.length!==1)return 'profile_avatar_ambiguous';
    if(knownAvatarAsset(images[0])!==binding.asset)return 'profile_asset_changed';
    const avatar=headerAvatarEvidence(header,title);
    if(avatar.images.length!==1)return 'header_avatar_ambiguous';
    if(avatar.asset!==binding.asset)return 'header_asset_changed';
    const identities=headerProfiles(header,title);
    if(identities.length>1||identities.length===1&&identities[0]!==binding.target)return 'stable_identity_conflict';
    if(binding.layer){
      if(binding.layer!==layer||!layer.isConnected)return 'layer_replaced';
      if(binding.title!==title||!title.isConnected)return 'title_replaced';
      if(binding.header!==header||!header.isConnected)return 'header_replaced';
      if(binding.headerImage!==avatar.image||!binding.headerImage?.isConnected)return 'header_avatar_replaced';
    }else if(openingOperation?.key!==binding.key)return 'operation_expired';
    return '';
  }
  function rowBindingReason(binding,layer,title,header,name){
    if(binding.invalidated)return binding.invalidatedReason||'binding_invalidated';
    if(!binding.clicked)return 'binding_unconfirmed';
    if(cancelledOperations.has(binding.key))return 'cancelled';
    if(profile(location.href)!==binding.target)return 'route_changed';
    if(name!==binding.name)return 'name_changed';
    const identities=headerProfiles(header,title);
    if(identities.length>1||identities.length===1&&identities[0]!==binding.target)return 'stable_identity_conflict';
    if(binding.layer){
      if(binding.layer!==layer||!layer.isConnected)return 'layer_replaced';
      if(binding.title!==title||!title.isConnected)return 'title_replaced';
      if(binding.header!==header||!header.isConnected)return 'header_replaced';
      if(binding.headerImage&&headerAvatarEvidence(header,title).image!==binding.headerImage)return 'header_avatar_replaced';
    }else if(openingOperation?.key!==binding.key)return 'operation_expired';
    return '';
  }
  function materializeListBinding(binding,layer,title,header){
    binding.layer=layer;binding.title=title;binding.header=header;binding.headerImage=headerAvatarEvidence(header,title).image;
    binding.avatarAttributes=new Map([binding.profileImage,binding.headerImage].filter(Boolean).map(image=>[image,{src:image.getAttribute('src'),srcset:image.getAttribute('srcset'),asset:knownAvatarAsset(image)}]));
    // React may refresh an online indicator or equivalent avatar CDN variant.
    // Only a changed identity proof invalidates this document-local binding.
    binding.observer=new MutationObserver(records=>{
      if(binding.invalidated)return;
      const readReason=binding.identitySource==='profileNameAvatar'?avatarBindingReason:rowBindingReason;
      const reason=bindingMutationReason(binding,records)||readReason(binding,binding.layer,binding.title,binding.header,clean(binding.title.textContent));
      if(reason){binding.invalidated=true;binding.invalidatedReason=reason}
      for(const [image,attributes]of binding.avatarAttributes)for(const attribute of ['src','srcset'])attributes[attribute]=image.getAttribute(attribute);
    });
    binding.observer.observe(header,{subtree:true,childList:true,characterData:true,characterDataOldValue:true,attributes:true,attributeOldValue:true,attributeFilter:['href','src','srcset','data-sec-uid','sec-uid']});
    if(binding.owner)binding.observer.observe(binding.owner,{subtree:true,childList:true,characterData:true,characterDataOldValue:true});
    if(binding.profileImage)binding.observer.observe(binding.profileImage,{attributes:true,attributeOldValue:true,attributeFilter:['src','srcset']});
    for(const node of new Set([layer,header,binding.owner,binding.profileImage].filter(Boolean).map(node=>node.parentElement).filter(Boolean)))binding.observer.observe(node,{childList:true});
  }
  function bindingMutationReason(binding,records){
    const nodes=[[binding.layer,'layer_replaced'],[binding.header,'header_replaced'],[binding.title,'title_replaced'],[binding.owner,'owner_replaced'],[binding.profileImage,'profile_avatar_replaced'],[binding.headerImage,'header_avatar_replaced']].filter(([node])=>node);
    for(const record of records){
      if(record.type==='characterData'||record.type==='childList'){
        if([binding.title,binding.owner].filter(Boolean).some(node=>node===record.target||node.contains(record.target))){
          if(record.type==='characterData'){
            if(record.oldValue!==record.target.nodeValue)return 'name_changed';
          }else{
            const removed=[...record.removedNodes].map(node=>node.textContent||'').join('');
            const added=[...record.addedNodes].map(node=>node.textContent||'').join('');
            if(!removed||!added||removed!==added)return 'name_changed';
          }
        }
      }
      if(record.type==='childList'){
        for(const changed of [...record.removedNodes,...record.addedNodes]){
          for(const [node,reason]of nodes)if(changed===node||changed.nodeType===1&&changed.contains(node))return reason;
          if(changed.nodeType===1&&(record.target===binding.header||binding.header.contains(record.target))){
            if(headerProfiles(changed,changed).some(url=>url!==binding.target))return 'stable_identity_conflict';
          }
        }
      }
      if(record.type==='attributes'&&(record.target===binding.header||binding.header.contains(record.target))){
        const attribute=record.attributeName,old=clean(record.oldValue);
        if(attribute==='href'&&record.target.matches('a')){const url=profile(old);if(url&&url!==binding.target)return 'stable_identity_conflict'}
        if(['data-sec-uid','sec-uid'].includes(attribute)&&old&&old!=='self'&&/^[A-Za-z0-9_-]+$/.test(old)&&'https://www.douyin.com/user/'+old!==binding.target)return 'stable_identity_conflict';
      }
    }
    for(const [image,attributes]of binding.avatarAttributes){
      for(const attribute of ['src','srcset']){
        const changes=records.filter(record=>record.type==='attributes'&&record.target===image&&record.attributeName===attribute);
        if(!changes.length)continue;
        let present=!!clean(attributes[attribute]);
        for(const value of [...changes.map(record=>record.oldValue),image.getAttribute(attribute)]){
          const text=clean(value);
          if(!text){if(present)return image===binding.profileImage?'profile_asset_changed':'header_asset_changed';continue}
          const sources=attribute==='srcset'?text.split(',').map(source=>source.trim().split(/\s+/)[0]):[text];
          if(attributes.asset?sources.some(source=>knownAvatarUrlAsset(source)!==attributes.asset):text!==clean(attributes[attribute]))return image===binding.profileImage?'profile_asset_changed':'header_asset_changed';
          present=true;
        }
      }
    }
    return '';
  }
  function validAvatarBinding(binding,layer,title,header,name){
    const reason=avatarBindingReason(binding,layer,title,header,name);
    binding.lastIdentityReason=reason||'verified';
    if(reason)return false;
    if(!binding.layer)materializeListBinding(binding,layer,title,header);
    return true;
  }
  function identityDiagnostic(reason,{layer=null,title=null,header=null,name=''}={}){
    const binding=listNavigation,owners=profileOwners(),matching=binding?owners.filter(node=>clean(node.textContent)===binding.name):[];
    const info=[...document.querySelectorAll('[data-e2e="user-info"]')].filter(openVisible),images=profileAvatarImages(info).images;
    const avatar=header&&title?headerAvatarEvidence(header,title):{images:[],image:null,asset:''};
    const identities=header&&title?headerProfiles(header,title):[];
    const profileAsset=images.length===1?knownAvatarAsset(images[0]):'';
    return {identityVersion:1,identityReason:reason,bindingSource:binding?.identitySource||'none',
      bindingPresent:!!binding,bindingClicked:!!binding?.clicked,bindingInvalidated:!!binding?.invalidated,bindingMaterialized:!!binding?.layer,
      operationActive:!!openingOperation,operationMatches:!!binding&&openingOperation?.key===binding.key,
      routeMatchesTarget:!!binding&&profile(location.href)===binding.target,
      ownerNodeMatches:!!binding?.owner&&matching.length===1&&matching[0]===binding.owner&&binding.owner.isConnected,
      profileImageNodeMatches:!!binding?.profileImage&&images.length===1&&images[0]===binding.profileImage&&binding.profileImage.isConnected,
      layerNodeMatches:!!binding?.layer&&binding.layer===layer&&layer?.isConnected===true,
      titleNodeMatches:!!binding?.title&&binding.title===title&&title?.isConnected===true,
      headerNodeMatches:!!binding?.header&&binding.header===header&&header?.isConnected===true,
      headerImageNodeMatches:!!binding?.headerImage&&binding.headerImage===avatar.image&&binding.headerImage.isConnected,
      profileAssetKnown:!!profileAsset,headerAssetKnown:!!avatar.asset,assetsMatch:!!binding?.asset&&profileAsset===binding.asset&&avatar.asset===binding.asset,
      headerProfilesTargetMatch:!!binding&&identities.length===1&&identities[0]===binding.target,
      ownerTitleCount:owners.length,matchingOwnerCount:matching.length,userInfoCount:info.length,profileImageCount:images.length,
      headerImageCount:avatar.images.length,headerProfileCount:identities.length,interactiveEditorCount:interactiveChatEditors().length};
  }
  function identityError(message,reason,state){
    const error=Error(message);error.stage='conversation_identity';error.diagnostic=identityDiagnostic(reason,state);return error;
  }
  function conversation(){
    const titleSelector='.StackLayoutStackChatHeadertitle,[data-e2e="chat-title"],[data-testid="chat-title"]';
    const dialogs=[...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(openVisible);
    if(!dialogs.length)throw Error('未识别到客户聊天窗口，请打开会话后重试');
    // Original sixin's activeChatLayer() derives the active stack from its hittable
    // Slate input. A visible outer dialog may retain inactive/old chat headers.
    const activeLayers=[];
    for(const dialog of dialogs){
      const editors=conversationEditors(dialog);
      for(const editor of editors){
        const stack=editor.closest('[data-stack-layer="chat"]')||editor.closest('.StackLayoutpageslayer');
        if(stack&&dialog.contains(stack)&&openVisible(stack)&&!activeLayers.includes(stack))activeLayers.push(stack);
      }
    }
    if(activeLayers.length>1)throw Error('识别到多个可交互聊天层，无法确定当前客户，暂停');
    let layer,title;
    if(activeLayers.length===1){
      layer=activeLayers[0];
      const titles=[...layer.querySelectorAll(titleSelector)].filter(openVisible);
      if(titles.length!==1)throw Error(titles.length?'当前聊天层存在多个可见会话标题，暂停':'当前聊天层尚未显示会话标题');
      title=titles[0];
    }else{
      // Preserve simple, non-stacked layouts without letting a hidden old stack
      // become an identity fallback for a real multi-layer chat page.
      if(dialogs.some(dialog=>dialog.querySelector('[data-stack-layer="chat"],.StackLayoutpageslayer')))throw Error('未识别唯一可交互的当前聊天层，请确认聊天输入区已打开');
      const titles=dialogs.flatMap(dialog=>[...dialog.querySelectorAll(titleSelector)].filter(openVisible));
      if(titles.length!==1)throw Error(titles.length?'存在多个可见会话标题，无法确认唯一客户，暂停':'未识别到客户聊天窗口，请打开会话后重试');
      title=titles[0];layer=title.closest('[data-e2e="im-dialog"]');
    }
    const name=clean(title.textContent);if(!name)throw Error('未识别会话名称');
    const header=conversationHeader(title,layer),identities=headerProfiles(header,title);
    const identityState={layer,title,header,name};
    let profileUrl=identities.length===1?identities[0]:'',identitySource='headerLink';
    if(identities.length>1)throw identityError('会话标题包含多个客户身份，暂停','stable_identity_conflict',identityState);
    // Capture the independently verified avatar proof while this opening task
    // still owns the document, even when the header currently exposes its UID.
    // A later linkless render cannot create a first-time binding during send.
    if(profileUrl&&listNavigation&&profileUrl===listNavigation.target&&openingOperation?.key===listNavigation.key){
      if(listNavigation.identitySource==='profileNameAvatar')validAvatarBinding(listNavigation,layer,title,header,name);
      else if(listNavigation.identitySource==='rowProfileLink'&&!rowBindingReason(listNavigation,layer,title,header,name)&&!listNavigation.layer)materializeListBinding(listNavigation,layer,title,header);
    }
    if(!profileUrl&&listNavigation){
      const binding=listNavigation;
      if(binding.identitySource==='profileNameAvatar'&&validAvatarBinding(binding,layer,title,header,name)){
        profileUrl=binding.target;identitySource='profileAvatarHeaderBinding';
      }
      if(binding.identitySource==='rowProfileLink'){
        const reason=rowBindingReason(binding,layer,title,header,name);binding.lastIdentityReason=reason||'verified';
        if(!reason){if(!binding.layer)materializeListBinding(binding,layer,title,header);profileUrl=binding.target;identitySource='rowProfileLink'}
      }
      if(!profileUrl)throw identityError('列表候选尚无稳定会话身份，不能使用主页昵称兜底；请人工打开并核对客户',binding.lastIdentityReason||binding.invalidatedReason||'stable_identity_missing',identityState);
    }
    if(!profileUrl&&!listNavigation){
      const route=profile(location.href);
      const owner=[...document.querySelectorAll('[data-e2e="user-title"],h1')].filter(visible).map(x=>clean(x.textContent));
      if(route&&owner.includes(name)){profileUrl=route;identitySource='profileAndHeader'}
    }
    if(!profileUrl)throw identityError('未识别稳定客户主页，不能用昵称合并或发送','stable_identity_missing',identityState);
    const editors=conversationEditors(layer,!layer.matches('[data-stack-layer="chat"],.StackLayoutpageslayer'));
    return {layer,name,profileUrl,identitySource,editor:editors.length===1?editors[0]:null,editorCount:editors.length};
  }
  const messageBoxSelector='.messageMessageBoxmessageBox,[data-e2e="im-message"]';
  const referencedMessageSelector='blockquote,q,[data-e2e="quote"],[data-testid="quote"],[data-e2e="reply-preview"],[class*="quote" i],[class*="replypreview" i],[class*="reply-preview" i]';
  function ownedMessagePart(node,box){
    const reference=node.closest(referencedMessageSelector);
    return node.closest(messageBoxSelector)===box&&!reference;
  }
  function systemMessageParts(box){return [...box.querySelectorAll('.SystemNormalSystemcontainer')].filter(node=>ownedMessagePart(node,box))}
  function messageStatusNodes(box){return [...box.querySelectorAll('[class*="status" i]')].filter(node=>ownedMessagePart(node,box)&&/^(?:已读|未读|已发送|发送中|正在发送|发送失败|失败|未发送|已送达|送达|重试|重新发送|read|unread|sent|sending|pending|delivered|failed|retry)$/i.test(clean(node.textContent)))}
  function messageNodes(layer,stats){
    let systemRowsSkipped=0;
    const nodes=[...layer.querySelectorAll(messageBoxSelector)].filter(visible).filter(box=>{
      if(String(box.className).includes('isFullRowCenterMessage'))return false;
      if(!systemMessageParts(box).length)return true;
      // Do not swallow ordinary content containing a quoted or mixed notice.
      const clone=box.cloneNode(true);systemMessageParts(clone).forEach(node=>node.remove());
      clone.querySelectorAll('svg,img,button,[class*="Time"],[class*="time"],[class*="Status"],[class*="HasRead"]').forEach(node=>node.remove());
      if(clean(clone.textContent))return true;
      systemRowsSkipped++;return false;
    });
    if(stats)stats.systemRowsSkipped=systemRowsSkipped;
    return nodes;
  }
  function messageRole(box){
    if(box.closest(referencedMessageSelector))return '待确认';
    const markers=node=>String(node?.className||'')+' '+String(node?.getAttribute('data-direction')||'');
    const flags=value=>({out:/isfromme|isself|selfmessage|outgoing/i.test(value),incoming:/incoming|receive|othermessage/i.test(value)});
    const direct=flags(markers(box)+' '+markers(box.parentElement));
    let out=direct.out,incoming=direct.incoming;
    for(const node of box.querySelectorAll('[class],[data-direction]')){
      if(!ownedMessagePart(node,box))continue;
      const inner=flags(markers(node));out=out||inner.out;incoming=incoming||inner.incoming;
    }
    if(systemMessageParts(box).length||out&&incoming)return '待确认';
    return out?'客服':incoming?'客户':'待确认';
  }
  function parsed(box){
    const statuses=messageStatusNodes(box).map(node=>clean(node.textContent)),receiptBlocked=statuses.some(text=>/^(?:发送失败|失败|未发送|重试|重新发送|failed|retry)$/i.test(text)),receiptPending=statuses.some(text=>/^(?:发送中|正在发送|sending|pending)$/i.test(text));
    const clone=box.cloneNode(true),lowerStatuses=messageStatusNodes(clone).filter(node=>String(node.className).includes('status'));lowerStatuses.forEach(node=>node.remove());
    clone.querySelectorAll('svg,img,button,[class*="Time"],[class*="time"],[class*="Status"],[class*="HasRead"]').forEach(e=>e.remove());
    const role=messageRole(box);
    const indexText=box.closest('[data-index]')?.getAttribute('data-index');
    const index=indexText!==null&&indexText!==undefined&&indexText!==''?Number(indexText):null;
    const at=clean(box.querySelector('[class*="Time"],[class*="time"]')?.textContent);
    const platformId=box.getAttribute('data-message-id')||box.getAttribute('data-msg-id')||'';
    return {node:box,role,text:clean(clone.textContent).slice(0,4000),index:Number.isFinite(index)?index:null,at,platformId,lowerStatusCount:lowerStatuses.length,receiptBlocked,receiptPending};
  }
  function readConversation(){
    const state=conversation(),rows=messageNodes(state.layer).map(parsed).filter(x=>x.text);
    const orderVerified=rows.length===0||rows.every(x=>x.index!==null)&&new Set(rows.map(x=>x.index)).size===rows.length;
    // Douyin's virtual list uses index 0 for the latest message (original sixin collectMessages/mergeMessages).
    if(orderVerified)rows.sort((a,b)=>b.index-a.index);
    const messages=rows.slice(-100).map(x=>({id:x.platformId||'dom:'+hash([state.profileUrl,x.role,x.index,x.at,x.text].join('|')),role:x.role,text:x.text,at:x.at,index:x.index,idSource:x.platformId?'platform':'rendered-content'}));
    return {name:state.name,profileUrl:state.profileUrl,identitySource:state.identitySource,messages,orderVerified,orderSource:orderVerified?'douyin-data-index-desc':'unverified',coverage:'仅当前已渲染消息，非完整历史',directionVerified:messages.every(x=>x.role!=='待确认')};
  }
  function assertTarget(task){
    const state=conversation();
    if(!profile(task.profileUrl)||state.profileUrl!==profile(task.profileUrl))throw identityError('当前会话身份与任务不一致，暂停发送','stable_identity_conflict',state);
    if(['profileAvatarHeaderBinding','rowProfileLink'].includes(state.identitySource)&&listNavigation?.key!==operationKey(task))throw identityError('当前会话绑定不属于这次任务，暂停发送','operation_mismatch',state);
    if(state.identitySource==='profileAndHeader'&&clean(task.name)!==state.name)throw Error('会话名称与客户主页不一致，暂停发送');
    const reason=blocked();if(reason)throw Error(reason);return state;
  }
  // These entry controls are documented in the user's original sixin adapter:
  // src/content.js processUser() / findProfileMessageButton(): user-info, 私信/发私信, exclude aside.
  function openVisible(element){
    if(!visible(element))return false;
    const rect=element.getBoundingClientRect(),style=getComputedStyle(element);
    return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'&&style.opacity!=='0'&&!element.closest('[inert],[aria-hidden="true"]');
  }
  function profileMessageButtons(){
    return [...document.querySelectorAll('button,[role="button"]')].filter(openVisible).filter(element=>
      ['私信','发私信'].includes(clean(element.textContent))&&!element.closest('aside,[data-e2e="im-dialog"],[role="dialog"],dialog')
    );
  }
  function readyProfileButton(element){
    if(!element||!element.isConnected||element.disabled||element.getAttribute('aria-disabled')==='true'||getComputedStyle(element).pointerEvents==='none')return false;
    const rect=element.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    if(x<0||y<0||x>=innerWidth||y>=innerHeight)return false;
    const top=document.elementFromPoint(x,y);
    return !!top&&(top===element||element.contains(top));
  }
  let openingOperation=null;
  function interactiveChatEditors(){
    return [...document.querySelectorAll('[data-e2e="msg-input"] [contenteditable="true"],[data-e2e="msg-input"] textarea,[data-e2e="im-dialog"] textarea,[data-e2e="im-dialog"] [contenteditable="true"]')].filter(openVisible).filter(readyProfileButton);
  }
  function visibleConversationList(){
    return [...document.querySelectorAll('[data-e2e="im-dialog"] [data-e2e="conversation-item"]')].some(openVisible);
  }
  function avatarUrl(image){
    const source=String(image?.currentSrc||image?.src||'').trim();
    if(!source)return '';
    try{const url=new URL(source,location.href);if(!/^https?:$/.test(url.protocol))return '';url.hash='';return url.href}catch{return ''}
  }
  function knownAvatarUrlAsset(value){
    if(!value)return '';
    let url;try{url=new URL(value,location.href)}catch{return ''}
    if(url.protocol!=='https:'||url.username||url.password||url.port||!/^p\d+(?:-pc)?\.douyinpic\.com$/.test(url.hostname))return '';
    const match=/^\/img\/aweme-avatar\/(tos-[A-Za-z0-9-]+_[A-Za-z0-9_-]{20,})~c5_(\d{2,4})x(\d{2,4})\.(?:jpe?g|webp|png)$/.exec(url.pathname);
    if(!match||match[2]!==match[3]||Number(match[2])<16||Number(match[2])>4096)return '';
    return match[1];
  }
  function knownAvatarAsset(image){return knownAvatarUrlAsset(avatarUrl(image))}
  const avatarMatchKey=image=>{const asset=knownAvatarAsset(image);return asset?'asset:'+asset:avatarUrl(image)};
  function rowAvatarImages(item){
    const scopes=[...item.querySelectorAll('.commonIMAvataravatarContainer')].filter(openVisible);
    if(scopes.length)return scopes.length===1?[...scopes[0].querySelectorAll('img')].filter(openVisible):[];
    return [...item.querySelectorAll('img')].filter(openVisible).filter(image=>!image.closest('.conversationConversationItemtitle'));
  }
  function itemTitle(item){const titles=[...item.querySelectorAll('.conversationConversationItemtitle')].filter(openVisible);return titles.length===1?clean(titles[0].textContent):''}
  function rowProfiles(item){
    const anchors=new Set();
    if(item.matches('a[href]'))anchors.add(item);
    for(const element of item.querySelectorAll('.conversationConversationItemtitle,img')){
      const anchor=element.closest('a[href]');if(anchor&&(anchor===item||item.contains(anchor)))anchors.add(anchor);
      if(element.matches('.conversationConversationItemtitle'))for(const link of element.querySelectorAll('a[href]'))anchors.add(link);
    }
    const urls=[...anchors].map(anchor=>profile(anchor.href)).filter(Boolean);
    for(const name of ['data-sec-uid','sec-uid']){const id=clean(item.getAttribute(name));if(id&&/^[A-Za-z0-9_-]+$/.test(id))urls.push('https://www.douyin.com/user/'+id)}
    return [...new Set(urls)];
  }
  function profileOwners(){return [...document.querySelectorAll('[data-e2e="user-title"],h1')].filter(openVisible).filter(node=>!node.closest('[data-e2e="im-dialog"],[data-e2e="im-message"],.messageMessageBoxmessageBox,aside,nav'))}
  function profileOwnerMatches(task){return !!clean(task.name)&&profileOwners().some(node=>clean(node.textContent)===clean(task.name))}
  function profileAvatarImages(info){
    const fallback=()=>({images:info.flatMap(node=>[...node.querySelectorAll('img')].filter(openVisible)),source:'userInfoImages'});
    if(info.length!==1)return fallback();
    const excluded='[data-e2e="im-dialog"],[data-e2e="im-message"],.messageMessageBoxmessageBox,[data-e2e="conversation-item"],aside,nav,[role="navigation"]';
    for(let scope=info[0].parentElement,level=1;scope&&level<=2;scope=scope.parentElement,level++){
      const avatars=[...scope.querySelectorAll('[data-e2e="live-avatar"]')].filter(openVisible).filter(node=>!node.closest(excluded));
      if(avatars.length){const images=avatars.length===1?[...avatars[0].querySelectorAll('img')].filter(openVisible):[];return {images:images.length===1?images:[],source:'nearbyLiveAvatar'}}
    }
    return fallback();
  }
  function listCandidate(task){
    const target=profile(task.profileUrl),dialogs=[...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(openVisible);
    const items=dialogs.flatMap(dialog=>[...dialog.querySelectorAll('[data-e2e="conversation-item"]')].filter(openVisible));
    const expectedName=clean(task.name),ownerNodes=profileOwners(),owners=ownerNodes.map(node=>clean(node.textContent));
    const info=[...document.querySelectorAll('[data-e2e="user-info"]')].filter(openVisible);
    const avatarEvidence=profileAvatarImages(info),images=avatarEvidence.images;
    const profileAvatars=[...new Set(images.map(avatarMatchKey).filter(Boolean))];
    const rows=items.map(item=>({item,name:itemTitle(item),profiles:rowProfiles(item)}));
    // Counts and booleans explain incomplete hydration without recording names,
    // profile URLs, avatar URLs or conversation contents in diagnostics.
    const details={listItems:items.length,candidateCount:0,identitySource:'',
      expectedNamePresent:!!expectedName,routeMatchesTarget:!!target&&profile(location.href)===target,
      ownerTitleCount:owners.length,matchingOwnerCount:expectedName?owners.filter(name=>name===expectedName).length:0,
      userInfoCount:info.length,profileImageCount:images.length,profileAvatarCount:profileAvatars.length,profileAvatarSource:avatarEvidence.source,
      rowTitleCount:rows.filter(row=>row.name).length,
      rowTargetNameCount:expectedName?rows.filter(row=>row.name===expectedName).length:0,
      rowProfileLinkCount:rows.filter(row=>row.profiles.length).length,
      rowTargetProfileCount:rows.filter(row=>row.profiles.length===1&&row.profiles[0]===target).length};
    if(!items.length)return {item:null,details,reason:'消息列表尚未显示'};
    if(dialogs.length!==1)return {item:null,details,reason:'存在多个可见消息面板，不能确定目标会话'};
    const stable=rows.filter(row=>row.name&&row.profiles.length===1&&row.profiles[0]===target);
    if(stable.length){details.candidateCount=stable.length;details.identitySource='rowProfileLink';if(stable.length!==1)return {item:null,details,reason:'发现多个绑定目标主页的会话列表项'};if(!readyProfileButton(stable[0].item))return {item:null,details,reason:'目标会话列表项被遮挡或不可交互'};return {...stable[0],identitySource:'rowProfileLink',details}}
    if(!expectedName||profile(location.href)!==target||owners.filter(name=>name===expectedName).length!==1||info.length!==1||images.length!==1||profileAvatars.length!==1)return {item:null,details,reason:'消息列表已打开，未找到可核对的目标会话（主页姓名或唯一头像不足）'};
    const matches=rows.filter(row=>{
      if(row.profiles.length||row.name!==expectedName)return false;
      const avatars=[...new Set(rowAvatarImages(row.item).map(avatarMatchKey).filter(Boolean))];
      return avatars.length===1&&avatars[0]===profileAvatars[0];
    });
    details.candidateCount=matches.length;details.identitySource=matches.length?'profileNameAvatar':'';
    if(matches.length!==1)return {item:null,details,reason:matches.length?'发现多个同名同头像的候选会话，不能确定客户':'消息列表已打开，未找到可核对的目标会话（不能仅按昵称选择）'};
    const asset=knownAvatarAsset(images[0]);
    if(asset&&rows.filter(row=>rowAvatarImages(row.item).some(image=>knownAvatarAsset(image)===asset)).length!==1)return {item:null,details,reason:'头像资源被多个会话共享，不能确定客户'};
    if(!readyProfileButton(matches[0].item))return {item:null,details,reason:'目标候选会话被遮挡或不可交互'};
    return {...matches[0],identitySource:'profileNameAvatar',asset,owner:ownerNodes.find(node=>clean(node.textContent)===expectedName),profileImage:images[0],details};
  }
  function identityStructure(task){
    const messageTree='[data-e2e="im-message"],.messageMessageBoxmessageBox,[data-e2e="msg-input"]';
    const profileExcluded=messageTree+',[data-e2e="im-dialog"],[data-e2e="conversation-item"],aside,[role="dialog"],dialog';
    const all=(root,selector)=>[...root.querySelectorAll(selector)].filter(node=>!node.closest(messageTree));
    const shape=node=>node?{tag:node.tagName.toLowerCase(),class:[...node.classList].slice(0,6).map(value=>value.replace(/[^A-Za-z0-9_-]/g,'?').slice(0,64)),e2e:(node.getAttribute('data-e2e')||'').replace(/[^A-Za-z0-9_-]/g,'?').slice(0,64)}:null;
    const expectedName=clean(task.name),target=profile(task.profileUrl),routeSecUid=profile(location.href)?new URL(location.href).pathname.replace(/\/$/,'').split('/').pop():'';
    const titleInfo=node=>{
      // Read text only from title nodes that cannot contain a message subtree.
      const excluded=!!node.querySelector(messageTree),value=excluded?'':clean(node.textContent);
      return {node:shape(node),length:value.length,equalsTaskName:!!expectedName&&!excluded&&value===expectedName,textExcluded:excluded};
    };
    const withoutQuery=value=>{if(!value)return '';const url=new URL(value);url.search='';return url.href};
    const imageInfo=image=>{
      const rect=image.getBoundingClientRect();
      return {node:shape(image),parent:shape(image.parentElement),grandparent:shape(image.parentElement?.parentElement),width:Math.round(rect.width),height:Math.round(rect.height),naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,loaded:!!image.complete&&image.naturalWidth>0,httpSource:!!avatarUrl(image)};
    };
    const roots=all(document,'[data-e2e="user-info"]').filter(openVisible).filter(node=>!node.closest(profileExcluded)).slice(0,3);
    const owners=all(document,'[data-e2e="user-title"],h1').filter(openVisible).filter(node=>!node.closest(profileExcluded)).slice(0,6);
    const nearbyImages=new Set();
    for(const root of roots){
      for(let scope=root,level=0;scope&&level<=2;scope=scope.parentElement,level++){
        for(const image of all(scope,'img').filter(openVisible).filter(node=>!node.closest(profileExcluded))){if(nearbyImages.size<8)nearbyImages.add(image)}
      }
    }
    const profileImages=[...nearbyImages],sources=profileImages.map(avatarUrl),sourcesWithoutQuery=sources.map(withoutQuery),assets=profileImages.map(knownAvatarAsset);
    const rowNodes=all(document,'[data-e2e="im-dialog"] [data-e2e="conversation-item"]').filter(openVisible).slice(0,12);
    let identityBudget=10;
    const rows=rowNodes.map(item=>{
      const titles=all(item,'.conversationConversationItemtitle').filter(openVisible).slice(0,6),anchors=new Set();
      if(item.matches('a[href]'))anchors.add(item);
      for(const node of all(item,'.conversationConversationItemtitle,img')){
        const anchor=node.closest('a[href]');if(anchor&&(anchor===item||item.contains(anchor)))anchors.add(anchor);
        if(node.matches('.conversationConversationItemtitle'))for(const link of all(node,'a[href]'))anchors.add(link);
      }
      const profiles=[...new Set([...anchors].map(anchor=>profile(anchor.href)).filter(Boolean))];
      const selector='[data-sec-uid],[sec-uid],[data-uid],[data-user-id]';
      const identityNodes=[...(item.matches(selector)?[item]:[]),...all(item,selector)].slice(0,identityBudget);identityBudget-=identityNodes.length;
      const identities=identityNodes.map(node=>({node:shape(node),attributes:['data-sec-uid','sec-uid','data-uid','data-user-id'].flatMap(attribute=>{
        const value=node.getAttribute(attribute);return value===null?[]:[{attribute,valueShape:!value?'empty':/^\d+$/.test(value)?'numeric':/^[A-Za-z0-9_-]+$/.test(value)?'opaque':'other',equalsRouteSecUid:!!routeSecUid&&value===routeSecUid}];
      })}));
      const images=all(item,'img').filter(openVisible).slice(0,8).map((image,imageIndex)=>{
        const value=avatarUrl(image),noQuery=withoutQuery(value);
        const asset=knownAvatarAsset(image);
        return {imageIndex,...imageInfo(image),knownAvatarAsset:!!asset,matchesProfileAsset:assets.flatMap((source,index)=>asset&&source===asset?[index]:[]),matchesProfileExact:sources.flatMap((source,index)=>source&&source===value?[index]:[]),matchesProfileIgnoringQuery:sourcesWithoutQuery.flatMap((source,index)=>source&&source===noQuery?[index]:[])};
      });
      return {node:shape(item),titles:titles.map(titleInfo),profileLinkCount:profiles.length,equalsTarget:!!target&&profiles.includes(target),identities,images};
    });
    const chatTitles=all(document,'[data-e2e="im-dialog"] .StackLayoutStackChatHeadertitle,[data-e2e="im-dialog"] [data-e2e="chat-title"],[data-e2e="im-dialog"] [data-testid="chat-title"]').filter(openVisible).slice(0,6);
    const headers=chatTitles.map(title=>{
      const dialog=title.closest('[data-e2e="im-dialog"]'),header=conversationHeader(title,dialog),profiles=headerProfiles(header,title),asset=headerAvatarAsset(header,title);
      return {title:titleInfo(title),header:shape(header),stableProfileLinkCount:profiles.length,equalsTarget:!!target&&profiles.includes(target),knownAvatarAsset:!!asset,matchesProfileAsset:assets.flatMap((source,index)=>asset&&source===asset?[index]:[])};
    });
    return {version:1,limits:{profileRegions:3,ownerTitles:6,profileImages:8,rows:12,rowTitles:6,rowImages:8,identityNodes:10,chatHeaders:6},
      profileRegions:roots.map(node=>({node:shape(node),parent:shape(node.parentElement),grandparent:shape(node.parentElement?.parentElement)})),
      ownerTitles:owners.map(titleInfo),profileImages:profileImages.map(image=>({...imageInfo(image),inUserInfo:roots.some(root=>root.contains(image))})),rows,headers};
  }
  function verifyConversationEntry(task){
    const current=openingOperation,target=profile(task.profileUrl);
    if(!current||current.key!==operationKey(task)||current.target!==target||!current.conversationClickPending)throw Error('列表点击不属于当前打开会话操作');
    if(current.deadline&&Date.now()>=current.deadline)throw Error('打开会话已超时，未点击会话列表');
    assertNotCancelled(current.task);if(profile(location.href)!==target)throw Error('客户主页已变化，未点击会话列表');
    const reason=blocked();if(reason)throw Error(reason);
    if(interactiveChatEditors().length)throw Error('聊天输入区已打开，未重复点击会话列表');
    const candidate=listCandidate(current.task);
    if(!candidate.item||candidate.item!==current.item||candidate.identitySource!==current.rowIdentitySource)throw Error(candidate.reason||'目标会话列表身份已变化，未点击');
    const binding=listNavigation;
    if(binding?.key===current.key&&binding.identitySource==='profileNameAvatar'&&(candidate.asset!==binding.asset||candidate.owner!==binding.owner||candidate.profileImage!==binding.profileImage))throw Error('客户主页或头像证据已变化，未点击会话列表');
    const rect=candidate.item.getBoundingClientRect();
    return {ready:true,x:rect.left+rect.width/2,y:rect.top+rect.height/2,profileUrl:target,identitySource:candidate.identitySource};
  }
  function verifyProfileEntry(task){
    const current=openingOperation,key=operationKey(task),target=profile(task.profileUrl);
    if(!current||!key||current.key!==key||current.target!==target||!current.clickPending)throw Error('主页私信点击不属于当前打开会话操作');
    if(current.deadline&&Date.now()>=current.deadline)throw Error('打开会话已超时，未点击主页私信');
    assertNotCancelled(current.task);
    if(profile(location.href)!==current.target)throw Error('客户主页已变化，未点击私信');
    const reason=blocked();if(reason)throw Error(reason);
    if(!document.querySelector('[data-e2e="user-info"]'))throw Error('个人主页尚未加载，未点击私信');
    if(!profileOwnerMatches(current.task))throw Error('客户主页姓名尚未与任务一致，未点击私信');
    if(interactiveChatEditors().length)throw Error('聊天输入区已打开但目标会话尚未核对，未重复点击主页私信');
    const buttons=profileMessageButtons();
    if(buttons.length!==1||buttons[0]!==current.button||!readyProfileButton(buttons[0]))throw Error('主页私信按钮已变化或不可交互，未点击');
    const rect=buttons[0].getBoundingClientRect();
    return {ready:true,x:rect.left+rect.width/2,y:rect.top+rect.height/2,profileUrl:current.target};
  }
  const visibleImDialogs=()=>[...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(openVisible);
  function imCloseControl(task){
    const dialogs=visibleImDialogs();if(dialogs.length!==1)throw Error('未识别唯一可见消息面板，未关闭');
    const dialog=dialogs[0],editors=[...dialog.querySelectorAll('textarea,[contenteditable="true"]')].filter(openVisible);
    if(editors.some(editor=>editorContent(editor).hasContent))throw Error('消息面板存在未发送草稿，未关闭，请人工处理');
    let targetReady=false;try{assertTarget(task);targetReady=true}catch{}
    if(targetReady)throw Error('目标客户会话已经核对，未关闭');
    const controls=[...dialog.querySelectorAll('.StackLayoutStackTitleBarcloseImPage')].filter(openVisible);
    if(controls.length!==1||!readyProfileButton(controls[0]))throw Error('消息面板关闭控件不唯一或不可交互，未关闭');
    return {dialog,control:controls[0]};
  }
  function verifyImClose(task){
    const current=openingOperation,target=profile(task.profileUrl);
    if(!current||current.key!==operationKey(task)||current.target!==target||!current.closePending)throw Error('关闭面板不属于当前打开会话操作');
    if(current.deadline&&Date.now()>=current.deadline)throw Error('打开会话已超时，未关闭消息面板');
    assertNotCancelled(current.task);if(profile(location.href)!==target)throw Error('客户主页已变化，未关闭消息面板');
    const reason=blocked();if(reason)throw Error(reason);
    const found=imCloseControl(current.task);
    if(found.dialog!==current.closeDialog||found.control!==current.closeControl)throw Error('消息面板或关闭控件已变化，未关闭');
    const rect=found.control.getBoundingClientRect();return {ready:true,x:rect.left+rect.width/2,y:rect.top+rect.height/2,profileUrl:target,identitySource:'imCloseControl'};
  }
  function titleTextParkingPoint(owner,current,interactive){
    const walker=document.createTreeWalker(owner,NodeFilter.SHOW_TEXT),points=[];
    let node,visited=0;
    while((node=walker.nextNode())&&visited++<32){
      const parent=node.parentElement;
      if(!clean(node.nodeValue)||!parent||parent.closest(interactive)||!openVisible(parent))continue;
      const range=document.createRange();range.selectNodeContents(node);
      for(const rect of [...range.getClientRects()].slice(0,8)){
        if(rect.width>0&&rect.height>0)points.push({x:rect.left+rect.width/2,y:rect.top+rect.height/2,textNode:node});
      }
    }
    if(current.parkingPoint){
      const same=points.find(point=>point.textNode===current.parkingTextNode&&point.x===current.parkingPoint.x&&point.y===current.parkingPoint.y);
      if(!same)throw Error('客户标题静态文字或停泊点已变化，未移动鼠标');
      return same;
    }
    const safe=points.find(point=>{
      if(point.x<0||point.y<0||point.x>=innerWidth||point.y>=innerHeight)return false;
      const hit=document.elementFromPoint(point.x,point.y);
      return !!hit&&(hit===owner||owner.contains(hit))&&!hit.closest(interactive);
    });
    if(safe)return safe;
    // Return a text point covered by the old closing panel to the existing
    // bounded animation wait. Never move through an unrelated overlay.
    const closing=points.find(point=>{const hit=document.elementFromPoint(point.x,point.y);return hit&&(hit===current.closeDialog||current.closeDialog.contains(hit))});
    if(closing)return closing;
    throw Error('客户标题没有可命中的静态文字区域，未移动鼠标');
  }
  function verifyImCloseSettle(task){
    const current=openingOperation,target=profile(task.profileUrl);
    if(!current||current.key!==operationKey(task)||current.target!==target||!current.closePending||!current.closeDialog)throw Error('关闭后鼠标停泊不属于当前打开会话操作');
    assertNotCancelled(current.task);
    if(current.deadline&&Date.now()>=current.deadline)throw Error('打开会话已超时，未移动鼠标');
    if(profile(location.href)!==target)throw Error('客户主页已变化，未移动鼠标');
    const reason=blocked();if(reason)throw Error(reason);
    if(!profileOwnerMatches(current.task))throw Error('客户主页姓名尚未与任务一致，未移动鼠标');
    current.parkPending=true;
    let targetReady=false;try{assertTarget(current.task);targetReady=true}catch{}
    if(targetReady){
      current.parkPending=false;current.parkSource='targetConversationReady';
      return {ready:true,skip:true,pending:false,profileUrl:target,identitySource:'targetConversationReady'};
    }
    const dialogs=visibleImDialogs();
    if(dialogs.some(dialog=>dialog!==current.closeDialog))throw Error('关闭后出现未经核对的消息面板，未移动鼠标');
    if(openVisible(current.closeDialog))return {ready:false,pending:true,profileUrl:target};
    if(dialogs.length)throw Error('关闭后消息面板状态尚未核对，未移动鼠标');
    const excluded='[data-e2e="im-dialog"],[data-e2e="im-message"],.messageMessageBoxmessageBox,aside,nav,[role="navigation"]';
    const owners=[...document.querySelectorAll('[data-e2e="user-title"],h1')].filter(openVisible).filter(node=>!node.closest(excluded)&&clean(node.textContent)===clean(current.task.name));
    if(owners.length!==1)throw Error('未识别唯一客户静态标题，未移动鼠标');
    const owner=owners[0];
    const interactive='a,button,input,textarea,select,option,summary,label,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="menu"],[role^="menuitem"],[role="listbox"],[role="combobox"],[aria-haspopup],iframe,img,svg,video,audio,canvas,object,embed';
    const nonImageInteractive=interactive.replace(',img,',',');
    if(owner.closest(interactive)||owner.querySelector(nonImageInteractive))throw Error('客户标题含交互控件或媒体，未移动鼠标');
    const images=[...owner.querySelectorAll('img')].filter(openVisible);
    if(images.some(image=>{const rect=image.getBoundingClientRect();return rect.width>32||rect.height>32||image.closest(nonImageInteractive)}))throw Error('客户标题含非表情媒体，未移动鼠标');
    if(current.parkingTarget&&current.parkingTarget!==owner)throw Error('客户静态标题节点已变化，未移动鼠标');
    const rect=owner.getBoundingClientRect(),point=images.length?titleTextParkingPoint(owner,current,interactive):{x:rect.left+rect.width/2,y:rect.top+rect.height/2,textNode:null},x=point.x,y=point.y,hit=document.elementFromPoint(x,y);
    if(current.parkingTextNode&&current.parkingTextNode!==point.textNode)throw Error('客户标题静态文字节点已变化，未移动鼠标');
    // An opacity-zero closing panel can still receive pointer events. Only that
    // exact old panel may remain pending; unrelated overlays are never bypassed.
    if(hit&&(hit===current.closeDialog||current.closeDialog.contains(hit)))return {ready:false,pending:true,profileUrl:target};
    if(!readyProfileButton(owner))throw Error('客户静态标题被遮挡或不可命中，未移动鼠标');
    if(!hit||(hit!==owner&&!owner.contains(hit))||hit.closest(interactive))throw Error('客户标题停泊点不是静态区域，未移动鼠标');
    if(current.parkingPoint&&(current.parkingPoint.x!==x||current.parkingPoint.y!==y))throw Error('客户静态标题停泊点已变化，未移动鼠标');
    current.parkingTarget=owner;current.parkingTextNode=point.textNode;current.parkingPoint={x,y};current.parkSource='postCloseStaticProfile';
    return {ready:true,skip:false,pending:false,profileUrl:target,x,y,identitySource:'postCloseStaticProfile'};
  }
  async function openChat(task){
    const target=profile(task.profileUrl),started=Date.now();
    let stage='profile',lastError='',buttonCount=0,clicked=false,profileEntryClicks=0,conversationEntryClicks=0,imCloseClicks=0,resetCount=0,workflowDeadline=0,listDetails={listItems:0,candidateCount:0,identitySource:''};
    let failureStructure=null;
    const buttonDetails=()=>profileMessageButtons().map(element=>{
      const rect=element.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return {rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},hittable:readyProfileButton(element),disabled:!!element.disabled,hit:hit?{tag:hit.tagName,class:String(hit.className||'').slice(0,160),e2e:hit.getAttribute('data-e2e')||''}:null};
    });
    const fail=(phase,message)=>{
      const error=Error(`打开私信失败【${phase}】：${message}`);
      error.stage=phase;
      error.diagnostic={stage:phase,waitStage:stage,lastError:message,elapsedMs:Date.now()-started,buttonCandidates:buttonCount,clickedProfileButton:clicked,profileEntryClicks,conversationEntryClicks,imCloseClicks,resetCount,postCloseMouseMoves:openingOperation?.postCloseMouseMoves||0,parkPending:!!openingOperation?.parkPending,parkSource:openingOperation?.parkSource||'',visibleImCount:visibleImDialogs().length,interactiveEditorCount:interactiveChatEditors().length,...listDetails,viewport:{width:innerWidth,height:innerHeight},profileButtons:buttonDetails()};
      if(phase==='conversation_entry'||phase==='conversation_identity'||phase==='im_close'){
        if(!failureStructure){try{failureStructure=identityStructure(task)}catch{failureStructure={captureFailed:true}}}
        error.diagnostic.identityStructure=failureStructure;
      }
      return error;
    };
    const checkCancelled=()=>{if(wasCancelled(task))throw fail('cancelled',clicked?'任务已停止，未触发消息发送':'任务已停止，未点击主页私信入口')};
    const checkPlatform=()=>{checkCancelled();const reason=blocked();if(reason)throw fail('platform_check',reason)};
    const verified=()=>{assertTarget(task);return {opened:true,...readConversation(),openStage:'verified',openElapsedMs:Date.now()-started}};
    const key=operationKey(task);
    if(!key)throw fail('operation','打开会话任务缺少操作标识');
    if(openingOperation)throw fail('operation_busy','已有打开客户会话操作，请等待完成');
    const operation={key,target,task,button:null,clickPending:false,item:null,conversationClickPending:false,rowIdentitySource:'',closePending:false,closeDialog:null,closeControl:null,parkingTarget:null,parkingTextNode:null,parkingPoint:null,parkPending:false,parkSource:'',postCloseMouseMoves:0};openingOperation=operation;
    async function clickConversationEntry(){
      stage='conversation_entry';checkPlatform();
      if(conversationEntryClicks)throw fail(stage,'目标会话列表入口已点击一次，未重复点击');
      if(interactiveChatEditors().length)throw fail(stage,'聊天输入区已打开，未点击未核对的会话列表');
      const candidate=listCandidate(task);listDetails=candidate.details;
      if(!candidate.item)throw fail(stage,candidate.reason);
      operation.item=candidate.item;operation.rowIdentitySource=candidate.identitySource;operation.conversationClickPending=true;
      listNavigation?.observer?.disconnect();
      const binding={key,target,name:candidate.name,identitySource:candidate.identitySource,item:candidate.item,asset:candidate.asset||'',owner:candidate.owner,profileImage:candidate.profileImage,clicked:false,invalidated:false,layer:null,title:null};listNavigation=binding;
      try{
        verifyConversationEntry(task);
        const response=await chrome.runtime.sendMessage({type:'RX_CLICK_CONVERSATION_ENTRY',taskId:task.id,operationId:task.operationId});
        if(response?.error)throw Error(response.error);
        if(response?.data?.clicked!==true)throw Error('目标会话列表真实点击未确认');
        conversationEntryClicks++;binding.clicked=true;
      }catch(error){throw fail(stage,error.message)}finally{operation.conversationClickPending=false}
      checkPlatform();stage='conversation_identity';
    }
    async function closeImPanel(){
      stage='im_close';checkPlatform();
      if(imCloseClicks>=2)throw fail(stage,'消息面板关闭次数已达上限');
      try{return verified()}catch{}
      let found;try{found=imCloseControl(task)}catch(error){throw fail(stage,error.message)}
      operation.closeDialog=found.dialog;operation.closeControl=found.control;operation.closePending=true;operation.parkingTarget=null;operation.parkingTextNode=null;operation.parkingPoint=null;operation.parkPending=false;operation.parkSource='';
      try{
        verifyImClose(task);
        const response=await chrome.runtime.sendMessage({type:'RX_CLICK_IM_CLOSE',taskId:task.id,operationId:task.operationId});
        if(response?.error)throw Error(response.error);
        if(response?.data?.clicked!==true)throw Error('消息面板真实关闭点击未确认');
        if(response.data.postCloseMouseMoved===true&&response.data.parkSource==='postCloseStaticProfile')operation.postCloseMouseMoves++;
        if(['postCloseStaticProfile','targetConversationReady'].includes(response.data.parkSource))operation.parkSource=response.data.parkSource;
        imCloseClicks++;
      }catch(error){
        checkPlatform();if(profile(location.href)!==target)throw fail('profile','关闭期间客户主页已变化');
        try{return verified()}catch{}
        throw fail(stage,error.message);
      }finally{operation.closePending=false;operation.parkPending=false}
      const closeDeadline=Math.min(workflowDeadline,Date.now()+4000);
      while(Date.now()<closeDeadline){
        checkPlatform();if(profile(location.href)!==target)throw fail('profile','关闭期间客户主页已变化');
        try{return verified()}catch{}
        if(!visibleImDialogs().length)return null;
        await sleep(250);
      }
      throw fail(stage,'未确认消息面板已经关闭，未继续点击主页私信');
    }
    async function enterProfile(){
      stage='profile_button';let stableButton=null,stableSince=0;
      while(Date.now()<workflowDeadline){
        checkPlatform();if(profile(location.href)!==target)throw fail('profile','等待期间客户主页已变化，未点击私信');
        try{return verified()}catch(error){lastError=error.message}
        const buttons=profileMessageButtons();buttonCount=buttons.length;
        if(!profileOwnerMatches(task)){
          stableButton=null;lastError='客户主页姓名尚未与任务一致，等待资料加载';
        }else if(buttons.length!==1||!readyProfileButton(buttons[0])){
          stableButton=null;lastError='主页私信入口不唯一或不可交互';
        }else if(stableButton!==buttons[0]){stableButton=buttons[0];stableSince=Date.now()}
        else if(Date.now()-stableSince>=350){
          if(profileEntryClicks>=2)throw fail(stage,'主页私信点击次数已达上限');
          operation.button=stableButton;operation.clickPending=true;
          try{
            verifyProfileEntry(task);
            const response=await chrome.runtime.sendMessage({type:'RX_CLICK_PROFILE_ENTRY',taskId:task.id,operationId:task.operationId});
            if(response?.error)throw Error(response.error);
            if(response?.data?.clicked!==true)throw Error('主页私信真实点击未确认');
            clicked=true;profileEntryClicks++;
          }catch(error){throw fail(stage,error.message)}finally{operation.clickPending=false}
          checkPlatform();stage='conversation_identity';return null;
        }
        await sleep(250);
      }
      throw fail(stage,lastError||'主页私信入口未就绪');
    }
    try{
    checkCancelled();
    if(!target||profile(location.href)!==target)throw fail(stage,'请先打开任务指定的客户主页');
    checkPlatform();
    try{return verified()}catch(error){lastError=error.message}
    // Content script readiness does not imply that the React profile has hydrated.
    // Wait for the actual profile marker before searching its private-message entry.
    stage='profile_ready';const readinessDeadline=Date.now()+20000;
    while(Date.now()<readinessDeadline){
      checkPlatform();
      if(profile(location.href)!==target)throw fail('profile','等待期间客户主页已变化，未点击私信');
      if(document.querySelector('[data-e2e="user-info"]'))break;
      lastError='个人主页 user-info 尚未渲染';await sleep(250);
    }
    if(!document.querySelector('[data-e2e="user-info"]'))throw fail('profile_ready',lastError);
    // One deadline covers initial reset, profile clicks and later recovery.
    workflowDeadline=Date.now()+25000;operation.deadline=workflowDeadline;
    if(visibleImDialogs().length){const ready=await closeImPanel();if(ready)return ready}
    {const ready=await enterProfile();if(ready)return ready}
    let settleUntil=Date.now()+6000;lastError='等待目标会话打开';
    while(Date.now()<workflowDeadline){
      await sleep(250);checkPlatform();
      if(profile(location.href)!==target)throw fail('profile','等待会话期间客户主页已变化，未点击私信');
      try{return verified()}catch(error){lastError=error.message}
      const hasList=visibleConversationList(),hasEditor=interactiveChatEditors().length>0;
      const candidate=hasList?listCandidate(task):null;
      if(candidate){listDetails=candidate.details;if(!hasEditor){stage='conversation_entry';lastError=candidate.reason||'等待目标候选会话加载'}}
      if(Date.now()<settleUntil||conversationEntryClicks)continue;
      if(candidate?.item&&!hasEditor){await clickConversationEntry();lastError='已进入目标列表候选，等待稳定身份核对';continue}
      if(profileEntryClicks<2){
        const dialogs=visibleImDialogs(),hasClose=dialogs.some(dialog=>dialog.querySelector('.StackLayoutStackTitleBarcloseImPage'));
        // A list without an evidenced close control stays a bounded wait. Never
        // click a covered profile entry or invent an alternate close action.
        if(dialogs.length){
          if(!hasClose&&!hasEditor)continue;
          const ready=await closeImPanel();if(ready)return ready;resetCount++;
        }
        const ready=await enterProfile();if(ready)return ready;
        settleUntil=Date.now()+6000;lastError='已重置消息面板，等待目标会话核对';
      }
    }
    throw fail(stage,lastError||'目标会话尚未完成身份确认');
    }finally{if(openingOperation===operation)openingOperation=null}
  }
  function assertSendContext(task,read){
    if(task.sendContextCheck!==true)throw Error('任务缺少会话核对依据，请刷新任务');
    const expected=String(task.expectedIncomingId||'');
    if(!expected){if(read.messages.length)throw Error('首信任务的会话已有消息，需重新审核');return}
    const latest=read.messages.at(-1);
    if(!latest||latest.role!=='客户'||latest.id!==expected)throw Error('客户已产生新消息或客服已回复，旧任务已暂停');
  }
  function editorContent(editor){
    if(editor.value!==undefined){
      const progressText=String(editor.value).replace(/\r\n/g,'\n'),text=clean(progressText);
      return {text,progressText,unmarkedText:progressText,hasContent:!!text,hasAttachment:false,multipleBlocks:/[\r\n]/.test(progressText),unmarkedZeroWidth:(progressText.match(/[\u200B-\u200D\uFEFF]/g)||[]).length,markedFillerCount:0};
    }
    // Read a clone and omit only explicitly marked display placeholders. Keep
    // every marked/unmarked zero in the input transaction's logical raw text.
    const clone=editor.cloneNode(true);
    clone.querySelectorAll('[data-slate-placeholder="true"],[data-slate-placeholder=""]').forEach(node=>node.remove());
    let markedFillerCount=0,unmarkedZeroWidth=0,unmarkedText='';const walker=document.createTreeWalker(clone,NodeFilter.SHOW_TEXT);let node;
    while((node=walker.nextNode())){const count=(node.data.match(/[\u200B-\u200D\uFEFF]/g)||[]).length;if(node.parentElement.closest('[data-slate-zero-width]'))markedFillerCount+=count;else{unmarkedZeroWidth+=count;unmarkedText+=node.data}}
    const progressText=String(clone.textContent||'').replace(/\r\n/g,'\n'),text=clean(progressText);
    const hasText=!!text.replace(/[\u200B-\u200D\uFEFF]/g,'').trim();
    const hasAttachment=!!clone.querySelector('img,video,audio,iframe,canvas,svg,[data-slate-void="true"]');
    const blocks=[...clone.querySelectorAll('p,div,[data-slate-node="element"]')].filter(node=>node.getAttribute('data-slate-inline')!=='true'&&!node.closest('[data-slate-void="true"]'));
    const leafBlocks=blocks.filter(node=>!blocks.some(other=>other!==node&&node.contains(other)));
    const unmarkedBreaks=[...clone.querySelectorAll('br')].filter(node=>!node.closest('[data-slate-zero-width]'));
    const multipleBlocks=leafBlocks.length>1||unmarkedBreaks.length>(hasText?0:1)||/[\r\n]/.test(progressText);
    return {text,progressText,unmarkedText,hasContent:hasText||hasAttachment,hasAttachment,multipleBlocks,unmarkedZeroWidth,markedFillerCount};
  }
  function editorLiveParts(editor){
    const parts=[],walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT);let node;
    while((node=walker.nextNode())){
      const parent=node.parentElement;if(!parent||parent.closest('[data-slate-placeholder="true"],[data-slate-placeholder=""]'))continue;
      parts.push({node});
    }
    return parts;
  }
  function captureEditorBaseline(editor,current){
    const proof={editor,length:0,codePoint:0,retired:false,applied:false,nodeMatches:true,edge:'',edgeLocked:false,renderedCaretBoundary:0,invalid:false,rejectReason:0,rebuilds:0,nodes:editorLiveParts(editor).map(x=>x.node),caretBoundary:0};
    const reject=reason=>{proof.invalid=true;proof.rejectReason=reason;return proof};
    if(current.hasAttachment||current.multipleBlocks)return reject(1);
    const raw=current.progressText;if(raw==='')return proof;
    if(!/^[\u200B\uFEFF]$/.test(raw))return reject(2);
    const selection=document.getSelection();
    if(!selection?.isCollapsed||!selection.anchorNode||!editor.contains(selection.anchorNode))return reject(3);
    const range=document.createRange();range.selectNodeContents(editor);range.setEnd(selection.anchorNode,selection.anchorOffset);
    const fragment=range.cloneContents();fragment.querySelectorAll('[data-slate-placeholder="true"],[data-slate-placeholder=""]').forEach(e=>e.remove());
    const before=String(fragment.textContent||'');if(before!==''&&before!==raw)return reject(4);
    Object.assign(proof,{length:1,codePoint:raw.codePointAt(0),char:raw,edge:before===''?'trailing':'leading',caretBoundary:before===''?1:2});
    return proof;
  }
  function baselineProgress(editor,current,proof,expected,previous){
    const raw=current.progressText;if(!proof)return raw;proof.applied=false;proof.nodeMatches=proof.editor===editor&&editor.isConnected;
    if(!proof.nodeMatches)return raw;
    const nodes=editorLiveParts(editor).map(x=>x.node);if(nodes.length!==proof.nodes.length||nodes.some((node,index)=>node!==proof.nodes[index])){proof.rebuilds++;proof.nodes=nodes}
    if(!proof.length||proof.retired)return raw;
    // Initial caret placement is a hint, not the renderer's normalization rule.
    // Lock an edge only after a complete new-prefix ACK proves a unique side.
    const edges=proof.edgeLocked?[proof.edge]:['leading','trailing'];
    const withToken=(text,edge)=>edge==='leading'?proof.char+text:text+proof.char;
    // A baseline equal to a newly approved zero is not evidence that its key
    // committed: the full old-prefix+token state must remain pending.
    if(previous!==undefined&&edges.some(edge=>raw===withToken(previous,edge))){proof.applied=true;return previous}
    if(raw===expected){if(previous!==undefined||expected!=='')proof.retired=true;return raw}
    if(previous!==undefined&&raw===previous)return raw;
    const matches=edges.filter(edge=>raw===withToken(expected,edge));
    if(matches.length){
      proof.applied=true;
      if(previous!==undefined&&matches.length===1){proof.edge=matches[0];proof.edgeLocked=true;proof.renderedCaretBoundary=proof.edge==='trailing'?1:2}
      return expected;
    }
    return raw;
  }
  function baselineDiagnostic(proof){
    return {baselineLength:proof?.length||0,baselineCodePoint:proof?.codePoint||0,baselineApplied:!!proof?.applied,baselineRetired:!!proof?.retired,baselineNodeMatches:!!proof?.nodeMatches,
      baselineRejectReason:proof?.rejectReason||0,editorDescendantRebuilds:proof?.rebuilds||0,initialCaretBoundary:proof?.caretBoundary||0,editorRootMatches:!!proof?.nodeMatches,
      baselineEdgeLocked:!!proof?.edgeLocked,renderedCaretBoundary:proof?.renderedCaretBoundary||0};
  }
  function inputDiagnostic(value){
    if(!value||typeof value!=='object')return null;
    const result={};
    for(const name of ['expectedLength','previousLength','currentLength','confirmedLength','unmarkedZeroWidth','markedFillerCount','phase','characterIndex','pollCount','elapsedMs','characterElapsedMs','baselineLength','baselineCodePoint','unmarkedU200B','unmarkedU200C','unmarkedU200D','unmarkedFEFF','unmarkedLeadingCount','unmarkedTrailingCount','baselineRejectReason','editorDescendantRebuilds','initialCaretBoundary','renderedCaretBoundary','receiptVersion','receiptPollCount','receiptElapsedMs','receiptRows','receiptBeforeRows','receiptIndexedRows','receiptDuplicateIndexes','receiptOutgoingRows','receiptUnknownRoleRows','receiptExactRows','receiptLatestExactRows','receiptFreshExactRows','receiptSystemRowsSkipped','receiptLowerStatusNodes','receiptEditorLength','receiptFailedRows','receiptPendingRows']){
      const number=value[name];if(typeof number==='number'&&Number.isFinite(number)&&number>=0)result[name]=Math.min(1000000,Math.floor(number));
    }
    for(const name of ['isPrevious','isExpected','hasAttachment','multipleBlocks','focusMatches','selectionInEditor','timedOut','baselineApplied','baselineRetired','baselineNodeMatches','editorHasSlateRoot','editorRootMatches','baselineEdgeLocked','receiptOrdered','receiptTailAdvanced','receiptRowsIncreased','receiptAdvanced','receiptEditorRootMatches','receiptEditorConnected','receiptEditorCleared','receiptEditorHasAttachment','receiptEditorMultipleBlocks','receiptEditorHasInitialToken'])if(typeof value[name]==='boolean')result[name]=value[name];
    return Object.keys(result).length?result:null;
  }
  function editorProgressDiagnostic(current,editor,prefix,previous,confirmed,proof){
    const selection=document.getSelection(),unmarked=current.unmarkedText??current.progressText;
    return {expectedLength:prefix.length,previousLength:previous.length,currentLength:current.progressText.length,confirmedLength:confirmed.length,
      isPrevious:current.progressText===previous,isExpected:current.progressText===prefix,hasAttachment:current.hasAttachment,multipleBlocks:current.multipleBlocks,
      unmarkedZeroWidth:current.unmarkedZeroWidth,markedFillerCount:current.markedFillerCount,
      unmarkedU200B:(unmarked.match(/\u200B/g)||[]).length,unmarkedU200C:(unmarked.match(/\u200C/g)||[]).length,
      unmarkedU200D:(unmarked.match(/\u200D/g)||[]).length,unmarkedFEFF:(unmarked.match(/\uFEFF/g)||[]).length,
      unmarkedLeadingCount:(unmarked.match(/^[\u200B-\u200D\uFEFF]+/)||[''])[0].length,unmarkedTrailingCount:(unmarked.match(/[\u200B-\u200D\uFEFF]+$/)||[''])[0].length,
      ...baselineDiagnostic(proof),editorHasSlateRoot:editor.matches('[data-slate-editor="true"]'),focusMatches:document.activeElement===editor,
      selectionInEditor:!!selection&&!!selection.anchorNode&&!!selection.focusNode&&editor.contains(selection.anchorNode)&&editor.contains(selection.focusNode)};
  }
  const editorOperations=new Map();
  function editableTarget(state){
    if(state.editorCount!==1||!state.editor||!state.editor.isConnected||!openVisible(state.editor)||!readyProfileButton(state.editor))throw Error('未识别唯一可交互消息输入框');
    return state.editor;
  }
  function verifyEditorTask(task,prefix='',previousPrefix){
    const op=editorOperations.get(operationKey(task)),ack=previousPrefix!==undefined,previous=ack?previousPrefix:'',confirmed=op?.confirmedPrefix||'';
    let diagnostic={expectedLength:prefix.length,previousLength:previous.length,confirmedLength:confirmed.length};
    try{
      assertNotCancelled(task);const state=assertTarget(task),read=readConversation();
      if(!read.orderVerified||!read.directionVerified)throw Error('输入期间消息顺序或方向发生变化');
      assertSendContext(task,read);
      const editor=editableTarget(state),current=editorContent(editor);diagnostic=editorProgressDiagnostic(current,editor,prefix,previous,confirmed,op?.baseline);
      if(!op||op.editor!==editor||document.activeElement!==editor)throw Error('任务编辑器或焦点已变化，停止输入');
      if(op.approvedText!==String(task.text||''))throw Error('任务批准文本已变化，停止输入');
      if(current.hasAttachment||current.multipleBlocks)throw Error('输入框含附件或多段内容，停止输入以保护人工草稿');
      if(op.baseline?.invalid)throw Error('输入框初始零宽内容未获安全占位核验，停止输入');
      if(!ack){
        const effective=baselineProgress(editor,current,op.baseline,prefix);diagnostic=editorProgressDiagnostic(current,editor,prefix,previous,confirmed,op.baseline);
        const mismatch=effective!==prefix||prefix!==op.confirmedPrefix;
        if(mismatch)throw Error('输入框内容与任务输入进度不符，停止输入以保护人工草稿');
        return {ready:true,diagnostic};
      }
      const repeat=op.confirmedIndex>0&&prefix===op.confirmedPrefix&&previous===op.lastAckPrevious;
      const next=op.approvedCharacters[op.confirmedIndex];
      const advancing=previous===op.confirmedPrefix&&next!==undefined&&prefix===previous+next;
      if(!repeat&&!advancing)throw Error('输入确认不是批准文本的下一字符，停止输入');
      op.ackStarted=true;
      const effective=baselineProgress(editor,current,op.baseline,prefix,advancing?previous:undefined);diagnostic=editorProgressDiagnostic(current,editor,prefix,previous,confirmed,op.baseline);
      if(effective===prefix){
        if(advancing){op.lastAckPrevious=previous;op.confirmedPrefix=prefix;op.confirmedIndex++}
        diagnostic.confirmedLength=op.confirmedPrefix.length;
        return {ready:true,pending:false,diagnostic};
      }
      if(advancing&&effective===previous)return {ready:false,pending:true,diagnostic};
      throw Error('输入框内容与任务输入进度不符，停止输入以保护人工草稿');
    }catch(error){error.diagnostic=inputDiagnostic(diagnostic);throw error}
  }
  const attempts=new Map();
  const sendOperations=new Map();
  function verifiedSendEditor(task,editor,baseline,layer){
    assertNotCancelled(task);const state=assertTarget(task),selection=document.getSelection();
    const selected=editor.tagName==='TEXTAREA'?editor.selectionStart===editor.selectionEnd:!!selection?.isCollapsed&&!!selection.anchorNode&&!!selection.focusNode&&editor.contains(selection.anchorNode)&&editor.contains(selection.focusNode);
    if(state.layer!==layer||editableTarget(state)!==editor||!editor.isConnected||document.activeElement!==editor||!selected){
      const current=editorContent(editor);if(baseline)baseline.nodeMatches=state.editor===editor&&editor.isConnected;
      const error=Error('发送前编辑器或焦点选区发生变化，已保留草稿');error.diagnostic=editorProgressDiagnostic(current,editor,String(task.text),'',String(task.text),baseline);throw error;
    }
    const read=readConversation();if(!read.orderVerified||!read.directionVerified)throw Error('会话状态发生变化，暂停发送');assertSendContext(task,read);
    const current=editorContent(editor),progress=baselineProgress(editor,current,baseline,String(task.text));
    if(current.hasAttachment||current.multipleBlocks||progress!==String(task.text)){
      const error=Error('输入内容未被页面确认，暂停发送');error.diagnostic=editorProgressDiagnostic(current,editor,String(task.text),'',String(task.text),baseline);throw error;
    }
    return state;
  }
  function taskSendControls(editor,layer){
    const scope=editor.closest('[data-e2e="msg-input"]')||layer;
    return [...new Set([...scope.querySelectorAll('.e2e-send-msg-btn,.messageMsgInputpublishBtn,[data-e2e="send-msg-btn"],button[aria-label*="发送"],button,[role="button"]')])].filter(openVisible).filter(readyProfileButton).filter(e=>e.matches('.e2e-send-msg-btn,.messageMsgInputpublishBtn,[data-e2e="send-msg-btn"],button[aria-label*="发送"]')||clean(e.textContent)==='发送'||e.getAttribute('data-e2e')==='send-message');
  }
  function verifyTaskSend(task){
    const op=sendOperations.get(operationKey(task));
    if(!op||Date.now()>=op.deadline)throw Error('发送操作不存在或已过期，未点击发送');
    if(String(task.text||'')!==op.approvedText||profile(task.profileUrl)!==profile(op.task.profileUrl)||clean(task.name)!==clean(op.task.name)||String(task.expectedIncomingId||'')!==String(op.task.expectedIncomingId||'')||task.sendContextCheck!==op.task.sendContextCheck)throw Error('发送请求与已批准任务不一致，未点击发送');
    verifiedSendEditor(op.task,op.editor,op.baseline,op.layer);
    const controls=taskSendControls(op.editor,op.layer),control=controls[0];
    if(controls.length!==1||control!==op.button||!control.isConnected||control.disabled||control.getAttribute('aria-disabled')==='true')throw Error('发送控件已变化或不可用，未点击发送');
    assertNotCancelled(op.task);if(Date.now()>=op.deadline)throw Error('发送操作已过期，未点击发送');
    const rect=control.getBoundingClientRect();
    return {ready:true,x:rect.left+rect.width/2,y:rect.top+rect.height/2,profileUrl:profile(op.task.profileUrl),identitySource:'taskSendControl'};
  }
  async function send(task){
    if(!task.id||!task.text||!task.profileUrl)return {status:'failed',attempted:false,error:'任务缺少身份或内容'};
    if(attempts.has(task.id))return attempts.get(task.id);
    let attempted=false,baseline=null,sendKey='',sendOperation=null,receiptDiagnostic=null;
    try{
      assertNotCancelled(task);
      const state=assertTarget(task),read=readConversation();
      if(!read.orderVerified||!read.directionVerified)throw Error('消息顺序或方向未确认，暂停发送');
      assertSendContext(task,read);
      const editor=editableTarget(state);
      if(editorContent(editor).hasContent)throw Error('输入框已有未发送内容，请人工处理后重试');
      const before=messageNodes(state.layer).map(parsed),beforeNodes=new Set(before.map(x=>x.node)),beforeIds=new Set(before.filter(x=>x.platformId).map(x=>x.platformId));
      editor.focus();
      if(editor.tagName==='TEXTAREA'){
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,task.text);
        editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:task.text}));
        editor.dispatchEvent(new Event('change',{bubbles:true}));
      }else{
        // Port the reference's trusted key-event path. Direct textContent/input
        // mutation does not update Slate's internal state. Never select-all or clear.
        const key=operationKey(task);if(!key)throw Error('任务缺少受控输入操作标识，请刷新任务');
        const initial=editorContent(editor);baseline=captureEditorBaseline(editor,initial);
        if(baseline.invalid||initial.hasAttachment||initial.multipleBlocks){const error=Error('输入框初始内容未获安全占位核验，停止输入');error.diagnostic=editorProgressDiagnostic(initial,editor,'','','',baseline);throw error}
        editorOperations.set(key,{editor,baseline,approvedText:String(task.text),approvedCharacters:Array.from(String(task.text)),confirmedPrefix:'',confirmedIndex:0,lastAckPrevious:null,ackStarted:false});
        try{
          const typed=await chrome.runtime.sendMessage({type:'RX_TYPE_TASK_EDITOR',taskId:task.id,operationId:task.operationId});
          if(typed?.error){const error=Error(typed.error);error.diagnostic=inputDiagnostic(typed.diagnostic);throw error}if(!typed?.data?.typed)throw Error('编辑器真实输入未确认');
          const progress=editorOperations.get(key);
          if(progress?.ackStarted&&progress.confirmedPrefix!==progress.approvedText)throw Error('批准文本尚未逐字确认，暂停发送');
        }finally{editorOperations.delete(key)}
      }
      await sleep(200);verifiedSendEditor(task,editor,baseline,state.layer);
      const buttons=taskSendControls(editor,state.layer);
      if(buttons.length!==1||buttons[0].disabled||buttons[0].getAttribute('aria-disabled')==='true')throw Error('发送按钮不可用，请人工处理');
      assertNotCancelled(task);
      sendKey=operationKey(task);if(!sendKey)throw Error('任务缺少受控发送操作标识，未点击发送');
      sendOperation={task:Object.freeze({...task,text:String(task.text)}),approvedText:String(task.text),editor,baseline,layer:state.layer,button:buttons[0],deadline:Date.now()+8000};
      sendOperations.set(sendKey,sendOperation);
      // A lost reply may follow a delivered mouse press. Arm unknown first and
      // roll it back only on an explicit, structured zero-attempt response.
      attempted=true;attempts.set(task.id,{status:'unknown',attempted:true,error:'发送结果尚未确认'});
      let response,timer;
      try{response=await Promise.race([chrome.runtime.sendMessage({type:'RX_CLICK_TASK_SEND',taskId:task.id,operationId:task.operationId}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('受控发送响应超时，请人工核对，不会自动重发')),8000)})])}finally{clearTimeout(timer)}
      if(response?.error)throw Error(response.error);
      const clicked=response?.data;
      if(clicked?.clicked===false&&clicked.attempted===false&&typeof clicked.error==='string'&&clicked.error){attempted=false;attempts.delete(task.id);throw Error(clicked.error)}
      if(clicked?.clicked!==true||clicked.attempted!==true)throw Error(clicked?.error||'受控发送结果未确认，请人工核对，不会自动重发');
      const receiptStarted=Date.now();receiptDiagnostic={receiptVersion:1,receiptPollCount:0};
      for(let i=0;i<32;i++){
        await sleep(250);const reason=blocked();if(reason)throw Error(reason);
        const current=assertTarget(task),stats={},rows=messageNodes(current.layer,stats).map(parsed),indexes=rows.map(x=>x.index);
        const ordered=rows.every(x=>x.index!==null)&&new Set(indexes).size===indexes.length;
        const previousTail=before.filter(x=>x.index===0),tailAdvanced=previousTail.length===1&&rows.filter(x=>previousTail[0].platformId?x.platformId===previousTail[0].platformId:x.role===previousTail[0].role&&x.text===previousTail[0].text&&x.at===previousTail[0].at).length===1&&rows.some(x=>(previousTail[0].platformId?x.platformId===previousTail[0].platformId:x.role===previousTail[0].role&&x.text===previousTail[0].text&&x.at===previousTail[0].at)&&x.index>=1);
        const clear=current.editor===editor&&editor.isConnected?editorContent(editor):null;
        const editorCleared=!!clear&&!clear.hasAttachment&&!clear.multipleBlocks&&(clear.progressText===''||baseline?.length===1&&clear.progressText===baseline.char);
        const advanced=ordered&&editorCleared&&(rows.length>before.length||tailAdvanced);
        const exact=rows.filter(x=>x.text===clean(task.text)),indexed=indexes.filter(index=>index!==null);
        receiptDiagnostic={receiptVersion:1,receiptPollCount:i+1,receiptElapsedMs:Date.now()-receiptStarted,receiptRows:rows.length,receiptBeforeRows:before.length,
          receiptIndexedRows:indexed.length,receiptDuplicateIndexes:indexed.length-new Set(indexed).size,receiptOutgoingRows:rows.filter(x=>x.role==='客服').length,
          receiptUnknownRoleRows:rows.filter(x=>x.role==='待确认').length,receiptExactRows:exact.length,receiptLatestExactRows:exact.filter(x=>x.role==='客服'&&x.index===0).length,
          receiptFreshExactRows:exact.filter(x=>x.platformId?!beforeIds.has(x.platformId):!beforeNodes.has(x.node)).length,receiptSystemRowsSkipped:stats.systemRowsSkipped,
          receiptLowerStatusNodes:rows.reduce((sum,row)=>sum+row.lowerStatusCount,0),receiptFailedRows:rows.filter(row=>row.receiptBlocked).length,receiptPendingRows:rows.filter(row=>row.receiptPending).length,receiptEditorLength:clear?.progressText.length||0,
          receiptOrdered:ordered,receiptTailAdvanced:tailAdvanced,receiptRowsIncreased:rows.length>before.length,receiptAdvanced:advanced,
          receiptEditorRootMatches:current.editor===editor,receiptEditorConnected:editor.isConnected,receiptEditorCleared:editorCleared,
          receiptEditorHasAttachment:!!clear?.hasAttachment,receiptEditorMultipleBlocks:!!clear?.multipleBlocks,receiptEditorHasInitialToken:!!clear&&baseline?.length===1&&clear.progressText===baseline.char};
        const observed=rows.find(x=>x.role==='客服'&&x.text===clean(task.text)&&!x.receiptBlocked&&!x.receiptPending&&x.index===0&&advanced&&(x.platformId?!beforeIds.has(x.platformId):!beforeNodes.has(x.node)));
        if(observed){const result={status:'sent',attempted:true,messageId:observed.platformId||'observed:'+hash(task.id+'|'+task.text)+'|'+Date.now()};attempts.set(task.id,result);return result}
      }
      throw Error('已点击发送，未观察到可靠发送回执；请人工核对，不会自动重发');
    }catch(e){const diagnostic=e.diagnostic?.identityVersion===1?e.diagnostic:inputDiagnostic(e.diagnostic||receiptDiagnostic),result={status:attempted?'unknown':'failed',attempted,error:e.message,paused:!!blocked(),...(diagnostic?{diagnostic}:{})};if(attempted)attempts.set(task.id,result);return result}
    finally{if(sendKey&&sendOperations.get(sendKey)===sendOperation)sendOperations.delete(sendKey)}
  }
  const registration={version:adapterVersion};
  Object.defineProperty(globalThis,'__RX_RECEPTION_CONTENT__',{value:registration});
  chrome.runtime.onMessage.addListener((m,s,reply)=>{
    if(m.type==='RX_RECEPTION_READY'){reply({data:{version:registration.version,ready:true}});return false}
    if(m.type==='RX_VERIFY_TASK_SEND'){
      try{reply({data:verifyTaskSend(m.task||{})})}catch(e){reply({error:e.message,diagnostic:inputDiagnostic(e.diagnostic)})}return false;
    }
    if(m.type==='RX_VERIFY_IM_CLOSE_SETTLE'){
      try{reply({data:verifyImCloseSettle(m.task||{})})}catch(e){reply({error:e.message})}return false;
    }
    if(m.type==='RX_VERIFY_IM_CLOSE'){
      try{reply({data:verifyImClose(m.task||{})})}catch(e){reply({error:e.message})}return false;
    }
    if(m.type==='RX_VERIFY_CONVERSATION_ENTRY'){
      try{reply({data:verifyConversationEntry(m.task||{})})}catch(e){reply({error:e.message})}return false;
    }
    if(m.type==='RX_CANCEL_TASK'){
      const key=operationKey({id:m.taskId,operationId:m.operationId});
      if(key){cancelledOperations.add(key);while(cancelledOperations.size>100)cancelledOperations.delete(cancelledOperations.values().next().value)}
      reply({data:{cancelled:!!key}});return false;
    }
    if(m.type==='RX_VERIFY_EDITOR'){
      try{reply({data:verifyEditorTask(m.task||{},String(m.prefix||''),Object.prototype.hasOwnProperty.call(m,'previousPrefix')?String(m.previousPrefix??''):undefined)})}catch(e){reply({error:e.message,diagnostic:inputDiagnostic(e.diagnostic)})}return false;
    }
    if(m.type==='RX_VERIFY_PROFILE_ENTRY'){
      try{reply({data:verifyProfileEntry(m.task||{})})}catch(e){reply({error:e.message})}return false;
    }
    if(!['RX_READ_CONVERSATION','RX_OPEN_CHAT','RX_SEND'].includes(m.type))return;
    (async()=>m.type==='RX_READ_CONVERSATION'?readConversation():m.type==='RX_OPEN_CHAT'?openChat(m.task||m):send(m.task||m))().then(data=>reply({data})).catch(e=>reply({error:e.message,stage:e.stage||'',diagnostic:e.diagnostic||null,paused:!!blocked()}));return true;
  });
})();
