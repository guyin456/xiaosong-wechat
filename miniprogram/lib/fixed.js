// Edit the same personal plan used by the assistant and jars. Scheduled amounts
// never create transactions. Only a payment in the journal or statement counts.
const { CashPlan, CashSchedule } = require('./engine');
const { starterFrom, withStarter } = require('./personal');
const { draftFrom } = require('./dialog-plan');
const cents = value => Math.round(value * 100);
const monthly = item => Math.round(item.cents / item.interval);
const types = ['expense','rent','living_fixed'];
function entries(state) {
  if (state.profile) {
    const s = state.profile.settings;
    const rules = s.recurring.filter(r => types.includes(r.type)).map(r =>
      ({ id:r.id, kind:r.type, name:r.name, cents:cents(r.amount), interval:r.interval, anchor:r.anchor }));
    const manual = s.livingCategories.filter(c => c.group === 'fixed' && s.livingItems[c.id] > 0).map(c =>
      ({ id:c.id, kind:'living_fixed', name:c.name, cents:cents(s.livingItems[c.id]), interval:1, anchor:'' }));
    return [...rules,...manual];
  }
  return (state.starter?.items || []).filter(i => types.includes(i.kind)).map(i => ({
    id:i.id, kind:i.kind, name:i.name, cents:cents(i.amount) * (i.kind === 'rent' ? i.months : 1),
    interval:i.months, anchor:i.anchor || '',
  }));
}
function list(state) {
  const all = entries(state);
  const rent = all.some(r => r.kind === 'rent');
  const other = all.filter(r => r.kind === 'expense').reduce((n,r) => n + monthly(r),0);
  return all.map(r => {
    if (r.kind === 'living_fixed') {
      if (r.id === 'rent' && rent) r.cents = 0;
      if (r.id === 'fixedOther') r.cents = Math.max(0,r.cents - other);
    }
    return { ...r, key:r.kind + ':' + r.id, monthly:monthly(r) };
  }).filter(r => r.cents > 0);
}
function change(state, key, input, newId) {
  const rows = list(state);
  const old = rows.find(r => r.key === key);
  if (key && !old) throw new Error('项目已更新，请重新打开。');
  if (!old && !input) throw new Error('请选择固定开销。');
  let item = null;
  if (input) {
    const { interval, anchor, amount } = input;
    const name = input.name.trim();
    if (!name || name.length > 40) throw new Error('请输入开销名称，最多 40 个字。');
    if (rows.some(r => r.key !== key && r.name === name) ||
        state.profile?.settings.annualExpenses.some(r => r.name === name))
      throw new Error('已有同名开销，请修改原项目或换个名称。');
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(amount) || !Number(amount))
      throw new Error('请输入每次实付金额，最多两位小数。');
    const value = cents(Number(amount));
    if (!Number.isInteger(interval) || interval < 1 || interval > 36 ||
        ((anchor || interval > 1) && !CashPlan.validDay(anchor))) throw new Error('请选择付款周期和日期。');
    // Starter rent is expressed as monthly yuan. Keep non-divisible payments
    // as per-payment expenses so a later plan upgrade cannot lose a cent.
    const rent = name === '房租' && (state.profile || value % interval === 0);
    const kind = rent ? 'rent' : old?.kind === 'living_fixed' && interval === 1 && name === old.name
      && old.id !== 'rent' ? 'living_fixed' : 'expense';
    const id = rent ? 'rent' : old?.kind === kind ? old.id : newId;
    item = { id, kind, name, cents:value, interval, anchor };
  }
  const remaining = rows.filter(r => r.key !== key);
  if (item) remaining.push(item);
  const scheduled = remaining.filter(r => r.kind === 'expense').reduce((n,r) => n + monthly(r),0);
  const residual = remaining.find(r => r.id === 'fixedOther' && r.kind === 'living_fixed');
  const manualTotal = residual ? residual.cents + scheduled : 0;
  function keep(rule) {
    if (old && rule.kind === old.kind && rule.id === old.id) return false;
    if (rule.kind === 'living_fixed' && rule.id === 'rent' && (old?.kind === 'rent' || item?.kind === 'rent')) return false;
    return true;
  }
  if (state.profile) {
    const s = state.profile.settings, livingItems = { ...s.livingItems };
    const recurring = s.recurring.filter(rule => keep({kind:rule.type,id:rule.id}));
    if (old?.kind === 'living_fixed') delete livingItems[old.id];
    if (old?.kind === 'rent' || item?.kind === 'rent') delete livingItems.rent;
    if (item?.kind === 'living_fixed') livingItems[item.id] = item.cents / 100;
    else if (item) recurring.push({id:item.id,type:item.kind,name:item.name,amount:item.cents/100,
      interval:item.interval,anchor:item.anchor});
    if (manualTotal) livingItems.fixedOther = manualTotal / 100;
    else delete livingItems.fixedOther;
    const settings = { ...s, recurring, livingItems };
    return { profile:{ ...state.profile, settings }, starter:null };
  }
  const items = (state.starter?.items || []).filter(keep).map(row => ({...row}));
  if (item) items.push({ id:item.id, kind:item.kind, name:item.name,
    amount:(item.kind === 'rent' ? monthly(item) : item.cents)/100,
    months:item.interval, anchor:item.anchor });
  const other = items.find(r => r.kind === 'living_fixed' && r.id === 'fixedOther');
  if (other) other.amount = manualTotal / 100;
  const starter = starterFrom({facts:state.starter?.facts || {},items});
  return { profile:null, starter };
}
function budgetIncrease(profile) {
  if (!profile) return 0;
  const s = profile.settings;
  const items = CashSchedule.budgetItems(s.livingItems,s.recurring);
  return Math.max(0,-CashPlan.livingBudget(s.spend,items,s.livingCategories).remaining);
}
function refreshAgent(agent, previous, next) {
  const draft = withStarter(draftFrom(next.profile),next.starter);
  if (!agent?.draft) return {draft,messages:[],missing:[],undo:null};
  // Retain conversation, other unfinished items and facts, invalidate the old undo.
  const before = withStarter(draftFrom(previous.profile),previous.starter);
  const id = row => row.kind + ':' + row.id;
  const synced = new Set([...before.items,...draft.items].filter(i=>types.includes(i.kind)).map(id));
  const items = [...agent.draft.items.filter(i=>!synced.has(id(i))), ...draft.items.filter(i=>types.includes(i.kind))];
  return { ...agent, draft:{...agent.draft,items}, undo:null };
}
function due(state,rows,today,book={}) {
  const month=today.slice(0,7);
  if(!list(state).some(r=>r.anchor)&&!state.profile?.settings.annualExpenses?.length)return [];
  const jars=require('./jars');
  const settings=jars.settingsFor(state,book.catalog?.jars,month);
  const paid=rows.filter(r=>r.reportKind==='expense'&&r.date.startsWith(month));
  // Follow exactly the same payment assignment as the savings calculation.
  const due=jars.snapshot(settings,month,paid,book.tools?.pins)
    .filter(j=>j.due?.startsWith(month)&&j.due<=today&&!j.paidCount);
  if(!due.length)return [];
  const assigned=jars.assignments(jars.definitions(settings),paid,book.tools?.pins);
  return due.map(j=>{
    const possible=paid.filter(r=>!r.parts&&!/^(fixed|repeat)-/.test(assigned.get(r.key)||'')&&
      (r.cents===j.target||[r.manualNote,r.note,r.merchant,r.reportCategory].includes(j.name)));
    return {key:j.key,name:j.name,date:j.due,cents:j.target,
      choices:possible.sort((a,b)=>Math.abs(a.cents-j.target)-Math.abs(b.cents-j.target)).slice(0,5).map(x=>x.key)};
  });
}
module.exports = {due,list, change, budgetIncrease, refreshAgent};
