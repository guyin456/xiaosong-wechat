const crypto = require('node:crypto');
const family = require('./family');
const SIZE = 192;
const pageKey = (id, n) => 'hp-' + id + '-' + n;
const indexKey = (id, bucket) => 'hx-' + id + '-' + bucket;
const bucketOf = key => crypto.createHash('sha256').update(key).digest('hex')[0];
const requirePage = doc => {
  if (!Array.isArray(doc?.items)) throw new Error('家庭记录分块缺失，请联系管理员恢复。');
  return doc.items;
};

// The header contains the recurring rules. A lookup needs at most one block
// for the transaction itself, whichever year it belongs to.
function partition(book, tx) {
  const blocks = new Map(), buckets = new Map(), dirty = new Set();
  let split = false;
  function index(key, writing = false) {
    const tag = bucketOf(key);
    if (!buckets.has(tag)) buckets.set(tag, {});
    if (writing) dirty.add(tag);
    return buckets.get(tag);
  }
  async function lookup(key) {
    const tag = bucketOf(key);
    if (!buckets.has(tag) && !split) {
      const data = await tx.get(indexKey(book.id, tag));
      if (!data && book.indexes.includes(tag)) throw new Error('家庭索引缺失，请联系管理员恢复。');
      buckets.set(tag, data?.keys || {});
    }
    return index(key)[key];
  }
  function credit(item,delta) {
    const key='r'+item.refundOf;
    const keys=index(key,true);
    const total=(keys[key] || 0)+delta;
    if (total) keys[key]=total;
    else delete keys[key];
  }
  function bind(item, n, remove = false) {
    if (item.refundOf) credit(item,remove ? -item.cents : item.cents);
    const id = 'i' + item.id;
    if (remove) delete index(id, true)[id];
    else index(id, true)[id] = n;
    if (item.source) {
      const src = 's' + item.source;
      if (remove) delete index(src, true)[src];
      else index(src, true)[src] = true;
    }
    if (item.fixedId) {
      const ref = 'p' + item.fixedId;
      const keys = index(ref, true);
      const paid = keys[ref] || [];
      keys[ref] = remove ? paid.filter(m => m !== item.month) : [...paid, item.month];
    }
  }
  function init() {
    if (!Array.isArray(book.items)) return;
    split = true;
    book.pages = Math.ceil(book.items.length / SIZE);
    book.count = book.items.length;
    book.rules = book.items.filter(family.recurring);
    book.indexes = [];
    for (let n = 0; n < book.pages; n++) {
      const rows = book.items.slice(n * SIZE, (n + 1) * SIZE);
      blocks.set(n, rows);
      for (const row of rows) bind(row, n);
    }
    delete book.items;
  }
  async function load(n) {
    if (blocks.has(n)) return blocks.get(n);
    if (Array.isArray(book.items)) return book.items.slice(n * SIZE, (n + 1) * SIZE);
    if (n >= book.pages) return [];
    return requirePage(await tx.get(pageKey(book.id, n)));
  }
  async function change(action, side, paired, validate) {
    init();
    if (action.type === 'goal' || action.type === 'reviewGoal') {
      book.goal = validate({ items: [],goal:book.goal }, action, side, paired).goal;
      return;
    }
    const id = 'i' + String(action.id);
    const at = await lookup(id);
    const adding = action.type === 'add';
    let n = adding ? Math.max(0, book.pages - 1) : at;
    if ((adding && at != null) || (!adding && at == null))
      throw new Error('这笔记录已变动，请刷新账本。');
    let rows = await load(n);
    if (adding && rows.length >= SIZE) { n++; rows = []; }
    const old = adding ? null : rows.find(item => item.id === action.id);
    if (!adding && !old) throw new Error('请重新读取家庭记录。');
    // Read every index we will mutate before writing any of them.
    const source = old?.source || action.source;
    if (source && await lookup('s' + source) && adding)
      throw new Error('这笔流水已经记入家庭账本。');
    const fixed = old?.kind === 'fixed' ? old.id : old?.fixedId || (action.kind === 'payment' && action.fixedId);
    const subset = book.rules.slice();
    if (old && !family.recurring(old)) subset.push(old);
    if (fixed) {
      const months = await lookup('p' + fixed) || [];
      for (const month of months) subset.push({ fixedId: fixed, month });
    }
    // Only the original page and a cumulative amount are needed across years.
    const parent = old?.refundOf || (adding && action.kind==='refund' && action.refundOf);
    if (parent) {
      const page = await lookup('i'+parent);
      const paid = page!=null && (await load(page)).find(r=>r.id===parent);
      if (!paid) throw new Error('这笔原订单已变动，请刷新家庭账本。');
      subset.push(paid);
    }
    const ref=parent || (old && ['expense','payment'].includes(old.kind) && old.id);
    if (ref) {
      const otherCredits=(await lookup('r'+ref) || 0) - (old?.refundOf ? old.cents : 0);
      if (otherCredits) subset.push({kind:'refund',refundOf:ref,cents:otherCredits});
    }
    const next = validate({ items: subset, goal: book.goal }, action, side, paired);
    const replacement = next.items.find(r => r.id === action.id);
    book.rules = next.items.filter(family.recurring);
    if (adding) {
      bind(replacement, n);
      rows.push(replacement);
      book.pages = Math.max(n + 1, book.pages);
      book.count++;
    } else if (replacement) {
      if (old.refundOf) credit(old,replacement.cents-old.cents);
      rows[rows.indexOf(old)] = replacement;
    } else {
      bind(old, n, true);
      rows.splice(rows.indexOf(old), 1);
      book.count--;
    }
    blocks.set(n, rows);
    return n;
  }
  async function flush() {
    for (const [n, items] of blocks) await tx.put(pageKey(book.id, n), { items });
    for (const tag of dirty) {
      if (!book.indexes.includes(tag)) book.indexes.push(tag);
      await tx.put(indexKey(book.id, tag), { keys: buckets.get(tag) });
    }
  }
  async function read(paged, page = 0) {
    const pages = book.pages ?? Math.ceil(book.items.length / SIZE);
    if (!paged) {
      if (Array.isArray(book.items)) return { items: book.items };
      const items = [];
      for (let n = 0; n < pages; n++) items.push(...await load(n));
      return { items };
    }
    return { pages, page, count: book.count ?? book.items.length, items: await load(page) };
  }
  async function hasSource(source) {
    init();
    return !!(await lookup('s'+source));
  }
  async function hasRefunds(id) {
    init();
    return !!(await lookup('r'+id));
  }
  return { init, change, flush, read, hasSource, hasRefunds };
}
module.exports = { partition, pageKey, indexKey, SIZE };
