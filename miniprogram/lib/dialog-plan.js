const { CashPlan: plan, CashAdvice: advice, CashSchedule: cal } = require('./engine');
const { factsFrom, money, overview } = require('./plan');

const numeric = [
  'pay',
  'cash',
  'bonusMonths',
  'spend',
  'savingsTarget',
  'repayment',
  'housing',
  'insurance',
  'additional',
  'mealRate',
  'mealDays',
  'noncash',
  'reserveMonths',
  'buffer',
  'payday',
  'pending',
];
const factKeys = [...numeric, 'period', 'basis', 'start', 'bonusMonth', 'repaymentMonth', 'mode'];
const labels = {
  pay: '工资',
  cash: '可用存款',
  bonusMonths: '年终奖',
  spend: '月生活费',
  savingsTarget: '存钱目标',
  repayment: '待收回借款',
  housing: '现金房补',
  insurance: '个人社保公积金',
  additional: '专项附加扣除',
  mealRate: '每日餐补',
  mealDays: '餐补天数',
  noncash: '非现金计税额',
  reserveMonths: '应急金月数',
  buffer: '装修备用比例',
  payday: '每周发薪日',
  pending: '待付款',
  period: '发薪周期',
  basis: '工资口径',
  start: '余额日期',
  bonusMonth: '发奖月',
  repaymentMonth: '回款月',
  mode: '奖金计税',
};
const kinds = [
  'goal',
  'bill',
  'rent',
  'fund',
  'expense',
  'income',
  'transfer',
  'living_fixed',
  'living_daily',
];
const dayPattern = /^\d{4}-\d{2}-\d{2}$/,
  monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const copy = (x) => JSON.parse(JSON.stringify(x));
