// Arc geometry uses the same unsmoothed cents as the label and touch target.
const palette = ['#187563','#F2B452','#689DBC','#DB7E61','#8AC6A7','#9884B6','#A98A62','#B1BB5B'];
const full = Math.PI * 2;
function distribution(rows,income) {
  const values = new Map();
  let total = 0;
  for (const row of rows) {
    if (row.reportKind !== (income ? 'income' : 'expense') || !(row.cents > 0)) continue;
    const key = row.categoryGroup || row.reportCategory;
    values.set(key,(values.get(key) || 0)+row.cents);
    total += row.cents;
  }
  let offset = 0;
  const slices = [...values].sort((a,b)=>b[1]-a[1]).map(([key,cents],index)=>{
    const start = offset / total;
    offset += cents;
    const percent = cents * 100 / total;
    const color = palette[index] || 'hsl(' + (index*137%360) + ',38%,52%)';
    return {key,cents,color,start,end:offset/total,
      share:percent < 0.1 ? '<0.1%' : Number(percent.toFixed(1))+'%'};
  });
  return {slices,total};
}
function hit(slices,x,y) {
  const radius = Math.hypot(x,y);
  if (radius > 1 || radius < .53) return null;
  const turn = (Math.atan2(x,-y)/full+1)%1;
  return slices.find(s=>turn>=s.start && turn<s.end) || null;
}
function draw(node,size,ratio,slices,title) {
  const width = Math.round(size*ratio);
  node.width = node.height = width;
  const ctx = node.getContext('2d');
  const r = width/2;
  for (const s of slices) {
    const gap = slices.length===1 ? 0 : Math.min(.013,(s.end-s.start)*full*.09);
    const start = full*s.start-Math.PI/2+gap;
    const end = full*s.end-Math.PI/2-gap;
    ctx.beginPath();
    ctx.arc(r,r,r*.99,start,end);
    ctx.arc(r,r,r*.54,end,start,true);
    ctx.closePath();
    ctx.fillStyle=s.color;
    ctx.fill();
  }
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  ctx.fillStyle='#163f39';
  ctx.font='600 '+Math.round(width*.112)+'px sans-serif';
  ctx.fillText(title,r,r*.89);
  ctx.font=Math.round(width*.084)+'px sans-serif';
  ctx.fillStyle='#657972';
  ctx.fillText(slices.length+' 类',r,r*1.15);
}
module.exports = {distribution,hit,draw};
