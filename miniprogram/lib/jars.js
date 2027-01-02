const { CashPlan: plan, CashSchedule: schedule } = require('./engine');
const { money } = require('./plan');
const { jarTone } = require('./icons');

const cents = (value) => Math.round(value * 100);
const asMoney = (value) => money(value / 100);
const nameKey = (value) => String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const livingAliases = {
  rent: ['房租', '租金'],
  utilities: ['水电燃气', '住房水电'],
  food: ['餐饮'],
  transport: ['交通出行'],
  household: ['日用购物'],
};

function monthOffset(month, offset) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

function customSettings(jarRules = [], month) {
  const list = (jarRules || []).filter(r => r.key?.startsWith('custom-'))
    .map(r => month && r.timeline ? { ...r, cents: require('./jar-rules').amountAt(r, month) } : r);
  if (!list.length) return null;
  const { monthlyEquivalent } = require('./jar-rules');
  const spend = list.reduce((n, r) => n + monthlyEquivalent(r.cents || 0, r.cadence), 0) / 100;
  return { customOnly: true, spend, jarRules: list, livingCategories: [], livingItems: {}, recurring: [], annualExpenses: [] };
}

// Without a total spending cap, show the sum of fixed costs and explicit jars.
function settingsFor(state, jarRules=[],month) {
  if(month)jarRules=jarRules.map(r=>r.timeline?{...r,cents:require('./jar-rules').amountAt(r,month)}:r);
  if (state.profile) return {...state.profile.settings,jarRules};
  const rows = require('./fixed').list(state);
  const fixedTotal=rows.reduce((n,r)=>n+r.monthly,0);
  const { monthlyEquivalent } = require('./jar-rules');
  const assigned=jarRules.reduce((n,r)=>n+monthlyEquivalent(r.cents || 0, r.cadence),0);
  const spend=state.starter?.facts.spend || (fixedTotal+assigned)/100;
  if (!spend && !jarRules.some(r=>r.cents)) return null;
  const recurring = rows.map(r=>{
    const averaged = !r.anchor && r.interval > 1;
    return { id:r.kind === 'living_fixed' ? 'living-'+r.id : r.id,
      type:r.kind === 'rent' ? 'rent' : 'expense', name:r.name,
      amount:(averaged ? r.monthly : r.cents)/100, interval:averaged ? 1 : r.interval,
      anchor:r.anchor, averaged };
  });
  return {spend, jarRules, livingCategories:[], livingItems:{}, recurring, annualExpenses:[]};
}

function budgetChange(state,value) {
  const spend = Number(value);
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value) || !spend) throw new Error('请输入每月预算，最多两位小数。');
  const fixed = require('./fixed');
  if (state.profile) {
    const settings = {...state.profile.settings, spend, spendEstimated:false};
    if (settings.essential === state.profile.settings.spend) settings.essential = spend;
    const profile = {...state.profile,settings};
    const more = fixed.budgetIncrease(profile);
    if (more) throw new Error('各项预算合计 '+money(spend+more)+'，请先调低分项。');
    return {profile,starter:null};
  }
  const minimum = fixed.list(state).reduce((n,r)=>n+r.monthly,0);
  if (cents(spend) < minimum) throw new Error('每月固定开销已有 '+asMoney(minimum)+'，请先调整固定开销。');
  const starter = require('./personal').starterFrom({
    facts:{...state.starter?.facts,spend}, items:state.starter?.items || [],
  });
  return {profile:null,starter};
}