function draftFrom(profile) {
  const f = factsFrom(profile),
    items = [];
  f.goals.forEach((g, i) =>
    items.push({
      id: 'g-' + i,
      kind: 'goal',
      name: g.name,
      amount: g.amount,
      month: g.due,
      goalType: g.type,
    }),
  );
  f.annualExpenses.forEach((e) =>
    items.push({
      id: e.id,
      kind: 'bill',
      name: e.name,
      amount: e.amount,
      months: e.intervalMonths ?? 12,
      date: e.firstDue,
      reserveFrom: e.reserveFrom,
    }),
  );
  f.recurring.forEach((r) =>
    items.push({
      id: r.id,
      kind: r.type,
      name: r.name,
      amount: r.type === 'rent' ? cal.monthly(r) : r.amount,
      months: r.interval,
      anchor: r.anchor,
    }),
  );
  f.livingCategories.forEach((c) =>
    items.push({
      id: c.id,
      kind: 'living_' + c.group,
      name: c.name,
      ...(f.livingItems[c.id] != null && { amount: f.livingItems[c.id] }),
    }),
  );
  const facts = {};
  for (const k of factKeys) if (f[k] !== '' && f[k] != null) facts[k] = f[k];
  return { facts, items };
}
function shown(k, v) {
  if (k === 'basis') return v === 'net' ? '到手' : '税前';
  if (k === 'period') return v === 'week' ? '按周' : '按月';
  if (k === 'mode') return v === 'combined' ? '并入综合所得' : '符合条件时单独计税';
  if (['bonusMonths', 'reserveMonths'].includes(k)) return v + ' 个月';
  if (k === 'mealDays') return v + ' 天';
  if (k === 'buffer') return v + '%';
  if (k === 'payday') return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][v];
  return numeric.includes(k) ? money(v) : String(v);
}
function checkedFact(k, raw, today) {
  if (!factKeys.includes(k)) throw new Error('暂不支持这项资金信息。');
  if (numeric.includes(k)) {
    const n = Number(raw);
    if (raw === '' || raw == null || !Number.isFinite(n) || n < 0 || n > 1e9)
      throw new Error('请再说一次' + labels[k] + '的数字。');
    if (
      (k === 'reserveMonths' && (!Number.isInteger(n) || n < 1 || n > 120)) ||
      (k === 'payday' && (!Number.isInteger(n) || n > 6)) ||
      (k === 'savingsTarget' && n <= 0) ||
      (k === 'mealDays' && n > 31) ||
      (k === 'bonusMonths' && n > 1200)
    )
      throw new Error('请核对' + labels[k] + '。');
    return Math.round(n * 100) / 100;
  }
  if (k === 'start' && (!plan.validDay(raw) || raw > today))
    throw new Error('余额日期需要是今天或过去的有效日期。');
  if (['repaymentMonth', 'bonusMonth'].includes(k) && !monthPattern.test(raw))
    throw new Error('请说出对应的年月。');
  if (
    (k === 'basis' && !['net', 'gross'].includes(raw)) ||
    (k === 'period' && !['week', 'month'].includes(raw)) ||
    (k === 'mode' && !['separate', 'combined'].includes(raw))
  )
    throw new Error('请核对' + labels[k] + '。');
  return raw;
}
function itemLine(item) {
  const parts = [item.name];
  if (item.amount != null) parts.push(money(item.amount) + (item.kind === 'rent' ? '／月' : ''));
  if (item.months) parts.push(cal.intervalLabel(item.months));
  if (item.kind === 'rent' && item.months > 1 && item.amount > 0)
    parts.push('每次付 ' + money(item.amount * item.months));
  if (item.kind === 'bill' && item.months && item.amount > 0)
    parts.push('完整周期月均留 ' + money(item.amount / item.months));
  if (item.anchor) parts.push('上次 ' + item.anchor);
  else if (item.date || item.month) parts.push(item.date || item.month);
  return parts.join(' · ');
}
function matches(items, change) {
  if (change.id) {
    const found = items.filter((i) => i.id === change.id && i.kind === change.kind);
    if (found.length) return found;
  }
  return items.filter(
    (i) => i.kind === change.kind && (['rent', 'fund'].includes(i.kind) || i.name === change.name),
  );
}
function applyTurn(previous, result, { today = plan.today(), newId } = {}) {
  const draft = copy(previous),
    lines = [];
  if (
    !Array.isArray(result.changes) ||
    result.changes.length > 48 ||
    !['update', 'ask', 'clarify'].includes(result.intent)
  )
    throw new Error('小松没有返回完整的修改，请重试。');
  if (result.intent !== 'update') return { draft, lines };
  for (const raw of result.changes) {
    let c = raw;
    if (
      c.op === 'upsert' &&
      c.kind === 'living_fixed' &&
      (c.id === 'rent' || c.name === '房租') &&
      (c.months != null || c.anchor)
    )
      c = { ...c, kind: 'rent', id: 'rent' };
    if (c.op === 'fact') {
      const value = checkedFact(c.key, c.value, today);
      if (draft.facts[c.key] !== value) lines.push(labels[c.key] + ' ' + shown(c.key, value));
      draft.facts[c.key] = value;
      if (c.key === 'cash' && !result.changes.some((x) => x.key === 'start')) draft.facts.start = today;
      continue;
    }
    if (!['upsert', 'remove'].includes(c.op) || !kinds.includes(c.kind))
      throw new Error('这项计划修改无法识别，请再说一次。');
    const candidates = matches(draft.items, c);
    const newPreset = ['rent', 'fund'].includes(c.kind) && c.id === c.kind && c.op === 'upsert';
    const namedNew = c.op === 'upsert' && c.name && c.amount != null;
    if (candidates.length > 1 || (c.id && !candidates.length && !newPreset && !namedNew))
      throw new Error('有多个相似项目或旧项目已变动，请说明具体名称。');
    if (c.op === 'remove') {
      if (!candidates.length) throw new Error('没有找到要移除的项目。');
      lines.push('移除 ' + candidates[0].name);
      draft.items = draft.items.filter((i) => i !== candidates[0]);
      continue;
    }
    const existing = candidates[0],
      item = existing || {
        id: ['rent', 'fund'].includes(c.kind) ? c.kind : newId(),
        kind: c.kind,
        name: cal.types[c.kind]?.name || '',
        ...(c.kind === 'bill' && { months: 12 }),
        ...(['rent', 'fund', 'income', 'expense', 'transfer'].includes(c.kind) && { months: 1 }),
      };
    if (!existing) draft.items.push(item);
    if (c.name != null && !['rent', 'fund'].includes(c.kind)) item.name = String(c.name).trim().slice(0, 40);
    if (!item.name) throw new Error('请给这项收支起个名字。');
    if (c.amount != null) item.amount = checkedFact('pay', c.amount, today);
    if (c.months != null) {
      const n = Number(c.months),
        max = c.kind === 'bill' ? 120 : 36;
      if (!Number.isInteger(n) || n < 1 || n > max) throw new Error('重复间隔超出范围，请说一个整月数。');
      item.months = n;
    }
    for (const k of ['date', 'anchor', 'month'])
      if (c[k] != null) {
        if (k === 'month' ? !monthPattern.test(c[k]) : !dayPattern.test(c[k]) || !plan.validDay(c[k]))
          throw new Error('请再核对日期。');
        item[k] = c[k];
      }
    if (item.kind === 'bill' && item.date && (!item.reserveFrom || item.reserveFrom > item.date))
      item.reserveFrom = today < item.date ? today : item.date;
    lines.push(itemLine(item));
  }
  if (draft.items.length > 225) throw new Error('当前规划项目过多。');
  return { draft, lines: [...new Set(lines)] };
}
function materialize(draft, profile, today = plan.today()) {
  const f = { ...factsFrom(profile), ...draft.facts },
    missing = [];
  for (const [key, lbl] of [
    ['pay', '工资'],
    ['cash', '当前存款'],
  ])
    if (f[key] === '' || f[key] == null) missing.push(lbl);
  const basicsMissing = missing.length > 0;
  f.recurring = [];
  f.goals = [];
  f.annualExpenses = [];
  f.livingCategories = [];
  f.livingItems = {};
  for (const i of draft.items) {
    if (i.kind.startsWith('living_')) {
      f.livingCategories.push({ id: i.id, name: i.name, group: i.kind.slice(7) });
      if (i.amount != null) f.livingItems[i.id] = i.amount;
      continue;
    }
    if (!(i.amount > 0)) {
      missing.push(i.name + '的金额');
      continue;
    }
    if (i.kind === 'goal') {
      f.goals.push({
        name: i.name,
        amount: i.amount,
        due: i.month || '',
        type: i.goalType || (/装修/.test(i.name) ? 'renovation' : /买车|购车/.test(i.name) ? 'car' : 'other'),
      });
      continue;
    }
    if (i.kind === 'bill') {
      if (!i.date) {
        missing.push(i.name + '第一次用钱的日期');
        continue;
      }
      const base = i.reserveFrom || today;
      f.annualExpenses.push({
        id: i.id,
        name: i.name,
        amount: i.amount,
        intervalMonths: i.months || 12,
        firstDue: i.date,
        reserveFrom: base < i.date ? base : i.date,
      });
      continue;
    }
    if (i.months > 1 && !i.anchor) {
      missing.push(i.name + '上一次收付的日期');
      if (i.kind === 'rent') f.livingItems.rent = i.amount;
      continue;
    }
    f.recurring.push({
      id: i.id,
      type: i.kind,
      name: i.name,
      amount: i.kind === 'rent' ? Math.round(i.amount * (i.months || 1) * 100) / 100 : i.amount,
      interval: i.months || 1,
      anchor: i.anchor || '',
    });
  }
  if (Number(f.repayment) > 0 && !f.repaymentMonth) {
    missing.push('预计回款月份');
    f.repayment = 0;
  }
  if (basicsMissing) return { missing, profile: null };
  const priorBalance = profile && factsFrom(profile);
  const cashChange =
    !profile || Number(f.cash) !== Number(priorBalance.cash) || f.start !== priorBalance.start;
  if (!cashChange) {
    f.start = profile.settings.start;
    f.cash = profile.settings.cash;
    f.cashEdited = profile.settings.cashEdited;
  } else f.cashEdited = true;
  if (profile?.settings.bonusMonths == null && profile?.tax?.bonus && !f.bonusMonths && !Number(f.pay))
    delete f.bonusMonths;
  const built = advice.profileFromFacts(f);
  if (
    profile?.tax &&
    built.tax &&
    f.bonusMonth === priorBalance.bonusMonth &&
    f.bonusMonths === priorBalance.bonusMonths
  )
    built.tax.recurring = profile.tax.recurring;
  return { missing, profile: { ...built, last: cashChange ? null : profile.last } };
}
function summary(profile) {
  if (!profile) return null;
  const o = overview(profile);
  return { monthly: o.monthly, weekly: o.weekly, goal: o.goal, eta: o.eta, invest: o.invest, cash: o.cash };
}
module.exports = { draftFrom, applyTurn, materialize, summary, factKeys, kinds, labels };
