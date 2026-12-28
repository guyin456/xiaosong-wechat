const { isQing, channel, qingDetails } = require('./history');

// The legacy migration stored merchant and note together, or just the category
// if both were absent. A category or a payment platform isn't a merchant ID.
const generic = /^(?:消费|支出|付款|支付|购物|网购|日用|日用品|衣服|餐饮|吃饭|早餐|午餐|晚餐|外卖|买菜|超市|打车|其他|待分类|无备注|商家|商户|个人|微信支付|微信|支付宝|银行卡|现金|淘宝|天猫|京东|拼多多|美团|抖音|饿了么|闲鱼|退款|退货|退款成功|原路返回|退费|差价|成功|订单|商品|号码|已隐藏)$/;
const compact = s => s.normalize('NFKC').toLowerCase().replace(/[\s:，。、,.()【】\[\]《》*_\-/]+/g,'');
function identity(value,category) {
  if (!value || value.length>=120 || /\[(号码|已隐藏)\]/.test(value)) return '';
  const name = compact(value)
    .replace(/^(?:原路|订单|售后|消费|商品)?(?:退货退款|部分退款|全额退款|退款|退货|退差价|退费)(?:成功|到账)?/,'')
    .replace(/(?:原路|订单|售后|消费|商品)?(?:退货退款|部分退款|全额退款|退款|退货|退差价|退费)(?:成功|到账)?$/,'');
  if (name.length<2 || /^\d+$/.test(name) || generic.test(name) ||
      [category,...category.split(' / ')].some(part=>compact(part)===name)) return '';
  return name;
}
function profile(row) {
  const {book,category} = qingDetails(row);
  const [merchant,...rest] = (row.merchant || '').split(' · ');
  const masked=/\[(号码|已隐藏)\]/.test(merchant);
  const name = identity(merchant,category);
  const detail = identity(rest.join(' '),category);
  return {row,book,category,method:channel(row),day:Date.parse(row.date+'T00:00:00Z')/86400000,
    name:name || (!masked && detail && compact(merchant)+'·'+detail),detail:name ? detail : ''};
}

function candidate(ref,pay,left) {
  const days=ref.day-pay.day;
  if (days<0 || days>90 || left<ref.row.cents || (!days && ref.row.time && pay.row.time && pay.row.time>ref.row.time)) return;
  const known=ref.method!=='any' && pay.method!=='any';
  if (known && ref.method!==pay.method) return;
  const sameName=!!ref.name && ref.name===pay.name;
  const exact=left===ref.row.cents;
  const sameCategory=!!ref.category && ref.category===pay.category && !/^(其他|待分类|退款)$/.test(ref.category);
  if (!sameName) {
    if ((ref.name && pay.name) || !exact || days>14 || (!sameCategory && !known)) return;
    return {paid:pay.row,rank:0,auto:false,reason:sameCategory ? '同分类、同金额' : '同渠道、同金额'};
  }
  const detail=!!ref.detail && ref.detail===pay.detail;
  // A refund note may use just the product noun, e.g. 耳机 for 蓝牙耳机.
  // This can support a unique merchant, but never wins over an exact item.
  const conflict=ref.detail && pay.detail && !pay.detail.endsWith(ref.detail);
  const compatible=sameCategory || !ref.category || /退款|退费|退货|待分类|其他/.test(ref.category) ||
    ref.category.split(' / ')[0]===pay.category.split(' / ')[0];
  const auto=!conflict && compatible && (exact
    ? known || (days<=30 && (sameCategory || detail || ref.name.length>=3))
    : known && days<=30 && (sameCategory || detail || ref.name.length>=3));
  const reason=exact ? '名称吻合、金额一致' : '名称吻合、可能是部分退款';
  return {paid:pay.row,rank:(detail?4:0)+(exact?2:1),auto,reason};
}

function match(rows,credits,available,connect) {
  const index=new Map(), proposed=new Map(), options=new Map();
  const byName=p=>JSON.stringify([p.book,'name',p.name]);
  const byAmount=(p,cents)=>JSON.stringify([p.book,'amount',cents]);
  function add(key,pay) {
    if (!index.has(key)) index.set(key,[]);
    index.get(key).push(pay);
  }
  for (const row of rows) {
    if (!isQing(row) || row.reportKind!=='expense' || available(row)<=0) continue;
    const pay=profile(row);
    if (pay.name) add(byName(pay),pay);
    add(byAmount(pay,available(row)),pay);
  }
  for (const row of credits) {
    const ref=profile(row), choices=[];
    const pool=new Set(index.get(byAmount(ref,row.cents)));
    if (ref.name) for (const pay of index.get(byName(ref)) || []) pool.add(pay);
    for (const pay of pool) {
      const item=candidate(ref,pay,available(pay.row));
      if (item) choices.push(item);
    }
    // Recency orders suggestions only. It must never break a tie automatically.
    choices.sort((a,b)=>b.rank-a.rank || b.paid.date.localeCompare(a.paid.date) || a.paid.key.localeCompare(b.paid.key));
    if (!choices.length) continue;
    options.set(row,choices.slice(0,3));
    const best=choices[0];
    if (!best.auto || best.rank===choices[1]?.rank) continue;
    if (!proposed.has(best.paid)) proposed.set(best.paid,[]);
    proposed.get(best.paid).push(row);
  }
  // Decide all credits for a purchase together, independent of file order.
  for (const [paid,group] of proposed) {
    if (group.reduce((sum,r)=>sum+r.cents,0)>available(paid)) continue;
    for (const row of group) {
      connect(row,paid);
      row.smartRefund=options.get(row)[0].reason;
      options.delete(row);
    }
  }
  for (const [row,choices] of options) {
    const picks=choices.filter(c=>available(c.paid)>=row.cents).map(c=>({key:c.paid.key,reason:c.reason}));
    if (picks.length) row.refundSuggestions=picks;
  }
}
module.exports = { match };
