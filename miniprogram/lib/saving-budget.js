const jars=require('./jars');
const family=require('./family');
const {CashSchedule,PayrollTax,CashPlan}=require('./engine');
const {offset}=require('./saving-goal');
const cents=n=>Math.round((n||0)*100);
const positive=n=>Math.max(0,n);

function actual(rows,month) {
  let income=0,net=0;
  for (const r of rows) {
    if (!r.date.startsWith(month)) continue;
    if (r.reportKind==='income') income+=r.cents;
    if (r.reportKind==='expense') net+=r.cents;
    if (r.reportKind==='refund') net-=r.cents;
  }
  return {income,net};
}

// Compare actual payments with the same jars used on the budget screen.
// A cycle payment releases only the unused provision from previous months.
function personalBudget(state,rows,settings,overrides,month,today) {
  const fixedKeys=new Set(require('./fixed').list(state).filter(r=>r.kind==='living_fixed').map(r=>'living-'+r.id));
  const {income,net}=actual(rows,month);
  let held=0,reserve=0,release=0,daily=0,baseline=0;
  for (const jar of jars.snapshot(settings,month,rows,overrides)) {
    const paid=positive(jar.spent);
    const allocation=positive(jar.allocation);
    if (jar.annual || jar.rule?.interval>1 || jar.rule?.averaged) {
      const prior=positive(jar.cycleSpent-jar.spent);
      const available=positive(jar.opening-prior);
      release+=Math.min(available,paid);
      reserve+=positive(allocation-positive(jar.cycleSpent-jar.opening));
    } else if (jar.rule || fixedKeys.has(jar.key)) {
      if (!jar.paidCount) held+=allocation;
    } else {
      daily+=positive(allocation-paid);
    }
    if (!jar.annual) baseline+=allocation;
  }
  // Remaining discretionary envelopes expire at month end. An unassigned expense
  // does not silently reduce another envelope, even without a global budget.
  return {income,net,held,reserve,release,daily:month<today?0:daily,baseline};
}

function familyBudget(book,month,today,stats=family.report(book,month),summary=jars.household(book,month,stats)) {
  const fixed=stats.expenses.reduce((n,r)=>n+(r.kind==='fixed'?r.cents:0),0);
  const cycle=require('./family-plan').budget(book,month,stats);
  const baseline=fixed+cycle.baseline+(book.jars||[]).reduce((n,j)=>n+require('./jar-rules').amountAt(j,month),0);
  return {income:stats.receipts.a+stats.receipts.b,net:stats.paid,held:stats.held,
    reserve:cycle.reserve,release:cycle.release,daily:month<today?0:summary.remaining,baseline};
}
function available(b) {return b.income-b.net-b.held-b.reserve+b.release-b.daily;}

// Estimate only from this book and only from closed months. No private payroll
// or member-jar budgets are read while projecting a shared goal.
function history(get,month) {
  const rows=[-3,-2,-1].map(n=>get(offset(month,n))).filter(r=>r.income || r.net);
  if (!rows.length) return {};
  const mean=k=>Math.round(rows.reduce((n,r)=>n+r[k],0)/rows.length);
  return {income:mean('income'),spending:positive(mean('net')),count:rows.length};
}
function forecast(book,state,rows,month,baseline) {
  const prev=history(m=>{
    if (!book) return actual(rows,m);
    const s=family.report(book,m);
    return {income:s.receipts.a+s.receipts.b,net:s.paid};
  },month);
  const historical='过去三个月中 '+prev.count+' 个有流水月份的平均收支';
  if (book) {
    const {incomes}=family.report(book,month);
    const salary=incomes.a!==null && incomes.b!==null?incomes.a+incomes.b:null;
    const income=salary??prev.income;
    if (!income) return null;
    const cost=Math.max(baseline,prev.spending||0);
    return {basis:salary!==null?'家庭月收入计划和家庭预算':historical+'与共同预算',next:()=>income-cost};
  }
  const profile=state.profile, s=profile?.settings;
  const facts=state.starter?.facts;
  const tax=profile?.tax;
  const salary=tax || (s && (s.salary || s.weekly)) || (facts?.basis==='net' && facts.pay);
  if (!salary && !prev.income) return null;
  const years=new Map();
  const cost=(s || facts?.spend) ? baseline : Math.max(baseline,prev.spending||0);
  return {basis:salary?'已填的收入、固定开销和预算':historical+'与个人预算',next:m=>{
    let income=prev.income;
    if (salary) {
      const year=Number(m.slice(0,4)),number=Number(m.slice(5));
      if (tax) {
        if (!years.has(year)) years.set(year,PayrollTax.calculate(tax,{year,withBonus:true}).months);
        income=cents(years.get(year)[number-1].net);
      } else {
        const weekly=s?s.weekly:facts.period==='week'?facts.pay:null;
        income=cents(weekly!=null?weekly*CashPlan.payCount(year,number,s?.payday??facts?.payday??5):s?s.salary:facts.pay);
        if (s?.bonusMonth && m>=s.bonusMonth && m.slice(5)===s.bonusMonth.slice(5)) income+=cents(s.bonus);
      }
      const recurring=s?.recurring || (state.starter?.items||[]).filter(i=>i.kind==='income' && (i.months===1||i.anchor))
        .map(i=>({...i,type:i.kind,interval:i.months||1}));
      income+=cents(CashSchedule.monthPlan(recurring,m).income);
    }
    return income-cost-cents(CashSchedule.annualMonth(s?.annualExpenses||[],m).setAside);
  }};
}
function context({book,state,rows,settings,overrides,month,today}) {
  const budget=book?familyBudget(book,month,today):personalBudget(state,rows,settings,overrides,month,today);
  const future=forecast(book,state,rows,month,budget.baseline);
  if (!future) return {budget,future};
  const cache=new Map();
  return {budget,future:{basis:future.basis,next(key) {
    if (!cache.has(key)) cache.set(key,future.next(key));
    return cache.get(key);
  }}};
}
module.exports={context,actual,personalBudget,familyBudget,available,forecast};
