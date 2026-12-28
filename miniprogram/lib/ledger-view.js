const { CashBills } = require('./engine');
const { money } = require('./plan');
const { sourceName } = require('./reconcile');

const labels = { expense:'支出', income:'收入', refund:'退款', review:'待核对', transfer:'划转', duplicate:'重复' };
const cash = cents => money(cents / 100).replace(/\.\d$/, fraction => fraction + '0');

function totals(rows) {
  const report = CashBills.summarize(rows);
  const income = rows.reduce((n,row) => row.reportKind === 'income' ? n + row.cents : n, 0);
  return { report, income:cash(income), net:cash(report.spend - report.refund),
    spent:cash(report.spend), refunded:cash(report.refund) };
}

function line(row) {
  const kind = row.reportKind;
  const credit = kind === 'refund' || kind === 'income';
  const manual = row.source === 'manual';
  const category = row.categoryPath || row.reportCategory;
  const label = row.overrideNote || row.manualNote || (manual ? row.note : row.merchant || row.description) ||
    (category !== '待分类' && category) || labels[kind];
  return {
    key:row.key, date:row.date, label, icon:row.icon || require('./icons').picture(category,kind),
    refundLabel:row.smartRefund ? '已智能关联原订单' : row.refundSuggestions ? '有候选原单，点此选择' :
      row.refundOf ? '已关联原订单' : row.refundIssue ? '请核对退款' :
      row.returnedCents ? (row.returnedCents === row.cents ? '已全退' : '已退 ' + cash(row.returnedCents)) : '',
    source:sourceName(row) + (row.manualId && row.source !== 'manual' ? ' · 已配对' : ''),
    kind:labels[kind], category, credit,
    amount:(credit ? '+' : kind === 'expense' ? '−' : '') + cash(row.cents),
  };
}

function dashboard(result, today, month = today.slice(0,7)) {
  const rows = result.rows.filter(row => row.date.startsWith(month));
  const { income, net } = totals(rows);
  let pending = 0;
  function count(row) { if (row.date.startsWith(month)) pending++; }
  result.reviews.forEach(count);
  for (const item of result.cases) if (item.state === 'check') count(item.row);
  // Only the five rows shown on the home screen need ordering.
  const top = [];
  for (const row of rows) {
    if (!['expense','income','refund'].includes(row.reportKind)) continue;
    const stamp = row.date + (row.source === 'manual' ? '24' : row.time || '');
    if (top.length === 5 && stamp < top[4].stamp) continue;
    const i = top.findIndex(r => r.stamp <= stamp);
    top.splice(i < 0 ? top.length : i, 0, { stamp, row });
    if (top.length > 5) top.pop();
  }
  const recent = top.map(({row}) => {
    const item = line(row);
    const day = row.date === today ? '今天' : row.date.startsWith(today.slice(0,4)) ? row.date.slice(5) : row.date;
    return { ...item, editId:row.source === 'manual' ? row.manualId : '',
      note:[day, item.source, item.credit ? item.kind : ''].filter(Boolean).join(' · ') };
  });
  const currentMonth = today.slice(0,7);
  return { month, today, isCurrent:month === currentMonth,
    monthName:month.slice(0,4) + ' 年 ' + Number(month.slice(5)) + ' 月', net, income, recent,
    hasBills:!!result.rows.length, hasMonth:!!rows.length, pendingMonth:month, pending };
}
module.exports = { dashboard, totals, line, cash };
