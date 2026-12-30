const theme = require('../lib/theme');
const { tones } = require('../lib/accents');
const { tone } = require('../lib/icons');
const { canonical } = require('../lib/catalog');
const full = Math.PI * 2;

// Prefer the core groups when two categories share a hue. Rank is used
// only for angular position, so switching the spend order preserves color.
const anchors = new Set(['餐饮','交通出行','日用购物','住房水电','休闲娱乐','其他','工资']);
function sliceColors(keys,income,catalog) {
  const kind = income ? 'income' : 'expense';
  const byName = [...keys].sort().map(key => ({
    key, hue:tone(key,kind,catalog), anchor:anchors.has(canonical(key)),
  }));
  byName.sort((a,b)=>Number(b.anchor)-Number(a.anchor));
  const result = new Map(), counts = new Map();
  const palette = Object.keys(tones);
  for (const {key,hue} of byName) {
    // If many imported categories have no icon, distribute their swatches
    // across the least-used hues rather than drawing a solid grey ring.
    const family = hue === 'slate' && counts.has(hue)
      ? palette.reduce((a,b) => (counts.get(b)||0) < (counts.get(a)||0) ? b : a)
      : hue;
    const index = counts.get(family) || 0;
    counts.set(family,index+1);
    const paints = tones[family];
    const paint = [paints.mark, paints.ink, paints.fill][index % 3];
    const band = Math.floor(index / 3);
    result.set(key,band ? paint.replace(/[\da-f]{2}/g, pair => {
      const n = parseInt(pair,16);
      return Math.round(n+(255-n)*band/(band+4)).toString(16).padStart(2,'0');
    }) : paint);
  }
  return result;
}
function distribution(rows,income,catalog,net=false) {
  const values = new Map();
  let total = 0;
  for (const row of rows) {
    const refund=net&&!income&&row.reportKind==='refund';
    if ((!refund&&row.reportKind !== (income ? 'income' : 'expense')) || !(row.cents > 0)) continue;
    const key = row.categoryGroup || row.reportCategory;
    const delta=refund?-row.cents:row.cents;
    values.set(key,(values.get(key) || 0)+delta);
    total+=delta;
  }
  if([...values.values()].some(v=>v<0))return {total,signed:true,slices:[]};
  for(const [k,v] of values)if(!v)values.delete(k);
  const colors = sliceColors(values.keys(),income,catalog);
  let offset = 0;
  const slices = [...values].sort((a,b)=>b[1]-a[1]).map(([key,cents])=>{
    const start = offset / total;
    offset += cents;
    const percent = cents * 100 / total;
    const color = colors.get(key);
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
  ctx.fillStyle=theme.deep;
  ctx.font='600 '+Math.round(width*.112)+'px sans-serif';
  ctx.fillText(title,r,r*.89);
  ctx.font=Math.round(width*.084)+'px sans-serif';
  ctx.fillStyle=theme.muted;
  ctx.fillText(slices.length+' 类',r,r*1.15);
}
module.exports = {distribution,hit,draw};
