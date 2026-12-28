// Only structured facts are carried across conversations. No transcript, account
// identifier, family book, merchant, balance or free-text notes in the model summary.
const { CashPlan: plan, CashSchedule: schedule, PayrollTax: payroll } = require('./engine');
const round = n => Math.round(n * 100) / 100;
const valid = n => Number.isFinite(n) && n >= 0 && n <= 1e9;
const kinds = ['rent','expense','income','living_fixed'];
const categories = ['房租','房贷','车贷','水电燃气','物业费','话费','网费','保险','停车费','交通','会员','其他固定支出'];
function category(name) {
  if (categories.includes(name)) return name;
  if (/水费|电费|燃气|水电/.test(name)) return '水电燃气';
  return categories.slice(1,-1).find(label => name.includes(label)) || '其他固定支出';
}

// Before a balance is supplied, retain only approved household-independent facts.
// Use the same projection for local writes, cloud validation and backup import.
function starterFrom(input) {
  if (input == null) return null;
  const error = () => { throw new Error('请核对收入和固定开支。'); };
  if (!input.facts || !Array.isArray(input.items) || input.items.length > 225) error();
  const facts = {};
  for (const key of ['pay','spend']) {
    const value = input.facts[key];
    if (value == null || value === '') continue;
    if (!valid(value)) error();
    facts[key] = round(value);
  }
  if (facts.pay != null) {
    facts.basis = input.facts.basis === 'net' ? 'net' : 'gross';
    facts.period = input.facts.period === 'week' ? 'week' : 'month';
    if (facts.period === 'week' && Number.isInteger(input.facts.payday) &&
      input.facts.payday >= 0 && input.facts.payday <= 6) facts.payday = input.facts.payday;
  }
  const items = [], seen = new Set();
  for (const row of input.items) {
    if (!kinds.includes(row?.kind) || row.amount == null) continue;
    const { kind, id, amount, anchor } = row;
    const months = kind === 'living_fixed' ? 1 : row.months ?? 1;
    if (!valid(amount) || !Number.isInteger(months) || months < 1 || months > 36 ||
        (anchor && !plan.validDay(anchor)) || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
        id in Object.prototype || id === 'prototype' || seen.has(kind + ':' + id) ||
        (kind === 'rent' && id !== 'rent') || typeof row.name !== 'string' || !row.name.trim()) error();
    seen.add(kind + ':' + id);
    items.push({ kind, id, name: row.name.trim().slice(0,40), amount: round(amount), months, ...(anchor && { anchor }) });
  }
  return items.length || facts.spend != null || facts.pay != null ? { facts, items } : null;
}
function withStarter(draft, starter) {
  if (!starter) return draft;
  const items = draft.items.slice();
  for (const row of starter.items) {
    const at = items.findIndex(i => i.kind === row.kind && i.id === row.id);
    if (at === -1) items.push({ ...row });
    else items[at] = { ...row };
  }
  return { items, facts: { ...draft.facts, ...starter.facts } };
}
function monthFor(message, today = plan.today()) {
  const explicit = /(?:^|[^0-9])(20\d\d)[-年](1[0-2]|0?[1-9])(?:月|\b)/.exec(message || '');
  if (explicit && Math.abs(Number(explicit[1])-Number(today.slice(0,4))) <= 3)
    return explicit[1] + '-' + explicit[2].padStart(2,'0');
  if (/本月|这个月|当月|这月/.test(message)) return today.slice(0,7);
  return new Date(Date.UTC(+today.slice(0,4),+today.slice(5,7),1)).toISOString().slice(0,7);
}
function planningQuestion(message) {
  return /规划|怎么分|如何分|分配|安排.*工资|收支|能[攒存剩]|能结余|还有多少|记得我的|我的收入|我的工资|每月到手多少|固定(?:开支|开销|支出|花费)|预算|结余|存多少|攒多少/.test(message);
}
function readOnly(message) {
  if (/如果|假如|假设|试算|能不能|是否|值不值|比如|举例/.test(message)) return true;
  if (/改成|改为|更新为|记下来|记住|设为|新增|删除|移除|列入计划|记入计划/.test(message)
      && !/还记得|你记住了|记住了吗|是否|能否/.test(message)) return false;
  if (/(?:到手|月薪|收入|工资|房租|生活费|存款|月租|开支|车贷|房贷)[为是有共每月约\s¥￥]*[零一二两三四五六七八九十百千万\d]/.test(message) &&
      !/[?？]|多少|假如/.test(message)) return false;
  return /[?？]|帮我规划|帮我做.{0,6}规划|制定.{0,6}规划|怎么分|还记得|记住了|能存多少|多少钱/.test(message)
    || (planningQuestion(message) && !/[零一二两三四五六七八九十百千万\d]/.test(message));
}
function starterData(starter) {
  const livingItems = {}, livingCategories = [], recurring = [];
  let timingMissing = false;
  for (const item of starter.items) {
    if (item.kind === 'living_fixed') {
      livingItems[item.id] = item.amount;
      livingCategories.push({ id:item.id, name:item.name, group:'fixed' });
    } else {
      const interval = item.months || 1;
      if (interval > 1 && !item.anchor) timingMissing = true;
      recurring.push({ type:item.kind, name:item.name, interval, anchor:item.anchor || '',
        amount: item.kind === 'rent' ? round(item.amount * interval) : item.amount });
    }
  }
  return { livingCategories, livingItems, recurring, annualExpenses: [], timingMissing };
}
function summarize(profile, starter, month = monthFor('')) {
  if (!profile && !starter) return null;
  const settings = profile?.settings || starterData(starter);
  const tax = profile?.tax;
  const partial = !profile, facts = partial ? starter.facts : {};
  const pay = partial ? facts.pay : tax?.base ?? settings.weekly ?? settings.salary;
  const basis = partial ? facts.basis : tax ? 'gross' : 'net';
  const period = partial ? facts.period : tax?.period || (settings.weekly == null ? 'month' : 'week');
  const year = Number(month.slice(0,4)), index = Number(month.slice(5));
  const netWage = tax ? payroll.calculate(tax,{year,withBonus:false}).months[index-1].wageCash :
    basis !== 'net' || pay == null ? null : round(pay * (period === 'week' ?
      plan.payCount(year,index,settings.payday ?? facts.payday ?? 5) : 1));
  const scheduled = settings.recurring || [];
  const budgetItems = schedule.budgetItems(settings.livingItems, scheduled);
  const fixed = [];
  function add(label, monthly, interval = 1, payment = monthly) {
    if (monthly > 0) fixed.push({ category: label, monthly, interval, payment });
  }
  let other = 0;
  for (const rule of scheduled) {
    if (rule.type !== 'expense') continue;
    const monthly = schedule.monthly(rule);
    other = round(other + monthly);
    add(category(rule.name), monthly, rule.interval, rule.amount);
  }
  const rent = scheduled.find(r => r.type === 'rent');
  for (const [key, name] of plan.budgetGroups(settings.livingCategories,budgetItems)[0].items) {
    if (key === 'rent' && rent) add('房租', schedule.monthly(rent), rent.interval, rent.amount);
    else if (key === 'fixedOther') add('其他固定支出',round((budgetItems[key] || 0)-other));
    else add(key === 'rent' ? '房租' : category(name), budgetItems[key]);
  }
  const fixedMonthly = round(fixed.reduce((n,i)=>n+i.monthly,0));
  const living = partial ? facts.spend ?? null : settings.spend;
  const extraIncome = schedule.monthPlan(scheduled.filter(r => r.type === 'income' &&
    (r.interval === 1 || r.anchor)),month).income;
  const income = netWage == null ? null : round(netWage + extraIncome);
  const periodicReserve = schedule.annualMonth(settings.annualExpenses || [],month).setAside;
  const balance = income == null || living == null || living < fixedMonthly ? null :
    round(income - living - periodicReserve);
  return clean({ month, partial, pay, basis, period, netWage, extraIncome, income, living,
    estimated: !!settings.spendEstimated, fixedMonthly, fixed, periodicReserve, balance,
    afterFixed: income == null ? null : round(income-fixedMonthly-periodicReserve),
    timingMissing: !!settings.timingMissing });
}

