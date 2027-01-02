const crypto = require('node:crypto');
const family = require('./family');
const jarSync=require('./jar-sync');
const { partition, pageKey, indexKey, SIZE } = require('./family-pages');
const random = (bytes) => crypto.randomBytes(bytes).toString('hex');
const member = (scope) => 'hm-' + scope;
const invite = (code) => 'hi-' + crypto.createHash('sha256').update(code).digest('hex').slice(0, 32);
const record = (id) => 'hf-' + id;
const invalidInvite = '邀请码已使用、已过期或无效，请让另一半重新生成。';

// This is only ever returned to the owner of the membership, never a partner.
function log(book,side,what,month,cents){
  const entry={side,what,at:Date.now(),...(typeof month==='string'&&/^\d{4}-\d{2}$/.test(month)&&{month}),
    ...(Number.isSafeInteger(cents)&&{cents})};
  book.events=[entry,...(book.events||[])].slice(0,30);
}
function preference(link) {
  return link?.id ? {id:link.id, enabled:link.autoSync !== false, autoFunds:link.autoFunds !== false, linked:link.linked || [], jarKeys:link.jarKeys||[],rules:link.rules||[],allowed:link.allowed||[]} : null;
}

function forgetPair(book,id){
  if(book.coop?.decisions)book.coop.decisions=book.coop.decisions.filter(d=>d.ref!==id&&d.other!==id);
}

