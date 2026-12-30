// Keep original transactions for the register, reconciliation, account balances and export.
// Only category and personal envelope reports consume the allocated slices.
const finance=require('./finance-tools');
function mark(rows,tools){
  if(!tools?.expenses)return;
  const parents=new Map();
  for(const row of rows){
    if(row.reportKind!=='expense')continue;
    const info=finance.expense(tools,row);
    if(!info?.parts?.length)continue;
    if(info.total!==row.cents){row.splitConflict=true;continue}
    row.parts=info.parts;
    parents.set(row.key,info.parts.map(part=>({...part})));
  }
  const refunds=rows.filter(r=>r.reportKind==='refund'&&parents.has(r.refundOf));
  for(const row of refunds.sort((a,b)=>a.date.localeCompare(b.date)||a.key.localeCompare(b.key))){
    let left=row.cents;
    const parts=[];
    for(const part of parents.get(row.refundOf)){
      if(!left)break;
      const cents=Math.min(left,part.cents);
      if(cents)parts.push({name:part.name,cents});
      part.cents-=cents;left-=cents;
    }
    if(!left)row.parts=parts;
  }
}
function expand(rows){
  if(!rows.some(r=>r.parts))return rows;
  return rows.flatMap(r=>r.parts?r.parts.map(({name,cents},i)=>({
    ...r,key:r.key+'~'+i,originalKey:r.key,parts:null,order:'',manualId:undefined,
    categoryPath:name,categoryGroup:name.split(' / ')[0],reportCategory:require('./classification').base(name),
    icon:require('./icons').picture(name,r.reportKind),cents,refundOf:'',merchant:'',manualNote:'',description:'',overrideNote:''
  })):[r]);
}
module.exports={mark,expand};
