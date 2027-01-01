const { CashPlan, CashBills } = require('./engine');
const rules = require('./jar-rules');
const channels = { wechat: '微信', alipay: '支付宝', bank: '银行卡', cash: '现金', any: '不确定' };
const kinds = { expense: '支出', income: '收入', refund: '退款' };
const has = (map, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key);
const billKey = (key) => typeof key === 'string' && /^(wechat|alipay|bank|cmb|other):[a-z0-9:-]{1,93}$/.test(key);
const empty = () => ({ revision: 0, rows: [], accepted: [] });

// Private category paths are separate from payment categories used for matching.
const emptyCatalog = () => ({ added:[], hidden:[], tags:{} });
function validPath(path) {
  if (typeof path !== 'string' || !/^[ei]:/.test(path)) return false;
  const parts = path.slice(2).split(' / ');
  return parts.length <= 2 && parts.every(name => name && name === name.trim() &&
    name.length <= 32 && !/[/\u0000-\u001f\u007f]/.test(name));
}
// Keys identify one sibling list. e: and i: are the roots; e:餐饮 holds
// only children of 餐饮. Never turn an order preference into a new label.
function validateOrder(value) {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('分类排序格式无效。');
  const result={};
  for (const [key,names] of Object.entries(value)) {
    const root=key==='e:' || key==='i:';
    if ((!root && (!validPath(key) || key.includes('/'))) ||
        !Array.isArray(names) || new Set(names).size!==names.length ||
        names.some(name=>typeof name!=='string' || name.includes('/') || !validPath(key.slice(0,2)+name)))
      throw new Error('请检查分类排序，名称不能重复或跨级。');
    if (names.length) result[key]=names.slice();
  }
  return result;
}
function validateCatalog(raw, ids) {
  if (!raw || !Array.isArray(raw.added) || !Array.isArray(raw.hidden) || !raw.tags ||
      typeof raw.tags !== 'object' || Array.isArray(raw.tags) || !raw.added.every(validPath) ||
      !raw.hidden.every(validPath)) throw new Error('请检查分类名称和层级。');
  const tags = {};
  for (const [key, path] of Object.entries(raw.tags)) {
    const manual = /^manual:m[a-z0-9]{6,40}$/.test(key);
    if ((!manual && !billKey(key)) || !validPath(path)) throw new Error('请检查流水分类。');
    if (!manual || ids.has(key.slice(7))) tags[key] = path;
  }
  const icons = {};
  if (raw.icons != null) {
    if (typeof raw.icons !== 'object' || Array.isArray(raw.icons)) throw new Error('分类图标无效。');
    for (const [path,id] of Object.entries(raw.icons)) {
      if (!validPath(path) || typeof id !== 'string' || !/^[a-z]{2,18}$/.test(id)) throw new Error('分类图标无效。');
      icons[path] = id;
    }
  }
  return { ...(raw.preset==='couple'&&{preset:'couple'}), added:[...new Set(raw.added)], hidden:[...new Set(raw.hidden)], tags, ...(raw.icons && {icons}),
    ...(raw.order!==undefined && {order:validateOrder(raw.order)}),
    ...(raw.jars !== undefined && {jars:rules.validate(raw.jars,validPath)}) };
}
function mergeCatalog(current = emptyCatalog(), incoming = emptyCatalog()) {
  return { ...((current.preset||incoming.preset)==='couple'&&{preset:'couple'}), added:[...new Set([...current.added, ...incoming.added])],
    hidden:[...new Set([...current.hidden, ...incoming.hidden])], tags:{...incoming.tags, ...current.tags},
    ...((incoming.order || current.order) && {order:validateOrder({...incoming.order,...current.order})}),
    ...((incoming.jars || current.jars) && {jars:rules.merge(current.jars,incoming.jars)}),
    ...((incoming.icons || current.icons) && {icons:{...incoming.icons,...current.icons}}) };
}

