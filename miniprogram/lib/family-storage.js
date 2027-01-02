const family = require('./family');
const key = 'squirrel-family-device-v1';
function local() {
  const saved = wx.getStorageSync(key) || family.empty();
  const items = saved.blocks ? saved.blocks.flatMap(id => {
    const rows = wx.getStorageSync(id);
    if (!Array.isArray(rows)) throw new Error('家庭记录缓存缺失，请使用备份恢复。');
    return rows;
  }) : saved.items;
  return { goal: saved.goal || null, ...(saved.coop&&{coop:saved.coop}), ...(saved.jars && {jars:saved.jars}), items, self: 'a' };
}
function save(book) {
  const old = wx.getStorageSync(key)?.blocks || [];
  const blocks = [], created = [];
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2);
  try {
    for (let i = 0; i < book.items.length; i += 192) {
      const part = book.items.slice(i, i + 192);
      const previous = old[blocks.length];
      if (previous && JSON.stringify(wx.getStorageSync(previous)) === JSON.stringify(part)) {
        blocks.push(previous);
        continue;
      }
      const id = key + '-' + nonce + '-' + blocks.length;
      wx.setStorageSync(id, part);
      blocks.push(id);
      created.push(id);
    }
    wx.setStorageSync(key, { goal: book.goal, blocks,...(book.coop&&{coop:book.coop}), ...(book.jars && {jars:book.jars}) });
  } catch (error) {
    for (const id of created) wx.removeStorageSync(id);
    throw error;
  }
  const keep = new Set(blocks);
  for (const id of old) if (!keep.has(id)) wx.removeStorageSync(id);
}
async function receive(request, action, args = {}, current) {
  const delta = !!(current?.blocks && action === 'familyChange');
  const canSkipPage = !!(action === 'familyGet' && current?.blocks && !current.archived &&
    current.id && Number.isInteger(current.revision) && !args.knownId);
  let head = await request(action, {
    ...args,
    paged: true,
    delta,
    ...(canSkipPage && { knownId: current.id, knownRevision: current.revision }),
  });
  if (!head || !Number.isInteger(head.pages)) return head;
  // Always revalidate membership. Only reuse pages of the same verified
  // snapshot. Preferences and pending invitations come from the fresh header.
  if (action === 'familyGet' && current?.blocks && !current.archived && !head.archived &&
      head.id && head.id === current.id && head.self === current.self && head.paired === current.paired &&
      Number.isInteger(head.revision) && head.revision === current.revision &&
      current.blocks.length === head.pages && current.items.length === head.count) {
    const { unchanged, ...cleanHead } = head;
    return { ...cleanHead, blocks: current.blocks, items: current.items };
  }
  if (head.unchanged && action === 'familyGet') {
    head = await request(action, { ...args, paged: true, delta: false });
    if (!head || !Number.isInteger(head.pages)) return head;
  }
  const blocks = delta && head.id === current.id && head.revision === current.revision + 1
    ? current.blocks.slice() : [];
  blocks.length = head.pages;
  if (head.pages) blocks[head.page] = head.items;
  const missing = [];
  for (let i = 0; i < blocks.length; i++) if (!blocks[i]) missing.push(i);
  while (missing.length) {
    await Promise.all(missing.splice(0, 3).map(async page => {
      const result = await request('familyPage', {
        id: head.id, revision: head.revision, page, archived: !!head.archived,
      });
      if (result.page !== page || result.count !== head.count) throw new Error('记录已更新，请刷新。');
      blocks[page] = result.items;
    }));
  }
  const items = blocks.flat();
  if (items.length !== head.count) throw new Error('账本还没有同步完整，请刷新。');
  return { ...head, blocks, items };
}
function restore(raw) {
  if (raw?.format !== 'squirrel-family-v1' || !Array.isArray(raw.items))
    throw new Error('请选择家庭账本备份文件。');
  let book = family.empty();
  if(raw.coop?.sheets)book.coop={sheets:require('./holdings').restore(raw.coop.sheets,raw.self==='b')};
  if (raw.goal) book = family.change(book, { ...raw.goal, type: 'goal' }, 'a', false);
  const side = value => raw.self === 'b' && ['a', 'b'].includes(value) ? family.other(value) : value;
  for (const row of raw.items) {
    book = family.change(book, { ...row, owner: side(row.owner), payer: side(row.payer), type: 'add' }, 'a', false);
    if (row.until) book = family.change(book, { type: 'remove', id: row.id, month: row.until }, 'a', false);
  }
  if (raw.jars) book = family.change(book,{type:'jars',jars:raw.jars},'a',false);
  for(const r of raw.coop?.rules||[]){
    book=family.change(book,{...r,type:'coop',op:'reserve',payer:side(r.payer),ref:r.key},'a',false);
    for(const [month,payment] of Object.entries(r.paid||{})){
      if(!payment||book.items.some(x=>x.id===payment&&x.month===month))
        book=family.change(book,{type:'coop',op:'payment',ref:r.key,month,payment},'a',false);
    }
    if(r.until)book=family.change(book,{type:'coop',op:'stop',ref:r.key,from:r.until},'a',false);
  }
  return book;
}
function clear() {
  const old = wx.getStorageSync(key)?.blocks || [];
  wx.removeStorageSync(key);
  for (const id of old) if (id.startsWith(key + '-')) wx.removeStorageSync(id);
  for (const id of wx.getStorageInfoSync?.().keys || []) if (id.startsWith(key + '-')) wx.removeStorageSync(id);
}
module.exports = { local, save, receive, restore, clear };
