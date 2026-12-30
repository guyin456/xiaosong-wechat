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
  map('accounts',({name,opening,day,channel,credit,check,asOf})=>{
    assert(label(name)&&money(opening)&&CashPlan.validDay(day)&&['','bank','wechat','alipay','cash'].includes(channel));
    if(check!=null)assert(money(check)&&CashPlan.validDay(asOf)&&asOf>=day);
    return {name,opening,day,channel,credit:!!credit,...(check!=null&&{check,asOf})};
  },id);
  map('bindings',v=>{assert(id(v)&&Object.prototype.hasOwnProperty.call(out.accounts||{},v));return v});
  map('moves',({day,from,to,cents})=>{
    assert(from!==to&&[from,to].every(a=>id(a)&&Object.prototype.hasOwnProperty.call(out.accounts||{},a)&&out.accounts[a].day<=day));
    assert(CashPlan.validDay(day)&&money(cents)&&cents>0);
    return {day,from,to,cents};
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
function balances(tools={},rows,today) {
  const list=Object.entries(tools.accounts||{}).map(([id,a])=>({...a,id,balance:a.opening,atCheck:a.opening}));
  const byId=new Map(list.map(a=>[a.id,a]));
  function post(a,date,cents){
    if(!a||date<a.day||date>today)return;
    a.balance+=cents;
    if(date<=a.asOf)a.atCheck+=cents;
  }
  let unassigned=0;
  for(const row of rows){
    if(!['expense','income','refund'].includes(row.reportKind))continue;
    const selected=tools.bindings?.[ref(row)]||tools.bindings?.[row.key];
    const channel=row.source==='other'&&row.key.startsWith('other:xq1:')?row.key.split(':')[2]:row.source==='manual'?row.channel:['wechat','alipay'].includes(row.source)?row.source:'bank';
    const candidates=list.filter(x=>x.channel&&x.channel===channel);
    const a=selected?byId.get(selected):candidates.length===1?candidates[0]:null;
    if(!a){unassigned++;continue}
    post(a,row.date,row.cents*(row.reportKind==='expense'?-1:1));
  }
  for(const move of Object.values(tools.moves||{})){
    post(byId.get(move.from),move.day,-move.cents);
    post(byId.get(move.to),move.day,move.cents);
  }
  return {list,unassigned,total:list.reduce((sum,a)=>sum+a.balance,0)};
}
module.exports={validate,merge,set,ref,rule,expense,balances};
