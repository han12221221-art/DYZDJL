(function(){
  'use strict';
  const paths={overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',knowledge:'M3 4h7a3 3 0 0 1 2 1 3 3 0 0 1 2-1h7v16h-7a3 3 0 0 0-2 1 3 3 0 0 0-2-1H3zM12 5v16',business:'M4 21V5l8-3 8 3v16M2 21h20M8 7h1m6 0h1M8 11h1m6 0h1M8 15h1m6 0h1M10 21v-3h4v3',crm:'M20 11v1a8 8 0 1 1-8-8h1M20 4l-8 8M16 4h4v4M15 11a3 3 0 1 1-3-2',outreach:'M4 4h16v12H9l-5 4zM8 8h8M8 12h5',workflow:'M7 7h13l-3-3M17 17H4l3 3M20 7l-3 3M4 17l3-3',agent:'m12 3 9 9-9 9-9-9zM8 12l3 3 5-6',plugins:'M8 7V3m8 4V3M6 7h12v5a6 6 0 0 1-6 6v4m-6-15v5a6 6 0 0 0 6 6',collection:'M20 11a8 8 0 1 1-8-8h1M16 3h5v5M21 3l-9 9',videos:'m8 4 12 8-12 8z',tasks:'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',metrics:'M4 21V3M4 21h17M9 17v-6M14 17V7M19 17V4'};
  const groups=[['工作空间 / WORKSPACE',['overview','knowledge','business']],['获客与跟进 / GROWTH',['crm','outreach','workflow','agent']],['资料与研究 / RESEARCH',['collection','videos','tasks','metrics']],['系统管理 / SYSTEM',['plugins']]];
  const nav=document.getElementById('nav');
  if(!nav)return;
  const brandSmall=document.querySelector('body>aside .brand small'),version=document.querySelector('body>aside .version'),pill=document.querySelector('.shell>header .pill'),footer=document.querySelector('.shell>footer');
  const originals={brand:brandSmall?.textContent,version:version?.textContent,pill:pill?.textContent,footer:footer?.innerHTML};
  let operations=false;
  function sync(){
    const route=location.hash.slice(1).split('/')[0],next=route==='crm'||route==='outreach'||route==='agent';
    if(next)document.body.dataset.operationsPage=route;else delete document.body.dataset.operationsPage;
    if(next!==operations){
      operations=next;
      if(brandSmall)brandSmall.textContent=next?'业务增长工作台':originals.brand;
      if(version)version.textContent=next?'雨棚 · 销售与安装':originals.version;
      if(pill)pill.textContent=next?'业务工作台':originals.pill;
      if(footer)footer.innerHTML=next?'雨棚厂家工作台 · 铝合金雨棚销售与安装 <span>评论采集 → 客户跟进 → 客资交接</span>':originals.footer;
    }
    if(!next){nav.querySelectorAll('.ops-nav-group').forEach(el=>el.remove());return}
    const links=Array.from(nav.querySelectorAll('a[href^="#"]'));
    const signature=links.map(a=>a.getAttribute('href')).sort().join('|');
    if(nav.dataset.operationsSignature===signature&&nav.querySelector('.ops-nav-group'))return;
    const byId=new Map(links.map(a=>[a.getAttribute('href').slice(1),a])),fragment=document.createDocumentFragment();
    for(const [label,ids]of groups){
      const existing=ids.map(id=>[id,byId.get(id)]).filter(([,a])=>a);
      if(!existing.length)continue;
      const title=document.createElement('div');title.className='ops-nav-group';title.textContent=label;fragment.append(title);
      for(const [id,a]of existing){
        const target=a.querySelector('.nav-icon');
        if(target&&paths[id])target.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[id]+'"/></svg>';
        fragment.append(a);byId.delete(id);
      }
    }
    for(const a of byId.values())fragment.append(a);
    nav.dataset.operationsSignature=signature;nav.replaceChildren(fragment);
  }
  new MutationObserver(sync).observe(nav,{childList:true});
  window.addEventListener('hashchange',sync);
  sync();
})();
