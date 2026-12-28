const {
  CashPlan: plan,
  CashAdvice: advice,
  PayrollTax: tax,
  CashSchedule: schedule,
  CashBills: bills,
} = require('./engine');

function money(value) {
  const parts = (Math.round(Number(value || 0) * 100) / 100).toString().split('.');
  return '¥' + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (parts[1] ? '.' + parts[1] : '');
}
function nextMonth(date) {
  const d = new Date(date.slice(0, 7) + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 7);
}
function visibleBalance(profile) {
  const { settings: s, last } = profile;
  return last && (last.date > s.start || (last.date === s.start && !s.cashEdited)) ? last : null;
}
function factsFrom(profile) {
  const s = profile && profile.settings,
    t = profile && profile.tax;
  const last = profile && visibleBalance(profile);
  const pay = t ? t.base : s ? (s.weekly == null ? s.salary : s.weekly) : '';
  const weekly = t ? t.period === 'week' : s && s.weekly != null;
  const oldBonus = t ? t.bonus : s && s.bonus;
  const base = Number(pay) * (weekly ? 52 / 12 : 1);
  return {
    pay,
    period: weekly ? 'week' : 'month',
    basis: t || !s ? 'gross' : 'net',
    cash: last ? plan.cashOf(last) : s ? s.cash : '',
    start: last ? last.date : s ? s.start : plan.today(),
    bonusMonths: s && s.bonusMonths != null ? s.bonusMonths : oldBonus && base ? oldBonus / base : '',
    bonus: oldBonus || 0,
    bonusMonth: (t && t.bonusMonth) || (s && s.bonusMonth) || plan.today().slice(0, 4) + '-01',
    spend: s && !s.spendEstimated ? s.spend : '',
    savingsTarget: s ? s.savingsTarget : 1000000,
    goals: s ? s.goals : [],
    annualExpenses: s ? s.annualExpenses || [] : [],
    recurring: s ? s.recurring || [] : [],
    livingCategories: plan.categoriesFrom(s ? s.livingCategories : undefined),
    livingItems: s ? s.livingItems : {},
    reserveMonths: s ? s.reserveMonths : 6,
    buffer: s ? s.buffer : 10,
    repayment: s ? s.repayment : 0,
    repaymentMonth: s ? s.repaymentMonth : '',
    essential: s && s.essential !== s.spend ? s.essential : null,
    pending: s ? s.pending : 0,
    payday: t ? t.payday : s ? s.payday : 5,
    mode: t ? t.mode : 'separate',
    housing: t ? t.housing : '',
    insurance: t ? t.insurance : '',
    additional: t ? t.additional : '',
    mealRate: t ? t.mealRate : '',
    mealDays: t ? t.mealDays : '',
    noncash: t ? t.noncash : '',
  };
}
function normalizedProfile(raw) {
  if (!raw || !raw.settings) return null;
  return {
    settings: plan.settingsFrom(raw.settings),
    tax: raw.tax ? tax.settingsFrom(raw.tax) : null,
    last: raw.last ? plan.recordFrom(raw.last) : null,
  };
}
function backup(raw) {
  const decoded = plan.normalize(raw);
  return {
    profile: normalizedProfile({
      settings: decoded.settings,
      tax: raw.tax,
      last: decoded.records[decoded.records.length - 1],
    }),
    ...(raw.starter && !decoded.settings && {starter: require('./personal').starterFrom(raw.starter)}),
    entries: bills.normalize(raw.bills).entries,
    ...(raw.journal && { journal: require('./journal').validate(raw.journal) }),
  };
}
function expenseRows(settings) {
  return [
    ...settings.goals.map((g, i) => ({
      ref: 'goal-' + i,
      name: g.name,
      money: money(g.amount),
      note: g.due ? '一次性 · ' + g.due.replace('-', ' 年 ') + ' 月' : '一次性',
    })),
    ...settings.annualExpenses.map((e) => ({
      ref: 'repeat-' + e.id,
      name: e.name,
      money: money(e.amount),
      note:
        schedule.intervalLabel(e.intervalMonths) + ' · 下次 ' + schedule.annualNext(e, plan.today(), true),
    })),
  ];
}