// A correction belongs to the private book. Preserve the payment's source key
// and original fields so retries, restore and family deduplication stay stable.
function changesFrom(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('流水修改格式有误。');
  const changes = {};
  for (const [key, patch] of Object.entries(raw)) {
    if (!billKey(key) || !patch || typeof patch !== 'object') throw new Error('流水标识有误。');
    const {date,cents,kind,note,deleted} = patch;
    const next = deleted === true ? {deleted:true} : {};
    if (date != null || cents != null || kind != null || note != null) {
      if (typeof date !== 'string' || !CashPlan.validDay(date) || !Number.isSafeInteger(cents) ||
          cents < 1 || cents > 99999999999 || !CashBills.kinds.includes(kind) ||
          typeof note !== 'string' || note.length > 120) throw new Error('请核对金额、日期、收支和备注。');
      Object.assign(next,{date,cents,kind,note:note.trim()});
    }
    if (Object.keys(next).length) changes[key] = next;
  }
  return changes;
}
function applyChanges(entries, book) {
  if (!book.changes) return entries;
  const result = [];
  for (const row of entries) {
    const patch = book.changes[row.key];
    if (patch?.deleted) continue;
    if (!patch?.date) { result.push(row); continue; }
    const {date,cents,kind,note} = patch;
    result.push({ ...row, date, cents, overrideNote:note,
      ...(kind !== (row.chosenKind || row.kind) && {chosenKind:kind}) });
  }
  return result;
}
// Refund and purchase keys are private to this book, unrelated to payment matching.
function refundLinks(raw,rows) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('退款关联格式有误。');
  const manual = new Map(rows.map(row=>['manual:'+row.id,row]));
  const result = {};
  const keyOK = key => billKey(key) || /^manual:m[a-z0-9]{6,40}$/.test(key);
  for (const [credit,paid] of Object.entries(raw)) {
    if (!keyOK(credit) || typeof paid !== 'string' || (paid && !keyOK(paid)) || credit === paid)
      throw new Error('退款与原订单标识无效。');
    if ((credit.startsWith('manual:') && manual.get(credit)?.kind !== 'refund') ||
        (paid.startsWith('manual:') && manual.get(paid)?.kind !== 'expense')) continue;
    result[credit] = paid;
  }
  return result;
}
function validate(data) {
  if (!data || !Array.isArray(data.rows) || !Array.isArray(data.accepted) ||
      !Number.isSafeInteger(data.revision) || data.revision < 0) throw new Error('手记格式有误。');
  const ids = new Set();
  const keys = new Set(data.accepted);
  if (keys.size !== data.accepted.length || !data.accepted.every(billKey)) throw new Error('账单标识不正确。');
  const rows = data.rows.map((row) => {
    if (!row || typeof row.id !== 'string' || !/^m[a-z0-9]{6,40}$/.test(row.id) || ids.has(row.id))
      throw new Error('手记编号无效或重复。');
    ids.add(row.id);
    const { id, date, cents, kind, channel, note, category, link, separate } = row;
    if (typeof date !== 'string' || !CashPlan.validDay(date)) throw new Error('请选择有效日期。');
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 99999999999)
      throw new Error('请输入大于 0 的金额，最多两位小数。');
    if (!has(kinds, kind) || !has(channels, channel) || !CashBills.categories.includes(category) ||
        typeof note !== 'string' || note.length > 50) throw new Error('请检查类型、分类、方式和备注。');
    const record = { id, date, cents, kind, channel, note: note.trim(), category };
    if (link) {
      if (!billKey(link) || keys.has(link) || separate || channel === 'cash')
        throw new Error('这笔流水已处理，请重新核对。');
      record.link = link;
      keys.add(link);
    } else if (separate === true) record.separate = true;
    return record;
  });
  const normalized = { rows, accepted: [...data.accepted], revision: data.revision };
  if (data.saving!==undefined) normalized.saving=require('./saving-goal').validate(data.saving);
  if (data.refunds != null) normalized.refunds = refundLinks(data.refunds, rows);
  if (data.changes != null) normalized.changes = changesFrom(data.changes);
  if (data.catalog) normalized.catalog = validateCatalog(data.catalog, ids);
  if (data.tools) normalized.tools=require('./finance-tools').validate(data.tools,validPath);
  require('./finance-tools').validateFees(normalized);
  require('./journal-parts').split(normalized);
  return normalized;
}

function merge(current, incoming) {
  const normalized = validate(incoming);
  const ids = new Set(current.rows.map((row) => row.id));
  const used = new Set([...current.accepted, ...current.rows.map((row) => row.link).filter(Boolean)]);
  const next = { revision: current.revision, rows: [...current.rows], accepted: [...current.accepted] };
  for (const row of normalized.rows) {
    if (ids.has(row.id)) continue;
    if (row.link && used.has(row.link)) delete row.link;
    if (row.link) used.add(row.link);
    next.rows.push(row);
  }
  for (const key of normalized.accepted) if (!used.has(key)) next.accepted.push(key);
  if (current.saving || normalized.saving) next.saving=current.saving || normalized.saving;
  if (current.refunds || normalized.refunds) next.refunds = {...normalized.refunds,...current.refunds};
  if (current.changes || normalized.changes) next.changes = {...normalized.changes,...current.changes};
  if (current.catalog || normalized.catalog) next.catalog = mergeCatalog(current.catalog, normalized.catalog);
  if(current.tools||normalized.tools) next.tools=require('./finance-tools').merge(current.tools,normalized.tools);
  return validate(next);
}
module.exports = { applyChanges, channels, kinds, empty, validate, merge, emptyCatalog, validPath, mergeCatalog };
