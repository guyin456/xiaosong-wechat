const { CashPlan } = require('./engine');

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

// The ledger stores local transaction days as YYYY-MM-DD. Compare them without
// converting to device time, including both endpoints even across year boundaries.
function includesDay(day,period) {
  if (typeof period==='string') return day.startsWith(period);
  return period.key==='all' || (day>=period.start && day<=period.end);
}
function rangeLabel(range) {
  if (range.key==='all') return '全部日期';
  const {start,end}=range;
  const last=start.slice(0,4)===end.slice(0,4)?end.slice(5):end;
  return (start===end?start:start+' – '+last).replace(/-/g,'/');
}
function rangeQuery(range) {
  if (!range||range.key==='month') return '';
  return range.key==='all'?'&all=1':'&start='+range.start+'&end='+range.end;
}
function fromQuery(options,today) {
  if (options.start!==undefined||options.end!==undefined)
    return recentRange(today,'',{key:'custom',start:options.start,end:options.end});
  return options.all==='1'?{key:'all'}:null;
}
module.exports = { periods, recentRange, includesDay, rangeLabel, rangeQuery, fromQuery };
