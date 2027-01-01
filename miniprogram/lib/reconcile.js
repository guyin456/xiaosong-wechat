const { CashBills: bills } = require('./engine');
const { channels, kinds } = require('./journal');

const history = require('./history');
const refunds = require('./refunds');
const day = (date) => Date.parse(date + 'T00:00:00Z') / 86400000;
const channelOf = history.channel;
const sourceName = (entry) => entry.source === 'manual' ? '手记 · ' + channels[entry.channel] :
  history.isQing(entry) ? '导入明细' : bills.sources[entry.source];
const familyKey = (key) => String(key).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
const simple = (text) => String(text || '').toLowerCase().replace(/[\s，。、.,()（）\-*]/g, '');
const noCategory = (name) => !name || ['待分类', '其他'].includes(name);

function match(row, bill, offset) {
  const sameAmount = row.cents === bill.cents;
  const sameChannel = row.channel === channelOf(bill);
  const different = row.channel !== 'any' && !sameChannel;
  if (history.isQing(bill) && (bill.chosenKind || offset || !sameAmount || !history.samePayment({ ...row, source: 'manual' }, bill))) return null;
  const sameCategory = !noCategory(row.category) && row.category === bill.reportCategory;
  const categoryConflict = !noCategory(row.category) && !noCategory(bill.reportCategory) && !sameCategory;
  const note = simple(row.note);
  const merchant = simple(bill.merchant);
  const sameMerchant = (note.length >= 2 && simple(bill.merchant + bill.description).includes(note)) ||
    (merchant.length >= 2 && note.includes(merchant));
  if (offset && (!sameAmount || different || (!sameMerchant && !sameCategory && !sameChannel))) return null;
  if (!sameAmount && !sameMerchant && !(sameCategory && !different) &&
      !(sameChannel && !categoryConflict && Math.abs(row.cents - bill.cents) <= Math.max(200, row.cents * 0.15))) return null;
  const strict = !offset && sameAmount && sameChannel && row.channel !== 'any';
  const exact = strict && !categoryConflict;
  const score = 40 * Number(sameAmount) + 20 * Number(!offset) + 12 * Number(sameChannel) +
    16 * Number(sameMerchant) + 4 * Number(sameCategory) - Math.abs(offset);
  const reason = !sameAmount ? '金额不同' : offset ? '日期相近' : different ? '支付方式不同'
    : categoryConflict ? '分类不同' : !sameChannel ? '核对支付方式' : '同日同金额';
  return { bill, strict, exact, score, reason };
}

function manualEntry(row, pending) {
  return {
    ...row, key: 'manual:' + row.id, manualId: row.id, time: '', merchant: row.note || row.category,
    description: row.note, source: 'manual', reportKind: pending ? 'review' : row.kind,
    reportCategory: row.category, reason: pending ? '手记与账单待核对' : '',
  };
}

