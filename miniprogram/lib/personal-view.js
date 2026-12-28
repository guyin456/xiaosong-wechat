const planning = require('./personal');
const { money } = require('./plan');

function describe(state, question = '') {
  const p = planning.summarize(state.profile, state.starter, planning.monthFor(question));
  if (!p) return null;
  const rows = [];
  function line(name, value) { rows.push({ name, value }); }
  if (p.pay != null) line((p.basis === 'net' ? '到手' : '税前') + (p.period === 'week' ? '周薪' : '月薪'), money(p.pay));
  if (p.netWage != null && (p.basis === 'gross' || p.period === 'week')) line('预计工资到账',money(p.netWage));
  if (p.extraIncome) line('其他计划收入',money(p.extraIncome));
  if (p.extraIncome && p.income != null) line('本期预计收入',money(p.income));
  line('每月固定开支',p.fixedMonthly ? money(p.fixedMonthly) : '尚未填写');
  if (p.living != null) {
    const rest = Math.round((p.living-p.fixedMonthly)*100)/100;
    if (rest >= 0) line('其余生活预算' + (p.estimated ? '（估）' : ''),money(rest));
    else line('固定支出超出预算',money(-rest));
  }
  if (p.periodicReserve > 0) line('周期支出预留',money(p.periodicReserve));
  if (p.afterFixed != null && p.living == null && p.fixedMonthly)
    line('扣除预留后 · 未扣日常',money(p.afterFixed));
  const details = p.fixed.map(row => row.category + ' ' + money(row.monthly) + '/月' +
    (row.interval > 1 ? ' · 每 ' + row.interval + ' 个月付 ' + money(row.payment) : ''));
  const note = [];
  if (p.income == null) note.push(p.pay == null ? '还缺工资。' : '仅知道税前工资，请补充到手金额或完善计税规划。');
  if (p.living == null) note.push('还缺每月生活费总额，请把固定开支也算在里面。');
  else if (p.living < p.fixedMonthly) note.push('请先核对生活费总额。');
  if (p.timingMissing) note.push('部分收付日期待补。');
  if (p.estimated) note.push('生活费为估算，可告诉我实际预算。');
  if (!note.length) note.push('按完整月份预估，不含奖金、回款和划转。');
  const left = p.balance == null ? p.afterFixed : p.balance;
  return {
    month:p.month,
    title: p.balance == null ? '月度预算待补充' : p.balance >= 0 ? '预计结余' : '预计缺口',
    value: p.balance == null ? '' : money(Math.abs(p.balance)),
    income:p.income == null ? '待补充' : money(p.income),
    fixed:p.fixedMonthly ? money(p.fixedMonthly) : '待补充',
    negative:left != null && left < 0, rows, details, note:note.join(''),
  };
}
function localReply(view) {
  if (!view) return '先告诉我每月到手多少、有哪些固定开支，再补充包含这些开支的生活费总额。暂时不用提供账户余额。';
  if (!view.value) return view.note;
  return view.negative ? '按已知预算，' + view.month + ' 预计还差 ' + view.value + '。先核对固定开支和周期预留，再调整可变支出。'
    : '按已知预算，' + view.month + ' 预计可结余 ' + view.value + '。先留好固定开支和当月生活费，再安排储蓄。';
}
module.exports = { describe, localReply };
