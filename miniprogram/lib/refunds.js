const { isQing } = require('./history');
// Resolve after reconciliation. A manual entry and its payment are one purchase.
const manualKey = row => row?.manualId && 'manual:' + row.manualId;
const isPurchase = row => row?.reportKind === 'expense' ||
  (row?.fullRefund && row.reportKind === 'review' && row.reason === '账单标明全额退款，待匹配退款流水');
// Older statements hashed even the placeholders /, -, --, 0, 无 and N/A.
const placeholders = new Set(['bo0mse-13df9iw','b41feg-5crl2q','93n4en-16y8dcz',
  'epw9f3-18ekbfv','s6w75r-1896hvf','xt75s1-1h5chaf']);
const orderKey = row => row.order && !/^(?:[-/0]+|无|N\/A)$/i.test(row.order) &&
  !placeholders.has(row.order) && row.source + ':' + row.order;
const find = (rows,key) => key && rows.find(r => r.key === key || manualKey(r) === key);
const available = (paid,editing) => paid.cents - (paid.returnedCents || 0) +
  (editing?.refundOf === paid.key ? editing.cents : 0);

function attach(rows, links = {}) {
  const byKey = new Map(), orders = new Map(), pending = new Map(), migrated = [];
  for (const row of rows) {
    if (!isPurchase(row)) continue;
    byKey.set(row.key,row);
    if (row.manualId) byKey.set(manualKey(row),row);
    const order = orderKey(row);
    if (order) orders.set(order, orders.has(order) ? null : row);
  }
  function connect(row,paid) {
    row.refundOf = paid.key;
    paid.returnedCents = (paid.returnedCents || 0) + row.cents;
    paid.refundCount = (paid.refundCount || 0) + 1;
  }
  for (const row of rows) {
    if (row.reportKind !== 'refund') continue;
    // An explicit empty link opts out of the statement's order match.
    const key = links[row.key] ?? (row.manualId ? links[manualKey(row)] : undefined);
    row.refundOf = '';
    if (!row.chosenCategory && row.order && !row.manualId && row.category) row.reportCategory=row.category;
    if (key !== undefined) {
      const paid = byKey.get(key);
      if (paid && paid.date <= row.date && row.cents <= available(paid)) connect(row,paid);
      else if (key) row.refundIssue = true;
      continue;
    }
    if (isQing(row) && !orderKey(row)) {
      migrated.push(row);
      continue;
    }
    const paid = orders.get(orderKey(row));
    if (!paid || paid.date > row.date) continue;
    if (!pending.has(paid)) pending.set(paid,[]);
    pending.get(paid).push(row);
  }
  // Never choose an arbitrary subset when several credits exceed the balance.
  for (const [paid,credits] of pending) {
    if (credits.reduce((sum,r)=>sum+r.cents,0) > available(paid)) {
      for (const row of credits) row.refundIssue = true;
    } else for (const row of credits) connect(row,paid);
  }
  if (migrated.length) require('./qing-refunds').match(rows,migrated,available,connect);
  for (const row of rows) {
    if (row.fullRefund && row.reportKind === 'review' && row.returnedCents === row.cents) {
      row.reportKind = 'expense';
      row.reason = '';
    }
  }
}
module.exports = { orderKey, find, isPurchase, manualKey, available, attach };
