const {offset}=require('./saving-goal');
const valid=m=>typeof m==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const key=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{6,64}$/.test(x)&&!['constructor','__proto__','prototype'].includes(x);
const month=m=>Number(m.slice(0,4))*12+Number(m.slice(5));
function labels(book){
  const side=book.self||'a',other=side==='a'?'b':'a',roles=book.coop?.roles||{};
  return {joint:'共同',[side]:roles[side]||'我',[other]:roles[other]||'另一半'};
}
// A channel report is a deliberate publication for one month. Rebuild it
// from a whitelist so no private key, merchant, account id or notes travel.
function publish(funds,{month,channels,day},self){
  const {CashPlan}=require('./engine');
  const today=CashPlan.today();
  if(!valid(month)||month>today.slice(0,7))throw Error('请核对分享月份。');
  const period={...funds[month]};
  if(channels===null)delete period[self];
  else{
    if(!Array.isArray(channels)||!channels.length||channels.length>100||
       day!==require('./finance-tools').monthEnd(month,today))throw Error('请刷新本月资金后重试。');
    const names=new Set();
    const list=channels.map(({name,balance,income,expense,refund,incoming,outgoing})=>{
      if(typeof name!=='string'||!name.trim()||name.length>120||names.has(name.trim())||
          /[\x00-\x1f]/.test(name)||![balance,income,expense,refund,incoming,outgoing].every(n=>
            Number.isSafeInteger(n)&&Math.abs(n)<=9999999999999)||
          Math.min(income,expense,refund,incoming,outgoing)<0)throw Error('请核对资金渠道和金额。');
      names.add(name.trim());
      return {name:name.trim(),balance,income,expense,refund,incoming,outgoing};
    });
    period[self]={day,list};
  }
  if(Object.keys(period).length)funds[month]=period;
  else delete funds[month];
  if(channels!==null&&JSON.stringify(funds).length>140000)throw Error('分享记录过多，请先撤回不再使用的月份。');
}
function change(book,action,self) {
  const rules=[...(book.coop?.rules||[])],decisions=[...(book.coop?.decisions||[])];
  const {op,ref}=action;
  const i=rules.findIndex(r=>r.key===ref);
  const assets={...book.coop?.assets};
  const roles={...book.coop?.roles},funds={...book.coop?.funds};
  let sheets=book.coop?.sheets;
  if(op==='sheet'){
    sheets=require('./holdings').change(sheets,action);
  }else if(op==='role'){
    if(typeof action.role!=='string'||action.role.trim().length>8||/[\x00-\x1f]/.test(action.role))throw Error('昵称最多 8 个字。');
    const target=action.side&&['a','b'].includes(action.side)&&(action.side===self||self==='a')?action.side:self;
    const other=target==='a'?'b':'a';
    const name=action.role.trim();
    if(['我','另一半','共同','合计',roles[other]].includes(name))throw Error('请使用不同的家庭称呼。');
    if(name)roles[target]=name;
    else delete roles[target];
  }else if(op==='funds'){
    publish(funds,action,self);
  }else if(op==='assets'){
    if(action.cents===null)delete assets[self];
    else{
      if(!Number.isSafeInteger(action.cents)||Math.abs(action.cents)>9999999999999)
        throw new Error('请核对净资产金额。');
      assets[self]={cents:action.cents,day:require('./engine').CashPlan.today()};
    }
  }else if(op==='reserve'){
    const {name,cents,interval,due,from,payer}=action;
    if(!key(ref)||i>=0||typeof name!=='string'||!name.trim()||name.length>40||!valid(due)||!valid(from)||
      !Number.isInteger(interval)||interval<2||interval>120||!Number.isSafeInteger(cents)||cents<=0||
      cents>100000000000||!['a','b','joint'].includes(payer))throw new Error('请核对周期、金额和付款月份。');
    if(rules.some(r=>r.name===name.trim()&&(!r.until||r.until>from))||
      book.items.some(r=>r.kind==='fixed'&&r.name===name.trim()&&(!r.until||r.until>from))||
      book.jars?.some(r=>r.name===name.trim()))throw new Error('家庭已有同名预算，请先核对，避免重复预留。');
    rules.push({key:ref,name:name.trim(),cents,interval,due,from,payer,author:self});
  }else if(op==='stop'){
    if(i<0||rules[i].author!==self||!valid(action.from)||action.from<rules[i].from)throw new Error('请由创建人从生效月份起停用。');
    if(action.from===rules[i].from)rules.splice(i,1);
    else rules[i]={...rules[i],until:action.from};
  }else if(op==='payment'){
    const r=rules[i];
    const item=book.items.find(x=>x.id===action.payment);
    if(!r||!valid(action.month)||action.month<r.from||(r.until&&action.month>=r.until)||
      (month(r.due)-month(action.month))%r.interval||
      (action.payment&&(!item||item.month!==action.month||item.kind!=='expense'||!key(item.id)||
        (r.payer!=='joint'&&r.payer!==item.payer)||rules.some(other=>other.key!==ref&&other.paid?.[action.month]===item.id))))
      throw new Error('请重新选择当期实付记录。');
    rules[i]={...r,paid:{...r.paid,[action.month]:action.payment||''}};
  }else if(op==='duplicate'){
    const {other,mode}=action;
    const mine=book.items.find(r=>r.id===ref),theirs=book.items.find(r=>r.id===other);
    if(!key(ref)||!key(other)||!mine||!theirs||mine.author!==self||theirs.author===self||
      !['keep','merge','undo'].includes(mode))throw new Error('只能处理自己共享的记录。');
    const at=decisions.findIndex(d=>d.ref===ref&&d.other===other);
    if(at>=0)decisions.splice(at,1);
    if(mode!=='undo'){
      if(!similar(mine,theirs)||book.items.some(r=>r.refundOf===ref||r.refundOf===other)||
        decisions.some(d=>(d.ref===other&&d.other===ref)||(d.mode==='merge'&&[ref,other].some(k=>d.ref===k||d.other===k))))
        throw new Error('两笔支出已变化或已退款，请重新核对。');
      decisions.push({ref,other,mode,month:mine.month,cents:mine.cents,name:mine.name});
    }
  }else throw new Error('请选择要调整的家庭项目。');
  return {rules,decisions,...(book.coop?.live&&Object.keys(book.coop.live).length&&{live:book.coop.live}),...(sheets&&Object.keys(sheets).length&&{sheets}),...(Object.keys(assets).length&&{assets}),
    ...(Object.keys(roles).length&&{roles}),...(Object.keys(funds).length&&{funds})};
}
function similar(a,b){
  return a?.kind==='expense'&&b?.kind==='expense'&&a.author!==b.author&&
    a.month===b.month&&a.cents===b.cents&&a.name===b.name;
}
function effective(book){
  const list=book.coop?.decisions||[];
  if(!list.length)return [];
  const byId=new Map(book.items.map(x=>[x.id,x])),credits=new Set(book.items.map(x=>x.refundOf));
  return list.filter(d=>{
    const a=byId.get(d.ref),b=byId.get(d.other);
    return similar(a,b)&&a.cents===d.cents&&a.month===d.month&&a.name===d.name&&
      !credits.has(d.ref);
  });
}
function omitted(book){return new Set(effective(book).filter(d=>d.mode==='merge').map(d=>d.ref))}
function matches(book,m){
  const decisions=effective(book).filter(r=>r.month===m);
  const seen=new Set(decisions.filter(d=>d.mode==='merge').flatMap(d=>[d.ref,d.other]));
  const credit=new Set(book.items.map(x=>x.refundOf));
  const all=book.items.filter(r=>r.kind==='expense'&&r.month===m&&!seen.has(r.id)&&!credit.has(r.id));
  const byName=new Map(),mine=new Map();
  for(const r of all)if(r.author===book.self){
    const k=r.name+'|'+r.cents;
    mine.set(k,(mine.get(k)||0)+1);
  }else{
    const k=r.name+'|'+r.cents;
    if(!byName.has(k))byName.set(k,[]);
    byName.get(k).push(r);
  }
  const pending=[];
  for(const r of all)if(r.author===book.self){
    const group=byName.get(r.name+'|'+r.cents)||[];
    const candidate=group.find(x=>!seen.has(x.id)&&!decisions.some(d=>[d.ref,d.other].includes(r.id)&&[d.ref,d.other].includes(x.id)));
    if(candidate){
      pending.push({ref:r.id,other:candidate.id,name:r.name,cents:r.cents,ambiguous:group.length>1||mine.get(r.name+'|'+r.cents)>1});
      seen.add(candidate.id);
    }
  }
  return {pending,decisions:decisions.filter(d=>book.items.some(x=>x.id===d.ref&&x.author===book.self))};
}
function budget(book,m,stats){
  const used=new Set(),lines=[];
  let reserve=0,release=0,baseline=0;
  for(const rule of book.coop?.rules||[]){
    if(m<rule.from||(rule.until&&m>=rule.until))continue;
    const span=rule.interval;
    const left=((month(rule.due)-month(m))%span+span)%span;
    const elapsed=span-1-left;
    const installment=n=>Math.round(n*rule.cents/span);
    const current=installment(elapsed+1)-installment(elapsed);
    baseline+=current;
    const prior=Math.min(elapsed,month(m)-month(rule.from));
    // Only use an unambiguous paid expense. A plan never generates a payment.
    const candidates=stats.expenses.filter(x=>x.kind==='expense'&&x.payment&&x.amount===rule.cents&&
        !used.has(x.id)&&(rule.payer==='joint'||x.payer===rule.payer)&&
        (x.name===rule.name||(!left&&/房租|租金/.test(rule.name)&&x.name==='房租')));
    const selected=rule.paid?.[m];
    const pinned=stats.expenses.find(x=>x.id===selected&&x.kind==='expense'&&x.payment);
    const available=candidates.filter(x=>!book.coop.rules.some(r=>r.paid?.[m]===x.id));
    const hit=selected!==undefined?pinned:!left&&available.length===1?available[0]:null;
    const returned=hit?Math.min(hit.amount,installment(elapsed)-installment(elapsed-prior)):0;
    if(hit)used.add(hit.id);
    release+=returned;
    reserve+=hit?0:current;
    lines.push({...rule,release:returned,amount:hit?0:current,paid:!!hit,payment:hit?.id||'',next:offset(m,left)});
  }
  return {reserve,release,baseline,lines};
}
module.exports={labels,change,omitted,matches,budget};