// Commit both halves of a user-selected entry in the same journal transaction.
// Never infer sharing from a backup, a historical import or a previous household.
async function syncNote(tx, scope, target, previous, next, AppError) {
  const link = await tx.get(member(scope));
  if (!link?.id || link.id !== target?.id) throw new AppError('家庭已变更，请刷新或取消同步。','MEMBERSHIP');
  const book = await tx.get(record(link.id));
  const index = book?.members.indexOf(scope) ?? -1;
  if (index < 0) throw new AppError('已退出家庭，请刷新。','MEMBERSHIP');
  const side = index ? 'b' : 'a';
  if (target.jar) {
    if (target.note || typeof target.share!=='boolean' || typeof target.jar!=='string' ||
        !/^(custom|fixed|repeat|living)-[\w-]{1,80}$/.test(target.jar) ||
        (target.share && (!target.jar.startsWith('custom-') || !next.catalog?.jars?.some(r=>r.key===target.jar))))
      throw new AppError('请选择自己的分类钱罐。');
    if (JSON.stringify(previous?.rows||[])!==JSON.stringify(next.rows))
      throw new AppError('钱罐设置不能同时更改流水。','CONFLICT');
    const keys=new Set(link.jarKeys||[]);
    if (target.share) keys.add(target.jar);
    else keys.delete(target.jar);
    link.jarKeys=[...keys];
    jarSync.project(book,side,link,next);
    book.revision++;
    await tx.put(record(book.id),book);
    await tx.put(member(scope),link);
    return preference(link);
  }
  const before = previous?.rows.find(r => r.id === target.note);
  const row = next.rows.find(r => r.id === target.note);
  const linked = new Set(link.linked || []);
  const updating = linked.has(target.note);
  if ((updating && !before) || (!updating && (!row || (before && target.optIn!==true) || target.share !== true)))
    throw new AppError('这笔记录已变动，请返回刷新。','CONFLICT');
  if (!updating && target.defaultOn === true && link.autoSync === false)
    throw new AppError('其他设备已关闭默认同步，请取消勾选后保存。','CONFLICT');
  const parts = partition(book,tx);
  const id = 'auto_' + target.note, source = 'manual_' + target.note;
  const apply = action => parts.change(action, side, book.members.length === 2, family.change);
  try {
    const editInPlace = updating && before.kind==='expense' && await parts.hasRefunds(id);
    if (editInPlace && (!target.share || row?.kind!=='expense' || row.category!==before.category ||
        row.date.slice(0,7)!==before.date.slice(0,7)))
      throw new AppError('这笔家庭支出已关联退款，请先处理对应退款再变更月份、分类或共享范围。');
    if (updating && !editInPlace) {
      await apply({type:'remove',id,month:before.date.slice(0,7)});
      linked.delete(target.note);
    }
    if (row && target.share === true) {
      if (target.alternate && await parts.hasSource(target.alternate))
        throw new AppError('对应流水已入家庭账本，请取消同步后保存。');
      const month = row.date.slice(0,7);
      const fee=Object.values(next.tools?.moves||{}).some(m=>m.feeId===row.id);
      const tag = next.catalog?.tags?.['manual:' + row.id] || '';
      const tagPath = tag && (tag.startsWith('e:') || tag.startsWith('i:')) ? tag.slice(2) : '';
      const displayPath = fee ? '日常 / 手续费'
        : tagPath
        || (row.kind === 'income' ? '其他收入'
          : row.category === '待分类' ? '日常'
          : family.displayCategory({ kind: row.kind, category: row.category, name: row.category }));
      const trimmedPath = displayPath.slice(0, 32);
      const name = trimmedPath;
      const kind = row.kind === 'income' ? 'receipt' : row.kind;
      // A single matching rent/utilities rule can be settled without a second expense.
      parts.init();
      const fixed = kind === 'expense' ? book.rules.filter(r => r.kind === 'fixed' &&
        (r.name === name || r.name === row.category || name.endsWith(' / ' + r.name)) &&
        (r.owner === side || r.owner === 'joint') &&
        r.month <= month && (!r.until || r.until > month)) : [];
      if (fixed.length > 1) throw new AppError('同名固定开销有多项，请取消同步后在家庭账本选一项记实付。');
      // Only a note already synced by this member can become a shared parent.
      const original = next.refunds?.['manual:'+row.id];
      const note = original?.startsWith('manual:') ? original.slice(7) : target.parentNote;
      const refundOf = kind==='refund' && linked.has(note) ? 'auto_'+note : undefined;
      if(refundOf&&book.coop?.decisions?.some(d=>d.mode==='merge'&&d.ref===refundOf))
        throw new AppError('这笔原单已在家庭合并。请先撤销合并，保留收到退款的一笔。');
      if(target.requireParent&&!refundOf)throw new AppError('原订单已停止共享，请刷新。','CONFLICT');
      await apply({type:editInPlace ? 'edit' : 'add',id,source,month,name,category:trimmedPath,cents:row.cents,owner:side,payer:side,refundOf,
        kind:fixed.length ? 'payment' : kind,fixedId:fixed[0]?.id});
      linked.add(row.id);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (/^(这笔|已有|这项|请让|这个月)/.test(error.message))
      throw new AppError(error.message + ' 请核对家庭账本或取消同步。');
    throw error;
  }
  // A later edit must not silently reinstate an old merge or block a new refund.
  if(updating&&(!linked.has(target.note)||row?.kind!==before.kind||row?.category!==before.category||
      row?.cents!==before.cents||row?.date.slice(0,7)!==before.date.slice(0,7)))forgetPair(book,id);
  link.linked = [...linked];
  if (!linked.has(target.note) && link.pins) delete link.pins[target.note];
  if(target.updatePin&&link.pins)delete link.pins[target.note];
  if (target.share && row?.kind==='expense' && next.catalog?.jars?.some(j=>j.key===target.pin))
    link.pins={...link.pins,[target.note]:target.pin};
  if (target.share && target.familyPath) {
    if (!jarSync.sharedPaths(book).includes(target.familyPath))
      throw new AppError('共同钱罐已变更，请重新打开后核对。','CONFLICT');
    link.allowed=[...new Set([...(link.allowed||[]),target.familyPath])];
  }
  jarSync.project(book,side,link,next);
  const entry=target.share?row:before;
  log(book,side,!target.share?'撤回共享':updating?'更新共享流水':'共享流水',entry?.date.slice(0,7),entry?.cents);
  book.revision++;
  await parts.flush();
  await tx.put(record(book.id),book);
  await tx.put(member(scope),link);
  return preference(link);
}

function familyActions(storage, scope, budget, AppError, fast = {}) {
  const reader = fast.base || storage;
  const checkIdentity = fast.guard || (() => Promise.resolve());
  function check(value, message, code) {
    if (!value) throw new AppError(message, code);
  }
  function present(book, content) {
    const self = book.members.indexOf(scope);
    check(self >= 0, '你已不在这个家庭账本中。', 'MEMBERSHIP');
    return {
      id: book.id,
      revision: book.revision,
      self: self === 0 ? 'a' : 'b',
      paired: book.members.length === 2,
      pending: book.pending?.until > Date.now() ? book.pending.check : '',
      goal: book.goal,
      ...(book.coop&&{coop:book.coop}),...(book.events&&{events:book.events}),
      ...(book.jars && {jars:book.jars}),
      ...(book.views && {views:book.views}),
      ...content,
    };
  }
  function validated(book, action, side, paired) {
    try {
      return family.change(book, action, side, paired);
    } catch (error) {
      throw new AppError(error.message);
    }
  }
  async function operate(event, update, changing = false) {
    return storage.transaction(async (tx) => {
      const link = await tx.get(member(scope));
      if (!link?.id && !update) return null;
      check(link?.id, '尚未加入家庭账本。', 'MEMBERSHIP');
      const book = await tx.get(record(link.id));
      check(book && book.members.includes(scope), '家庭关系已变更，请刷新。', 'MEMBERSHIP');
      const parts = partition(book, tx);
      const paged = event.paged === true;
      const content = changing ? null : await parts.read(paged);
      const view = present(book, content);
      if (!update) return {...view, sync:preference(link)};
      if (changing && (link.linked || []).some(note=>'auto_'+note === event.change?.id))
        throw new AppError('请从个人手记修改已同步的记录。');
      check(book.id === event.id && book.revision === event.revision, '另一台设备刚刚更新了账本，已重新读取，请核对后再操作。', 'CONFLICT');
      book.revision++;
      const {afterRead,...extra} = await update(book, tx, view, parts) || {};
      if(changing){
        const a=event.change;
        const title={jars:'调整共同钱罐',goal:'修改目标',reviewGoal:'核对攒钱进度',add:'新增流水',edit:'修改流水',remove:'移除记录',
          coop:a.op==='sheet'?(a.rows?'更新家庭资产':'撤销资产盘点'):a.op==='role'?'设置家庭角色':a.op==='funds'?(a.channels?'分享资金月报':'撤回资金月报'):a.op==='assets'?'更新资产汇总':a.op==='duplicate'?'核对重复流水':'调整共同预留'}[a.type];
        if(typeof title==='string')log(book,view.self,title,a.month||a.from,['assets','role','funds','sheet'].includes(a.op)?null:a.cents);
      }
      const result = content || await parts.read(paged, paged && event.delta ? extra?.changed || 0 : 0);
      if (afterRead) await afterRead();
      await parts.flush();
      await tx.put(record(book.id), book);
      return book.members.includes(scope) ? { ...present(book, result), sync:preference(link), ...extra } : null;
    });
  }
  return {
    async familyGet(event = {}) {
      const guardPromise = checkIdentity();
      const linkPromise = reader.get(member(scope)).catch(err => ({ __readErr: err }));
      await guardPromise;
      const link = await linkPromise;
      if (link?.__readErr) throw link.__readErr;
      if (!link?.id) return null;
      const book = await reader.get(record(link.id));
      check(book && book.members.includes(scope), '家庭关系已变更，请刷新。', 'MEMBERSHIP');
      const paged = event.paged === true;
      const totalPages = book.pages ?? Math.ceil((book.items || []).length / SIZE);
      const totalCount = book.count ?? (book.items || []).length;
      if (paged && !book.archived && event.knownId === book.id &&
          Number.isInteger(event.knownRevision) && event.knownRevision === book.revision) {
        return {
          ...present(book, { pages: totalPages, page: 0, count: totalCount, items: [] }),
          unchanged: true,
          sync: preference(link),
        };
      }
      const parts = partition(book, reader);
      const content = await parts.read(paged);
      return { ...present(book, content), sync: preference(link) };
    },
    familyPreference(event) {
      return storage.transaction(async tx => {
        const link = await tx.get(member(scope));
        check(link?.id && link.id === event.id &&
          (typeof event.enabled === 'boolean' || typeof event.autoFunds === 'boolean'),
          '家庭已变更，请刷新。','MEMBERSHIP');
        if (typeof event.enabled === 'boolean') link.autoSync = event.enabled;
        if (typeof event.autoFunds === 'boolean') {
          link.autoFunds = event.autoFunds;
          if (!event.autoFunds) {
            const book = await tx.get(record(link.id));
            const index = book?.members.indexOf(scope) ?? -1;
            if (index >= 0 && book.coop?.live) {
              const side = index ? 'b' : 'a';
              delete book.coop.live[side];
              if (!Object.keys(book.coop.live).length) delete book.coop.live;
              book.revision++;
              await tx.put(record(book.id), book);
            }
          }
        }
        await tx.put(member(scope),link);
        return preference(link);
      });
    },
    familySyncFunds(event = {}) {
      return storage.transaction(async tx => {
        const link = await tx.get(member(scope));
        if (!link?.id || (event.id && link.id !== event.id) || link.autoFunds === false) return { synced: false };
        const book = await tx.get(record(link.id));
        const index = book?.members.indexOf(scope) ?? -1;
        if (index < 0) return { synced: false };
        const side = index ? 'b' : 'a';
        const day = event.day;
        check(typeof day === 'string' && require('./engine').CashPlan.validDay(day), '请核对资金同步日期。');
        check(Array.isArray(event.list) && event.list.length <= 100, '请核对账户列表。');
        const names = new Set();
        const list = event.list.map(({ name, balance, credit, joint, group, tier }) => {
          check(typeof name === 'string' && name.trim() && name.length <= 120 && !/[\x00-\x1f]/.test(name) &&
            !names.has(name.trim()) && Number.isSafeInteger(balance) && Math.abs(balance) <= 9999999999999 &&
            (group == null || group === 'provident') && (tier == null || ['daily', 'savings', 'provident'].includes(tier)),
            '请核对账户名称和金额。');
          names.add(name.trim());
          return { name: name.trim(), balance, ...(credit && { credit: true }), ...(joint && { joint: true }), ...(group && { group }), ...(tier && { tier }) };
        });
        const rawDebts = Array.isArray(event.debts) ? event.debts : [];
        check(rawDebts.length <= 100, '请核对外债列表。');
        const debts = rawDebts.map(({ name, kind, balance, joint }) => {
          check(typeof name === 'string' && name.trim() && name.length <= 64 && !/[\x00-\x1f]/.test(name) &&
            ['lent', 'owed'].includes(kind) && Number.isSafeInteger(balance) && balance > 0 && balance <= 9999999999999,
            '请核对外债名称和金额。');
          return { name: name.trim(), kind, balance, ...(joint && { joint: true }) };
        });
        const next = { day, list, ...(debts.length && { debts }) };
        const prev = book.coop?.live?.[side];
        if (JSON.stringify(prev) === JSON.stringify(next)) return { synced: true, changed: false, live: book.coop?.live || null };
        const live = { ...(book.coop?.live || {}), [side]: next };
        book.coop = { ...(book.coop || {}), live };
        await tx.put(record(book.id), book);
        return { synced: true, changed: true, live };
      });
    },
    async familyPage(event) {
      const guardPromise = checkIdentity();
      const linkPromise = reader.get(event.archived === true ? 'ha-' + scope : member(scope)).catch(err => ({ __readErr: err }));
      await guardPromise;
      const link = await linkPromise;
      if (link?.__readErr) throw link.__readErr;
      check(link?.id && link.id === event.id, '家庭账本已切换。', 'MEMBERSHIP');
      const book = await reader.get(record(link.id));
      check(book && (event.archived === true ? !book.members.length : book.members.includes(scope)),
        '你已不在这个家庭账本中。', 'MEMBERSHIP');
      check(book.revision === event.revision, '记录已更新，请刷新后重试。', 'CONFLICT');
      check(Number.isSafeInteger(event.page) && event.page >= 0 &&
        event.page < (book.pages ?? Math.ceil(book.items.length / SIZE)), '分页无效。');
      return partition(book, reader).read(true, event.page);
    },
    async familyCreate(event) {
      let initial = family.empty();
      const seed = event.initial || {};
      const records = seed.items || [];
      check(Array.isArray(records), '请检查家庭账本记录。');
      if(seed.coop?.sheets){
        try{initial.coop={sheets:require('./holdings').restore(seed.coop.sheets)}}
        catch{throw new AppError('请核对备份中的家庭资产日期和金额。')}
      }
      if (seed.jars) initial = validated(initial,{type:'jars',jars:seed.jars},'a',false);
      if (seed.goal) initial = validated(initial, { ...seed.goal, type: 'goal' }, 'a', false);
      for (const row of records) {
        initial = validated(initial, { ...row, type: 'add' }, 'a', false);
        if (row.until) initial = validated(initial, { type: 'remove', id: row.id, month: row.until }, 'a', false);
      }
      for(const r of seed.coop?.rules||[]){
        initial=validated(initial,{...r,type:'coop',op:'reserve',ref:r.key},'a',false);
        for(const [month,payment] of Object.entries(r.paid||{}))
          initial=validated(initial,{type:'coop',op:'payment',month,payment,ref:r.key},'a',false);
        if(r.until)initial=validated(initial,{type:'coop',op:'stop',ref:r.key,from:r.until},'a',false);
      }
      return storage.transaction(async (tx) => {
        const book = { ...initial, id: random(16), revision: 1, members: [scope] };
        check(!(await tx.get(member(scope)))?.id, '你已有家庭账本，请刷新。', 'CONFLICT');
        const parts = partition(book, tx);
        parts.init();
        const response = present(book, await parts.read(event.paged === true));
        response.sync = preference({id:book.id,rules:book.jars||[]});
        await parts.flush();
        await tx.put(member(scope), { id: book.id,rules:book.jars||[] });
        await tx.put(record(book.id), book);
        return response;
      });
    },
    familyChange(event) {
      return operate(event, async (book, tx, view, parts) => {
        try {
          if(event.change?.type==='coop'){
            const {items}=['assets','role','funds','sheet'].includes(event.change.op)?{items:[]}:await parts.read(false);
            book.coop=validated({...book,items},event.change,view.self,view.paired).coop;
            return {};
          }
          if (event.change?.type === 'jars') {
            book.jars = validated({items:[]},event.change,view.self,view.paired).jars;
            if(book.jars.some(j=>book.coop?.rules?.some(r=>r.name===j.name&&!r.until)))throw new AppError('已有同名共同预留，请勿重复安排。');
            const changes=await jarSync.rebuild(tx,book,scope,event.change.allow,AppError);
            return {sync:preference(changes.owner),afterRead:changes.flush};
          }
          const changed = await parts.change(event.change || {}, view.self, view.paired, validated);
          if(['remove','edit'].includes(event.change.type))forgetPair(book,event.change.id);
          return { changed };
        } catch (error) {
          if (error instanceof AppError) throw error;
          if (/^(这笔|家庭索引|家庭记录|请重新读取)/.test(error.message)) throw new AppError(error.message);
          throw error;
        }
      }, true);
    },
    familyPurgeBefore(event = {}) {
      const cutoffMonth = String(event.cutoffMonth || '');
      check(/^\d{4}-(0[1-9]|1[0-2])$/.test(cutoffMonth), '请提供有效的清理截止月份。');
      return storage.transaction(async (tx) => {
        const link = await tx.get(member(scope));
        if (!link?.id) return { removed: 0, done: true, sync: null };
        const book = await tx.get(record(link.id));
        if (!book || !book.members.includes(scope)) return { removed: 0, done: true, sync: null };
        const index = book.members.indexOf(scope);
        const side = index ? 'b' : 'a';
        const paired = book.members.length > 1;
        const parts = partition(book, tx);
        const { items } = await parts.read(false);
        const refundsByParent = new Map();
        for (const row of items) {
          if (row.refundOf) {
            const list = refundsByParent.get(row.refundOf) || [];
            list.push(row);
            refundsByParent.set(row.refundOf, list);
          }
        }
        const canRemove = (row) => !family.recurring(row) && row.month < cutoffMonth &&
          (!paired || row.author === side);
        const eligible = items.filter((row) => {
          if (!canRemove(row)) return false;
          if (row.kind === 'refund') return true;
          const refs = refundsByParent.get(row.id) || [];
          return refs.every(canRemove);
        });
        eligible.sort((a, b) => (a.kind === 'refund' ? 0 : 1) - (b.kind === 'refund' ? 0 : 1));
        const batch = eligible.slice(0, 15);
        if (!batch.length) return { removed: 0, done: true, sync: preference(link) };
        const removedIds = new Set();
        for (const row of batch) {
          await parts.change({ type: 'remove', id: row.id, month: row.month }, side, paired, validated);
          forgetPair(book, row.id);
          removedIds.add(row.id);
        }
        const changes = await jarSync.rebuild(tx, book, scope, [], AppError);
        if (changes.owner && Array.isArray(changes.owner.linked)) {
          changes.owner.linked = changes.owner.linked.filter((id) => !removedIds.has('auto_' + id));
          if (changes.owner.pins) {
            for (const id of Object.keys(changes.owner.pins)) {
              if (removedIds.has('auto_' + id)) delete changes.owner.pins[id];
            }
          }
          if (book.views?.[side]) {
            for (const id of removedIds) {
              delete book.views[side].own?.[id];
              delete book.views[side].joint?.[id];
            }
          }
        }
        book.revision++;
        await changes.flush();
        await parts.flush();
        await tx.put(record(book.id), book);
        return {
          removed: batch.length,
          done: eligible.length <= batch.length,
          sync: preference(changes.owner),
        };
      });
    },
    async familyInvite(event) {
      check(await budget('invite', 20), '今日生成邀请码次数已达上限。');
      return operate(event, async (book, tx) => {
        check(book.members.length === 1, '家庭已有两名成员。');
        const code = random(8).toUpperCase();
        if (book.invite && tx.remove) await tx.remove(book.invite);
        book.invite = invite(code);
        book.pending = null;
        await tx.put(book.invite, { id: book.id, until: Date.now() + 86400000 });
        return { code };
      });
    },
    async familyJoin(event) {
      check(await budget('join', 20), '今日申请次数已达上限。');
      const code = String(event.code || '').replace(/\s/g, '').toUpperCase();
      check(/^[0-9A-F]{16}$/.test(code), invalidInvite);
      const key = invite(code);
      return storage.transaction(async (tx) => {
        const ticket = await tx.get(key);
        check(ticket && ticket.until > Date.now(), invalidInvite);
        const book = await tx.get(record(ticket.id));
        check(book && book.invite === key && book.members.length === 1, invalidInvite);
        check(!(await tx.get(member(scope)))?.id, '你已有家庭账本，请先退出再加入。');
        if (event.direct === true) {
          const parts = partition(book, tx);
          const content = await parts.read(event.paged === true);
          book.members.push(scope);
          book.pending = null;
          book.invite = '';
          book.revision++;
          if (tx.remove) await tx.remove(key);
          else await tx.put(key, { until: 0 });
          const linkRecord = { id: book.id, rules: book.jars || [] };
          await tx.put(member(scope), linkRecord);
          await tx.put(record(book.id), book);
          return { joined: true, ...present(book, content), sync: preference(linkRecord) };
        }
        const challenge = String(crypto.randomInt(100000, 1000000));
        const candidate = await tx.get('u-' + scope);
        book.pending = { scope, uid: candidate?.uid || '', check: challenge, until: Date.now() + 600000 };
        book.invite = '';
        book.revision++;
        if (tx.remove) await tx.remove(key);
        else await tx.put(key, { until: 0 });
        await tx.put(record(book.id), book);
        return { check: challenge };
      });
    },
    familyApprove(event) {
      return operate(event, async (book, tx) => {
        const pending = book.pending;
        check(book.members.length === 1 && pending?.until > Date.now() && pending.check === event.check,
          '申请已失效，请重新邀请。');
        check(!(await tx.get(member(pending.scope)))?.id, '对方已经加入其他账本。');
        const candidate = await tx.get('u-' + pending.scope);
        check(!candidate?.closing && !candidate?.closed && (!pending.uid || candidate?.uid === pending.uid),
          '申请人账号已变更，请重新邀请。');
        book.members.push(pending.scope);
        book.pending = null;
        await tx.put(member(pending.scope), { id: book.id, rules:book.jars||[] });
      });
    },
    familyCancel(event) {
      return operate(event, async (book, tx) => {
        if (book.invite && tx.remove) await tx.remove(book.invite);
        book.pending = null;
        book.invite = '';
      });
    },
    async familyArchive(event = {}) {
      return storage.transaction(async (tx) => {
        const last = await tx.get('ha-' + scope);
        if (!last?.id) return null;
        const archived = await tx.get(record(last.id));
        check(archived && !archived.members.length, '没有可查看的归档。');
        return { goal: archived.goal,...(archived.coop&&{coop:archived.coop}), ...(archived.views && {views:archived.views}), ...(archived.jars && {jars:archived.jars}), ...await partition(archived, tx).read(event.paged === true),
          id: archived.id, revision: archived.revision, self: last.side, archived: true };
      });
    },
    async familyForget(event) {
      return storage.transaction(async (tx) => {
        const last = await tx.get('ha-' + scope);
        check(last?.id && last.id === event.id, '归档已变更，请重新打开。', 'CONFLICT');
        const book = await tx.get(record(last.id));
        check(book && !book.members.length, '归档已变更。');
        const rest = last.older || [];
        // Pre-v2 archives contain no ownership map. Do not delete a partner’s copy.
        if (book.readers) {
          book.readers = book.readers.filter(side => side !== last.side);
          if (book.readers.length) await tx.put(record(last.id), book);
          else {
            const ids = (book.indexes || []).map(tag => indexKey(last.id, tag));
            for (let i = 0; i < (book.pages || 0); i++) ids.push(pageKey(last.id, i));
            ids.push(record(last.id));
            for (const id of ids) await tx.remove(id);
          }
        }
        if (rest.length) await tx.put('ha-' + scope, { ...rest[0], older: rest.slice(1) });
        else await tx.remove('ha-' + scope);
        return { more: !!rest.length };
      });
    },
    familyLeave(event) {
      return operate(event, async (book, tx) => {
        const archives = [];
        for (const person of book.members) archives.push(await tx.get('ha-' + person));
        if (book.invite && tx.remove) await tx.remove(book.invite);
        book.invite = '';
        book.pending = null;
        book.readers = [];
        for (const [index, person] of book.members.entries()) {
          const prev = archives[index], side = index === 0 ? 'a' : 'b';
          const older = prev?.id ? [{ id: prev.id, side: prev.side }, ...(prev.older || [])] : [];
          book.readers.push(side);
          await tx.put(member(person), { id: '' });
          await tx.put('ha-' + person, { id: book.id, side, older });
        }
        book.members = [];
      });
    },
  };
}
module.exports = { familyActions, preference, syncNote };
