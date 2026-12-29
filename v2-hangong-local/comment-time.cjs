'use strict';
// Dates are normalized to calendar dates in Asia/Shanghai, never ingestion time.
const day = d => new Date(d).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
function parseDate(raw, clock=new Date()) {
  const today=day(clock), text=String(raw||'').trim();
  const make=(y,m,d)=>{const s=`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;const t=new Date(s+'T12:00:00+08:00');return Number.isFinite(+t)&&day(t)===s&&s<=today?s:'';};
  let m=text.match(/^(\d{4})[-年/.](\d{1,2})[-月/.](\d{1,2})(?:日)?(?:$|\s|T|[·・])/);
  if(m)return make(+m[1],+m[2],+m[3]);
  if(/^(刚刚|今天|\d+\s*(秒|分钟|小时)前)(?:$|\s|[·・])/.test(text))return today;
  m=text.match(/^(昨天|前天|\d+\s*天前)(?:$|\s|[·・])/);
  if(m){const n=m[1]==='昨天'?1:m[1]==='前天'?2:parseInt(m[1]);return day(new Date(today+'T12:00:00+08:00').getTime()-n*86400000);}
  m=text.match(/^(\d+)\s*(周|星期|个月|月|年)前(?:$|\s|[·・])/);
  if(m){
    const n=Number(m[1]),unit=m[2];
    if(n>100)return '';
    if(unit==='周'||unit==='星期')return day(new Date(today+'T12:00:00+08:00').getTime()-(n+1)*7*86400000);
    const [y,mo,d]=today.split('-').map(Number),months=(n+1)*(unit==='年'?12:1);
    const first=new Date(Date.UTC(y,mo-1-months,1));
    const last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
    return make(first.getUTCFullYear(),first.getUTCMonth()+1,Math.min(d,last));
  }
  // Month/day without a year is ambiguous near the cutoff; keep for review.
  return '';
}
function timeFilter(lead,days,clock=new Date()) {
  if(![30,90,180].includes(Number(days)))return {pass:false,status:'待核实',reason:'时间范围配置无效'};
  const date=parseDate(lead.comment_date,clock);
  if(!date)return {pass:false,status:'待核实',reason:'评论发表时间未识别或缺少年份，暂不调用 AI'};
  const cutoff=day(new Date(day(clock)+'T12:00:00+08:00').getTime()-Number(days)*86400000);
  return date<cutoff?{pass:false,status:'排除',reason:`评论早于近${days}天范围，不调用 AI`}:{pass:true};
}
module.exports={parseDate,timeFilter};
