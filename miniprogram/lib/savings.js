// Use cash movements, never budget reservations or transfers to historical savings.
const {cash}=require('./ledger-view');
const index=m=>Number(m.slice(0,4))*12+Number(m.slice(5))-1;
function offset(month,delta) {
  const n=index(month)+delta;
  return Math.floor(n/12)+'-'+String(n%12+1).padStart(2,'0');
}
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
function draw({node,width,height},ratio,{actual,planned}) {
  if (!node || !width || !height) return;
  node.width=Math.round(width*ratio);
  node.height=Math.round(height*ratio);
  const ctx=node.getContext('2d');
  ctx.scale(ratio,ratio);
  const bottom=height-9;
  const min=Math.min(0,...actual), max=Math.max(...planned,...actual,1);
  const x=i=>7+(width-14)*i/(planned.length-1);
  const y=v=>bottom-(bottom-9)*(v-min)/(max-min);
  ctx.lineJoin='round';
  ctx.lineCap='round';
  function path(values) {
    ctx.beginPath();
    ctx.moveTo(x(0),y(values[0]));
    for(let i=1;i<values.length;i++) ctx.lineTo(x(i),y(values[i]));
  }
  ctx.strokeStyle='rgba(255,255,255,0.15)';
  for (const level of [0,max/2,max]) {
    ctx.beginPath(); ctx.moveTo(7,y(level)); ctx.lineTo(width-7,y(level)); ctx.stroke();
  }
  path(planned);
  ctx.setLineDash([4,5]);
  ctx.lineWidth=1.6;
  ctx.strokeStyle='#ffe0a1';
  ctx.stroke();
  ctx.setLineDash([]);
  const last=actual.length-1;
  path(actual);
  ctx.lineTo(x(last),bottom); ctx.lineTo(7,bottom); ctx.closePath();
  const fill=ctx.createLinearGradient(0,0,0,height);
  fill.addColorStop(0,'rgba(157,245,198,0.38)'); fill.addColorStop(1,'rgba(157,245,198,0)');
  ctx.fillStyle=fill; ctx.fill();
  path(actual);
  ctx.strokeStyle='#aef2ce'; ctx.lineWidth=2.8; ctx.stroke();
  ctx.beginPath(); ctx.arc(x(last),y(actual[last]),4.5,0,Math.PI*2);
  ctx.fillStyle='#154438';ctx.fill();ctx.stroke();
}
module.exports={series,offset,draw};