// First collapse card/wallet copies. Then allocate each original transaction to at most one note.
function reconcile(entries, journal) {
  const entriesInBook = require('./journal').applyChanges(entries, journal);
  const rows = bills.joined(entriesInBook.map(r=>r.order && !refunds.orderKey(r) ? {...r,order:''} : r));
  history.checkHistory(rows);
  const imported = rows.filter((e) => Object.prototype.hasOwnProperty.call(kinds, e.reportKind));
  const accepted = new Set(journal.accepted);
  const free = new Map(imported.filter((e) => !accepted.has(e.key)).map((e) => [e.key, e]));
  const cases = new Map();
  function pair(row, bill, explicit) {
    cases.set(row.id, { row, bill, state: 'matched', explicit });
    free.delete(bill.key);
    bill.manualId = row.id;
    bill.manualNote = row.note;
    if (!bill.chosenCategory && !noCategory(row.category)) bill.reportCategory = row.category;
  }
  for (const row of journal.rows) {
    const bill = free.get(row.link);
    if (bill && bill.reportKind === row.kind) pair(row, bill, true);
  }
  // A generated transfer fee can only pair with a uniquely identified
  // charge, never an unrelated, similarly priced purchase or the principal.
  const feeIds=new Set(Object.values(journal.tools?.moves||{}).map(m=>m.feeId).filter(Boolean));
  if(feeIds.size){
    const method=require('./finance-tools').channelOf;
    const fees=new Map(),charges=new Map();
    const signature=(r,channel)=>[r.date,channel,r.cents].join('|');
    function unique(map,k,v){map.set(k,map.has(k)?null:v)}
    for(const row of journal.rows)if(feeIds.has(row.id)&&!cases.has(row.id)&&!row.separate)
      unique(fees,signature(row,row.channel),row);
    for(const bill of free.values())if(bill.reportKind==='expense'&&/手续费/.test([bill.merchant,bill.description].join(' ')))
      unique(charges,signature(bill,method(bill)),bill);
    for(const [k,row] of fees){
      const bill=charges.get(k);
      if(row&&bill)pair(row,bill,false);
    }
  }
  const buckets = new Map();
  for (const bill of free.values()) {
    const key = bill.reportKind + day(bill.date);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(bill);
  }
  const exactUses = new Map();
  const orderByKey = new Map();
  if (journal.refunds) for (const entry of imported) {
    if (entry.reportKind==='expense' && entry.order) orderByKey.set(entry.key,refunds.orderKey(entry));
  }
  for (const row of journal.rows) {
    if (cases.has(row.id)) continue;
    if (row.separate || row.channel === 'cash'||feeIds.has(row.id)) {
      cases.set(row.id, { row, state: 'separate' });
      rows.push(manualEntry(row, false));
      continue;
    }
    const choices = [];
    for (const offset of [0, -1, 1, -2, 2]) {
      const bucket = buckets.get(row.kind + (day(row.date) + offset)) || [];
      for (const bill of bucket) {
        // Two refunds of the same amount may belong to different purchases.
        const original = row.kind==='refund' && journal.refunds?.['manual:'+row.id];
        if (original && bill.order && orderByKey.has(original) && orderByKey.get(original)!==refunds.orderKey(bill)
            && original.startsWith(bill.source+':')) continue;
        const candidate = match(row, bill, offset);
        if (!candidate) continue;
        choices.push(candidate);
        if (candidate.strict) exactUses.set(bill.key, (exactUses.get(bill.key) || 0) + 1);
      }
    }
    choices.sort((a,b) => b.score - a.score || a.bill.key.localeCompare(b.bill.key));
    cases.set(row.id, { row, choices });
  }
  for (const item of cases.values()) {
    if (item.state || item.row.link) continue;
    const exact = item.choices.filter((c) => c.strict);
    if (exact.length === 1 && exact[0].exact && exactUses.get(exact[0].bill.key) === 1) pair(item.row, exact[0].bill, false);
  }
  const pending = new Set();
  for (const item of cases.values()) {
    if (item.state) continue;
    item.choices = item.choices.filter((c) => free.has(c.bill.key));
    const contested = !!item.choices.length || !!item.row.link;
    item.state = contested ? 'check' : 'missing';
    for (const choice of item.choices) pending.add(choice.bill.key);
    rows.push(manualEntry(item.row, contested));
  }
  refunds.attach(rows,journal.refunds);
  const only = [...free.values()].filter((bill) => !history.isQing(bill) && !pending.has(bill.key));
  const confirmed = imported.filter((bill) => accepted.has(bill.key));
  const reviews = rows.filter((e) => e.source !== 'manual' && e.reportKind === 'review');
  const duplicates = rows.filter((e) => e.reportKind === 'duplicate');
  return { rows, cases: [...cases.values()], only, confirmed, reviews, duplicates, free: [...free.values()] };
}

function byMonth(result, period) {
  const {includesDay}=require('./bill-dates');
  const within = (row) => includesDay(row.date,period);
  // Paired entries always follow the actual payment date, including across months.
  const cases = result.cases.filter((item) => within(item.bill || item.row));
  const list = (state) => cases.filter((item) => item.state === state);
  const check = list('check'), missing = list('missing'), only = result.only.filter(within);
  const reviews = result.reviews.filter(within);
  return { check, missing, only, reviews, matched: list('matched'), separate: list('separate'),
    confirmed: result.confirmed.filter(within), duplicates: result.duplicates.filter(within),
    todo: check.length + missing.length + only.length + reviews.length };
}
module.exports = { reconcile, byMonth, familyKey, sourceName, channelOf };