function definitions(settings) {
  if (!settings) return [];
  const fixed = (settings.recurring || []).filter((rule) => schedule.types[rule.type].expense);
  const fixedMonthly = fixed.filter((rule) => rule.type === 'expense')
    .reduce((sum, rule) => sum + cents(schedule.monthly(rule)), 0);
  const items = schedule.budgetItems(settings.livingItems, fixed);
  const living = plan.budgetGroups(settings.livingCategories, items)
    .flatMap((group) => group.items)
    .map(([id, name]) => ({
      key: 'living-' + id,
      name,
      aliases: livingAliases[id] || [],
      allocation: cents(items[id] || 0) - (id === 'fixedOther' ? fixedMonthly : 0),
    }))
    .filter((item) => item.allocation > 0 && !(item.key === 'living-rent' && fixed.some((rule) => rule.type === 'rent')));
  const rules = new Map((settings.jarRules || []).map(rule=>[rule.key,rule.paths]));
  const { monthlyEquivalent } = require('./jar-rules');
  for (const rule of settings.jarRules || []) {
    if (rule.key.startsWith('custom-')) living.push({key:rule.key,name:rule.name,allocation:rule.cents,cadence:rule.cadence||''});
  }
  if (settings.customOnly) {
    return living.map(item => ({ ...item, paths: rules.get(item.key) || [] }));
  }
  const remainder = cents(settings.spend) - fixed.reduce((sum, rule) => sum + cents(schedule.monthly(rule)), 0)
    - living.reduce((sum, item) => sum + monthlyEquivalent(item.allocation, item.cadence), 0);
  living.push({ key: 'living-rest', name: living.length || fixed.length ? '其他生活费' : '生活费', allocation: remainder });
  return [
    ...living,
    ...fixed.map((rule) => ({
      key: 'fixed-' + rule.id,
      name: rule.name,
      aliases: rule.type === 'rent' ? livingAliases.rent : [],
      rule,
    })),
    ...(settings.annualExpenses || []).map((item) => ({
      key: 'repeat-' + item.id,
      name: item.name,
      annual: item,
    })),
  ].map(item=>({...item,paths:rules.get(item.key)||[]}));
}

function freeBudget(settings) {
  return definitions(settings).find(d=>d.key==='living-rest')?.allocation || 0;
}

function assignments(defs, rows, overrides = {}) {
  const result = new Map();
  if (!defs.length) return result;
  const jarRules = require('./jar-rules');
  const available = new Set(defs.map((item) => item.key));
  const fallbackKey = available.has('living-rest') ? 'living-rest' : '';
  const pathDefs = defs.filter((item) => item.paths?.length);
  const named = defs.filter((item) => item.key !== 'living-rest' && !item.paths?.length && !item.annual && item.rule?.interval!==12).map((item) => ({
    key: item.key,
    name: nameKey(item.name),
    aliases: (item.aliases || []).map(nameKey),
    cycle: !!(item.annual || item.rule),
  })).filter((item) => item.name);
  const annualMatch = require('./bookkeeping').annualMatcher(defs);
  const order = (row) => row.source + ':' + row.order;
  const originals = new Map();
  function automatic(row) {
    const annual=annualMatch(row);
    if (annual) return annual;
    const path = row.categoryPath || require('./classification').standardPath(row.reportCategory || '');
    const base = row.reportCategory && row.reportCategory !== '待分类' && row.reportCategory !== '其他' ? row.reportCategory : '';
    const mapped = jarRules.select(pathDefs, path, base)?.key
      || (row.categoryGroup && row.categoryGroup !== path.split(' / ')[0] ? jarRules.select(pathDefs, row.categoryGroup, '')?.key : '');
    if (mapped) return mapped;
    const category = nameKey(row.reportCategory || row.categoryGroup || path);
    const categoryMatches = named.filter((item) => item.name === category || item.aliases.includes(category));
    if (row.chosenCategory && categoryMatches.length === 1) return categoryMatches[0].key;
    const text = nameKey([row.merchant, row.description, row.manualNote, row.overrideNote].join(' '));
    const mentions = named.filter((item) => item.cycle &&
      [item.name, ...item.aliases].some((name) => name.length >= 2 && text.includes(name)));
    if (mentions.length === 1) return mentions[0].key;
    if (categoryMatches.length === 1) return categoryMatches[0].key;
    const livingMentions = named.filter((item) => !item.cycle && item.name.length >= 2 && text.includes(item.name));
    return livingMentions.length === 1 ? livingMentions[0].key : fallbackKey;
  }
  for (const row of rows) {
    if (row.reportKind !== 'expense') continue;
    const override = overrides[row.key] || (row.manualId && overrides['manual:'+row.manualId]);
    const key = available.has(override) ? override : automatic(row);
    if (key) result.set(row.key, key);
    if (row.order) {
      const original = order(row);
      if (!originals.has(original)) originals.set(original, key);
      else if (originals.get(original) !== key) originals.set(original, null);
    }
  }
  for (const row of rows) {
    if (row.reportKind !== 'refund') continue;
    const override = overrides[row.key] || (row.manualId && overrides['manual:'+row.manualId]);
    const original = row.refundOf != null ? result.get(row.refundOf) :
      !row.chosenCategory && row.order && originals.get(order(row));
    const key = available.has(override) ? override : original || automatic(row);
    if (key) result.set(row.key, key);
  }
  return result;
}

