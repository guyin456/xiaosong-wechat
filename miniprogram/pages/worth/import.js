// Parse tab-separated cells locally. Only the reviewed, validated valuation
// travels to the shared book. Subtotals, yield and formula columns are not cash.
const holdings=require('../../lib/holdings');
const {CashPlan}=require('../../lib/engine');
const {id}=require('../../lib/ui');
function cents(raw){
  const text=String(raw??'').trim().replace(/^[¥￥]\s*/,'');
  if(!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(text))
    throw Error('金额请填写 0 到 999,999,999.99 之间的数字，最多两位小数。');
  return Math.round(Number(text.replace(/,/g,''))*100);
}
function dateFrom(text){
  const pad=n=>n.padStart(2,'0');
  const first=text.match(/(\d{4})[.年/-](\d{1,2})[.月/-](\d{1,2})/);
  const last=text.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if(first)return first[1]+'-'+pad(first[2])+'-'+pad(first[3]);
  if(last)return last[3]+'-'+pad(last[2])+'-'+pad(last[1]);
  return '';
}
function parse(text,husband,fallbackDay){
  if(!['a','b'].includes(husband))throw Error('请先确认两列个人存款各自属于谁。');
  const kinds={'共同存款':'joint','公积金':'housing','外债':'lent','应收款':'lent','借出款':'lent','应还款':'debt','负债':'debt',
    '老公个人存款':husband,'老婆个人存款':husband==='a'?'b':'a'};
  let group,day='',hasHeader=false;
  const expected={},rows=[],earnings=new Map();
  if(typeof text!=='string'||text.length>50000)throw Error('请粘贴一张完整的资产表。');
  for(const line of text.replace(/^\ufeff/,'').split(/\r\n?|\n/)){
    if(!line.trim())continue;
    const fields=line.split('\t').map(x=>x.trim());
    const [label,sub,total,name,amount,prior]=fields;
    if(label==='分类'&&name==='详细项'){hasHeader=true;continue}
    if(/记录日期|盘点日期|起算日/.test(label)){
      day=dateFrom(label);
      if(!day)throw Error('表中日期请改为年-月-日格式。');
      continue;
    }
    if(label==='全部总数'||label==='共同存款总数'){
      const key=label==='全部总数'?'total':'common';
      expected[key]=cents(total);group='';continue;
    }
    if(label){
      if(!Object.prototype.hasOwnProperty.call(kinds,label))throw Error('未识别的资产分类，请检查第 1 列。');
      group=kinds[label];
    }
    if(!group)throw Error('请保留各组的分类名称和空白单元格。');
    if(total&&(!sub||sub==='总计'||sub==='流动性')){
      const value=cents(total);
      if(expected[group]!=null&&expected[group]!==value)throw Error('同一组的合计与流动性小计不一致，请核对。');
      expected[group]=value;
    }
    if(!name&&!amount)continue;
    if(!name||!amount)throw Error('请核对详细项和本月金额，零余额请填 0。');
    if(group==='joint'&&name.endsWith('收益')){
      const root=name.slice(0,-2);
      if(earnings.has(root))throw Error('同一渠道有多行收益。');
      earnings.set(root,cents(amount));continue;
    }
    rows.push({id:id(),group,name:group==='joint'?name.replace(/总数$/,''):name,cents:cents(amount),
      ...(prior&&{prior:cents(prior)})});
  }
  if(!hasHeader||expected.total==null)throw Error('请复制含「分类」「详细项」「全部总数」的整张表，保留制表符。');
  for(const [name,earned] of earnings){
    const r=rows.find(r=>r.group==='joint'&&r.name===name);
    if(!r)throw Error('找不到收益对应的共同存款，请核对渠道名称。');
    r.earned=earned;
  }
  day=day||fallbackDay;
  if(!CashPlan.validDay(day)||day>CashPlan.today())throw Error('请核对资产表的起算日期。');
  const sheet={day,rows:holdings.lines(rows)};
  const result=holdings.report(sheet);
  for(const [group,amount] of Object.entries(expected)){
    const computed=(result.parts[group]||result[group]).cents;
    if((group==='debt'?-computed:computed)!==amount)throw Error('明细与表内合计不符，请检查借款方向、金额或重复项目。');
  }
  return sheet;
}
module.exports={parse,cents};
