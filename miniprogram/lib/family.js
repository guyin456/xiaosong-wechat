const jarRules = require('./jar-rules');
const { couple, fallback: coupleFallback } = require('./catalog');
const coupleExpenseGroups = Object.keys(couple.expense);
const coupleIncomeGroups = Object.keys(couple.income);
const couplePreset = { preset: 'couple' };
const validCategoryPath = (cat) => typeof cat === 'string' && cat.trim().length > 0 && cat.length <= 32 &&
  !/[\u0000-\u001f\u007f]/.test(cat) && cat.split(' / ').length <= 2 &&
  cat.split(' / ').every(s => s.trim().length > 0 && s === s.trim());

function displayCategory(entry = {}) {
  const isIncome = entry.kind === 'receipt' || entry.kind === 'income';
  const raw = typeof entry.category === 'string' ? entry.category.trim() : '';
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (isIncome) {
    if (raw) {
      const [g, sub] = raw.split(' / ');
      const mapped = g === '工资' ? '主业收入' : g === '理财' ? '投资' : g === '人情' ? '转账' : g;
      return sub ? mapped + ' / ' + sub : mapped;
    }
    if (name && name !== '实际收入' && name !== '到手收入') {
      const [g] = name.split(' / ');
      if (coupleIncomeGroups.includes(g)) return name;
      for (const [grp, subs] of Object.entries(couple.income)) {
        if (subs.includes(name)) return grp + ' / ' + name;
      }
    }
    return '其他收入';
  }
  const src = raw || (name && name !== '共同开销' && name !== '日常开销' ? name : '');
  if (src) {
    const [g, sub] = src.split(' / ');
    if (coupleExpenseGroups.includes(g)) return sub ? g + ' / ' + sub : g;
    const legacy = new Map([['日用','购物'],['出行','交通'],['居家','住宿'],['手续费','日常 / 手续费']]).get(g);
    if (legacy) return sub ? legacy.split(' / ')[0] + ' / ' + sub : legacy;
    const mapped = coupleFallback(g, couplePreset);
    if (mapped) return sub ? mapped.split(' / ')[0] + ' / ' + sub : mapped;
    if (raw) return raw;
    for (const [grp, subs] of Object.entries(couple.expense)) {
      if (subs.includes(src)) return grp + ' / ' + src;
    }
  }
  return '日常';
}
function groupOf(entry) {
  return displayCategory(entry).split(' / ')[0];
}
function categoryOf(entry) {
  if (jarRules.sharedCategories.includes(entry.category)) return entry.category;
  const disp = displayCategory(entry);
  const root = disp.split(' / ')[0];
  if (jarRules.sharedCategories.includes(root)) return root;
  const toShared = { 购物:'日用购物', 交通:'交通出行', 住宿:'住房水电', 娱乐:'休闲娱乐', 医疗:'医疗健康', 人情:'人情往来', 会员租用:'通讯订阅', 日常:'日用购物' };
  if (toShared[root]) return toShared[root];
  if (jarRules.sharedCategories.includes(entry.name)) return entry.name;
  return new Map([['日用','日用购物'],['出行','交通出行'],['居家','住房水电']]).get(entry.name) || '其他';
}
function setCategory(entry,category) {
  if (category == null || category === '') return;
  if (!validCategoryPath(category)) throw new Error('请选择家庭账本的分类。');
  entry.category = category.trim();
}
const types = ['income', 'fixed', 'expense', 'payment', 'deposit', 'receipt', 'refund'];
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const validKey = (key) => typeof key === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(key);
const validName = (name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 32;
const validMoney = (amount) => Number.isSafeInteger(amount) && amount > 0 && amount <= 100000000000;
const empty = () => ({ goal: null, items: [] });
const other = (side) => side === 'a' ? 'b' : 'a';
const recurring = (item) => item.kind === 'fixed' || item.kind === 'income';
const active = (item, month) => recurring(item)
  ? item.month <= month && (!item.until || month < item.until)
  : item.month === month;

function refunded(items,id) {
  return items.reduce((sum,r)=>r.refundOf===id ? sum+r.cents : sum,0);
}
function linkRefund(items,entry,id) {
  const parent=items.find(r=>r.id===id);
  if (!validKey(id) || !parent || !['expense','payment'].includes(parent.kind) || parent.month>entry.month)
    throw new Error('这笔退款需要关联当月或更早的家庭支出。');
  Object.assign(entry,{refundOf:id,name:parent.name,owner:parent.owner,payer:parent.payer,category:parent.category || displayCategory(parent)});
}
function change(book, action, self, paired) {
  const name = action.name;
  const cents = action.cents;
  const items = book.items.slice();
  const shared={...(book.jars&&{jars:book.jars}),...(book.coop&&{coop:book.coop})};
  if(action.type==='coop')return {...book,coop:require('./family-plan').change(book,action,self)};
  if (action.type === 'jars') return {...shared,goal:book.goal,items,jars:jarRules.validate(action.jars)};
  if (action.type==='goal' || action.type==='reviewGoal') {
    const goal=require('./saving-goal').change(book.goal,action,true);
    return {...shared,goal,items};
  }
  const item = items.find((row) => row.id === action.id);
  const month = action.month;
  if (!monthPattern.test(month) || typeof month !== 'string') throw new Error('请选择记账月份。');
  if (action.type === 'edit') {
    if (!item || !active(item,month)) throw new Error('记录已更新，请刷新。');
    if (paired && item.author !== self && !(recurring(item) && item.owner === self))
      throw new Error('请让记录这笔账的人操作。');
    if (!validMoney(cents)) throw new Error('请检查金额。');
    const next = {...item,cents};
    if (['expense','refund','receipt','income'].includes(item.kind)) setCategory(next,action.category);
    if (item.kind === 'expense' || item.kind === 'payment') {
      if (!['a','b'].includes(action.payer)) throw new Error('请选择付款人。');
      next.payer = action.payer;
    }
    if (['expense','deposit','fixed'].includes(item.kind)) {
      if (!validName(name)) throw new Error('请检查名称。');
      next.name = name.trim();
      if (items.some(other => other.id !== item.id && other.kind === 'fixed' &&
        other.name === next.name && (item.kind === 'expense' ? active(other,month) :
          item.kind === 'fixed' && other.owner === item.owner &&
          (!other.until || other.until > item.month) && (!item.until || item.until > other.month))))
        throw new Error('已有同名固定开销，请核对。');
    }
    if (item.refundOf) linkRefund(items,next,item.refundOf);
    items[items.indexOf(item)] = next;
    return {...shared,goal:book.goal,items};
  }
  if (action.type === 'remove') {
    if (!item || !active(item, month)) throw new Error('这条记录已经变动，请刷新。');
    if (paired && item.author !== self && !(recurring(item) && item.owner === self))
      throw new Error('请让记录这笔账的人操作。');
    if (refunded(items,item.id)) throw new Error('这笔支出已关联退款，请先处理对应退款。');
    if (items.some((row) => row.fixedId === item.id && row.month >= month))
      throw new Error('这项固定开销还有实付记录，请先撤销相应月份的实付。');
    if (recurring(item) && month > item.month)
      items[items.indexOf(item)] = { ...item, until: month };
    else items.splice(items.indexOf(item), 1);
    return { ...shared, goal: book.goal, items };
  }
  const { id, kind, owner, payer } = action;
  if (action.type !== 'add' || !types.includes(kind) || !validKey(id) || item)
    throw new Error('这笔记录重复或格式有误，请刷新账本。');
  if (!validMoney(cents)) throw new Error('请输入大于零的金额，最多两位小数。');
  if (!['a', 'b', 'joint'].includes(owner) || !['a', 'b'].includes(payer))
    throw new Error('请选择开销归属和付款人。');
  const entry = { id, kind, month, cents, owner, payer, author: self };
  if (['expense','refund','receipt','income'].includes(kind)) setCategory(entry,action.category);
  if (kind === 'payment') {
    const fixed = items.find((row) => row.id === action.fixedId && row.kind === 'fixed' && active(row, month));
    if (!fixed) throw new Error('这个月没有这项固定开销。');
    if (items.some((row) => row.fixedId === fixed.id && row.month === month))
      throw new Error('这项开销本月已记实付，修改前请先撤销实付。');
    entry.name = fixed.name;
    entry.owner = fixed.owner;
    entry.fixedId = fixed.id;
  } else {
    if (!validName(name)) throw new Error('请填写不超过 32 个字的名称。');
    entry.name = name.trim();
    if (kind === 'expense' || kind === 'refund') entry.owner = 'joint';
    if (kind === 'income' || kind === 'deposit' || kind === 'receipt') {
      if (owner === 'joint') throw new Error('请选择家庭成员。');
      entry.payer = owner;
    }
    if (recurring(entry)) {
      const existing = items.some((row) => row.kind === kind && row.owner === entry.owner &&
        (kind === 'income' || row.name === entry.name) && (!row.until || row.until > month));
      if (existing) throw new Error('已有这项月计划。调整金额时，先从变更月份停用旧项。');
    }
    if (kind === 'expense' && items.some((row) => row.kind === 'fixed' && row.name === entry.name && active(row, month)))
      throw new Error('已有同名固定开销，请点对应项目记实付，避免重复计算。');
  }
  if (kind==='refund' && action.refundOf) linkRefund(items,entry,action.refundOf);
  if (paired && entry.owner === other(self) && kind !== 'payment' && !entry.refundOf)
    throw new Error('请由另一半记录自己的收入、固定开销和存入。');
  if (action.source) {
    if (!['expense', 'payment', 'receipt', 'refund'].includes(kind) || !validKey(action.source)) throw new Error('流水标识无效。');
    if (items.some((row) => row.source === action.source)) throw new Error('这笔流水已经记入家庭账本。');
    entry.source = action.source;
  }
  items.push(entry);
  return { ...shared, goal: book.goal, items };
}

function report(book, month) {
  const omitted=require('./family-plan').omitted(book);
  const rows = book.items.filter((row) => active(row, month)&&!omitted.has(row.id));
  const purchases = new Map(), credits = new Map();
  for (const r of book.items) {
    if (r.kind==='expense' || r.kind==='payment') purchases.set(r.id,r);
    if (r.refundOf) credits.set(r.refundOf,(credits.get(r.refundOf)||0)+r.cents);
  }
  const payments = new Map(rows.filter((row) => row.kind === 'payment').map((row) => [row.fixedId, row]));
  const groups = { joint: 0, a: 0, b: 0 };
  const paidBy = { a: 0, b: 0 };
  const incomes = { a: null, b: null };
  const receipts = { a: 0, b: 0 };
  const deposits = { a: 0, b: 0 };
  const expenses = [];
  let held = 0;
  for (const row of rows) {
    if (row.kind === 'income') incomes[row.owner] = row.cents;
    if (row.kind === 'receipt') receipts[row.owner] += row.cents;
    if (row.kind === 'deposit') deposits[row.owner] += row.cents;
    if (row.kind === 'refund') {
      const parent = purchases.get(row.refundOf);
      const refund = parent ? {...row,owner:parent.owner,payer:parent.payer,name:parent.name,
        category:parent.category || displayCategory(parent),fixedRefund:parent.kind==='payment',originalMonth:parent.month} : row;
      paidBy[refund.payer] -= row.cents;
      groups[refund.owner || 'joint'] -= row.cents;
      expenses.push({ ...refund, amount:-row.cents, payment:refund });
      continue;
    }
    if (!['fixed', 'expense'].includes(row.kind)) continue;
    const payment = row.kind === 'expense' ? row : payments.get(row.id);
    const amount = payment ? payment.cents : row.cents;
    if (payment) paidBy[payment.payer] += amount;
    else held += amount;
    groups[row.owner] += amount;
    const returned = payment && credits.get(payment.id);
    expenses.push({ ...row, amount, payment: payment || null, ...(returned && {returned}) });
  }
  const total = groups.joint + groups.a + groups.b;
  const saved = book.items.reduce((sum, row) =>
    sum + (row.kind === 'deposit' && row.month <= month ? row.cents : 0), 0);
  return {
    expenses, incomes, receipts, deposits, groups, paidBy, total, held, saved,
    paid: total - held,
    forecast: incomes.a == null || incomes.b == null ? null : incomes.a + incomes.b - total,
    records: rows.filter((row) => ['income', 'deposit', 'receipt'].includes(row.kind)),
  };
}

module.exports = { refunded, categoryOf, displayCategory, groupOf, coupleExpenseGroups, coupleIncomeGroups, empty, change, report, other, recurring };