function period(item, month) {
  const start = month + '-01';
  const previous = monthOffset(month, -1);
  if (item.annual) {
    const expense = item.annual;
    const current = schedule.annualMonth([expense], month);
    const next = schedule.annualNext(expense, start, true);
    const interval = expense.intervalMonths ?? 12;
    const cycleStart = next === expense.firstDue
      ? expense.reserveFrom.slice(0, 7)
      : monthOffset(next.slice(0, 7), 1 - interval);
    return {
      allocation: cents(current.setAside),
      opening: cents(schedule.annualMonth([expense], previous).held),
      cycleStart: cycleStart > month ? month : cycleStart,
      due: next,
      target: cents(expense.amount),
      cadence: schedule.intervalLabel(interval),
    };
  }
  if (item.rule) {
    const rule = item.rule;
    const current = schedule.monthPlan([rule], month);
    const opening = cents(schedule.monthPlan([rule], previous).reserve);
    const next = schedule.next(rule, start, true);
    return {
      allocation: cents(current.expense + current.reserve) - opening,
      opening,
      cycleStart: next ? monthOffset(next.slice(0, 7), 1 - rule.interval) : month,
      due: next,
      target: cents(rule.amount),
      cadence: rule.averaged ? '月均' : schedule.intervalLabel(rule.interval),
    };
  }
  if (item.cadence === 'quarter' || item.cadence === 'year') {
    const { cycleRange, monthlyEquivalent } = require('./jar-rules');
    const range = cycleRange(item.cadence, month);
    return {
      allocation: item.allocation,
      opening: 0,
      cycleStart: range.start,
      cycleEnd: range.end,
      target: item.allocation,
      cadenceKey: item.cadence,
      cadenceShort: range.short,
      spanLabel: range.span,
      monthlyAvg: monthlyEquivalent(item.allocation, item.cadence),
    };
  }
  return { allocation: item.allocation, opening: 0, cycleStart: month, target: item.allocation, cadenceKey: 'month', cadenceShort: '', spanLabel: '本月' };
}

function snapshot(settings, month, rows, overrides) {
  rows=require("./allocation").expand(rows);
  const defs = definitions(settings);
  const assigned = assignments(defs, rows, overrides);
  const periods = new Map(defs.map((item) => [
    item.key, { ...item, ...period(item, month), spent: 0, cycleSpent: 0, count: 0, cycleCount: 0, paidCount: 0 },
  ]));
  for (const row of rows) {
    const item = periods.get(assigned.get(row.key));
    const when = row.date.slice(0, 7);
    if (!item || when > month || when < item.cycleStart) continue;
    const change = row.reportKind === 'expense' ? row.cents : -row.cents;
    item.cycleSpent += change;
    item.cycleCount += 1;
    if (when === month) {
      item.spent += change;
      item.count += 1;
      if (row.reportKind==='expense') item.paidCount += 1;
    }
  }
  return [...periods.values()].map((item) => ({
    ...item,
    balance: item.opening + item.allocation - item.cycleSpent,
  }));
}

