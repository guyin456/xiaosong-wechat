const { PayrollTax, CashPlan } = require('./engine');
const { cash } = require('./ledger-view');

// City standard presets: rates in basis points (1050 = 10.5%, 700 = 7%, 1200 = 12%)
const CITY_PRESETS = [
  { key: 'sh', label: '上海标准', socialRate: 1050, providentRate: 700, desc: '社保 10.5% · 公积金 7%' },
  { key: 'bj', label: '北京标准', socialRate: 1050, providentRate: 1200, desc: '社保 10.5% · 公积金 12%' },
  { key: 'sh_plus', label: '上海+补充', socialRate: 1050, providentRate: 1200, desc: '社保 10.5% · 公积金 12%' },
];

const toCents = yuan => Math.round((Number(yuan) || 0) * 100);
// China IIT annual comprehensive tax brackets applied standalone to listed-company equity incentives (valid through 2027-12-31)
const EQUITY_BRACKETS = [
  [36000, 0.03, 0], [144000, 0.10, 2520], [300000, 0.20, 16920], [420000, 0.25, 31920],
  [660000, 0.30, 52920], [960000, 0.35, 85920], [Infinity, 0.45, 181920],
];

function equityTaxCents(stockCents) {
  if (!stockCents || stockCents <= 0) return 0;
  const yuan = stockCents / 100;
  const [, rate, deduction] = EQUITY_BRACKETS.find(([ceiling]) => yuan <= ceiling);
  return Math.max(0, Math.round((yuan * rate - deduction) * 100));
}

function fromRates({ base = 0, housing = 0, socialRate = 1050, providentRate = 700, capBase = 0, bonusMonths = 0, bonusMonth = 1, stock = 0, year }) {
  const contribBase = capBase > 0 ? Math.min(base, capBase) : base;
  const social = Math.round(contribBase * socialRate / 10000);
  const provident = Math.round(contribBase * providentRate / 10000);
  const companyProvident = provident;
  const bonus = Math.round(base * bonusMonths / 10);
  const basePayload = {
    base, housing, social, provident, companyProvident,
    additional: 0, bonus, bonusMonth, extra: 0, stock,
    socialRate, providentRate, capBase, bonusMonths,
    year: year || Number(CashPlan.today().slice(0, 4)),
  };
  let mode = 'separate';
  if (bonus > 0) {
    const sep = estimate({ ...basePayload, mode: 'separate' });
    const comb = estimate({ ...basePayload, mode: 'combined' });
    if (comb && sep && comb.annualNetCents > sep.annualNetCents) mode = 'combined';
  }
  return { ...basePayload, mode };
}

function estimate(income, yearOverride) {
  if (!income || (!income.base && !income.housing && !income.bonus && !income.extra && !income.stock)) return null;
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
  const insuranceCents = (income.social || 0) + (income.provident || 0);
  const months = calc.months.map(m => {
    const grossCents = toCents(m.wages + m.bonus) + extraMonth;
    const taxCents = toCents(m.tax);
    const wageNetCents = toCents(m.wageCash) + extraMonth;
    const bonusNetCents = toCents(m.bonusCash);
    const netCents = toCents(m.net) + extraMonth;
    return {
      month: m.month,
      label: Number(m.month.slice(5)) + '月',
      hasBonus: m.bonus > 0,
      grossCents, gross: cash(grossCents),
      insuranceCents, insurance: cash(insuranceCents),
      taxCents, tax: cash(taxCents),
      wageNetCents, wageNet: cash(wageNetCents),
      bonusNetCents, bonusNet: cash(bonusNetCents),
      netCents, net: cash(netCents),
    };
  });
  const stockGrossCents = income.stock || 0;
  const stockTaxCents = equityTaxCents(stockGrossCents);
  const stockNetCents = Math.max(0, stockGrossCents - stockTaxCents);
  const annualWageNetCents = months.reduce((n, m) => n + m.wageNetCents, 0);
  const annualBonusNetCents = months.reduce((n, m) => n + m.bonusNetCents, 0);
  const bonusTaxCents = Math.max(0, (income.bonus || 0) - annualBonusNetCents);
  const annualNetCents = months.reduce((n, m) => n + m.netCents, 0) + stockNetCents;
  const annualTaxCents = months.reduce((n, m) => n + m.taxCents, 0) + stockTaxCents;
  const annualProvidentCents = monthlyProvident * 12;
  const avgMonthlyNetCents = Math.round(annualNetCents / 12);
  const avgWageNetCents = Math.round(annualWageNetCents / 12);
  return {
    year,
    mode: settings.mode,
    modeLabel: settings.mode === 'separate' ? '年终奖单独计税' : '年终奖并入综合所得',
    months,
    socialCents: income.social || 0,
    social: cash(income.social || 0),
    providentCents: income.provident || 0,
    provident: cash(income.provident || 0),
    companyProvidentCents: income.companyProvident || 0,
    companyProvident: cash(income.companyProvident || 0),
    bonusGrossCents: income.bonus || 0,
    bonusGross: cash(income.bonus || 0),
    bonusTaxCents,
    bonusTax: cash(bonusTaxCents),
    bonusNetCents: annualBonusNetCents,
    bonusNet: cash(annualBonusNetCents),
    stockGrossCents,
    stockGross: cash(stockGrossCents),
    stockTaxCents,
    stockTax: cash(stockTaxCents),
    stockNetCents,
    stockNet: cash(stockNetCents),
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
  };
}

module.exports = { CITY_PRESETS, fromRates, estimate, equityTaxCents };
