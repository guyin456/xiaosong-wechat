const { channelOf } = require('../lib/reconcile');
const { channels, kinds } = require('../lib/journal');
const {includesDay}=require('../lib/bill-dates');
const confirmed = (rows, period) => rows.filter(row =>
  includesDay(row.date,period) && ['income','expense','refund'].includes(row.reportKind));
function cell(input) {
  const text = String(input ?? '').replace(/\u0000/g,'');
  // Quoting alone does not stop formulas in a spreadsheet.
  const escaped = /^[\s\u0000-\u001f]*[=+@\-＝＋－＠]/.test(text) ? "'" + text : text;
  return '"' + escaped.replace(/"/g,'""') + '"';
}
function csv(rows) {
  const lines = [['日期','时间','收支类型','金额（元）','一级分类','二级分类','支付方式','商户','备注','资金渠道']];
  for (const r of rows.slice().sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time))) {
    const [main,sub] = (r.categoryPath || r.reportCategory || '').split(' / ');
    const note = r.overrideNote ?? r.manualNote ?? r.note ?? '';
    lines.push([r.date,r.time,kinds[r.reportKind],(r.cents/100).toFixed(2),main,sub,
      channels[channelOf(r)],r.source === 'manual' ? '' : r.merchant,note,r.fundName]);
  }
  return '\ufeff' + lines.map(line=>line.map(cell).join(',')).join('\r\n') + '\r\n';
}
module.exports = {confirmed,csv};