function display(settings, month, rows, overrides, catalog) {
  const result = { monthly: [], cycles: [], allocation: 0 };
  for (const item of snapshot(settings, month, rows, overrides)) {
    const cycle = !!(item.rule || item.annual);
    const isCustomCycle = item.cadenceKey === 'quarter' || item.cadenceKey === 'year';
    result.allocation += isCustomCycle ? item.monthlyAvg : item.allocation;
    if (!cycle && !item.allocation && !item.count && !item.cycleCount && !item.paths.length) continue;
    const bucket = cycle ? result.cycles : result.monthly;
    const shownSpent = isCustomCycle ? item.cycleSpent : item.spent;
    const shownCount = isCustomCycle ? item.cycleCount : item.count;
    bucket.push({
      key: item.key,
      name: item.name,
      paths:item.paths,
      tone:jarTone(item.paths, item.name, catalog),
      linkText:item.paths.length ? item.paths.join('、') : '关联分类',
      allocation: asMoney(item.allocation),
      spent: asMoney(shownSpent),
      balance: asMoney(Math.abs(item.balance)),
      over: item.balance < 0,
      count: shownCount,
      fill: Math.round(100 * Math.max(0, Math.min(1, item.balance / Math.max(1, item.target)))),
      target: asMoney(item.target),
      due: item.due ? Number(item.due.slice(5, 7)) + ' 月 ' + Number(item.due.slice(8)) + ' 日' : '',
      dueYear: item.due && item.due.slice(0, 4) !== month.slice(0, 4) ? item.due.slice(0, 4) + '年' : '',
      earlier: !isCustomCycle && item.cycleSpent !== item.spent ? '前期支出 ' + asMoney(item.cycleSpent - item.spent) : '',
      cadence: item.cadence || '',
      cadenceKey: item.cadenceKey || 'month',
      cadenceTag: item.cadenceShort || '',
      spanLabel: item.spanLabel || (item.cadence ? '本期' : '本月'),
      allocationLabel: isCustomCycle ? (item.cadenceKey === 'quarter' ? '每季额度' : '每年额度') : item.cadence ? '本月预留' : '本月额度',
      spentLabel: isCustomCycle ? (item.cadenceKey === 'quarter' ? '本季支出' : '本年支出') : '本月支出',
      monthlyAvg: isCustomCycle ? '折合 ' + asMoney(item.monthlyAvg) + '/月' : '',
      cycleStart: isCustomCycle ? item.cycleStart : '',
    });
  }
  result.allocation = asMoney(result.allocation);
  return result;
}

