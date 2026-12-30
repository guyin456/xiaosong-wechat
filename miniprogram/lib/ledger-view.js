const { CashBills, CashPlan } = require('./engine');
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

const periods = [
  {key:'month',name:'所选月份'},
  {key:'three',name:'最近三天',days:3},
  {key:'week',name:'最近一周',days:7},
  {key:'thirty',name:'最近一个月',days:30},
  {key:'custom',name:'自定义日期'},
];
function recentRange(today,month,filter={}) {
  const preset=periods.find(p=>p.key===filter.key);
  if (preset?.days) {
    const start=new Date(today+'T00:00:00Z');
    start.setUTCDate(start.getUTCDate()+1-preset.days);
    return {key:preset.key,name:preset.name,start:start.toISOString().slice(0,10),end:today};
  }
  if (filter.key==='custom') {
    const {start,end}=filter;
    if (![start,end].every(CashPlan.validDay) || start>end || end>today)
      throw new Error('请选择有效的起止日期，结束日不能晚于今天。');
    return {key:'custom',name:'自定义',start,end};
  }
  const last=new Date(month+'-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth()+1,0);
  const current=month===today.slice(0,7);
  return {key:'month',name:current?'本月':Number(month.slice(5))+' 月',start:month+'-01',
    end:current?today:last.toISOString().slice(0,10)};
}
function recentPage(rows,today,range,page=0) {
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
  items.sort((a,b)=>a.stamp===b.stamp?b.i-a.i:a.stamp>b.stamp?-1:1);
  const pages=Math.ceil(items.length/size);
  page=Math.max(0,Math.min(page,pages-1));
  const recent=items.slice(page*size,(page+1)*size).map(({row})=>{
    const item=line(row);
    const day=row.date===today?'今天':row.date.startsWith(today.slice(0,4))?row.date.slice(5):row.date;
    return {...item,editId:row.source==='manual'?row.manualId:'',
      note:[day,item.source,item.credit?item.kind:''].filter(Boolean).join(' · ')};
  });
  const showDate=d=>(d.startsWith(today.slice(0,4))?d.slice(5):d).replace(/-/g,'/');
  return {recent,period:range,rangeText:showDate(range.start)+(range.start===range.end?'':' – '+showDate(range.end)),
    recentCount:items.length,recentNet:cash(net),recentPage:page,recentPages:pages};
}
function dashboard(result, today, month = today.slice(0,7),filter={},page=0) {
  const rows = result.rows.filter(row => row.date.startsWith(month));
  const { income, net, balance } = totals(rows);
  let pending = 0;
  function count(row) { if (row.date.startsWith(month)) pending++; }
  pending+=require('./matching').attention(rows,month).length;
  result.reviews.forEach(count);
  (result.household||[]).forEach(count);
  for (const item of result.cases) if (item.state === 'check') count(item.row);
  const range=recentRange(today,month,filter);
  const list=recentPage(range.key==='month'?rows:result.rows,today,range,page);
  const currentMonth = today.slice(0,7);
  return { month, today, isCurrent:month === currentMonth,
    monthName:month.slice(0,4) + ' 年 ' + Number(month.slice(5)) + ' 月', net, income, balance, netValue:net.slice(1), ...list,
    hasBills:!!result.rows.length, hasMonth:!!rows.length, pendingMonth:month, pending };
}
module.exports = { dashboard, totals, line, cash, periods, recentRange, recentPage };
