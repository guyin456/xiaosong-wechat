const { CashBills } = require('./engine');
const { money } = require('./plan');
const { sourceName } = require('./reconcile');

const labels = { expense:'支出', income:'收入', refund:'退款', review:'待核对', transfer:'划转', duplicate:'重复' };
const cash = cents => money(cents / 100).replace(/\.\d$/, fraction => fraction + '0');

function totals(rows) {
  const report = CashBills.summarize(rows);
  const income = rows.reduce((n,row) => row.reportKind === 'income' ? n + row.cents : n, 0);
  return { report, income:cash(income), net:cash(report.spend - report.refund),
    balance:cash(income - report.spend + report.refund),
    spent:cash(report.spend), refunded:cash(report.refund) };
}

function line(row) {
  const kind = row.reportKind;
  const credit = kind === 'refund' || kind === 'income';
  const manual = row.source === 'manual';
  const category = row.categoryPath || row.reportCategory;
  const rawMemo = row.overrideNote || row.manualNote || (manual ? row.note : row.merchant || row.description) || '';
  const label = (category && category !== '待分类') ? category : (rawMemo || labels[kind]);
  const memo = rawMemo && rawMemo !== label ? rawMemo : '';
  return {
    key:row.key, date:row.date, label, memo, icon:row.icon || require('./icons').picture(category,kind),
    refundLabel:row.smartRefund ? '已智能关联原订单' : row.refundSuggestions ? '有候选原单，点此选择' :
      row.refundOf ? '已关联原订单' : row.refundIssue ? '请核对退款' :
      row.returnedCents ? (row.returnedCents === row.cents ? '已全退' : '已退 ' + cash(row.returnedCents)) : '',
    source:sourceName(row) + (row.fundName && !sourceName(row)?.endsWith(row.fundName)?' · '+row.fundName:'') + (row.manualId && row.source !== 'manual' ? ' · 已配对' : ''),
    kind:labels[kind], category, credit,
    amount:(credit ? '+' : kind === 'expense' ? '−' : '') + cash(row.cents),
  };
}

function moveLine(id, move, accounts, today, fullDate = false) {
  const from = accounts?.[move.from]?.name || '转出账户';
  const to = accounts?.[move.to]?.name || '转入账户';
  const day = today ? (move.day === today ? '今天' : move.day.startsWith(today.slice(0,4)) ? move.day.slice(5) : move.day) : move.day.slice(5);
  return {
    key: 'move:' + id,
    moveId: id,
    isMove: true,
    date: move.day,
    shortDate: fullDate ? move.day : move.day.slice(5),
    label: from + ' → ' + to,
    icon: '/assets/categories/swap.svg',
    source: '资金周转' + (move.fee ? ' · 手续费 ' + cash(move.fee) : ''),
    note: [day, '资金周转', move.fee ? '手续费 ' + cash(move.fee) : ''].filter(Boolean).join(' · '),
    kind: '周转',
    category: '资金周转',
    credit: false,
    amount: cash(move.cents),
  };
}

const { periods, recentRange } = require('./bill-dates');
function recentPage(rows,today,range,page=0,tools=null) {
  const monthly=range.key==='month';
  const size=monthly?5:15;
  const items=[];
  let net=0;
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    if (row.date<range.start || row.date>range.end || !['expense','income','refund'].includes(row.reportKind)) continue;
    if (row.reportKind!=='income') net+=row.reportKind==='expense'?row.cents:-row.cents;
    const stamp=row.date+(row.source==='manual'?'24':row.time||'');
    items.push({row,stamp,i});
  }
  const moves=Object.entries(tools?.moves||{});
  for (let i=0;i<moves.length;i++) {
    const [id,move]=moves[i];
    if (move.day<range.start || move.day>range.end) continue;
    items.push({move,moveId:id,stamp:move.day+'24',i:rows.length+i});
  }
  items.sort((a,b)=>a.stamp===b.stamp?b.i-a.i:a.stamp>b.stamp?-1:1);
  const pages=Math.ceil(items.length/size);
  page=Math.max(0,Math.min(page,pages-1));
  const recent=items.slice(page*size,(page+1)*size).map(({row,move,moveId})=>{
    if (move) return moveLine(moveId,move,tools?.accounts,today);
    const item=line(row);
    const day=row.date===today?'今天':row.date.startsWith(today.slice(0,4))?row.date.slice(5):row.date;
    return {...item,editId:row.source==='manual'?row.manualId:'',
      note:[item.memo,day,item.source,item.credit?item.kind:''].filter(Boolean).join(' · ')};
  });
  const showDate=d=>(d.startsWith(today.slice(0,4))?d.slice(5):d).replace(/-/g,'/');
  return {recent,period:range,rangeText:showDate(range.start)+(range.start===range.end?'':' – '+showDate(range.end)),
    recentCount:items.length,recentNet:cash(net),recentPage:page,recentPages:pages};
}
function dashboard(result, today, month = today.slice(0,7),filter={},page=0,tools=null) {
  const rows = result.rows.filter(row => row.date.startsWith(month));
  const { income, net, balance } = totals(rows);
  let pending = 0;
  function count(row) { if (row.date.startsWith(month)) pending++; }
  pending+=require('./matching').attention(rows,month).length;
  result.reviews.forEach(count);
  (result.household||[]).forEach(count);
  for (const item of result.cases) if (item.state === 'check') count(item.row);
  const range=recentRange(today,month,filter);
  const list=recentPage(range.key==='month'?rows:result.rows,today,range,page,tools);
  const currentMonth = today.slice(0,7);
  const hasMoves = Object.keys(tools?.moves||{}).length > 0;
  const hasMonthMoves = Object.values(tools?.moves||{}).some(m=>m.day.startsWith(month));
  return { month, today, isCurrent:month === currentMonth,
    monthName:month.slice(0,4) + ' 年 ' + Number(month.slice(5)) + ' 月', net, income, balance, netValue:net.slice(1), ...list,
    hasBills:!!result.rows.length || hasMoves, hasMonth:!!rows.length || hasMonthMoves, pendingMonth:month, pending };
}
module.exports = { dashboard, totals, line, moveLine, cash, periods, recentRange, recentPage };
