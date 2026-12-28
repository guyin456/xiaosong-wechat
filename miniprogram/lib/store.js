const { CashBills: bills } = require('./engine');
const logic = require('./plan');
const { starterFrom } = require('./personal');
const journal = require('./journal');
const { reconcile } = require('./reconcile');
const PREFIX = 'squirrel-v1-';
let catalogSync = false;
let actor = '', generation = 0, chatVersion = 0;
let active = 'device',
  connected = false,
  snapshot = null;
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
    active = /^wx-[a-f0-9]{32}$/.test(last) ? last : 'device';
    snapshot = read(active + '-profile', { profile: null, revision: 0 });
  }
  return snapshot;
}
function ledger() {
  context();
  const index = read(active + '-ledger', {});
  return Object.keys(index).flatMap((month) => read(active + '-batch-' + index[month], []));
}
function notebook() {
  context();
  return read(active + '-journal', journal.empty());
}
function checkedLedger() {
  const book = notebook();
  const result = reconcile(ledger(), book);
  require('./classification').annotate(result.rows, book.catalog);
  return result;
}
let writingNotes = false;
async function updateJournal(change, expectedRevision, expectedScope) {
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
    if (old.changes) draft.changes = { ...old.changes };
    if (old.catalog) draft.catalog = journal.mergeCatalog(old.catalog);
    const next = journal.validate(change(draft) || draft);
    let saved;
    try {
      if (connected) {
        // During the client rollout an older cloud function still syncs the base journal.
        const { catalog, ...base } = next;
        saved = await request('saveJournal', { journal:catalogSync ? next : base });
        if ((next.changes && !saved.changes) || (catalog?.icons && !saved.catalog?.icons))
          throw Object.assign(new Error('云端版本暂不支持修改，请刷新后重试。'),{code:'CONFLICT'});
        if (catalog && !saved.catalog) saved = { ...saved, catalog };
      } else saved = { ...next, revision: old.revision + 1 };
    } catch (error) {
      if (error.code === 'CONFLICT') await connect();
      throw error;
    }
    if (scope !== active) throw new Error('已保存到原账本，请重新打开。');
    write(scope + '-journal', saved);
    return saved;
  } finally { writingNotes = false; }
}
function mergeJournal(incoming) {
  if (incoming?.rows?.length || incoming?.accepted?.length || incoming?.catalog || incoming?.changes)
    return updateJournal((current) => journal.merge(current, incoming));
}
function jarChoices() {
  context();
  return read(active + '-jar-choices', {});
}
function chooseJar(key, jar) {
  const choices = jarChoices();
  if (jar) choices[key] = jar;
  else delete choices[key];
  write(active + '-jar-choices', choices);
}
function ownEntries(entries) {
  const normalized = bills.normalize({ entries, files: [] }).entries;
  return normalized;
}
let ledgerRevision = 0;
function importToken() {
  return [agentScope(), generation, ledgerRevision, notebook().revision].join('/');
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
  } catch (e) {
    for (const doc of Object.values(swap)) wx.removeStorageSync(PREFIX + active + '-batch-' + doc);
    throw e;
  }
  for (const doc of Object.values(old)) wx.removeStorageSync(PREFIX + active + '-batch-' + doc);
}
// Append only the confirmed batch. Rewriting the full year for every small
// checkpoint would make the cost grow quadratically.
function appendMigration(entries) {
  if (!entries.length) return;
  const index = read(active + '-ledger', {});
  const id = 'qing-' + require('./ui').id();
  write(active + '-batch-' + id, entries);
  try {
    write(active + '-ledger', { ...index, [id]:id });
    ledgerRevision++;
  } catch (err) {
    wx.removeStorageSync(PREFIX + active + '-batch-' + id);
    throw err;
  }
}
const migration = require('./migration').createMigration({
  owner:() => connected && active !== 'device' && actor ? active + '/' + actor + '/' + generation : '',
  load:key => read(active + '-' + key, null),
  save:(key,value) => write(active + '-' + key,value),
  remove:key => wx.removeStorageSync(PREFIX + active + '-' + key),
  keys:() => ledger().map(row => row.key),
  send:entries => request('importBills',{entries}),
  append:appendMigration,
});
async function request(action, data = {}) {
  if (!wx.cloud) throw new Error('当前微信未提供云开发，请更新微信或使用本机账本。');
  let response;
  try {
    response = await wx.cloud.callFunction({ name: 'wealth', data: { ...(actor && action !== 'session' && { actor }), ...data, action } });
  } catch {
    throw new Error('微信云账本暂时无法连接。你可以继续使用本机规划，稍后重试连接。');
  }
  const result = response.result;
  if (!result || !result.ok)
    throw Object.assign(new Error((result && result.error) || '云账本暂时无法读取。'), {
      code: result && result.code,
    });
  return result.data;
}
async function connect(enroll = false, expected = '') {
  context();
  const attempt = ++generation;
  const session = await request('session', { enroll, expected });
  if (!/^[a-f0-9]{32}$/.test(session.scope)) throw new Error('无法识别当前微信账户。');
  const scope = 'wx-' + session.scope;
  const credentials = { actor: session.uid || '' };
  const [page, notes] = await Promise.all([request('getPlan', credentials), request('getJournal', credentials)]);
  const entries = [];
  let cursor = '';
  do {
    const batch = await request('listBills', { ...credentials, cursor });
    entries.push(...batch.entries);
    if (batch.next && batch.next <= cursor) throw new Error('流水分页异常。');
    cursor = batch.next;
  } while (cursor);
  if (generation !== attempt) throw new Error('已取消本次连接。');
  const previous = { active, snapshot, connected, actor, catalogSync };
  active = scope;
  actor = credentials.actor;
  connected = true;
  try {
    if (read(scope + '-uid', '') && read(scope + '-uid', '') !== actor) purge(scope);
    saveLedger(entries);
    const localCatalog = read(scope + '-journal', {}).catalog;
    catalogSync = session.catalogSync === true;
    const cachedNotes = !notes.catalog && localCatalog ? { ...notes, catalog:localCatalog } : notes;
    write(scope + '-journal', journal.validate(cachedNotes));
    const cached = read(scope + '-profile', {});
    snapshot = { profile: page.profile, starter: starterFrom(page.starter), revision: page.revision, composer: cached.composer || '' };
    if (cached.agent?.baseRevision === page.revision) snapshot.agent = cached.agent;
    write(scope + '-profile', snapshot);
    write(scope + '-uid', actor);
    write('last-account', scope);
    chatVersion++;
  } catch (e) {
    ({ active, snapshot, connected, actor, catalogSync } = previous);
    throw e;
  }
  migration.notify();
  migration.auto();
  return session;
}
function keys() { return wx.getStorageInfoSync?.().keys || []; }
function purge(scope) {
  if (!/^wx-[0-9a-f]{32}$/.test(scope) && scope !== 'device') return;
  const prefix = PREFIX + scope + '-';
  const pending = wx.getStorageSync(prefix + 'qing-job');
  if (pending?.id && Number.isSafeInteger(pending.total))
    for (let i=0;i<pending.total;i+=require('./migration').SIZE) wx.removeStorageSync(prefix + 'qing-job-' + pending.id + '-' + i);
  wx.removeStorageSync(prefix + 'qing-job');
  const cache = Object.values(wx.getStorageSync(prefix + 'ledger') || {}).map(v => 'batch-' + v);
  for (const name of ['uid','profile','journal','ledger','jar-choices','deepseek','speech',...cache])
    wx.removeStorageSync(prefix + name);
  for (const key of keys()) if (key.startsWith(prefix)) wx.removeStorageSync(key);
  wx.removeStorageSync('squirrel-channel-' + scope);
}
function device() {
  generation++;
  chatVersion++;
  actor = '';
  active = 'device';
  connected = false;
  snapshot = read('device-profile', { profile: null, revision: 0 });
  wx.removeStorageSync(PREFIX + 'last-account');
  migration.notify();
}
function clearCloud() {
  const scope = agentScope();
  device();
  if (scope !== 'device') purge(scope);
  for (const name of keys()) if (/^(?:squirrel-v1-wx-[a-f0-9]{32}-|squirrel-channel-wx-[a-f0-9]{32}$)/.test(name))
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
  return { cloud: active !== 'device', connected, profile: snapshot.profile, starter: snapshot.starter || null, revision: snapshot.revision };
}
async function ensureOnline() {
  context();
  if (active !== 'device' && !connected) {
    const expected = active;
    await connect(false, expected.slice(3));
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
  snapshot = next;
  return next;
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
  if (migration.status() && migration.status().state !== 'done') throw new Error('小青账迁移尚未完成，请完成后再导入其他账单。');
  return importRows(incoming, onProgress, migrationOptions);
}
async function importRows(incoming, onProgress, migration) {
  context();
  await ensureOnline();
  const scope = active, pending = [];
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
      added += result.added;
      modelCount += result.modelCount || 0;
      cloudFallback ||= !!result.modelUnavailable;
    } else
      for (const e of entries)
        if (!map.has(e.key)) {
          map.set(e.key, e);
          added++;
        }
  }
  saveLedger([...map.values()]);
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
function deviceDraft() {
  context();
  const was = active;
  active = 'device';
  try {
    return { profile: read('device-profile', {}).profile, starter: read('device-profile', {}).starter || null, entries: ledger(), journal: notebook() };
  } finally {
    active = was;
  }
}
module.exports = {
  status, clearChat, clearLocal, clearCloud, chatVersion: () => chatVersion,
  speechAllowed: () => read(agentScope() + '-speech', false) === true,
  allowSpeech: value => write(agentScope() + '-speech', value === true),
  ledger,
  notebook,
  checkedLedger,
  catalogLocalOnly: () => connected && !catalogSync,
  updateJournal,
  mergeJournal,
  jarChoices,
  chooseJar,
  saveProfile,
  agentState,
  saveAgent,
  agentScope,
  aiPreferences,
  needsAssistantChoice,
  enableAssistant,
  setAI,
  composerText,
  saveComposerText,
  importEntries, importToken, migration,
  classifyNew,
  correct,
  connect,
  device,
  deviceDraft,
  request,
  ensureOnline,
};
