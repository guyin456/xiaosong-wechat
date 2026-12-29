const theme = require('./theme');
// Only the opening amount and explicitly reviewed months count as saved.
const {cash}=require('./ledger-view');
const {index,offset}=require('./saving-goal');
const {available}=require('./saving-budget');
const monthLabel=m=>Number(m.slice(0,4))+' 年 '+Number(m.slice(5))+' 月';
const reviewed=(goal,m)=>Object.prototype.hasOwnProperty.call(goal.reviews||{},m);
const limit=(goal,month)=>month<goal.start?goal.start:month>goal.end?goal.end:month;
function savedThrough(goal,month) {
  return Object.entries(goal.reviews||{}).reduce((n,[m,v])=>n+(m<=month?v:0),goal.opening);
}

function progress(goal,month,today,context,extra=0) {
  if (!goal?.start) return null;
  const {start,end,cents,opening}=goal;
  const {budget,future}=context;
  const length=index(end)-index(start)+1;
  const cutoff=[month,today,end].sort()[0];
  const selected=month>=start && month<=end && month<=today;
  const done=selected && reviewed(goal,month);
  const free=available(budget)-extra;
  const gap=Math.max(0,cents-savedThrough(goal,cutoff));
  const months=Math.max(0,Math.min(length,index(end)-index(cutoff)+(done?0:1)));
  const need=months?Math.ceil(gap/months):gap;
  const target=Math.max(opening,cents);
  const planned=Array.from({length:length+1},(_,i)=>Math.round(opening+(target-opening)*i/length));
  const actual=[opening];
  const elapsed=Math.max(0,index(cutoff)-index(start)+1);
  const count=elapsed-(selected&&!done?1:0);
  let missing=0;
  for (let i=0;i<count;i++) {
    const key=offset(start,i);
    if (!reviewed(goal,key)) missing++;
    actual.push(actual[i]+(goal.reviews?.[key]||0));
  }
  const saved=actual[actual.length-1];
  const estimate=selected&&!done?saved+Math.max(0,free):null;
  const caption={start,end,amount:cash(saved),left:cash(gap),percent:Math.min(100,Math.floor(saved*100/cents)),
    title:!gap?'已达成':month<start?'尚未开始':month>end?'计划已结束':!months?'待调整期限':'每月要存 '+cash(need),
    through:cutoff<start?'期初':cutoff,estimated:estimate==null?'':cash(estimate)};
  let eta=!gap?'已完成':'资料不足';
  if (gap && selected) {
    let remaining=gap-(done?0:Math.max(0,free));
    if (remaining<=0) eta=monthLabel(month);
    else if (future) {
      eta='暂难达成';
      for (let i=1;i<=120;i++) {
        const m=offset(month,i);
        remaining-=future.next(m);
        if (remaining<=0) {eta=monthLabel(m); break;}
      }
    }
  }
  return {actual,planned,estimate,caption,saved,free,gap,months,need,missing,eta,done,selected};
}

function view(goal,month,today,context,extra=0) {
  const {budget:b,future}=context;
  const chart=progress(goal,month,today,context,extra);
  const {free,done,gap,need,caption,missing,eta,months,selected}=chart;
  const current=month===today;
  const title=current?'本月':Number(month.slice(5))+' 月';
  const fields=[['coin','已到账收入',b.income],['basket','净支出（已扣退款）',-b.net],['basket','试算开销',-extra],
    ['home','未付固定开销',-b.held],['jar',title+'还需预留',-b.reserve],
    ['wallet','剩余日常预算',-b.daily],['jar','使用前期预留',b.release]];
  const lines=fields.filter(([,label,n],i)=>i<2||n).map(([icon,label,n])=>({
    icon:'/assets/categories/'+icon+'.svg',label,amount:(n<0?'−':n>0?'+':'')+cash(Math.abs(n))}));
  const delta=free-need;
  const status=!selected?caption.title:done?title+'已确认 '+cash(goal.reviews[month]):
    !gap?'已达到目标':free<0?title+'预算缺口 '+cash(-free):delta<0?title+'还差 '+cash(-delta):
    delta?'比当月目标多 '+cash(delta):'刚好达到当月目标';
  const next=gap && selected && future?future.next(offset(month,1)):null;
  const baseline=next==null?'收入记录不足，暂时只看当月收支。':
    next<0?'下月预计有 '+cash(-next)+' 缺口。':'下月预计能存 '+cash(next)+'。';
  const summary=!selected?'请调整目标月份后再核对。':done?'补账会更新估算，已确认金额可单独调整。':
    !gap?'目标已完成，过去的核对记录会保留。':free<0?'当月按 0 元存款估算。':
    delta<0?'按现有预算，距离当月目标还差 '+cash(-delta)+'。':delta?'先存 '+cash(need)+'，还有 '+cash(delta)+' 机动空间。':'按现有预算，刚好能存下 '+cash(need)+'。';
  return {chart,info:{...caption,name:goal.name,target:cash(goal.cents),until:monthLabel(goal.end)+'底',monthLabel:monthLabel(month),
    done,missing,selected,eta,lines,status,short:!done&&gap>0&&delta<0,
    prompt:!gap?'剩余目标':!months?'到期缺口':(done?'下月起':'含当月')+' · 每月要存',
    need:cash(need),available:cash(Math.abs(free)),deficit:free<0,extra:cash(extra),
    basis:future?.basis||'',note:summary+(gap && selected?baseline:''),current,canTry:current&&selected&&!done&&!!gap,
    reviewLabel:done?'调整'+title+'进度':'核对'+title+'进度'}};
}

