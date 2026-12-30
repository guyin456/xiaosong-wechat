const tools=require('./finance-tools');
const {familyKey,channelOf}=require('./reconcile');
function review(result,link,book){
  if(!link?.linked?.length)return [];
  const published=new Set(link.linked);
  const rows=new Map(result.rows.map(r=>[r.key,r]));
  const out=[];
  for(const {bill,row} of result.cases){
    if(bill&&published.has(row.id)&&(row.cents!==bill.cents||bill.date.slice(0,7)!==row.date.slice(0,7)))
      out.push({key:bill.key,date:bill.date,cents:bill.cents,note:row.id,old:row.cents,month:row.date.slice(0,7)});
  }
  for(const row of result.rows){
    if(row.reportKind!=='refund'||row.manualId||!row.refundOf)continue;
    const parent=rows.get(row.refundOf);
    if(!parent?.manualId||!published.has(parent.manualId))continue;
    const token=[link.id,parent.manualId,row.date,row.cents].join('|');
    if(book.tools?.dismissed?.[row.key]===token)continue;
    out.push({key:row.key,date:row.date,cents:row.cents,parent:parent.manualId,token});
  }
  return out;
}
function settle(draft,row,bill){
  if((row.cents!==bill.cents||row.date!==bill.date)&&draft.tools?.original?.['manual:'+row.id]?.link!==bill.key){
    tools.set(draft,'original','manual:'+row.id,{link:bill.key,cents:row.cents,date:row.date});
  }
  row.cents=bill.cents;row.date=bill.date;
  delete row.separate;
  row.link=bill.key;
}
function undo(draft,row){
  const key='manual:'+row.id,origin=draft.tools?.original?.[key];
  if(origin?.link&&origin.link===row.link){
    row.cents=origin.cents;row.date=origin.date;
    tools.set(draft,'original',key,null);
  }
  delete row.link;
}
function credit(book,row,parent,id){
  if(book.rows.some(r=>r.link===row.key))throw new Error('退款已处理，请刷新。');
  const paid=book.rows.find(r=>r.id===parent&&r.kind==='expense');
  if(!paid)throw new Error('找不到对应的手记。');
  const channel=channelOf(row);
  book.accepted=book.accepted.filter(k=>k!==row.key);
  book.rows.push({id,link:row.key,date:row.date,cents:row.cents,kind:'refund',category:paid.category,
    note:'',channel:['wechat','alipay','bank'].includes(channel)?channel:'any'});
  book.refunds={...book.refunds,['manual:'+id]:'manual:'+parent};
}
const target=(id,key,link)=>link?.linked.includes(id)?
  {id:link.id,note:id,share:true,...(key&&{alternate:familyKey(key)})}:undefined;
function attention(rows,period){
  const {includesDay}=require('./bill-dates');
  return rows.filter(r=>includesDay(r.date,period)&&((r.reportKind==='refund'&&!r.refundOf&&(r.refundIssue||r.refundSuggestions?.length))||
    (r.reportKind==='expense'&&r.reportCategory==='待分类'&&!r.parts)));
}
module.exports={review,settle,undo,credit,target,attention};
