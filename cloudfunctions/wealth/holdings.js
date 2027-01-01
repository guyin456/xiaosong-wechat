// Family valuations are independent of cash flow. Money is always in fen.
// The same snapshot is seen from either member's side, with stable line IDs.
const {CashPlan}=require('./engine');
const {offset,validMonth}=require('./saving-goal');
const groups=['joint','housing','lent','debt','a','b'];
const personal=g=>g==='a'||g==='b';
const signed=(g,n)=>g==='debt'?-n:n;
const amount=n=>Number.isSafeInteger(n)&&n>=0&&n<=99999999999;
const check=(ok,msg)=>{if(!ok)throw Error(msg||'请检查资产项目与金额。')};
const sum=rows=>rows.reduce((n,r)=>n+signed(r.group,r.cents),0);
function lines(raw,swap=false){
  check(Array.isArray(raw)&&raw.length>0&&raw.length<=100,'每期需要 1 至 100 项资产或负债。');
  const keys=new Set(),names=new Set();
  const side=s=>swap&&personal(s)?s==='a'?'b':'a':s;
  return raw.map(r=>{
    check(r&&typeof r.id==='string'&&/^[a-zA-Z0-9_-]{6,54}$/.test(r.id)&&!keys.has(r.id));
    keys.add(r.id);
    const group=side(r.group);
    check(groups.includes(group)&&typeof r.name==='string'&&r.name.trim()&&r.name.length<=32&&!/[\x00-\x1f]/.test(r.name));
    const name=r.name.trim(),unique=group+'|'+name;
    check(!names.has(unique),'同一组内有重名项目，请合并或改名。');
    names.add(unique);
    check(amount(r.cents)&&(r.prior==null||amount(r.prior)));
    check(r.earned==null||group==='joint'&&amount(r.earned));
    const keeper=personal(group)?group:side(r.keeper||'');
    check(!keeper||personal(keeper));
    return {id:r.id,group,name,cents:r.cents,...(keeper&&{keeper}),
      ...(r.prior!=null&&{prior:r.prior}),...(r.earned!=null&&{earned:r.earned})};
  });
}
function checkDay(month,day){
  check(validMonth(month)&&typeof day==='string'&&CashPlan.validDay(day)&&day.slice(0,7)===month&&day<=CashPlan.today(),
    '请选择该月内、不晚于今天的盘点日期。');
}
function limited(sheets){
  check(JSON.stringify(sheets).length<=165000,'家庭资产历史较多，请先导出家庭备份并整理旧月份。');
  return sheets;
}
function change(current={},action){
  const {month,day,rows}=action;
  const sheets={...current};
  check(validMonth(month));
  if(rows===null){
    check(sheets[month],'这期盘点已移除。');
    delete sheets[month];
  }else{
    checkDay(month,day);
    const clean=lines(rows);
    let opening=current[month]?.opening;
    if(action.opening===true){
      check(!current[month]&&!Object.keys(current).length,'已有盘点记录，请编辑当月数据或从上一期接续。');
      opening={day,rows:clean};
    }
    check(!opening||day>=opening.day,'盘点日期不能早于首次起算日。');
    sheets[month]={day,rows:clean,...(opening&&{opening})};
  }
  return limited(sheets);
}
function restore(raw,swap=false){
  check(raw&&typeof raw==='object'&&!Array.isArray(raw));
  const sheets={};
  let initialized=false;
  for(const [month,s] of Object.entries(raw)){
    checkDay(month,s?.day);
    const next=sheets[month]={day:s.day,rows:lines(s.rows,swap)};
    if(s.opening){
      checkDay(month,s.opening.day);
      check(!initialized&&s.opening.day<=s.day);
      next.opening={day:s.opening.day,rows:lines(s.opening.rows,swap)};
      initialized=true;
    }
  }
  return limited(sheets);
}
function latest(sheets,month){
  return Object.keys(sheets||{}).filter(m=>m<=month).sort().pop()||'';
}
function carry(snapshot){
  return (snapshot?.rows||[]).map(({prior,earned,...row})=>({...row,...(earned!=null&&{earned:0})}));
}
function percentage(n,d){return d>0?(n*100/d).toFixed(2)+'%':'—'}
function report(sheet,prev){
  const rows=sheet.rows,total=sum(rows);
  const last=new Map(prev?.rows.map(r=>[r.id,r]));
  const detail=rows.map(r=>{
    const before=last.get(r.id);
    const prior=prev?(before&&before.group===r.group?before.cents:null):r.prior;
    const base=prior!=null&&!(sheet.opening&&!prev&&prior===0);
    const delta=base?r.cents-prior:null;
    return {...r,prior,delta,rate:base?percentage(delta,prior):'—',share:percentage(signed(r.group,r.cents),total)};
  });
  function aggregate(included){
    const selected=detail.filter(r=>included.includes(r.group));
    const cents=sum(selected);
    const comparable=selected.filter(r=>r.delta!=null);
    const partial=!prev&&comparable.length!==selected.length;
    const before=prev?sum(prev.rows.filter(r=>included.includes(r.group))):
      partial?null:sum(comparable.map(r=>({...r,cents:r.prior})));
    const delta=before==null?null:cents-before;
    return {cents,prior:before,delta,rate:before==null?'—':percentage(delta,before),
      share:percentage(cents,total),rows:selected,comparable:comparable.length,
      known:comparable.reduce((n,r)=>n+signed(r.group,r.delta),0)};
  }
  return {total:aggregate(groups),common:aggregate(['joint','housing','lent','debt']),
    liquid:aggregate(['joint','a','b']),personal:aggregate(['a','b']),
    parts:Object.fromEntries(groups.map(g=>[g,aggregate([g])]))};
}
module.exports={groups,personal,lines,change,restore,report,latest,carry,previous:m=>offset(m,-1)};