// Historical household snapshots with no monthly reviews use their original cash series.
function series(book,month,today) {
  const goal=book.goal;
  if (!goal?.start) return null;
  const {start,end,opening,cents}=goal;
  const length=index(end)-index(start)+1;
  const cutoff=[month,today,end].sort()[0];
  const flows=new Array(length).fill(0);
  for (const row of book.items) {
    if (row.month<start || row.month>cutoff) continue;
    const sign=['refund','receipt'].includes(row.kind)?1:['expense','payment'].includes(row.kind)?-1:0;
    flows[index(row.month)-index(start)]+=sign*row.cents;
  }
  const actual=[opening];
  for (let i=0;i<=index(cutoff)-index(start);i++) actual.push(actual[i]+flows[i]);
  const saved=actual[actual.length-1];
  const left=Math.max(0,cents-saved);
  const months=Math.min(length,index(end)-index(cutoff)+(cutoff===today?1:0));
  const target=Math.max(opening,cents);
  const planned=Array.from({length:length+1},(_,i)=>Math.round(opening+(target-opening)*i/length));
  return {actual,planned,saved,caption:{
    start,end,through:cutoff<start?'期初':cutoff,
    title:!left?'目标已达成':cutoff<start?'计划尚未开始':!months?'计划已结束':'每月还需 '+cash(Math.ceil(left/months)),
    amount:cash(saved),left:cash(left),percent:Math.min(100,Math.max(0,Math.floor(saved*100/cents))),
  }};
}
function draw({node,width,height},ratio,{actual,planned,estimate}) {
  if (!node || !width || !height) return;
  node.width=Math.round(width*ratio);
  node.height=Math.round(height*ratio);
  const ctx=node.getContext('2d');
  ctx.scale(ratio,ratio);
  const bottom=height-9;
  const min=Math.min(0,...actual), max=Math.max(...planned,...actual,estimate||0,1);
  const x=i=>7+(width-14)*i/(planned.length-1);
  const y=v=>bottom-(bottom-9)*(v-min)/(max-min);
  ctx.lineJoin='round';
  ctx.lineCap='round';
  function path(values) {
    ctx.beginPath();
    ctx.moveTo(x(0),y(values[0]));
    for(let i=1;i<values.length;i++) ctx.lineTo(x(i),y(values[i]));
  }
  ctx.strokeStyle=theme.line;
  for (const level of [0,max/2,max]) {
    ctx.beginPath(); ctx.moveTo(7,y(level)); ctx.lineTo(width-7,y(level)); ctx.stroke();
  }
  path(planned);
  ctx.setLineDash([4,5]);
  ctx.lineWidth=1.6;
  ctx.strokeStyle=theme.target;
  ctx.stroke();
  ctx.setLineDash([]);
  const end=planned.length-1;
  ctx.beginPath();ctx.arc(x(end),y(planned[end]),3.4,0,Math.PI*2);ctx.fillStyle=theme.target;ctx.fill();
  const last=actual.length-1;
  path(actual);
  ctx.lineTo(x(last),bottom); ctx.lineTo(7,bottom); ctx.closePath();
  const fill=ctx.createLinearGradient(0,0,0,height);
  fill.addColorStop(0,theme.shade); fill.addColorStop(1,theme.clear);
  ctx.fillStyle=fill; ctx.fill();
  path(actual);
  ctx.strokeStyle=theme.progress; ctx.lineWidth=2.6; ctx.stroke();
  if (estimate!=null && last<planned.length-1) {
    ctx.beginPath();ctx.moveTo(x(last),y(actual[last]));ctx.lineTo(x(last+1),y(estimate));
    ctx.setLineDash([1,4]);ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(x(last+1),y(estimate),4,0,Math.PI*2);
    ctx.fillStyle=theme.surface;ctx.fill();ctx.stroke();
  }
  if (last<=24) for (let i=0;i<last;i++) {
    ctx.beginPath();ctx.arc(x(i),y(actual[i]),2.5,0,Math.PI*2);ctx.fillStyle=theme.progress;ctx.fill();
  }
  ctx.beginPath(); ctx.arc(x(last),y(actual[last]),4,0,Math.PI*2);
  ctx.fillStyle=theme.surface;ctx.fill();ctx.stroke();
}
module.exports={series,offset,draw,progress,view,limit,savedThrough};
