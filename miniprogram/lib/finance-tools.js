const {CashPlan}=require('./engine');
const assert=ok=>{if(!ok)throw new Error('请核对账户、规则或流水关联。')};
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,53}$/.test(x)&&!['constructor','prototype'].includes(x);
const key=x=>typeof x==='string'&&/^(manual:m[a-z0-9]{6,40}|(wechat|alipay|bank|cmb|other):[a-z0-9:-]{1,93})$/.test(x);
const money=x=>Number.isSafeInteger(x)&&Math.abs(x)<=99999999999;
const label=x=>typeof x==='string'&&x.trim()&&x.length<=120;
function validate(data,path){
  assert(data&&typeof data==='object'&&!Array.isArray(data));
  const out={};
  function map(name,check,test=key){
    const obj=data[name];
    if(obj==null)return;
    assert(typeof obj==='object'&&!Array.isArray(obj));
    out[name]={};
    for(const [k,v] of Object.entries(obj)){assert(test(k));out[name][k]=check(v,k)}
  }
  map('pins',v=>{assert(typeof v==='string'&&/^[\w-]{1,100}$/.test(v));return v});
  map('dismissed',v=>{assert(typeof v==='string'&&v.length<=150);return v});
  map('original',({date,cents,link})=>{assert(CashPlan.validDay(date)&&money(cents)&&cents>0&&key(link));return {date,cents,link}});
  map('accounts',({name,opening,day,channel,credit,joint,group,exclude,check,asOf,holding})=>{
    assert(label(name)&&money(opening)&&CashPlan.validDay(day)&&['','bank','wechat','alipay','cash'].includes(channel));
    assert(group==null||group==='provident');
    if(check!=null)assert(money(check)&&CashPlan.validDay(asOf)&&asOf>=day);
    if(holding!=null)assert(typeof holding==='string'&&/^[a-f0-9]{32}:[a-zA-Z0-9_-]{6,54}$/.test(holding));
    return {name,opening,day,channel,credit:!!credit,...(joint&&{joint:true}),...(group&&{group}),...(exclude&&{exclude:true}),...(holding&&{holding}),...(check!=null&&{check,asOf})};
  },id);
  const linked=Object.values(out.accounts||{}).map(a=>a.holding).filter(Boolean);
  assert(linked.length===new Set(linked).size);
  map('bindings',v=>{assert(id(v)&&Object.prototype.hasOwnProperty.call(out.accounts||{},v));return v});
  map('adjusts',({day,account,delta})=>{
    assert(id(account)&&Object.prototype.hasOwnProperty.call(out.accounts||{},account)&&out.accounts[account].day<=day);
    assert(CashPlan.validDay(day)&&money(delta)&&delta!==0);
    return {day,account,delta};
  },id);
  map('debts',({name,kind,opening=0,day,joint,exclude,note='',events=[]})=>{
    assert(label(name)&&name.trim().length<=32&&['lent','owed'].includes(kind));
    assert(money(opening)&&opening>=0&&CashPlan.validDay(day));
    assert(typeof note==='string'&&note.length<=60&&Array.isArray(events)&&events.length<=60);
    const seen=new Set();
    const cleanEvents=events.map(ev=>{
      assert(ev&&id(ev.id)&&!seen.has(ev.id)&&CashPlan.validDay(ev.day)&&ev.day>=day);
      assert(['more','repay'].includes(ev.kind)&&money(ev.cents)&&ev.cents>0);
      if(ev.account)assert(id(ev.account)&&Object.prototype.hasOwnProperty.call(out.accounts||{},ev.account)&&out.accounts[ev.account].day<=ev.day);
      assert(ev.note==null||(typeof ev.note==='string'&&ev.note.length<=60));
      seen.add(ev.id);
      return {id:ev.id,day:ev.day,kind:ev.kind,cents:ev.cents,...(ev.account&&{account:ev.account}),...(ev.note?.trim()&&{note:ev.note.trim()})};
    });
    const balance=cleanEvents.reduce((n,ev)=>n+(ev.kind==='more'?ev.cents:-ev.cents),opening);
    assert(balance>=0);
    return {name:name.trim(),kind,opening,day,...(joint&&{joint:true}),...(exclude&&{exclude:true}),...(note.trim()&&{note:note.trim()}),...(cleanEvents.length&&{events:cleanEvents})};
  },id);
  map('moves',({day,from,to,cents,fee=0,feeId})=>{
    assert(from!==to&&[from,to].every(a=>id(a)&&Object.prototype.hasOwnProperty.call(out.accounts||{},a)&&out.accounts[a].day<=day));
    assert(CashPlan.validDay(day)&&money(cents)&&cents>0);
    assert(money(fee)&&fee>=0&&(fee ? typeof feeId==='string'&&/^m[a-z0-9]{6,40}$/.test(feeId) : !feeId));
    return {day,from,to,cents,...(fee&&{fee,feeId})};
  },id);
  map('expenses',({parts,reimbursed,total})=>{
    assert(money(total)&&total>0&&Array.isArray(parts)&&parts.length<=24&&money(reimbursed)&&reimbursed>=-1&&reimbursed<=total);
    const clean=parts.map(({name,cents})=>{assert(path('e:'+name)&&money(cents)&&cents>0);return {name,cents}});
    assert(!parts.length||clean.reduce((n,x)=>n+x.cents,0)===total);
    return {parts:clean,reimbursed,total};
  });
  map('rules',({merchant,tag})=>{assert(label(merchant)&&path(tag));return {merchant:merchant.trim(),tag}},id);
  map('trash',({row,tag,refund,pin},k)=>{
    const validated=require('./journal').validate({rows:[row],accepted:[],revision:0}).rows[0];
    assert('manual:'+row.id===k&&(!tag||path(tag))&&(!refund||key(refund))&&(!pin||/^[\w-]{1,100}$/.test(pin)));
    return {row:validated,tag:tag||'',refund:refund||'',pin:pin||''};
  });
  if(data.income!=null){
    assert(data.income&&typeof data.income==='object'&&!Array.isArray(data.income));
    const {
      base=0,housing=0,social=0,provident=0,companyProvident=0,
      additional=0,bonus=0,bonusMonth=1,mode='separate',extra=0,stock=0,
      socialRate,providentRate,capBase=0,bonusMonths=0,
      year=Number(CashPlan.today().slice(0,4)),
    }=data.income;
    assert([base,housing,social,provident,companyProvident,additional,bonus,extra,capBase,stock].every(v=>money(v)&&v>=0));
    assert(socialRate==null||(Number.isSafeInteger(socialRate)&&socialRate>=0&&socialRate<=5000));
    assert(providentRate==null||(Number.isSafeInteger(providentRate)&&providentRate>=0&&providentRate<=5000));
    assert(Number.isSafeInteger(bonusMonths)&&bonusMonths>=0&&bonusMonths<=360);
    assert(Number.isInteger(bonusMonth)&&bonusMonth>=1&&bonusMonth<=12);
    assert(Number.isInteger(year)&&year>=2023&&year<=2099);
    assert(['separate','combined'].includes(mode));
    out.income={base,housing,social,provident,companyProvident,additional,bonus,bonusMonth,mode,extra,year,
      ...(stock>0&&{stock}),
      ...(socialRate!=null&&{socialRate}),...(providentRate!=null&&{providentRate}),
      ...(capBase>0&&{capBase}),...(bonusMonths>0&&{bonusMonths})};
  }
  return out;
}
function merge(current={},incoming={}){
  const result={};
  for(const k of new Set([...Object.keys(incoming),...Object.keys(current)])) result[k]={...incoming[k],...current[k]};
  return result;
}
function set(book,field,key,value){
  const t=book.tools||(book.tools={});
  const map=t[field]||(t[field]={});
  if(value==null)delete map[key];else map[key]=value;
}
function rule(tools,text,kind){
  if(!text?.trim())return '';
  const prefix=kind==='income'?'i:':'e:';
  const r=Object.values(tools?.rules||{}).find(x=>x.tag.startsWith(prefix)&&x.merchant===text.trim());
  return r?.tag.slice(2)||'';
}
function ref(row){return row.manualId?'manual:'+row.manualId:row.key}
function expense(tools,row){return tools?.expenses?.[ref(row)]||tools?.expenses?.[row.key]}
// Fees are ordinary expenses. The transfer principal is never a bill.
function addMove(book,id,move){
  const {day,fee,feeId,from}=move;
  if(book.tools?.moves?.[id])throw Error('这笔周转已保存，请刷新。');
  if(fee){
    const key='manual:'+feeId;
    book.rows.push({id:feeId,date:day,kind:'expense',cents:fee,note:'资金周转手续费',
      category:'其他',channel:book.tools.accounts[from].channel||'any'});
    const catalog=book.catalog||(book.catalog=require('./journal').emptyCatalog());
    catalog.tags[key]='e:日常 / 手续费';
    set(book,'bindings',key,from);
  }
  set(book,'moves',id,move);
}
function removeMove(book,id){
  const move=book.tools?.moves?.[id];
  if(!move)throw Error('这笔周转已变更，请刷新。');
  if(move.feeId){
    const key='manual:'+move.feeId;
    if(Object.values(book.refunds||{}).includes(key))throw Error('请先解除手续费的关联退款。');
    book.rows=book.rows.filter(r=>r.id!==move.feeId);
    if(book.catalog?.tags)delete book.catalog.tags[key];
    for(const map of ['bindings','expenses','pins','original','dismissed'])if(book.tools[map])delete book.tools[map][key];
  }
  set(book,'moves',id,null);
}
function updateMove(book,id,next){
  const old=book.tools?.moves?.[id];
  if(!old)throw Error('这笔周转已变更，请刷新。');
  const feeId=next.fee?(old.feeId||next.feeId):undefined;
  removeMove(book,id);
  addMove(book,id,{day:next.day,from:next.from,to:next.to,cents:next.cents,...(next.fee&&{fee:next.fee,feeId})});
  return feeId||'';
}
function validateFees(book){
  const moves=Object.values(book.tools?.moves||{}).filter(m=>m.fee);
  if(!moves.length)return;
  const rows=new Map(book.rows.map(x=>[x.id,x]));
  for(const m of moves){
    const row=rows.get(m.feeId),key='manual:'+m.feeId;
    if(!row||row.kind!=='expense'||row.cents!==m.fee||row.date!==m.day||
        book.tools.bindings?.[key]!==m.from||book.catalog?.tags?.[key]!=='e:日常 / 手续费')
      throw Error('手续费与周转关联，请在资金周转中整笔撤销。');
    rows.delete(m.feeId);
  }
}
function explicit(tools,row){return tools?.bindings?.[ref(row)]||tools?.bindings?.[row.key]||''}
function channelOf(row){
  // A wallet-paid purchase funded by a card must not reduce wallet cash.
  if(['alipay','wechat'].includes(row.source)&&/银行|借记卡|信用卡|储蓄卡|贷记卡|招行|建行|工行|农行|中行|交行|cmb/i.test(row.method||''))return 'bank';
  if(row.source==='other')return row.key?.startsWith('other:xq1:')?row.key.split(':')[2]:'';
  return row.source==='manual'?row.channel:row.source==='cmb'?'bank':row.source;
}
function resolveAccount(tools,row,accounts,parents){
  const fixed=explicit(tools,row);
  if(fixed)return fixed;
  if(row.reportKind==='refund'&&row.refundOf){
    const original=parents?.get(row.refundOf);
    const paid=original?resolveAccount(tools,original,accounts):tools?.bindings?.[row.refundOf];
    if(paid)return paid;
  }
  const channel=channelOf(row);
  const matches=accounts.filter(a=>a.channel&&a.channel===channel&&a.day<=row.date);
  if(channel==='bank'&&/信用卡|借记卡|储蓄卡|贷记卡/.test(row.method||'')){
    const specific=matches.filter(a=>!!a.credit===/信用卡|贷记卡/.test(row.method));
    return specific.length===1?specific[0].id:'';
  }
  return matches.length===1?matches[0].id:'';
}
function purchases(rows){
  const index=new Map();
  for(const r of rows)if(r.reportKind==='expense'){
    index.set(r.key,r);
    if(r.manualId)index.set(ref(r),r);
  }
  return index;
}
function labelRows(rows,tools){
  const accounts=Object.entries(tools?.accounts||{}).map(([id,a])=>({...a,id}));
  const parents=accounts.length?purchases(rows):null;
  for(const row of rows){
    if(row.fundName)delete row.fundName;
    if(row.fundId)delete row.fundId;
    if(!parents||!['expense','income','refund'].includes(row.reportKind))continue;
    const id=resolveAccount(tools,row,accounts,parents);
    const account=tools.accounts[id];
    if(account&&account.day<=row.date){
      row.fundName=account.name;
      row.fundId=id;
    }
  }
}
function monthEnd(month,today){
  if(!CashPlan.validDay(month+'-01')||month>today.slice(0,7))throw Error('请选择本月或以前的月份。');
  if(month===today.slice(0,7))return today;
  return new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
}
// Compute from reconciled rows, before category splits. A mid-month opening
// is the balance immediately before that day's first transaction.
function balances(tools={},rows,today) {
  const month=today.slice(0,7);
  const list=Object.entries(tools.accounts||{}).filter(([,a])=>a.day<=today)
    .map(([id,a])=>({...a,id,balance:a.opening,atCheck:a.opening,start:a.opening,
      income:0,expense:0,refund:0,incoming:0,outgoing:0}));
  const byId=new Map(list.map(a=>[a.id,a])),parents=purchases(rows);
  function post(a,date,value,kind){
    if(!a||date<a.day||date>today)return;
    const signed=['expense','outgoing'].includes(kind)?-value:value;
    a.balance+=signed;
    if(date<=a.asOf)a.atCheck+=signed;
    if(date.slice(0,7)<month)a.start+=signed;
    else a[kind]+=value;
  }
  const pending=[];
  let prior=0;
  for(const row of rows){
    if(row.date>today||!['expense','income','refund'].includes(row.reportKind))continue;
    const a=byId.get(resolveAccount(tools,row,list,parents));
    if(a&&row.date>=a.day)post(a,row.date,row.cents,row.reportKind);
    else if(a || list.length&&list.every(x=>row.date<x.day))prior++;
    else pending.push(row);
  }
  for(const move of Object.values(tools.moves||{})){
    post(byId.get(move.from),move.day,move.cents,'outgoing');
    post(byId.get(move.to),move.day,move.cents,'incoming');
  }
  for(const adj of Object.values(tools.adjusts||{})){
    const a=byId.get(adj.account);
    if(!a||adj.day<a.day||adj.day>today)continue;
    a.balance+=adj.delta;
    if(adj.day<=a.asOf)a.atCheck+=adj.delta;
    if(adj.day.slice(0,7)<month)a.start+=adj.delta;
  }
  const debts=[];
  let lent=0,owed=0;
  for(const [did,d] of Object.entries(tools.debts||{})){
    if(d.day>today)continue;
    let remaining=d.opening;
    for(const ev of d.events||[]){
      if(ev.day>today)continue;
      remaining+=ev.kind==='more'?ev.cents:-ev.cents;
      if(ev.account){
        const isOut=(d.kind==='lent'&&ev.kind==='more')||(d.kind==='owed'&&ev.kind==='repay');
        post(byId.get(ev.account),ev.day,ev.cents,isOut?'outgoing':'incoming');
      }
    }
    remaining=Math.max(0,remaining);
    if(!d.exclude){
      if(d.kind==='lent')lent+=remaining;
      else owed+=remaining;
    }
    debts.push({...d,id:did,balance:remaining});
  }
  const included=list.filter(a=>!a.exclude);
  const accountTotal=included.reduce((sum,a)=>sum+a.balance,0);
  const accountDebt=included.reduce((sum,a)=>sum-Math.min(a.balance,0),0);
  const total=accountTotal+lent-owed;
  const debt=accountDebt+owed;
  const excludedCount=list.filter(a=>a.exclude).length+debts.filter(d=>d.balance>0&&d.exclude).length;
  return {list,debts,lent,owed,pending,prior,unassigned:pending.length,total,debt,deposit:accountTotal+accountDebt,excludedCount};
}
function isDailyAccount(a){
  return !!(a&&(a.credit||a.channel));
}
function isProvidentAccount(a){
  return !!(a&&!a.credit&&!a.channel&&(a.group==='provident'||/公积金/.test(a.name)));
}
function accountTier(a){
  if(isDailyAccount(a))return 'daily';
  if(isProvidentAccount(a))return 'provident';
  return 'savings';
}
function isSpendAccount(a){
  return !!(a&&!isProvidentAccount(a));
}
function snapshot(tools,rows,month,today=CashPlan.today()){
  const day=monthEnd(month,today);
  const report=balances(tools,rows,day);
  const missing=report.pending.filter(r=>r.date.startsWith(month));
  return {...report,day,missing,earlier:report.pending.length-missing.length};
}
module.exports={validate,merge,set,ref,rule,expense,balances,snapshot,monthEnd,labelRows,explicit,channelOf,resolveAccount,addMove,updateMove,removeMove,validateFees,isDailyAccount,isProvidentAccount,accountTier,isSpendAccount};