function overview(profile, selected) {
  if (!profile) return null;
  const s = profile.settings,
    last = visibleBalance(profile),
    forecast = advice.project(s, last, profile.tax);
  const i = Math.max(
    0,
    forecast.rows.findIndex(
      (r) =>
        r.month === (selected || plan.today().slice(0, 7)) ||
        (!selected && r.month >= plan.today().slice(0, 7)),
    ),
  );
  const row = forecast.rows[i],
    split = advice.splitNext(forecast, s, row, i ? forecast.rows[i - 1].cumulative : forecast.free);
  const goal = plan.savingsProgress(forecast, s.savingsTarget);
  const annual = (s.annualExpenses || []).map((e) => ({
    key: 'a-' + e.id,
    name: e.name,
    amount: money(e.amount) + ' / 次',
    note:
      schedule.intervalLabel(e.intervalMonths) +
      ' · 下次 ' +
      schedule.annualNext(e, selected ? row.month + '-01' : plan.today(), true) +
      ' · 本月留 ' +
      money(schedule.annualMonth([e], row.month).setAside),
  }));
  const fixed = (s.recurring || []).map((e) => ({
    key: 'r-' + e.id,
    name: e.name,
    amount: money(e.amount),
    note:
      (schedule.types[e.type].expense ? '支付' : e.type === 'income' ? '到手收入' : '账户划转') +
      ' · 每 ' +
      e.interval +
      ' 个月' +
      (e.anchor ? ' · 下次 ' + schedule.next(e, forecast.start) : ''),
  }));
  const sums = schedule.budgetItems(s.livingItems, s.recurring);
  const living = plan
    .budgetGroups(s.livingCategories, sums)
    .flatMap((g) =>
      g.items.filter(([k]) => sums[k] != null).map(([k, name]) => ({ key: k, name, amount: money(sums[k]) })),
    );
  const rest = plan.livingBudget(s.spend, sums, s.livingCategories).remaining;
  if (rest > 0)
    living.push({
      key: '__remaining',
      name: '余下的生活费',
      amount: money(rest),
    });
  const items = [
    ['生活费', split.living],
    ['应急金', split.emergency],
    ['大件储备', split.goals],
    ['长期配置', split.longTerm],
  ];
  if (row.annualSetAside) items.push(['周期支出预留', row.annualSetAside]);
  let taxNote = '';
  if (profile.tax) {
    const year = Number(row.month.slice(0, 4));
    const receipt = tax.calculate(profile.tax, { year }).months[Number(row.month.slice(5)) - 1];
    taxNote = '工资及奖金个税 ' + money(receipt.tax) + ' · 奖金到手 ' + money(receipt.bonusCash);
  }
  const example = forecast.investable > 0 ? plan.allocation(forecast.investable, 20) : null;
  return {
    asOf: forecast.start,
    cash: money(forecast.initial),
    monthly: money(forecast.monthlySavingTarget),
    weekly: forecast.weeklySavingTarget == null ? '' : money(forecast.weeklySavingTarget),
    goal: money(s.savingsTarget),
    progress: Math.max(0, Math.min(100, Math.round((goal.current / goal.target) * 100))),
    saved: money(goal.current),
    eta:
      goal.month === 'now'
        ? '已经达成'
        : goal.month
          ? '预计 ' + goal.month + ' 达成 · ' + goal.months + ' 个月'
          : '按当前收支，30 年内尚未达成',
    invest: money(forecast.investable),
    month: row.month,
    months: forecast.rows.map((r) => r.month),
    index: i,
    income: money(row.wages),
    taxNote,
    flow: items.map(([name, value]) => ({ name, amount: money(value) })),
    cashSpend: money(row.cashSpend),
    held: money(row.held),
    other: money(row.otherIncome || 0),
    transfer: money(row.transfer),
    annualPaid: money(row.annualPaid || 0),
    scheduled: fixed.concat(annual),
    living,
    goals: forecast.goals.map((g) => ({
      name: g.name,
      amount: money(g.target),
      date: g.ready === 'ready' ? '已备齐' : g.ready ? '预计 ' + g.ready + ' 备齐' : '三年内仍有缺口',
    })),
    investment: example
      ? '留足应急金和大件预算后，按八成存款或现金、两成分散权益举例，其中 ' +
        money(example.deposit) +
        ' 留在稳健部分，' +
        money(example.equity) +
        ' 可分批配置宽基指数基金。权益部分可能亏损，适合五年以上不用的资金。'
      : '先留足应急金和近期大件预算，再安排长期投资。',
  };
}
function assessment(profile, question, previous, entries = []) {
  if (/账单|流水|花了多少|花在哪/.test(question) && !/买车|购车|装修预算/.test(question)) {
    const joined = bills.joined(entries),
      months = Array.from(new Set(joined.map((e) => e.date.slice(0, 7))))
        .sort()
        .reverse()
        .slice(0, 3);
    const result = {
      kind: 'spending',
      months: months.map((month) => {
        const rows = joined.filter((e) => e.date.startsWith(month)),
          dates = rows.map((e) => e.date).sort(),
          summary = bills.summarize(rows);
        return {
          month,
          net: (summary.spend - summary.refund) / 100,
          review: summary.review,
          daysCovered: [dates[0], dates[dates.length - 1]],
        };
      }),
    };
    return { answer: advice.explain(result), result, question: null };
  }
  const q = advice.readQuestion(question, previous, profile && profile.settings);
  const s = q.draft || (profile && profile.settings),
    last = q.draft || !profile ? null : visibleBalance(profile),
    t = q.draft || !profile ? null : profile.tax;
  const result = advice.analyze(s, advice.project(s, last, t), advice.project(s, last, t, true), q);
  return {
    answer: advice.explain(result),
    result,
    question: q.kind === 'purchase' ? q : null,
  };
}
module.exports = {
  money,
  nextMonth,
  visibleBalance,
  factsFrom,
  normalizedProfile,
  backup,
  expenseRows,
  overview,
  assessment,
};