// A fixed payment replaces its hold in family.report. Keep that payment
// separate from daily jars so it cannot consume both budgets.
function household(book,month,stats) {
  const family = require('./family');
  const jarRules = require('./jar-rules');
  stats=stats||family.report(book,month);
  const withCycle = r => {
    const range = jarRules.cycleRange(r.cadence, month);
    return { ...r, cadence: r.cadence || 'month', cycleStart: range.start, spanLabel: range.span, cadenceTag: range.short,
      monthlyAvg: jarRules.monthlyEquivalent(r.cents, r.cadence) };
  };
  const rules=(book.jars||[]).map(r=>withCycle({...r,cents:jarRules.amountAt(r,month)}));
  const buckets=rules.map(r=>({...r,spent:0,entries:[]}));
  const labels=require('./family-plan').labels(book);
  const members=[book.self || 'a',family.other(book.self || 'a')].flatMap((side)=>
    (book.views?.[side]?.jars||[]).map(j=>withCycle({...j,key:'member-'+side+'-'+j.key,
      owner:labels[side],spent:0,entries:[]})));
  const rest={key:'other',name:'未分罐',spent:0,entries:[]};
  const fixed={key:'scheduled',name:'固定开销',spent:0,entries:[]};
  const byKey=new Map([...buckets,...members].map(b=>[b.key,b]));
  const origins=new Map(book.items.map(r=>[r.id,r]));
  const routes=new Map(),routeKeys=new Map();
  const processRows = (expenses, m, isCurrent) => {
    for (const row of expenses) {
      const scheduled = row.kind === 'fixed' || row.fixedRefund;
      const category = family.categoryOf(row);
      const original=origins.get(row.refundOf) || row.payment || row;
      const owner=original.author || original.payer;
      const view=book.views?.[owner];
      const dispCat=family.displayCategory(original);
      const matched=jarRules.select(rules,dispCat,category);
      const common=byKey.get(view?.joint?.[original.id]) || (matched && byKey.get(matched.key));
      const member=byKey.get('member-'+owner+'-'+view?.own?.[original.id]);
      const bucket=scheduled ? fixed : common || (member ? null : rest);
      const side=row.payment?.payer;
      const name=scheduled ? row.name : family.displayCategory(row);
      const line={id:row.id,name,
        note:[row.name!==name && row.name, !isCurrent && m,
          !side ? '待付预留' : labels[side] + (row.kind==='refund'?'收到退款':'支付')].filter(Boolean).join(' · '),
        amount:asMoney(row.amount)};
      if (bucket && (isCurrent || (bucket !== rest && bucket !== fixed && m >= bucket.cycleStart))) {
        if (row.payment) bucket.spent+=row.amount;
        bucket.entries.push(line);
      }
      if (member && row.payment && (isCurrent || m >= member.cycleStart)) {
        member.spent+=row.amount;
        member.entries.push(line);
      }
      if (isCurrent) {
        const primary = bucket && bucket !== rest ? bucket : null;
        if (primary || member) routeKeys.set(row.id, primary ? primary.key : member.key);
        routes.set(row.id,[primary && primary.name,member && member.owner+'的'+member.name].filter(Boolean).join(' · '));
      }
    }
  };
  const allCustom = [...buckets, ...members];
  const earliest = allCustom.reduce((min, b) => (b.cycleStart < min ? b.cycleStart : min), month);
  let cur = earliest;
  while (cur < month) {
    processRows(family.report(book, cur).expenses, cur, false);
    cur = monthOffset(cur, 1);
  }
  processRows(stats.expenses, month, true);
  const allocation=rules.reduce((n,r)=>n+r.monthlyAvg,0);
  const actual=buckets.reduce((n,r)=>n+r.spent,0);
  const details=new Map([...buckets,...members,rest,fixed].map(b=>[b.key,b.entries.reverse()]));
  const card=b=>{
    const isCycle = b.cadence === 'quarter' || b.cadence === 'year';
    return {
      key:b.key,name:b.name,linkText:b.paths?.join('、') || '',owner:b.owner || '',count:b.entries.length,
      tone:jarTone(b.paths, b.name),
      allocation:asMoney(b.cents),spent:asMoney(b.spent),over:b.spent>b.cents,
      balance:asMoney(Math.abs(b.cents-b.spent)),fill:Math.round(100*Math.min(1,Math.max(0,1-b.spent/b.cents))),
      cadenceKey:b.cadence||'month',cadenceTag:b.cadenceTag||'',spanLabel:b.spanLabel||'本月',
      allocationLabel:isCycle?(b.cadence==='quarter'?'每季额度':'每年额度'):'本月额度',
      spentLabel:isCycle?(b.cadence==='quarter'?'本季支出':'本年支出'):'本月支出',
      monthlyAvg:isCycle?'折合 '+asMoney(b.monthlyAvg)+'/月':'',
    };
  };
  const remaining=buckets.reduce((n,b)=>n+Math.max(0,b.cents-Math.max(0,b.spent)),0);
  return {details,routes,routeKeys,remaining,summary:{
    remote:!!book.id, paired:!!book.paired, paid:asMoney(stats.paid),held:asMoney(stats.held),
    allocation:asMoney(allocation),spent:asMoney(actual),other:asMoney(rest.spent),
    fixed:asMoney(fixed.spent),otherCount:rest.entries.length,fixedCount:fixed.entries.length,
    monthly:buckets.map(card),members:members.map(card),
  }};
}
module.exports = { customSettings, freeBudget, household, settingsFor, budgetChange, definitions, assignments, snapshot, display };
