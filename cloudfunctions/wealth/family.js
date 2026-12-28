const jarRules = require('./jar-rules');
function categoryOf(entry) {
  if (jarRules.sharedCategories.includes(entry.category)) return entry.category;
  if (jarRules.sharedCategories.includes(entry.name)) return entry.name;
  return new Map([['日用','日用购物'],['出行','交通出行'],['居家','住房水电']]).get(entry.name) || '其他';
}
function setCategory(entry,category) {
  if (category == null || category === '') return;
  if (!jarRules.sharedCategories.includes(category)) throw new Error('请选择家庭账本的支出分类。');
  entry.category = category;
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

function change(book, action, self, paired) {
  const name = action.name;
  const cents = action.cents;
  const items = book.items.slice();
  const shared=book.jars ? {jars:book.jars} : {};
  if (action.type === 'jars') return {goal:book.goal,items,jars:jarRules.validate(action.jars)};
  if (action.type === 'goal') {
    if (!validName(name) || !validMoney(cents)) throw new Error('请写下目标和金额，例如 首付 200000。');
    return { ...shared, goal: { name: name.trim(), cents }, items };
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
    if (['expense','refund'].includes(item.kind)) setCategory(next,action.category);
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
    items[items.indexOf(item)] = next;
    return {...shared,goal:book.goal,items};
  }
  if (action.type === 'remove') {
    if (!item || !active(item, month)) throw new Error('这条记录已经变动，请刷新。');
    if (paired && item.author !== self && !(recurring(item) && item.owner === self))
      throw new Error('请让记录这笔账的人操作。');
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
  if (['expense','refund'].includes(kind)) setCategory(entry,action.category);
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
  if (paired && entry.owner === other(self) && kind !== 'payment')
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
  const rows = book.items.filter((row) => active(row, month));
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
      paidBy[row.payer] -= row.cents;
      groups.joint -= row.cents;
      expenses.push({ ...row, amount:-row.cents, payment:row });
      continue;
    }
    if (!['fixed', 'expense'].includes(row.kind)) continue;
    const payment = row.kind === 'expense' ? row : payments.get(row.id);
    const amount = payment ? payment.cents : row.cents;
    if (payment) paidBy[payment.payer] += amount;
    else held += amount;
    groups[row.owner] += amount;
    expenses.push({ ...row, amount, payment: payment || null });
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

module.exports = { categoryOf, empty, change, report, other, recurring };
