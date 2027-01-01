const { isQing } = require('../lib/history');
const { sourceName } = require('../lib/reconcile');
const { cash } = require('../lib/ledger-view');
const { money } = require('../lib/plan');

function calendar(month, days, rows) {
  if (!month) return [];
  const [y, m] = month.split('-').map(Number);
  const first = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const totals = new Map(days.map((d) => [d.key, (d.spend - d.refund) / 100]));
  const peak = Math.max(0.01, ...Array.from(totals.values(), Math.abs));
  const dates = new Set(rows.map((r) => r.date));
  const cells = Array.from({ length: first }, (_, i) => ({ key: 'blank' + i }));
  for (let day = 1; day <= length; day++) {
    const key = month + '-' + String(day).padStart(2, '0'),
      net = totals.get(key) || 0;
    const active = dates.has(key),
      magnitude = Math.abs(net);
    // The date detail always shows cents. Use a compact amount to fit seven columns.
    const short =
      magnitude >= 10000
        ? Math.round(net / 1000) / 10 + '万'
        : net === 0
          ? '0'
          : magnitude < 1
            ? net.toFixed(2)
            : String(Math.round(net));
    cells.push({
      key,
      day,
      active,
      intensity: Math.round(magnitude / peak * 100),
      refund: net < 0,
      value: active ? short : '',
      label: active ? key + ' 净支出 ' + money(net) : key,
    });
  }
  return cells;
}

// Use private labels only for the user's ledger reports, not assistant summaries.
function breakdown(rows, scope, income = false) {
  const values = new Map();
  let hasSub = false;
  for (const row of rows) {
    if (income ? row.reportKind !== 'income' : !['expense','refund'].includes(row.reportKind)) continue;
    const main = row.categoryGroup || row.reportCategory;
    if (scope && scope.key !== main) continue;
    const path = row.categoryPath || main;
    const key = scope ? path : main;
    if (path !== main) hasSub = true;
    const value = values.get(key) || {key, spend:0, refund:0};
    value[row.reportKind === 'refund' ? 'refund' : 'spend'] += row.cents;
    values.set(key,value);
  }
  if (scope && !hasSub) return [];
  const categories = [...values.values()].sort((a,b) => (b.spend-b.refund) - (a.spend-a.refund));
  return categoryRows({categories}).map(row => ({ ...row,
    name:!scope ? row.key : row.key === scope.key ? '未细分' : row.key.slice(scope.key.length+3) }));
}

function categoryRows(report) {
  const max = Math.max(1, ...report.categories.map((r) => Math.abs(r.spend - r.refund)));
  return report.categories.map((r) => ({
    key: r.key,
    value: cash(r.spend - r.refund),
    width: Math.round((Math.abs(r.spend - r.refund) * 100) / max),
    refund: r.refund > r.spend,
  }));
}

function selectRows(rows, scope, keyword = '') {
  const s = keyword.trim().toLowerCase();
  return rows.filter((r) => {
    if (scope?.kind === 'fund' && r.fundId !== scope.key) return false;
    if (scope?.kind === 'day' && r.date !== scope.key) return false;
    if (
      (scope?.kind === 'category' || scope?.kind === 'income') &&
      ((r.categoryGroup || r.reportCategory) !== scope.key ||
        (scope.kind === 'income' ? r.reportKind !== 'income' : !['expense', 'refund'].includes(r.reportKind)))
    )
      return false;
    if (scope?.kind === 'review' && r.reportKind !== 'review') return false;
    return (
      !s ||
      [r.overrideNote, r.merchant, r.description, r.manualNote, r.fundName, r.categoryPath, r.reportCategory, r.date, sourceName(r), isQing(r) ? '小青账' : '', r.cents / 100].some((v) =>
        String(v || '')
          .toLowerCase()
          .includes(s),
      )
    );
  });
}
// Sum in cents and only include entries already resolved by reconciliation.
function periodSummary(all, period) {
  const {includesDay}=require('../lib/bill-dates');
  const annual = typeof period==='string' && period.length===4;
  let previous=null;
  if(typeof period==='string'){
    const year=Number(period.slice(0,4)),index=Number(period.slice(5));
    previous=annual ? String(year-1) :
      (index===1 ? year-1 : year)+'-'+String(index===1 ? 12 : index-1).padStart(2,'0');
  }
  const buckets = annual ? Array.from({length:12}, (_,i) => ({
    key:period + '-' + String(i+1).padStart(2,'0'), label:(i+1)+'月', net:0, count:0,
  })) : [];
  let net = 0, income = 0, prior = 0, count = 0, hasPrevious = false;
  for (const r of all) {
    if (!['expense','refund','income'].includes(r.reportKind)) continue;
    const value = r.reportKind === 'expense' ? r.cents : r.reportKind === 'refund' ? -r.cents : 0;
    if (previous && r.date.startsWith(previous)) { prior += value; hasPrevious = true; }
    if (!includesDay(r.date,period)) continue;
    count++;
    net += value;
    if (r.reportKind === 'income') income += r.cents;
    if (annual) {
      const b = buckets[Number(r.date.slice(5,7))-1];
      b.net += value;
      b.count++;
    }
  }
  const peak = Math.max(1,...buckets.map(b=>Math.abs(b.net)));
  const diff = net - prior;
  return {
    count, balance:cash(income-net),
    comparison:hasPrevious && count ? (annual ? '较上年' : '较上月') +
      (diff === 0 ? '持平' : (diff > 0 ? '多 ' : '少 ') + cash(Math.abs(diff))) : '',
    months:annual ? buckets.map(b=>({ ...b, value:b.count ? cash(b.net) : '—',
      width:Math.round(Math.abs(b.net)*100/peak) })) : [],
  };
}
module.exports = { calendar, categoryRows, breakdown, selectRows, periodSummary };
