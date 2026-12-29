'use strict';
(()=>{
  function parse(value){
    const words=[...new Set(String(value||'').split(/[，,\r\n]/).map(x=>x.trim()).filter(Boolean))];
    if(words.length>40)throw Error('搜索关键词最多保存 40 个，请减少后再保存');
    return words;
  }
  function sample(value,random=Math.random){
    const words=parse(value);
    for(let i=words.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[words[i],words[j]]=[words[j],words[i]];}
    const chosen=[],seen=new Set();
    const add=w=>{const t=term(w);if(t&&!seen.has(t)){chosen.push(w);seen.add(t);return true;}return false;};
    for(const [g,n]of Object.entries(quotas)){let count=0;for(const w of words)if(group(w)===g&&count<n&&add(w))count++;}
    for(const w of words)if(chosen.length<8)add(w);
    return chosen;
  }
  const quotas={案例:3,日常:2,技术:2,本地:1};
  const term=word=>word.replace(/^(案例|日常|技术|本地)[:：]\s*/,'');
  function group(word){
    const explicit=word.match(/^(案例|日常|技术|本地)[:：]/);if(explicit)return explicit[1];
    if(/四川|成都|绵阳|德阳|南充|泸州|宜宾|乐山|自贡|眉山|达州|遂宁/.test(word))return '本地';
    if(/段子|日常|老板|包工头|项目经理|工程人|工地生活/.test(word))return '日常';
    if(/案例|故事|纠纷|争议|垫资|亏损|工程款|结算|避坑|签证|合同|漏项|律师/.test(word))return '案例';
    return '技术';
  }
  const api={parse,sample,group,term,quotas};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else globalThis.EngineeringKeywords=api;
})();
