const { PayrollTax, CashPlan } = require('./engine');
const { cash } = require('./ledger-view');

const DEDUCTION_PRESETS = [
  { key: 'rent', label: '租房（一线）', amount: 1500 },
  { key: 'mortgage', label: '房贷利息', amount: 1000 },
  { key: 'parents', label: '赡养老人', amount: 3000 },
  { key: 'child', label: '子女教育', amount: 2000 },
  { key: 'infant', label: '婴幼儿照护', amount: 2000 },
  { key: 'edu', label: '继续教育', amount: 400 },
];

const toCents = yuan => Math.round((Number(yuan) || 0) * 100);

function estimate(income, yearOverride) {
  if (!income || (!income.base && !income.housing && !income.bonus && !income.extra)) return null;
  const year = yearOverride || income.year || Number(CashPlan.today().slice(0, 4));
  const bonusMonth = year + '-' + String(income.bonusMonth || 1).padStart(2, '0');
  const insurance = ((income.social || 0) + (income.provident || 0)) / 100;
  const settings = PayrollTax.settingsFrom({
    year,
    base: (income.base || 0) / 100,
    housing: (income.housing || 0) / 100,
    insurance,
    additional: (income.additional || 0) / 100,
    bonus: (income.bonus || 0) / 100,
    bonusMonth: income.bonus ? bonusMonth : '',
    recurring: true,
    mode: income.mode === 'combined' ? 'combined' : 'separate',
  });
  const calc = PayrollTax.calculate(settings, { year, withBonus: true, mode: settings.mode, assumeExtension: true });
  const extraMonth = income.extra || 0;
  const monthlyProvident = (income.provident || 0) + (income.companyProvident || 0);
  const months = calc.months.map(m => {
    const grossCents = toCents(m.wages + m.bonus) + extraMonth;
    const insuranceCents = (income.social || 0) + (income.provident || 0);
    const taxCents = toCents(m.tax);
    const wageNetCents = toCents(m.wageCash) + extraMonth;
    const bonusNetCents = toCents(m.bonusCash);
    const netCents = toCents(m.net) + extraMonth;
    return {
      month: m.month,
      label: Number(m.month.slice(5)) + ' 月',
      hasBonus: m.bonus > 0,
      grossCents, gross: cash(grossCents),
      insuranceCents, insurance: cash(insuranceCents),
      taxCents, tax: cash(taxCents),
      wageNetCents, wageNet: cash(wageNetCents),
      bonusNetCents, bonusNet: cash(bonusNetCents),
      netCents, net: cash(netCents),
    };
  });
  const annualNetCents = months.reduce((n, m) => n + m.netCents, 0);
  const annualTaxCents = months.reduce((n, m) => n + m.taxCents, 0);
  const annualWageNetCents = months.reduce((n, m) => n + m.wageNetCents, 0);
  const annualProvidentCents = monthlyProvident * 12;
  const avgMonthlyNetCents = Math.round(annualNetCents / 12);
  const avgWageNetCents = Math.round(annualWageNetCents / 12);
  let bonusCompare = null;
  if (income.bonus > 0) {
    const sep = PayrollTax.calculate(settings, { year, withBonus: true, mode: 'separate', assumeExtension: true });
    const comb = PayrollTax.calculate(settings, { year, withBonus: true, mode: 'combined', assumeExtension: true });
    const sepNet = toCents(sep.net) + extraMonth * 12;
    const combNet = toCents(comb.net) + extraMonth * 12;
    const diff = sepNet - combNet;
    bonusCompare = {
      separateNet: cash(sepNet),
      combinedNet: cash(combNet),
      better: diff > 0 ? 'separate' : diff < 0 ? 'combined' : 'equal',
      diffCents: Math.abs(diff),
      diff: cash(Math.abs(diff)),
      note: diff > 0
        ? '「单独计税」全年多到手 ' + cash(diff) + '（2027年底前适用）'
        : diff < 0
          ? '「并入综合所得」全年多到手 ' + cash(-diff)
          : '两种计税方式全年到手金额相同',
    };
  }
  return {
    year,
    mode: settings.mode,
    months,
    avgMonthlyNetCents,
    avgMonthlyNet: cash(avgMonthlyNetCents),
    avgWageNetCents,
    avgWageNet: cash(avgWageNetCents),
    annualNetCents,
    annualNet: cash(annualNetCents),
    annualTaxCents,
    annualTax: cash(annualTaxCents),
    monthlyProvidentCents: monthlyProvident,
    monthlyProvident: cash(monthlyProvident),
    annualProvidentCents,
    annualProvident: cash(annualProvidentCents),
    bonusCompare,
  };
}

module.exports = { DEDUCTION_PRESETS, estimate };
