const { CashBills: bills, CashPlan } = require('./engine');
const logic = require('./plan');
const { starterFrom } = require('./personal');
const journal = require('./journal');
const { reconcile } = require('./reconcile');
const PREFIX = 'squirrel-v1-';
let journalVersion=0,lastSync=0;
const parts=require("./journal-parts");
let catalogSync = false, expenseCategory = false, orderSync = false;
let actor = '', generation = 0, chatVersion = 0;
// The installed Mini Program only opens verified WeChat books. Old device
// keys remain accessible to the explicit backup reader, never to a new user.
let personalOnly=false,fundsVersion=0;
function startPersonal(){
  personalOnly=true;
  clearMemo();
  if(snapshot&&active==='device')device();
  context();
}
let active = 'device',
  connected = false,
  snapshot = null,
  notebookCache = null,
  ledgerCache = null;
function clearMemo() { notebookCache = ledgerCache = null; }
function read(key, fallback) {
  if (active !== 'device' && !connected && key.startsWith(active + '-')) return fallback;
  const value = wx.getStorageSync(PREFIX + key);
  return value || fallback;
}
function write(key, value) {
  wx.setStorageSync(PREFIX + key, value);
}
function context() {
  if (!snapshot) {
    const last = read('last-account', '');
    active = /^wx-[a-f0-9]{32}$/.test(last) ? last : personalOnly?'signed-out':'device';
    snapshot = read(active + '-profile', { profile: null, revision: 0 });
  }
  return snapshot;
}
function ledger() {
  context();
  if (ledgerCache && ledgerCache.scope === active && ledgerCache.connected === connected) return ledgerCache.entries;
  const index = read(active + '-ledger', {});
  const entries = Object.keys(index).flatMap((month) => read(active + '-batch-' + index[month], []));
  if (active === 'device' || connected) ledgerCache = { scope: active, connected, entries };
  return entries;
}
function notebook() {
  context();
  if (notebookCache && notebookCache.scope === active && notebookCache.connected === connected) return notebookCache.book;
  const book=readNotes(active)||journal.empty();
  if(personalOnly&&active!=='device')book.catalog={...(book.catalog||journal.emptyCatalog()),preset:'couple'};
  const legacy=read(active+'-jar-choices',null);
  if(legacy)book.tools={...book.tools,pins:{...legacy,...book.tools?.pins}};
  if (active === 'device' || connected) notebookCache = { scope: active, connected, book };
  return book;
}
function readNotes(scope){
  const head=read(scope+'-journal',null);
  if(!head?.blocks)return head;
  return parts.join(head.blocks.map(id=>read(scope+'-jp-'+id,null)),head.revision);
}
function writeNotes(scope,book){
  const key=scope+'-journal',before=read(key,{}),old=before.blocks||[];
  const chunks=parts.split(book),blocks=[],created=[];
  const nonce=Date.now().toString(36)+Math.random().toString(36).slice(2);
  try{
    if(chunks.length>1)chunks.forEach((chunk,i)=>{
      if(old[i]&&read(scope+'-jp-'+old[i],null)===chunk)return blocks.push(old[i]);
      const id=nonce+'-'+i;
      write(scope+'-jp-'+id,chunk);
      blocks.push(id);created.push(id);
    });
    write(key,blocks.length?{revision:book.revision,blocks}:book);
  }catch(e){
    for(const id of created)wx.removeStorageSync(PREFIX+scope+'-jp-'+id);
    throw new Error('本机剩余空间不足，请释放空间并刷新后核对。');
  }
  const keep=new Set(blocks);
  for(const id of old)if(!keep.has(id))wx.removeStorageSync(PREFIX+scope+'-jp-'+id);
  if (scope === active) notebookCache = null;
}
async function saveNotes(next,old,family){
  const action=family?'saveFamilyNote':'saveJournal';
  const chunks=parts.split(next);
  const uid=actor,epoch=generation;
  if(!connected||(!uid&&chunks.length>1))throw new Error('请重新连接账本。');
  if(journalVersion!==2&&(next.tools||chunks.length>1))throw new Error('请先更新账本云服务，再保存这项修改。');
  if(!fundsVersion&&Object.values(next.tools?.moves||{}).some(m=>m.fee))
    throw new Error('请先更新账本云服务，再记录手续费。');
  if(chunks.length===1)return request(action,{fundsVersion:1,journal:next,...(family&&{family})});
  const token=Date.now().toString(36)+Math.random().toString(36).slice(2);
  const legacy=read(active+'-jar-choices',null);
  const prior=legacy||personalOnly&&readNotes(active)?.catalog?.preset!=='couple'?[]:parts.split(old),changed=[];
  chunks.forEach((part,i)=>{if(i===0||part!==prior[i])changed.push(i)});
  const upload={token,revision:next.revision,total:chunks.length,changed};
  const guard=()=>{if(!connected||actor!==uid||generation!==epoch)throw new Error('请重新打开当前账本。')};
  for(let j=0;j<changed.length;j+=3){
    guard();
    await Promise.all(changed.slice(j,j+3).map(i=>request('putJournalPart',{i,token,part:chunks[i],revision:next.revision})));
  }
  guard();
  const response=await request(action,{fundsVersion:1,upload,...(family&&{family})});
  const ack=family?response.journal:response;
  if(!ack?.committed||ack.revision!==old.revision+1)throw new Error('请刷新后确认保存结果。');
  const saved={...next,revision:ack.revision};
  return family?{...response,journal:saved}:saved;
}
async function downloadNotes(head,credentials,attempt,scope){
  if(!head?.pages)return { notes: head, fromLocal: false };
  const local=wx.getStorageSync(PREFIX+scope+'-journal');
  if(local?.blocks?.length===head.pages&&head.revision===local.revision&&
      wx.getStorageSync(PREFIX+scope+'-uid')===credentials.actor){
    try{return { notes: parts.join(local.blocks.map(id=>wx.getStorageSync(PREFIX+scope+'-jp-'+id)),head.revision), fromLocal: true }}catch{}
  }
  const chunks=[];
  for(let i=0;i<head.pages;i+=3){
    assertAttempt(attempt);
    chunks.push(...await Promise.all(Array.from({length:Math.min(3,head.pages-i)},(_,j)=>
      request('getJournalPart',{...credentials,i:i+j,revision:head.revision}))));
  }
  return { notes: parts.join(chunks,head.revision), fromLocal: false };
}
let checked = null, openedRows = null;
function checkedLedger() {
  context();
  if (checked) return checked.ledger;
  const book = notebook();
  const source = openedRows || ledger();
  const result = reconcile(source, book);
  openedRows = null;
  require('./classification').annotate(result.rows,book.catalog,book.tools);
  require('./finance-tools').labelRows(result.rows,book.tools);
  const fees=new Set(Object.values(book.tools?.moves||{}).map(m=>m.feeId).filter(Boolean));
  if(fees.size)for(const row of result.rows)if(fees.has(row.manualId))row.transferFee=true;
  require("./allocation").mark(result.rows,book.tools);
  result.household=require('./matching').review(result,familyLink(),book);
  checked = {ledger:result,saving:book.saving,count:source.length,revision:book.revision};
  return result;
}
// Cloud imports are append-only, corrections bump the bill version and
// journal edits bump its revision. Local rewrites also change the batch IDs.
let home = null;
function homeStamp(scope,uid,today,revision,count,version,index,plan,link) {
  return JSON.stringify([8,scope,uid,today,revision,count,version,index,plan,link?.id,link?.linked]);
}
function homeView(today, build) {
  context();
  if (!connected || !actor || background || syncMessage || !catalogSync) return build();
  if (home?.today === today) return home.view;
  const view=build();
  if (!checked) return view;
  home={today,view};
  try {
    const index=read(active+'-ledger',null);
    const saved=read(active+'-bill-version',null);
    if (index && saved?.uid===actor && Number.isSafeInteger(saved.version)) {
      const stamp=homeStamp(active,actor,today,checked.revision,checked.count,saved.version,index,snapshot.revision,currentFamily);
      write(active+'-home',{stamp,view});
    }
  } catch { /* A full storage quota must never prevent opening the ledger. */ }
  return view;
}
function localHomePreview(today) {
  context();
  if (connected || active === 'device' || active === 'signed-out') return null;
  try {
    const cached = wx.getStorageSync(PREFIX + active + '-home');
    const view = cached?.view;
    if (!view || typeof view.netValue !== 'string' || !Array.isArray(view.recent)) return null;
    const month = today.slice(0, 7);
    if (view.month === month) return { ...view, today, isCurrent: true };
    return {
      ...view,
      today,
      month,
      isCurrent: true,
      monthName: today.slice(0, 4) + ' 年 ' + Number(today.slice(5, 7)) + ' 月',
      net: '¥0',
      netValue: '0',
      income: '¥0',
      balance: '¥0',
      recent: [],
      recentCount: 0,
      recentPages: 0,
      recentPage: 0,
      recentNet: '',
      hasMonth: false,
    };
  } catch { return null; }
}
// This is only called after WeChat confirmed BOTH account identifiers.
// Reveal the matching totals before the batch reads, keeping every record
// action locked until all pages have passed the existing integrity checks.
function verifiedHome(scope,uid,info,index) {
  if (!Number.isSafeInteger(info.count) || !Number.isSafeInteger(info.version) ||
      !Number.isSafeInteger(info.notes?.revision)) return null;
  const today=CashPlan.today();
  const stamp=homeStamp(scope,uid,today,info.notes.revision,info.count,info.version,index,info.page?.revision,info.family);
  const cached=wx.getStorageSync(PREFIX+scope+'-home');
  const view=cached?.view;
  return cached?.stamp===stamp && view?.today===today && view.month===today.slice(0,7) &&
    Array.isArray(view.recent) && [view.netValue,view.income,view.balance].every(v=>typeof v==='string')
    ? {today,view} : null;
}
let writingNotes = false, currentFamily = null, familySnapshot = null, lastFundsStamp = '', lastFamilyLive = null, fundsLiveSeq = 0;
function removeFamilyCache(scope) {
  if (!scope || scope === 'device' || scope === 'signed-out') return;
  try {
    const key = PREFIX + scope + '-family';
    const old = wx.getStorageSync(key);
    if (Array.isArray(old?.blockIds)) {
      for (const id of old.blockIds) wx.removeStorageSync(PREFIX + scope + '-fp-' + id);
    }
    wx.removeStorageSync(key);
  } catch {}
}
function writeFamilyCache(scope, uid, book) {
  if (!scope || !uid || scope === 'device' || !book?.id || book.archived || !Array.isArray(book.blocks)) return;
  const key = PREFIX + scope + '-family';
  const created = [];
  try {
    const old = wx.getStorageSync(key);
    const oldIds = Array.isArray(old?.blockIds) ? old.blockIds : [];
    const blockIds = [];
    const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const count = Array.isArray(book.items) ? book.items.length : (book.count || 0);
    const canReuseBlocks = old?.uid === uid && old?.id === book.id && old?.revision === book.revision &&
      old?.count === count && oldIds.length === book.blocks.length;
    for (let i = 0; i < book.blocks.length; i++) {
      if (canReuseBlocks && oldIds[i] && Array.isArray(wx.getStorageSync(PREFIX + scope + '-fp-' + oldIds[i]))) {
        blockIds.push(oldIds[i]);
        continue;
      }
      const id = nonce + '-' + i;
      wx.setStorageSync(PREFIX + scope + '-fp-' + id, book.blocks[i]);
      blockIds.push(id);
      created.push(id);
    }
    wx.setStorageSync(key, {
      v: 1, uid, id: book.id, revision: book.revision, self: book.self, paired: !!book.paired,
      pending: book.pending || '', goal: book.goal || null,
      ...(book.coop && { coop: book.coop }), ...(book.events && { events: book.events }),
      ...(book.jars && { jars: book.jars }), ...(book.views && { views: book.views }),
      pages: book.blocks.length, count: Array.isArray(book.items) ? book.items.length : (book.count || 0),
      ...(book.sync && { sync: book.sync }), blockIds,
    });
    const keep = new Set(blockIds);
    for (const id of oldIds) if (!keep.has(id)) wx.removeStorageSync(PREFIX + scope + '-fp-' + id);
  } catch {
    for (const id of created) wx.removeStorageSync(PREFIX + scope + '-fp-' + id);
  }
}
function readFamilyCache(scope, uid, familyId) {
  if (!scope || !uid || !familyId || scope === 'device') return null;
  try {
    const saved = wx.getStorageSync(PREFIX + scope + '-family');
    if (!saved || saved.v !== 1 || saved.uid !== uid || saved.id !== familyId ||
        !Number.isInteger(saved.revision) || !Array.isArray(saved.blockIds) ||
        saved.blockIds.length !== saved.pages) return null;
    const blocks = [];
    for (const id of saved.blockIds) {
      const part = wx.getStorageSync(PREFIX + scope + '-fp-' + id);
      if (!Array.isArray(part)) return null;
      blocks.push(part);
    }
    const items = blocks.flat();
    if (items.length !== saved.count) return null;
    return {
      id: saved.id, revision: saved.revision, self: saved.self, paired: !!saved.paired,
      pending: saved.pending || '', goal: saved.goal || null,
      ...(saved.coop && { coop: saved.coop }), ...(saved.events && { events: saved.events }),
      ...(saved.jars && { jars: saved.jars }), ...(saved.views && { views: saved.views }),
      pages: saved.pages, page: 0, count: saved.count,
      ...(saved.sync && { sync: saved.sync }), blocks, items,
    };
  } catch { return null; }
}
function cachedFamily() {
  if (!connected || !currentFamily?.id) return null;
  if (familySnapshot && familySnapshot.id === currentFamily.id) return familySnapshot;
  if (actor && active !== 'device') {
    const diskBook = readFamilyCache(active, actor, currentFamily.id);
    if (diskBook) {
      familySnapshot = diskBook;
      return familySnapshot;
    }
  }
  return null;
}
function cacheFamily(book,owner) {
  if (connected && owner === active && !book.archived && book.blocks && book.id === currentFamily?.id) {
    const same = familySnapshot && familySnapshot.id === book.id &&
      familySnapshot.revision === book.revision &&
      familySnapshot.blocks === book.blocks &&
      JSON.stringify(familySnapshot.coop) === JSON.stringify(book.coop) &&
      JSON.stringify(familySnapshot.sync) === JSON.stringify(book.sync);
    familySnapshot = book;
    if (!same && actor && owner !== 'device') writeFamilyCache(owner, actor, book);
  }
}
function familyLink() { return connected ? currentFamily : null; }
function rememberFamily(link, owner) {
  if (connected && owner === active) {
    if(JSON.stringify(currentFamily)!==JSON.stringify(link)) { home=checked=null; lastFundsStamp=''; }
    currentFamily = link || null;
    if (!link || link.id !== familySnapshot?.id) {
      familySnapshot = null;
      if (!link || link.id !== lastFamilyLive?.id) lastFamilyLive = null;
      if (!link) removeFamilyCache(owner);
    }
  }
}
const hasFunds = book => Object.keys(book.tools?.accounts || {}).length || Object.keys(book.tools?.debts || {}).length;
let fundsQueue = Promise.resolve(), fundsPending = 0;
function syncFamilyFunds(force = false, clearLast = false) {
  // A slow response to an earlier switch must not overwrite a newer balance.
  const scope = active, familyId = currentFamily?.id;
  const exec = () => {
    if (scope !== active || familyId !== currentFamily?.id) return Promise.resolve(false);
    return publishFamilyFunds(force, clearLast);
  };
  const job = fundsPending > 0 ? fundsQueue.then(exec) : exec();
  fundsPending++;
  fundsQueue = job.catch(() => {}).finally(() => { fundsPending--; });
  return job;
}
async function publishFamilyFunds(force,clearLast) {
  context();
  if (!connected || !currentFamily?.id || currentFamily.autoFunds === false || active === 'device') return false;
  const book = notebook();
  if (!hasFunds(book) && !clearLast) return false;
  const today = CashPlan.today();
  const finance = require('./finance-tools');
  const report = finance.balances(book.tools, checkedLedger().rows, today);
  const list = report.list.filter(a => !a.exclude).map(a => ({
    name: a.name, balance: a.balance, tier: finance.accountTier(a),
    ...(a.credit && { credit: true }), ...(a.joint && { joint: true }), ...(a.group && { group: a.group }),
  }));
  const debts = (report.debts || []).filter(d => d.balance > 0 && !d.exclude).map(({ name, kind, balance, joint }) =>
    ({ name, kind, balance, ...(joint && { joint: true }) }));
  const stamp = JSON.stringify([active, currentFamily.id, today, list, debts]);
  if (!force && stamp === lastFundsStamp) return false;
  const scope = active, familyId = currentFamily.id;
  const res = await request('familySyncFunds', { id: familyId, day: today, list, debts });
  if (scope === active && currentFamily?.id === familyId && res?.synced) {
    lastFundsStamp = stamp;
    if (res.changed) {
      if (res.live) {
        lastFamilyLive = { id: familyId, live: res.live };
        fundsLiveSeq++;
      }
      if (res.live && familySnapshot && familySnapshot.id === familyId) {
        familySnapshot = { ...familySnapshot, coop: { ...(familySnapshot.coop || {}), live: res.live } };
        if (actor && scope !== 'device') writeFamilyCache(scope, actor, familySnapshot);
      } else {
        familySnapshot = null;
      }
    }
  }
  return !!res?.changed;
}
async function updateJournal(change, expectedRevision, expectedScope, family) {
  if (writingNotes) throw new Error('正在保存，请稍候。');
  writingNotes = true;
  try {
    const scope = agentScope();
    await ensureOnline();
    const old = notebook();
    if (active !== scope || (expectedScope && expectedScope !== scope) ||
        (expectedRevision != null && expectedRevision !== old.revision))
      throw new Error('账本有更新，请返回后重新核对。');
    const draft = { revision: old.revision, rows: old.rows.map((row) => ({ ...row })), accepted: [...old.accepted] };
    if(old.tools) draft.tools=JSON.parse(JSON.stringify(old.tools));
    if (old.saving) draft.saving={...old.saving,reviews:{...old.saving.reviews}};
    if (old.refunds) draft.refunds = { ...old.refunds };
    if (old.changes) draft.changes = { ...old.changes };
    if (old.catalog) draft.catalog = journal.mergeCatalog(old.catalog);
    const next = journal.validate(change(draft) || draft);
    let saved;
    try {
      if (family) {
        if (!connected || currentFamily?.id !== family.id) throw new Error('家庭已变更，请重新打开记账页。');
        const result = await saveNotes(next,old,family);
        rememberFamily(result.family,scope);
        familySnapshot=null;
        removeFamilyCache(scope);
        saved = result.journal;
      } else if (connected) {
        // During the client rollout an older cloud function still syncs the base journal.
        const { catalog, ...base } = next;
        saved = await saveNotes(catalogSync ? next : base,old);
        if ((next.changes && !saved.changes) || (catalog?.icons && !saved.catalog?.icons))
          throw Object.assign(new Error('云端版本暂不支持修改，请刷新后重试。'),{code:'CONFLICT'});
        if (catalog && !saved.catalog) saved = { ...saved, catalog };
      } else saved = { ...next, revision: old.revision + 1 };
      if (next.catalog?.order && !saved.catalog?.order) {
        if (orderSync) throw Object.assign(new Error('分类顺序未同步，请刷新后重试。'),{code:'CONFLICT'});
        saved={...saved,catalog:{...(saved.catalog || next.catalog),order:next.catalog.order}};
      }
      if (next.saving && !saved.saving)
        throw Object.assign(new Error('存钱计划尚未同步，请刷新后重试。'),{code:'CONFLICT'});
      if (next.refunds && !saved.refunds)
        throw Object.assign(new Error('云端暂不支持退款关联，请刷新后重试。'),{code:'CONFLICT'});
      if (next.catalog?.jars && !saved.catalog?.jars)
        throw Object.assign(new Error('云端暂不支持钱罐关联，请刷新后重试。'),{code:'CONFLICT'});
    } catch (error) {
      if (error.code === 'CONFLICT' || error.code === 'MEMBERSHIP') await connect(false,scope.slice(3));
      throw error;
    }
    if (scope !== active) throw new Error('已保存到原账本，请重新打开。');
    writeNotes(scope,saved);
    if(saved.tools?.pins)wx.removeStorageSync(PREFIX+scope+'-jar-choices');
    if(connected)lastSync=Date.now();
    home = checked = null;
    if (connected && currentFamily?.id && currentFamily.autoFunds !== false && (hasFunds(saved) || hasFunds(old))) {
      syncFamilyFunds(false,!hasFunds(saved)).catch(() => {});
    }
    return saved;
  } finally { writingNotes = false; }
}
function mergeJournal(incoming) {
  if (incoming?.tools || incoming?.rows?.length || incoming?.accepted?.length || incoming?.catalog || incoming?.saving || incoming?.changes || incoming?.refunds)
    return updateJournal((current) => journal.merge(current, incoming));
}
function failedDraft(data){
  const scope=agentScope();
  if(scope!=='device'&&!connected)return null;
  const k=scope+'-entry-draft';
  if(data===null)wx.removeStorageSync(PREFIX+k);
  else if(data)write(k,data);
  return read(k,null);
}
function jarChoices() {
  context();
  return {...notebook().tools?.pins};
}
async function setJar(key,jar,expected,scope){
  const match=checkedLedger().rows.find(r=>r.key===key);
  if(!match)throw new Error('请刷新流水。');
  const id=match.manualId,link=familyLink();
  const target=id&&link?.linked.includes(id)?{id:link.id,note:id,share:true,pin:jar||'',updatePin:true}:undefined;
  return updateJournal(draft=>{
    const set=require('./finance-tools').set;
    set(draft,'pins',key,null);
    set(draft,'pins',id?'manual:'+id:key,jar||null);
  },expected,scope,target);
}
function chooseJar(key, jar) {
  return setJar(key,jar,notebook().revision,agentScope());
}
function ownEntries(entries) {
  const normalized = bills.normalize({ entries, files: [] }).entries;
  return normalized;
}
let ledgerRevision = 0;
function importToken(revision = notebook().revision) {
  return [agentScope(), generation, ledgerRevision, revision].join('/');
}
function saveLedger(entries) {
  const old = read(active + '-ledger', {}),
    groups = {};
  for (const entry of entries) {
    const m = entry.date.slice(0, 7);
    (groups[m] || (groups[m] = [])).push(entry);
  }
  const swap = {},
    nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  try {
    for (const month of Object.keys(groups)) {
      const parts = groups[month];
      for (let i = 0; i < parts.length; i += 120) {
        const key = month + '-' + i / 120,
          doc = nonce + '-' + key;
        swap[key] = doc;
        write(active + '-batch-' + doc, parts.slice(i, i + 120));
      }
    }
    write(active + '-ledger', swap);
    ledgerRevision++;
    home = checked = openedRows = null;
    ledgerCache = (active === 'device' || connected) ? { scope: active, connected, entries: entries.slice() } : null;
  } catch (e) {
    for (const doc of Object.values(swap)) wx.removeStorageSync(PREFIX + active + '-batch-' + doc);
    throw e;
  }
  for (const doc of Object.values(old)) wx.removeStorageSync(PREFIX + active + '-batch-' + doc);
}
// Append only the confirmed batch. Rewriting the full year for every small
// checkpoint would make the cost grow quadratically.
// A local receipt records only source IDs explicitly acknowledged as NEW.
// Rollback is a reversible journal correction, never deletion of the source file.
function rememberImport(batch,added,offset=0){
  if(!added.length)return;
  try{
    const old=read(active+'-last-import',null);
    const head=old?.batch===batch?old:{batch,blocks:[]};
    const id='receipt-'+batch+'-'+offset;
    write(active+'-'+id,added);
    if(!head.blocks.includes(id))head.blocks.push(id);
    write(active+'-last-import',head);
    if(old&&old.batch!==batch)for(const key of old.blocks)wx.removeStorageSync(PREFIX+active+'-'+key);
  }catch{} // A receipt must not cancel the successful import.
}
function reversible(){
  const head=read(agentScope()+'-last-import',null);
  if(!head||['running','waiting','paused'].includes(migration.status()?.state))return [];
  const keys=new Set(head.blocks.flatMap(id=>read(active+'-'+id,[])));
  const book=notebook(),locked=new Set([...book.accepted,...Object.values(book.refunds||{})]);
  const all=checkedLedger().rows;
  return all.filter(r=>keys.has(r.key)&&!r.manualId&&!r.chosenKind&&!r.chosenCategory&&!locked.has(r.key)&&
    !book.changes?.[r.key]&&!book.catalog?.tags?.[r.key]&&!book.tools?.pins?.[r.key]&&!book.refunds?.[r.key]&&
    !book.tools?.expenses?.[r.key]&&!book.tools?.bindings?.[r.key]&&!r.returnedCents&&!r.refundOf).map(r=>r.key);
}
function appendMigration(entries,added,batch,offset) {
  if (!entries.length) return;
  const index = read(active + '-ledger', {});
  const id = 'qing-' + require('./ui').id();
  write(active + '-batch-' + id, entries);
  try {
    write(active + '-ledger', { ...index, [id]:id });
    rememberImport(batch,added,offset);
    ledgerRevision++;
    home = checked = openedRows = null;
    ledgerCache = null;
  } catch (err) {
    wx.removeStorageSync(PREFIX + active + '-batch-' + id);
    throw err;
  }
}
const migration = require('./migration').createMigration({
  owner:() => connected && !background && !syncMessage && active !== 'device' && actor ? active + '/' + actor + '/' + generation : '',
  load:key => read(active + '-' + key, null),
  save:(key,value) => write(active + '-' + key,value),
  remove:key => wx.removeStorageSync(PREFIX + active + '-' + key),
  keys:() => ledger().map(row => row.key),
  send:entries => request('importBills',{entries}),
  append:appendMigration,
});
async function request(action, data = {}) {
  if (!wx.cloud) throw new Error('当前微信未提供云开发，请更新微信并重新连接。');
  let response;
  try {
    response = await wx.cloud.callFunction({ name: 'wealth', data: { ...(actor && action !== 'session' && { actor }), ...data, action } });
  } catch {
    throw Object.assign(new Error('暂时无法连接账本，请检查网络后重试。'), {code:'NETWORK'});
  }
  const result = response.result;
  if (!result || !result.ok)
    throw Object.assign(new Error((result && result.error) || '云账本暂时无法读取。'), {
      code: result && result.code,
    });
  return result.data;
}
let background = null, reconnecting = null, syncMessage = '';
const syncListeners = new Set();
const previewListeners = new Set();
function watchSync(fn,preview) {
  if (preview) previewListeners.add(preview);
  syncListeners.add(fn);
  return () => {
    syncListeners.delete(fn);
    if (preview) previewListeners.delete(preview);
  };
}
function syncChanged() {
  for (const listener of syncListeners) {
    try { listener(); } catch { /* a closed page cannot interrupt a sync */ }
  }
}
const validAttempt = attempt => generation === attempt;
function assertAttempt(attempt) {
  if (!validAttempt(attempt)) throw new Error('已取消本次连接。');
}
async function downloadBills(credentials, attempt, minimum) {
  const entries = [];
  let cursor = '';
  do {
    assertAttempt(attempt);
    const batch = await request('listBills', { ...credentials, cursor, bundle:true });
    if (!Array.isArray(batch.entries) || (batch.next && batch.next <= cursor))
      throw new Error('流水分页异常。');
    entries.push(...batch.entries);
    cursor = batch.next;
  } while (cursor);
  assertAttempt(attempt);
  if (entries.length < minimum) throw new Error('未取回全部流水，请下拉重试。');
  return entries;
}
// Called only AFTER session verifies the expected WeChat scope. The random
// account id also has to match, including after closing and reopening a book.
function readBatch(key) {
  if (!wx.getStorage) return wx.getStorageSync(key);
  return new Promise(resolve => wx.getStorage({
    key, success:res=>resolve(res.data), fail:()=>resolve(null),
  }));
}
async function verifiedCache(scope, uid, info, attempt, preview) {
  if (!info || !uid || wx.getStorageSync(PREFIX + scope + '-uid') !== uid) return null;
  try {
    const index = wx.getStorageSync(PREFIX + scope + '-ledger');
    if (!index || typeof index !== 'object') return null;
    let summary=null;
    if (preview) {
      try { summary=verifiedHome(scope,uid,info,index); } catch { /* optional cache */ }
      if (summary) {
        const {netValue,income,balance}=summary.view;
        for (const listener of previewListeners) {
          try { listener({netValue,income,balance}); } catch { /* closed page */ }
        }
      }
    }
    const entries = [], byKey = new Map();
    // Keep the JS thread available for the keypad while a year's worth of
    // bills crosses the storage bridge. Preserve page order and bound fan-out.
    const ids = Object.values(index);
    for (let i=0; i<ids.length; i+=6) {
      assertAttempt(attempt);
      const pages = await Promise.all(ids.slice(i,i+6).map(id=>readBatch(PREFIX + scope + '-batch-' + id)));
      assertAttempt(attempt);
      for (const rows of pages) {
        if (!Array.isArray(rows) || !rows.length) return null;
        for (const row of rows) {
          if (!row?.key || byKey.has(row.key) || !row.date || !Number.isSafeInteger(row.cents)) return null;
          byKey.set(row.key,row);
          entries.push(row);
        }
      }
    }
    const saved = wx.getStorageSync(PREFIX + scope + '-bill-version'); // Written only after a complete sync.
    const gap = info.version - saved?.version;
    const stale = {entries,current:false};
    if (info.count !== entries.length || saved?.uid !== uid ||
        !Number.isSafeInteger(gap) || gap < 0 || !Array.isArray(info.changes) || gap > info.changes.length) return stale;
    const updates = gap ? info.changes.slice(-gap) : [];
    if (updates.some(change => !byKey.has(change.key))) return stale;
    for (const change of updates) {
      const row = byKey.get(change.key);
      row.category = change.category;
      for (const field of ['chosenKind','chosenCategory']) {
        if (change[field]) row[field] = change[field];
        else delete row[field];
      }
    }
    return {entries,current:true,dirty:gap > 0,summary:gap ? null : summary};
  } catch { return null; }
}
function installBills(entries, info, dirty) {
  if (dirty) saveLedger(entries);
  // Don't certify legacy downloads or a changing data set as up to date.
  if (!info || info.count !== entries.length || !Number.isSafeInteger(info.version)) {
    wx.removeStorageSync(PREFIX + active + '-bill-version');
  } else if (dirty) {
    write(active + '-bill-version',{uid:actor,version:info.version});
  }
  home = checked = null;
  openedRows = entries;
  ledgerCache = (active === 'device' || connected) ? { scope: active, connected, entries } : null;
}
async function refreshInBackground(credentials,attempt,info,minimum) {
  try {
    const entries = await downloadBills(credentials,attempt,minimum);
    assertAttempt(attempt);
    installBills(entries,info,true);
    lastSync=Date.now();
  } catch (err) {
    if (!validAttempt(attempt)) return;
    if (['AUTH','CLOSED','CLOSING'].includes(err.code)) {
      connected = false;
      actor = '';
      home = checked = openedRows = null;
      clearMemo();
      snapshot = {profile:null,revision:0};
      syncMessage = '请重新验证微信身份。';
    } else syncMessage = '显示上次同步的流水，下拉重试';
  } finally {
    if (validAttempt(attempt)) {
      background = null;
      syncChanged();
      migration.notify();
      if (connected && !syncMessage) migration.auto();
    }
  }
}
async function waitForBills() {
  if (background) await background;
  if (syncMessage) throw new Error(syncMessage);
}
async function connect(enroll = false, expected = '', forceDownload = false) {
  context();
  const attempt = ++generation;
  background = null;
  syncMessage = '';
  let session;
  try {
    session = await request('session', { enroll, expected, sync:1, journalVersion:2 });
  } catch (err) {
    if (['AUTH', 'CLOSED', 'CLOSING'].includes(err.code) && active !== 'device' && active !== 'signed-out') {
      try { wx.removeStorageSync(PREFIX + active + '-home'); } catch {}
    }
    throw err;
  }
  assertAttempt(attempt);
  if (!/^[a-f0-9]{32}$/.test(session.scope) || (expected && expected !== session.scope))
    throw new Error('无法识别当前微信账户。');
  const scope = 'wx-' + session.scope;
  const credentials = { actor: session.uid || '' };
  const info = session.startup;
  const [page, header] = info ? [info.page,info.notes] :
    await Promise.all([request('getPlan', credentials), request('getJournal', {...credentials,paged:true})]);
  const [notesRes, cache] = await Promise.all([
    downloadNotes(header, credentials, attempt, scope),
    verifiedCache(scope, credentials.actor, info, attempt,
      !connected && active === scope && !!expected && session.catalogSync === true),
  ]);
  const { notes, fromLocal } = notesRes;
  assertAttempt(attempt);
  const minimum = info && Number.isSafeInteger(info.count) ? info.count : Math.max(cache?.entries.length || 0, info?.count || 0);
  const defer = !!(!forceDownload && expected && cache?.entries.length && !cache.current);
  const reuse = cache?.current || defer;
  const entries = reuse ? cache.entries : info?.count === 0 && !minimum ? [] : await downloadBills(credentials,attempt,minimum);
  assertAttempt(attempt);
  const previous = { active, snapshot, connected, actor, catalogSync };
  active = scope;
  actor = credentials.actor;
  connected = true;
  home = checked = openedRows = null;
  clearMemo();
  try {
    const priorUid = read(scope + '-uid', '');
    if (priorUid && priorUid !== actor) purge(scope);
    let priorNotes = null;
    if (fromLocal && priorUid === actor) priorNotes = notes;
    else { try{priorNotes=readNotes(scope)}catch{priorNotes=null} }
    const localCatalog = priorNotes?.catalog;
    catalogSync = session.catalogSync === true;
    let cachedNotes = !notes.catalog && localCatalog ? { ...notes, catalog:localCatalog } : notes;
    if (notes.catalog && !notes.catalog.order && localCatalog?.order)
      cachedNotes={...notes,catalog:{...notes.catalog,order:localCatalog.order}};
    const validated = fromLocal && cachedNotes === notes ? notes : journal.validate(cachedNotes);
    const cached = read(scope + '-profile', {});
    snapshot = { profile: page.profile, starter: starterFrom(page.starter), revision: page.revision, composer: cached.composer || '' };
    if (cached.agent?.baseRevision === page.revision) snapshot.agent = cached.agent;
    if (defer) {
      openedRows = entries;
      ledgerCache = { scope: active, connected: true, entries };
    } else installBills(entries,info,!reuse || cache.dirty);
    if (cache?.summary) home=cache.summary;
    const notesUnchanged = priorNotes && priorUid === actor && info && cachedNotes === notes &&
      (fromLocal || (priorNotes.revision > 0 && priorNotes.revision === validated.revision));
    if (!notesUnchanged && (!priorNotes || priorNotes.revision !== validated.revision || !info ||
        JSON.stringify(priorNotes) !== JSON.stringify(validated))) writeNotes(scope,validated);
    if (JSON.stringify(cached) !== JSON.stringify(snapshot)) write(scope + '-profile',snapshot);
    if (priorUid !== actor) write(scope + '-uid',actor);
    if (read('last-account','') !== scope) write('last-account',scope);
    familySnapshot = null;
    currentFamily = info?.family || null;
    if (!currentFamily) removeFamilyCache(scope);
    expenseCategory=session.expenseCategory===true;
    orderSync=session.categoryOrder===true;
    journalVersion=session.journalVersion||0;
    fundsVersion=session.fundsVersion||0;
    lastSync=defer?0:Date.now();
    chatVersion++;
  } catch (e) {
    ({ active, snapshot, connected, actor, catalogSync } = previous);
    home = checked = openedRows = null;
    clearMemo();
    throw e;
  }
  if (defer) background = refreshInBackground(credentials,attempt,info,minimum);
  migration.notify();
  if (!defer) migration.auto();
  return session;
}
function keys() { return wx.getStorageInfoSync?.().keys || []; }
function purge(scope) {
  if (!/^wx-[0-9a-f]{32}$/.test(scope) && scope !== 'device') return;
  clearMemo();
  const prefix = PREFIX + scope + '-';
  const pending = wx.getStorageSync(prefix + 'qing-job');
  if (pending?.id && Number.isSafeInteger(pending.total))
    for (let i=0;i<pending.total;i+=require('./migration').SIZE) wx.removeStorageSync(prefix + 'qing-job-' + pending.id + '-' + i);
  wx.removeStorageSync(prefix + 'qing-job');
  const cache = Object.values(wx.getStorageSync(prefix + 'ledger') || {}).map(v => 'batch-' + v);
  for (const name of ['uid','profile','journal','ledger','bill-version','home','jar-choices','deepseek','speech',...cache])
    wx.removeStorageSync(prefix + name);
  for (const key of keys()) if (key.startsWith(prefix)) wx.removeStorageSync(key);
  wx.removeStorageSync('squirrel-channel-' + scope);
  wx.removeStorageSync('squirrel-wallet-' + scope);
}
function device() {
  currentFamily = familySnapshot = lastFamilyLive = null;
  background = reconnecting = home = checked = openedRows = null;
  clearMemo();
  syncMessage = '';
  generation++;
  chatVersion++;
  actor = '';
  active = personalOnly?'signed-out':'device';
  connected = false;
  fundsVersion=0;
  snapshot = read(active+'-profile', { profile: null, revision: 0 });
  wx.removeStorageSync(PREFIX + 'last-account');
  migration.notify();
}
function clearCloud() {
  const scope = agentScope();
  device();
  if (scope !== 'device') purge(scope);
  for (const name of keys()) if (/^(?:squirrel-v1-wx-[a-f0-9]{32}-|squirrel-(?:channel|wallet)-wx-[a-f0-9]{32}$)/.test(name))
    wx.removeStorageSync(name);
}
function clearLocal() {
  purge('device');
  if (active === 'device') device();
}
function clearChat() {
  context();
  if (active !== 'device' && !connected) throw new Error('请先连接微信账本。');
  const next = { profile: snapshot.profile, starter: snapshot.starter || null, revision: snapshot.revision, composer: '' };
  write(active + '-profile', next);
  snapshot = next;
  chatVersion++;
}
function status() {
  context();
  return { cloud: active !== 'device', signedOut:active==='signed-out',personalOnly,connected, syncing:!!background, syncMessage, profile: snapshot.profile, starter: snapshot.starter || null, revision: snapshot.revision };
}
async function ensureOnline() {
  context();
  if(active==='signed-out')throw Error('请先连接微信，打开个人账本。');
  if (active !== 'device' && !connected) {
    const expected = active;
    if (!reconnecting || reconnecting.scope !== expected) {
      const pending = {scope:expected,promise:connect(false,expected.slice(3))};
      reconnecting = pending;
      pending.promise.finally(() => { if (reconnecting === pending) reconnecting = null; }).catch(()=>{});
    }
    await reconnecting.promise;
    if (active !== expected) throw new Error('微信账户已切换，请重新打开页面。');
  }
}
async function saveProfile(profile, expected, starter = null) {
  context();
  await ensureOnline();
  const scope = active;
  const current = snapshot.revision;
  if (expected != null && expected !== current) throw new Error('规划已更新，请返回重新打开设置。');
  const payload = { profile: logic.normalizedProfile(profile), starter: profile ? null : starterFrom(starter) };
  let next = { ...payload, revision: current + 1 };
  if (connected) next = await request('savePlan', { ...payload, revision: current });
  if (scope !== active) throw new Error('账本已切换。');
  next = { ...next, composer: snapshot.composer || '' };
  write(active + '-profile', next);
  if(snapshot.revision!==next.revision)home=null;
  snapshot = next;
  return next;
}
// Receipts only update the local conversation. No plan revision or network
// write is needed after the journal transaction has already committed.
function saveReceipt(agent,submitted) {
  context();
  if (active!=='device' && !connected) throw new Error('请先连接账本。');
  const composer=snapshot.composer===submitted ? '' : snapshot.composer || '';
  const next={...snapshot,agent:{...agent,baseRevision:snapshot.revision},composer};
  write(active+'-profile',next);
  snapshot=next;
}
function agentState() {
  context();
  return snapshot.agent || null;
}
async function saveAgent(profile, agent, expected, expectedScope, submittedText, version = chatVersion, partial = undefined) {
  if (version !== chatVersion) throw new Error('会话已重置。');
  context();
  const scope = active;
  if (expectedScope !== scope) throw new Error('账本已切换，请重新发送。');
  await ensureOnline();
  if (scope !== active || snapshot.revision !== expected) throw new Error('规划已更新，请重新发送这句话。');
  const revision = expected + 1;
  const normalized = logic.normalizedProfile(profile);
  const starter = normalized ? null : starterFrom(partial === undefined ? snapshot.starter : partial);
  let next = { profile: normalized, starter, revision };
  if (connected && JSON.stringify(snapshot.profile) === JSON.stringify(normalized) &&
      JSON.stringify(snapshot.starter || null) === JSON.stringify(starter)) next.revision = expected;
  else if (connected) next = await request('savePlan', { profile: normalized, starter, revision: expected });
  if (scope !== active) throw new Error('账本已切换。');
  if (version !== chatVersion) throw new Error('会话已重置，请重新连接。');
  const composer = snapshot.composer || '';
  next = {
    ...next,
    agent: { ...agent, baseRevision: next.revision },
    composer: composer === submittedText ? '' : composer,
  };
  write(scope + '-profile', next);
  if(snapshot.revision!==next.revision)home=null;
  snapshot = next;
  return next;
}
function agentScope() {
  context();
  return active;
}
function aiPreferences() {
  if (typeof wx.getStorageSync !== 'function') return { chat: false, classify: false };
  const prefs = read(agentScope() + '-deepseek', {});
  return { chat: prefs.chat === true, classify: prefs.classify === true,
    planning: prefs.chat === true && prefs.planning === true,
    memory: !!(prefs.chat && prefs.memory && prefs.epoch), epoch: prefs.epoch || '' };
}
function needsAssistantChoice() {
  const scope = agentScope();
  // The absence of a choice differs from an explicit "off", including old installs.
  return (scope === 'device' || connected) && !read(scope + '-deepseek', null);
}
function enableAssistant() {
  const scope = agentScope();
  if (scope !== 'device' && !connected) throw new Error('请先连接微信账本。');
  // Commit all three permissions together. Never reuse previously stored turns.
  write(scope + '-deepseek', { ...aiPreferences(), chat:true, planning:true, memory:true,
    epoch:require('./ui').id() });
}
function setAI(feature, enabled) {
  if (!['chat', 'classify', 'memory', 'planning'].includes(feature)) throw new Error('请选择要启用的功能。');
  const prefs = { ...aiPreferences(), [feature]: enabled === true };
  if (!prefs.chat) { prefs.memory = false; prefs.planning = false; }
  if (!prefs.memory) prefs.epoch = '';
  else if (feature === 'memory' || feature === 'planning') prefs.epoch = require('./ui').id();
  write(agentScope() + '-deepseek', prefs);
}
function composerText(scope) {
  const value = (scope === agentScope() ? snapshot : read(scope + '-profile', {})).composer;
  return typeof value === 'string' ? value : '';
}
function saveComposerText(scope, text) {
  if (scope !== agentScope() || (scope !== 'device' && !connected)) return;
  const current = scope === agentScope() ? snapshot : read(scope + '-profile', { profile: null, revision: 0 });
  if ((current.composer || '') === text) return;
  const next = { ...current, composer: text };
  write(scope + '-profile', next);
  if (scope === active) snapshot = next;
}
async function classifyNew(keys, scope, onProgress) {
  const result = { entries: [], unavailable: false };
  if (!connected || scope !== active || !aiPreferences().classify) return result;
  for (let i = 0; i < keys.length; i += 10) {
    if (scope !== active || !connected || !aiPreferences().classify) break;
    try {
      onProgress?.(i / 10 + 1, Math.ceil(keys.length / 10));
      const reply = await request('classifyBills', { keys: keys.slice(i, i + 10), useAI: true });
      if (reply.unavailable) { result.unavailable = true; break; }
      result.entries.push(...reply.entries);
    } catch { result.unavailable = true; break; }
  }
  return result;
}
async function importEntries(incoming, onProgress, migrationOptions) {
  await ensureOnline();
  await waitForBills();
  if (migration.status() && migration.status().state !== 'done') throw new Error('上次导入尚未完成，请完成后再导入其他账单。');
  return importRows(incoming, onProgress, migrationOptions);
}
async function importRows(incoming, onProgress, migration) {
  context();
  await ensureOnline();
  const scope = active, pending = [], fresh=[];
  const guard = () => {
    if (migration && migration.token !== importToken()) throw new Error('账本有更新，请重新选择文件预览。');
  };
  guard();
  const seen = ledger(),
    map = new Map(seen.map((e) => [e.key, e]));
  let added = 0,
    modelCount = 0,
    cloudFallback = false;
  const clean = ownEntries(incoming);
  if (migration && clean.length !== incoming.length) throw new Error('有效笔数有变化，请重新预览。');
  if (incoming.length && !clean.length) throw new Error('未读到可确认的账单流水。');
  for (let i = 0; i < clean.length; i += 60) {
    const entries = clean.slice(i, i + 60);
    if (migration && connected) migration.progress?.(i, clean.length);
    if (connected) {
      const result = await request('importBills', { entries });
      guard();
      if (scope !== active) throw new Error('账本已切换，请重新打开。');
      pending.push(...(result.pendingKeys || []));
      for (const e of result.entries) map.set(e.key, e);
      fresh.push(...(result.addedKeys||[]));
      added += result.added;
      modelCount += result.modelCount || 0;
      cloudFallback ||= !!result.modelUnavailable;
    } else
      for (const e of entries)
        if (!map.has(e.key)) {
          map.set(e.key, e);
          fresh.push(e.key);
          added++;
        }
  }
  saveLedger([...map.values()]);
  if(fresh.length){
    const batch=require('./ui').id();
    for(let i=0;i<fresh.length;i+=1000)rememberImport(batch,fresh.slice(i,i+1000),i);
  }
  if (!migration && pending.length) {
    const ai = await classifyNew(pending, scope, onProgress);
    if (scope !== active) throw new Error('账本已切换，请重新打开。');
    if (ai.entries.length) {
      const updated = new Map(ai.entries.map((e) => [e.key, e.category]));
      saveLedger(ledger().map((e) => updated.has(e.key) && !e.chosenCategory ? { ...e, category: updated.get(e.key) } : e));
      modelCount += updated.size;
    }
    cloudFallback ||= ai.unavailable;
  }
  return { added, duplicates: incoming.length - added, modelCount, cloudFallback };
}
async function correct(key, field, value) {
  if (!['chosenKind', 'chosenCategory'].includes(field)) throw new Error('无效的修改。');
  await ensureOnline();
  await waitForBills();
  const scope = active;
  const version = generation;
  const book = notebook();
  if (field === 'chosenKind' && book.changes?.[key]?.date) {
    const original = ledger().find(e => e.key === key);
    if (!original || (value && !bills.kinds.includes(value))) throw new Error('请检查收支用途。');
    return updateJournal(draft => {
      draft.changes[key] = {...draft.changes[key],kind:value || original.chosenKind || original.kind};
    },book.revision,agentScope());
  }
  const saved = connected ? await request('correct', { key, field, value }) : null;
  if (scope !== active || version !== generation) throw new Error('账本已切换。');
  const entries = ledger(), e = entries.find(row => row.key === key);
  if (!e) throw new Error('找不到这笔交易。');
  if (saved) Object.assign(e,saved);
  if (value) e[field] = value;
  else delete e[field];
  saveLedger(entries);
}
function countBefore(cutoff = '2027-01-01') {
  context();
  const rawBills = ledger().filter((e) => e.date < cutoff);
  const book = notebook();
  const manual = book.rows.filter((r) => r.date < cutoff);
  const moves = Object.values(book.tools?.moves || {}).filter((m) => m.day < cutoff);
  const trash = Object.values(book.tools?.trash || {}).filter((t) => t?.row?.date < cutoff);
  return {
    total: rawBills.length + manual.length + moves.length + trash.length,
    bills: rawBills.length,
    manual: manual.length,
    moves: moves.length,
    trash: trash.length,
  };
}
function dayBefore(date) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
async function purgeBefore(cutoff = '2027-01-01', onProgress) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(cutoff))
    throw new Error('请提供有效的清理日期。');
  await ensureOnline();
  await waitForBills();
  const scope = agentScope();
  const before = notebook();
  const rawBills = ledger();
  const allRows = checkedLedger().rows;
  const finance = require('./finance-tools');
  const prevDay = dayBefore(cutoff);
  const preSnap = Object.keys(before.tools?.accounts || {}).length
    ? finance.balances(before.tools, allRows, prevDay) : null;
  const foldedOpenings = new Map();
  if (preSnap) {
    for (const acc of preSnap.list) {
      if (acc.day < cutoff) foldedOpenings.set(acc.id, acc.balance);
    }
  }
  const oldBillKeys = new Set(rawBills.filter((r) => r.date < cutoff).map((r) => r.key));
  const oldRowIds = new Set(before.rows.filter((r) => r.date < cutoff).map((r) => r.id));
  const oldKeys = new Set([...oldBillKeys, ...[...oldRowIds].map((id) => 'manual:' + id)]);
  const preservedRefundBindings = new Map();
  for (const row of allRows) {
    if (row.date >= cutoff && row.reportKind === 'refund' && row.refundOf && oldKeys.has(row.refundOf) && row.fundId) {
      preservedRefundBindings.set(row.manualId ? 'manual:' + row.manualId : row.key, row.fundId);
    }
  }
  const hasJournalChanges = oldRowIds.size > 0 || foldedOpenings.size > 0 ||
    before.accepted.some((k) => oldKeys.has(k)) ||
    Object.keys(before.changes || {}).some((k) => oldKeys.has(k)) ||
    Object.entries(before.refunds || {}).some(([k, v]) => oldKeys.has(k) || oldKeys.has(v)) ||
    Object.keys(before.catalog?.tags || {}).some((k) => oldKeys.has(k)) ||
    Object.values(before.tools?.moves || {}).some((m) => m.day < cutoff) ||
    Object.values(before.tools?.trash || {}).some((t) => t?.row?.date < cutoff) ||
    ['bindings', 'pins', 'expenses', 'original', 'dismissed'].some((f) =>
      Object.keys(before.tools?.[f] || {}).some((k) => oldKeys.has(k)));
  if (hasJournalChanges) {
    onProgress?.('正在保留当前余额并清理手记…');
    await updateJournal((draft) => {
      if (draft.tools?.accounts) {
        for (const [id, acc] of Object.entries(draft.tools.accounts)) {
          if (acc.day < cutoff) {
            if (foldedOpenings.has(id)) acc.opening = foldedOpenings.get(id);
            acc.day = cutoff;
            if (acc.asOf && acc.asOf < cutoff) acc.asOf = cutoff;
          }
        }
      }
      if (draft.tools?.adjusts) {
        for (const [id, adj] of Object.entries(draft.tools.adjusts)) {
          if (adj.day < cutoff) delete draft.tools.adjusts[id];
        }
      }
      if (draft.tools?.moves) {
        for (const [id, move] of Object.entries(draft.tools.moves)) {
          if (move.day < cutoff) {
            if (move.feeId) oldRowIds.add(move.feeId);
            delete draft.tools.moves[id];
          }
        }
      }
      for (const id of oldRowIds) oldKeys.add('manual:' + id);
      draft.rows = draft.rows.filter((r) => r.date >= cutoff && !oldRowIds.has(r.id));
      draft.accepted = draft.accepted.filter((k) => !oldKeys.has(k));
      if (draft.changes) {
        for (const k of Object.keys(draft.changes)) if (oldKeys.has(k)) delete draft.changes[k];
      }
      if (draft.refunds) {
        for (const [k, v] of Object.entries(draft.refunds)) {
          if (oldKeys.has(k) || oldKeys.has(v)) delete draft.refunds[k];
        }
      }
      if (draft.catalog?.tags) {
        for (const k of Object.keys(draft.catalog.tags)) if (oldKeys.has(k)) delete draft.catalog.tags[k];
      }
      for (const mapName of ['bindings', 'pins', 'expenses', 'original', 'dismissed']) {
        const map = draft.tools?.[mapName];
        if (!map) continue;
        for (const k of Object.keys(map)) if (oldKeys.has(k)) delete map[k];
      }
      for (const [k, fundId] of preservedRefundBindings) {
        if (draft.tools?.accounts?.[fundId] && !draft.tools.bindings?.[k]) {
          finance.set(draft, 'bindings', k, fundId);
        }
      }
      if (draft.tools?.trash) {
        for (const [k, item] of Object.entries(draft.tools.trash)) {
          if (oldKeys.has(k) || item?.row?.date < cutoff) delete draft.tools.trash[k];
        }
      }
    }, before.revision, scope);
  }
  let removedBills = 0, removedFamily = 0;
  if (connected) {
    if (currentFamily?.id) {
      let done = false, round = 0;
      while (!done) {
        onProgress?.('正在清理家庭账本历史记录（第 ' + (++round) + ' 批）…');
        const res = await request('familyPurgeBefore', { cutoffMonth: cutoff.slice(0, 7) });
        if (scope !== agentScope()) throw new Error('账本已切换。');
        removedFamily += res.removed || 0;
        if (res.sync !== undefined) rememberFamily(res.sync, scope);
        familySnapshot = null;
        removeFamilyCache(scope);
        done = res.done !== false;
      }
    }
    let cursor = '', batch = 0;
    while (true) {
      onProgress?.('正在清理历史账单（第 ' + (++batch) + ' 批）…');
      const res = await request('purgeBillsBefore', { cutoff, cursor });
      if (scope !== agentScope()) throw new Error('账本已切换。');
      removedBills += res.removed || 0;
      if (res.done || !res.next) break;
      if (res.next <= cursor) throw new Error('清理进度异常，请重试。');
      cursor = res.next;
    }
    const planState = status();
    if (planState.profile || planState.starter) {
      onProgress?.('正在清理旧版预算残留…');
      await saveProfile(null, planState.revision, null).catch(() => {});
    }
    wx.removeStorageSync(PREFIX + active + '-last-import');
    wx.removeStorageSync(PREFIX + active + '-bill-version');
    onProgress?.('正在重新同步账本…');
    await connect(false, active.slice(3), true);
    if (currentFamily?.id && currentFamily.autoFunds !== false) {
      syncFamilyFunds(true).catch(() => {});
    }
  } else {
    const remaining = rawBills.filter((r) => r.date >= cutoff);
    removedBills = rawBills.length - remaining.length;
    saveLedger(remaining);
    const planState = status();
    if (planState.profile || planState.starter) {
      await saveProfile(null, planState.revision, null).catch(() => {});
    }
  }
  return { removedBills, removedManual: oldRowIds.size, removedFamily };
}
function deviceDraft() {
  context();
  const was = active, savedNotes = notebookCache, savedLedger = ledgerCache;
  active = 'device';
  notebookCache = ledgerCache = null;
  try {
    return { profile: read('device-profile', {}).profile, starter: read('device-profile', {}).starter || null, entries: ledger(), journal: notebook() };
  } finally {
    active = was;
    notebookCache = savedNotes;
    ledgerCache = savedLedger;
  }
}
module.exports = {
  startPersonal,status, clearChat, clearLocal, clearCloud, chatVersion: () => chatVersion,
  speechAllowed: () => read(agentScope() + '-speech', false) === true,
  allowSpeech: value => write(agentScope() + '-speech', value === true),
  ledger,
  notebook,
  checkedLedger, homeView, localHomePreview,
  savingGoal: () => checked ? checked.saving : notebook().saving,
  catalogLocalOnly: () => connected && !catalogSync,
  orderLocalOnly: () => connected && !orderSync,
  canSuggestCategory: () => connected && expenseCategory,
  updateJournal, familyLink, rememberFamily, cachedFamily, cacheFamily, syncFamilyFunds,
  familyLiveSeq: () => fundsLiveSeq,
  latestFamilyLive: (id) => (connected && id && lastFamilyLive?.id === id ? lastFamilyLive.live : null),
  mergeJournal,
  failedDraft, lastSync:()=>connected?lastSync:0,
  jarChoices,
  chooseJar, setJar,
  saveProfile,
  agentState,
  saveAgent,
  agentScope,
  aiPreferences,
  needsAssistantChoice,
  enableAssistant,
  setAI,
  composerText,
  saveComposerText, saveReceipt,
  importEntries, importToken, migration,reversible,
  countBefore, purgeBefore,
  classifyNew,
  correct,
  connect,
  device,
  deviceDraft,
  request,
  ensureOnline, waitForBills, watchSync,
};
