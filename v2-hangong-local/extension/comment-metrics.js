(function(root){
  'use strict';
  const parseCount=raw=>{
    const s=String(raw??'').replace(/,/g,'').trim();
    const m=s.match(/^(\d+(?:\.\d+)?)(万|w|W|千|k|K)?\+?$/);
    return m?Math.floor(Number(m[1])*({万:10000,w:10000,W:10000,千:1000,k:1000,K:1000}[m[2]]||1)):null;
  };
  function read(item){
    const owned=node=>!node.closest||node.closest('[data-e2e="comment-item"],[data-comment-id],.comment-item,[class*="CommentItem"]')===item;
    const metric=selector=>{
      for(const node of item.querySelectorAll(selector)){
        if(!owned(node))continue;
        for(const raw of [node.getAttribute('data-count'),node.getAttribute('aria-label'),node.textContent]){
          const n=parseCount(String(raw??'').replace(/^(点赞|获赞|回复)\s*[:：]?\s*/,'').replace(/\s*(个赞|赞|条回复|个回复|回复)$/,''));
          if(n!==null)return n;
        }
      }
      return null;
    };
    let replies=metric('[data-e2e="comment-reply-count"],[data-e2e="reply-count"],[aria-label^="回复"]');
    if(replies===null)for(const node of item.querySelectorAll('button,span,a')){
      if(!owned(node))continue;
      const m=String(node.textContent||'').trim().match(/^(?:展开|查看)(?:全部)?\s*([\d.,]+[万wW千kK]?)\s*(?:条|个)?回复$/);
      if(m){replies=parseCount(m[1]);break;}
    }
    return {commentLikes:metric('[data-e2e="comment-like-count"],[data-e2e="comment-like"] ,[data-e2e="comment-digg"],[aria-label^="点赞"],[aria-label^="获赞"]'),commentReplies:replies};
  }
  const api={parseCount,read};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.CommentMetrics=api;
})(globalThis);