// Never forward arbitrary client fields, item names or identifiers into model context.
function clean(raw) {
  if (!raw || typeof raw.month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(raw.month)) return;
  const out = { month: raw.month, partial:raw.partial === true, estimated:raw.estimated === true,
    timingMissing:raw.timingMissing === true };
  for (const key of ['pay','netWage','extraIncome','income','living','fixedMonthly','periodicReserve','balance','afterFixed']) {
    const value = raw[key];
    out[key] = Number.isFinite(value) && Math.abs(value) <= 1e12 &&
      (value >= 0 || key === 'balance' || key === 'afterFixed') ? round(value) : null;
  }
  if (out.pay != null) {
    out.basis = raw.basis === 'net' ? 'net' : 'gross';
    out.period = raw.period === 'week' ? 'week' : 'month';
  }
  out.fixed = (Array.isArray(raw.fixed) ? raw.fixed : []).filter(r => r &&
    categories.includes(r.category) && valid(r.monthly) && Number.isFinite(r.payment) && r.payment > 0 &&
    r.payment <= 36e9 && Number.isInteger(r.interval) && r.interval >= 1 && r.interval <= 36)
    .slice(0,12).map(({category,monthly,interval,payment})=>({category,monthly:round(monthly),interval,payment:round(payment)}));
  return out;
}
module.exports = { starterFrom, withStarter, monthFor, planningQuestion, readOnly, summarize, clean };
