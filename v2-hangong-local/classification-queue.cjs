'use strict';

const transient=error=>/fetch failed|network|timeout|timed out|abort|HTTP (?:429|5\d\d)/i.test(String(error?.message||error));

function createClassificationQueue(classify,onError,{concurrency=1,maxAttempts=3,retryDelayMs=1500}={}){
  const pending=[],known=new Set(),errors=new Map();
  let active=0;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function run(id){
    for(let attempt=1;attempt<=maxAttempts;attempt++){
      try{await classify(id);return;}
      catch(error){
        if(attempt===maxAttempts||!transient(error)){errors.set(id,error.message||String(error));onError(id,error);return;}
        await sleep(retryDelayMs*attempt);
      }
    }
  }
  function pump(){
    while(active<concurrency&&pending.length){
      const id=pending.shift();active++;
      void run(id).finally(()=>{active--;known.delete(id);pump();});
    }
  }
  function add(id){if(!id||known.has(id))return false;errors.delete(id);known.add(id);pending.push(id);pump();return true;}
  return {add,has:id=>known.has(id),error:id=>errors.get(id)||''};
}

module.exports={createClassificationQueue};
