// Historical transactions share the existing paged bill store. Keep the origin even
// when a cloud round trip removes the original payment account and channel fields.
const isQing = (row) => row.source === 'other' && /^other:xq1:/.test(row.key);
const channel = (row) => isQing(row) ? row.key.split(':')[2] :
  row.source === 'manual' ? row.channel : ['wechat', 'alipay'].includes(row.source) ? row.source : 'bank';
// Qing stores [book · category · payment] in the private description.
function qingDetails(row) {
  const parts = (row.description || '').split(' · ');
  const payment = require('./journal').channels[channel(row)];
  if (payment && parts[parts.length-1] === payment) parts.pop();
  const category = (parts.pop() || '').split(/\s*[/／]\s*/).join(' / ');
  return {book:parts.join(' · '),category};
}
const signature = (row) => [row.date, row.cents, row.source === 'manual' ? row.kind : row.reportKind || row.kind].join('|');
const samePayment = (a, b) => {
  const x = channel(a), y = channel(b);
  if (x === y) return true;
  if (x === 'cash' || y === 'cash') return false;
  // A card account in the old book may have funded a wallet transaction.
  return x === 'any' || y === 'any' || x === 'bank' || y === 'bank';
};

// Never permanently erase either side based on a date and an amount. The payment
// statement counts while its possible historical copy waits for the user's choice.
function checkHistory(rows) {
  if (!rows.some(isQing)) return;
  const groups = new Map();
  for (const row of rows) {
    if (!isQing(row) || (row.chosenKind && row.chosenKind !== 'transfer')) continue;
    const key = signature({ ...row, reportKind:row.kind });
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  // One payment can hold back at most one historical purchase. A copy already
  // dismissed by the user must not cause another equal purchase to be held back.
  for (const row of rows) {
    if (isQing(row) || !['expense','refund','income'].includes(row.reportKind)) continue;
    const group = groups.get(signature(row));
    if (!group?.length) continue;
    let best = -1, score = -1;
    for (let i = 0; i < group.length; i++) {
      const old = group[i];
      if (!samePayment(row, old)) continue;
      const rank = (old.chosenKind === 'transfer' ? 8 : 0) + (row.time && row.time === old.time ? 4 : 0) +
        (channel(row) === channel(old) ? 2 : 0) + Number(row.reportCategory === old.reportCategory);
      if (rank > score) { best = i; score = rank; }
    }
    if (best < 0) continue;
    const [old] = group.splice(best,1);
    if (old.chosenKind) continue;
    old.reportKind = 'review';
    old.reason = '记账明细与支付流水同日同额';
  }
}
module.exports = { isQing, channel, qingDetails, signature, samePayment, checkHistory };
