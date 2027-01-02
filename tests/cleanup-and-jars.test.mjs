import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { service, APPID } = require('../cloudfunctions/wealth/service');
const jars = require('../miniprogram/lib/jars');
const jarRules = require('../miniprogram/lib/jar-rules');
const finance = require('../miniprogram/lib/finance-tools');
const config = require('../miniprogram/config');

const tap = (dataset = {}) => ({ currentTarget: { dataset } });
const clone = (v) => structuredClone(v);

function cloudFixture(t) {
  const db = new Map();
  const storage = {
    async get(id) { return db.has(id) ? clone(db.get(id)) : null; },
    async put(id, doc) { db.set(id, clone(doc)); },
    async remove(id) { db.delete(id); },
    async transaction(work) { return work(storage); },
    async countBills(prefix) {
      let n = 0;
      for (const k of db.keys()) if (k.startsWith(prefix)) n++;
      return n;
    },
    async range(prefix, cursor, limit) {
      const lower = prefix + cursor;
      return [...db.keys()]
        .filter((k) => k > lower && k < prefix + '~')
        .sort()
        .slice(0, limit)
        .map((k) => ({ _id: k, ...clone(db.get(k)) }));
    },
  };
  const disk = new Map();
  const prevEnv = config.cloudEnv;
  config.cloudEnv = 'test-env';
  let currentUser = 'user-a';
  const api = (user = currentUser, actor = '', action = '') => service(storage, APPID, user, {}, actor, action);
  const nav = [];
  let pageDef;
  globalThis.wx = {
    getStorageSync: (k) => disk.get(k),
    setStorageSync: (k, v) => disk.set(k, clone(v)),
    removeStorageSync: (k) => disk.delete(k),
    navigateTo: (o) => { nav.push(o.url); o.success?.({ eventChannel: { emit() {} } }); },
    redirectTo: (o) => { nav.push(o.url); },
    navigateBack: () => {},
    showToast: () => {},
    showModal: (o) => o.success?.({ confirm: true }),
    setNavigationBarTitle: () => {},
    pageScrollTo: () => {},
    cloud: {
      async callFunction({ data }) {
        try {
          const actions = api(currentUser, data.actor, data.action);
          return { result: { ok: true, data: await actions[data.action](data) } };
        } catch (e) {
          return { result: { ok: false, code: e.code || 'ERROR', error: e.message } };
        }
      },
    },
  };
  globalThis.Page = (def) => { pageDef = def; };
  t.after(() => {
    config.cloudEnv = prevEnv;
    delete globalThis.wx;
    delete globalThis.Page;
    for (const k of Object.keys(require.cache)) {
      if (k.includes('/miniprogram/')) delete require.cache[k];
    }
  });
  const loadStore = () => {
    for (const k of Object.keys(require.cache)) {
      if (k.includes('/miniprogram/lib/store.js')) delete require.cache[k];
    }
    return require('../miniprogram/lib/store');
  };
  const open = (path, query = {}) => {
    const resolved = require.resolve('../miniprogram/' + path);
    delete require.cache[resolved];
    require(resolved);
    const p = {
      ...pageDef,
      data: clone(pageDef.data),
      setData(patch, cb) { Object.assign(this.data, patch); cb?.(); },
      getOpenerEventChannel() { return null; },
    };
    p.onLoad?.(query);
    p.onShow?.();
    return p;
  };
  return {
    db, disk, nav, api, loadStore, open,
    setUser(u) { currentUser = u; },
  };
}

test('tapping any jar opens edit mode instead of bookkeeping, and no add-entry link exists in overview', async (t) => {
  const f = cloudFixture(t);
  const store = f.loadStore();
  await store.connect(true);
  await store.updateJournal((book) => {
    book.catalog = {
      ...(book.catalog || { added: [], hidden: [], tags: {} }),
      preset: 'couple',
      jars: [{ key: 'custom-meal', name: '日常餐食', cents: 150000, paths: ['餐饮'] }],
    };
  });
  const page = f.open('pages/overview/index', { month: '2027-01' });
  const jar = page.data.jars.monthly[0];
  assert.equal(jar.count, 0);
  // Tapping an empty jar edits it and NEVER navigates to entry.
  page.openJar(tap({ key: jar.key, count: 0 }));
  assert.equal(page.data.jarEdit.key, jar.key);
  assert.equal(page.data.jarEdit.name, '日常餐食');
  assert.equal(f.nav.length, 0);
  const wxml = readFileSync(new URL('../miniprogram/pages/overview/index.wxml', import.meta.url), 'utf8');
  assert.doesNotMatch(wxml, /＋ 记账|add-jar|living-rest|和小松做计划/);
});

test('adding a new jar automatically associates historical records across couple/legacy aliases and family books', async (t) => {
  const f = cloudFixture(t);
  const store = f.loadStore();
  await store.connect(true);
  // Record historical expenses BEFORE creating any jar.
  await store.importEntries([
    { key: 'wechat:old-rent', source: 'wechat', date: '2027-01-05', time: '09:00:00', cents: 300000, kind: 'expense', category: '房租', merchant: '房东' },
    { key: 'wechat:old-taxi', source: 'wechat', date: '2027-01-06', time: '10:00:00', cents: 4500, kind: 'expense', category: '交通出行', merchant: '滴滴' },
    { key: 'wechat:old-express', source: 'wechat', date: '2027-01-07', time: '11:00:00', cents: 1200, kind: 'expense', category: '日用购物', merchant: '顺丰' },
  ]);
  await store.updateJournal((book) => {
    book.catalog = { ...(book.catalog || { added: [], hidden: [], tags: {} }), preset: 'couple' };
    book.catalog.tags['wechat:old-express'] = 'e:日常 / 快递';
    book.rows.push({ id: 'mfood01', date: '2027-01-02', kind: 'expense', channel: 'wechat', note: '午餐', cents: 3500, category: '餐饮' });
    book.catalog.tags['manual:mfood01'] = 'e:餐饮 / 工作日午餐';
  });
  // Create jars AFTER historical records already exist.
  const page = f.open('pages/overview/index', { month: '2027-01' });
  page.editJar(tap({}));
  page.jarCadence(tap({ cadence: 'quarter' }));
  page.jarInput({ ...tap({ field: 'name' }), detail: { value: '季付房租' } });
  page.jarInput({ ...tap({ field: 'amount' }), detail: { value: '9000' } });
  page.jarPick(tap({ path: '住宿 / 房租' }));
  await page.saveJar();
  assert.equal(page.data.error, '');
  page.editJar(tap({}));
  page.jarInput({ ...tap({ field: 'name' }), detail: { value: '通勤交通' } });
  page.jarInput({ ...tap({ field: 'amount' }), detail: { value: '500' } });
  page.jarPick(tap({ path: '交通' }));
  await page.saveJar();
  page.editJar(tap({}));
  page.jarInput({ ...tap({ field: 'name' }), detail: { value: '购物' } });
  page.jarInput({ ...tap({ field: 'amount' }), detail: { value: '1000' } });
  page.jarPick(tap({ path: '购物' }));
  await page.saveJar();

  const rentJar = page.data.jars.monthly.find((j) => j.name === '季付房租');
  const taxiJar = page.data.jars.monthly.find((j) => j.name === '通勤交通');
  const shopJar = page.data.jars.monthly.find((j) => j.name === '购物');
  // Historical legacy '房租' matches '住宿 / 房租', legacy '交通出行' matches '交通',
  // while '日常 / 快递' does NOT falsely fall into '购物'.
  assert.equal(rentJar.spent, '¥3,000');
  assert.equal(rentJar.count, 1);
  assert.equal(taxiJar.spent, '¥45');
  assert.equal(taxiJar.count, 1);
  assert.equal(shopJar.spent, '¥0');
  assert.equal(shopJar.count, 0);

  // Family shared jar matches historical direct & synced subcategory entries.
  const famBook = {
    self: 'a',
    jars: [{ key: 'custom-f1', name: '家庭出行', cents: 100000, paths: ['交通'] }],
    items: [
      { id: 'direct1', kind: 'expense', month: '2027-01', cents: 8800, owner: 'joint', payer: 'a', author: 'a', name: '打车', category: '交通 / 打车' },
      { id: 'direct2', kind: 'expense', month: '2027-01', cents: 2200, owner: 'joint', payer: 'b', author: 'b', name: '地铁', category: '交通出行 / 地铁' },
    ],
  };
  const { summary } = jars.household(famBook, '2027-01');
  assert.equal(summary.monthly[0].spent, '¥110');
  assert.equal(summary.monthly[0].count, 2);
  assert.equal(summary.otherCount, 0);
});

test('purgeBefore deletes pre-2027 personal bills, manual rows, family rows and stale 6000 plan while preserving 2027+ records and exact balances', async (t) => {
  const f = cloudFixture(t);
  const store = f.loadStore();
  await store.connect(true);
  // Seed legacy 6000 budget in cloud plan.
  const engine = require('../miniprogram/lib/engine');
  const legacyPlan = engine.CashAdvice.profileFromFacts({ basis: 'net', pay: 20000, cash: 50000, start: '2026-11-01', spend: 6000 });
  await store.saveProfile(legacyPlan, 0);
  // Create family book and pair with user-b.
  const created = await f.api('user-a').familyCreate({});
  const { code } = await f.api('user-a').familyInvite({ id: created.id, revision: created.revision });
  await f.api('user-b').session({ enroll: true });
  const join = await f.api('user-b').familyJoin({ code });
  const curFam = await f.api('user-a').familyGet({});
  await f.api('user-a').familyApprove({ id: curFam.id, revision: curFam.revision, check: join.check });
  await store.connect();

  // Set up two accounts starting in 2026 with opening 1000.00 / 0.00 yuan.
  await store.updateJournal((book) => {
    book.tools = {
      ...(book.tools || {}),
      accounts: {
        card: { name: '招行', channel: 'bank', opening: 100000, day: '2026-01-01', asOf: '2026-01-01', tier: 'daily' },
        wxpay: { name: '微信', channel: 'wechat', opening: 0, day: '2026-01-01', asOf: '2026-01-01', tier: 'daily' },
      },
      moves: {
        mv2026aa: { day: '2026-06-15', from: 'card', to: 'wxpay', cents: 10000 },
      },
    };
    book.rows.push(
      { id: 'm2026aa1', date: '2026-10-10', kind: 'expense', channel: 'bank', note: '旧晚餐', cents: 20000, category: '餐饮' },
      { id: 'm2027aa1', date: '2027-01-01', kind: 'expense', channel: 'bank', note: '元旦餐', cents: 15000, category: '餐饮' },
    );
  });
  await store.importEntries([
    { key: 'cmb:2026bill1', source: 'cmb', date: '2026-11-11', time: '12:00:00', cents: 30000, kind: 'income', category: '其他', merchant: '报销' },
    { key: 'cmb:2027bill1', source: 'cmb', date: '2027-01-02', time: '12:00:00', cents: 5000, kind: 'expense', category: '餐饮', merchant: '咖啡' },
  ]);
  // Add pre-2027 and 2027 family items by both user-a and user-b.
  let fam = await f.api('user-a').familyGet({});
  fam = await f.api('user-a').familyChange({
    id: fam.id, revision: fam.revision,
    change: { type: 'add', id: 'f2026aa1', kind: 'expense', month: '2026-11', cents: 12000, owner: 'joint', payer: 'a', name: '旧共同', category: '餐饮' },
  });
  fam = await f.api('user-a').familyChange({
    id: fam.id, revision: fam.revision,
    change: { type: 'add', id: 'f2027aa1', kind: 'expense', month: '2027-01', cents: 8000, owner: 'joint', payer: 'a', name: '新共同', category: '餐饮' },
  });
  fam = await f.api('user-b').familyChange({
    id: fam.id, revision: fam.revision,
    change: { type: 'add', id: 'f2026bb1', kind: 'expense', month: '2026-11', cents: 6000, owner: 'joint', payer: 'b', name: '对方旧账', category: '餐饮' },
  });

  // Check balances BEFORE purge:
  // card: 1000 - 100 (move out) - 200 (m2026aa1) + 300 (2026bill1) - 150 (m2027aa1) - 50 (2027bill1) = 800.00 (80000 cents).
  // wxpay: 0 + 100 (move in) = 100.00 (10000 cents).
  const beforeSnap = finance.balances(store.notebook().tools, store.checkedLedger().rows, '2027-01-02').list;
  assert.equal(beforeSnap.find((a) => a.id === 'card').balance, 80000);
  assert.equal(beforeSnap.find((a) => a.id === 'wxpay').balance, 10000);
  assert.equal(store.countBefore('2027-01-01').total, 3); // 1 bill + 1 manual + 1 move

  const res = await store.purgeBefore('2027-01-01');
  assert.equal(res.removedBills, 1);
  assert.equal(res.removedManual, 1);
  assert.equal(res.removedFamily, 1);
  assert.equal(store.countBefore('2027-01-01').total, 0);

  // Verify 2027+ records kept and pre-2027 removed.
  assert.deepEqual(store.ledger().map((r) => r.key), ['cmb:2027bill1']);
  assert.deepEqual(store.notebook().rows.map((r) => r.id), ['m2027aa1']);
  assert.equal(Object.keys(store.notebook().tools.moves || {}).length, 0);
  // Stale 6000 plan was cleared.
  assert.equal(store.status().profile, null);
  assert.equal(store.status().starter, null);
  // Current account balances are preserved to the exact cent!
  const card = store.notebook().tools.accounts.card;
  const wxpay = store.notebook().tools.accounts.wxpay;
  assert.equal(card.day, '2027-01-01');
  assert.equal(card.opening, 100000); // 1000 - 100 - 200 + 300 = 1000.00 at end of 2026
  assert.equal(wxpay.day, '2027-01-01');
  assert.equal(wxpay.opening, 10000); // 0 + 100 = 100.00 at end of 2026
  const afterSnap = finance.balances(store.notebook().tools, store.checkedLedger().rows, '2027-01-02').list;
  assert.equal(afterSnap.find((a) => a.id === 'card').balance, 80000);
  assert.equal(afterSnap.find((a) => a.id === 'wxpay').balance, 10000);

  // Family: user-a's 2026 item removed, user-a's 2027 item & user-b's 2026 item preserved!
  const famAfter = await f.api('user-a').familyGet({});
  assert.deepEqual(famAfter.items.map((x) => x.id).sort(), ['f2026bb1', 'f2027aa1']);

  // Another reconnect succeeds cleanly after bill count shrank (no "未取回全部流水" error).
  const second = f.loadStore();
  await second.connect(true);
  assert.deepEqual(second.ledger().map((r) => r.key), ['cmb:2027bill1']);
});

test('assistant entry points only exist on home page; entry and statements shortcuts are removed', () => {
  const homeWxml = readFileSync(new URL('../miniprogram/pages/home/index.wxml', import.meta.url), 'utf8');
  const entryWxml = readFileSync(new URL('../miniprogram/pages/entry/index.wxml', import.meta.url), 'utf8');
  const statsWxml = readFileSync(new URL('../miniprogram/statements/index.wxml', import.meta.url), 'utf8');
  const overviewWxml = readFileSync(new URL('../miniprogram/pages/overview/index.wxml', import.meta.url), 'utf8');
  const assistantWxml = readFileSync(new URL('../miniprogram/pages/assistant/index.wxml', import.meta.url), 'utf8');
  assert.match(homeWxml, /data-to="assistant"/);
  assert.doesNotMatch(entryWxml, /一句话记账|sayEntry/);
  assert.doesNotMatch(statsWxml, /让小松分析这个月|askReport/);
  assert.doesNotMatch(overviewWxml, /和小松做计划|调整规划/);
  assert.doesNotMatch(assistantWxml, /openReceipts|截图 \/ 多笔/);
  assert.ok(jarRules.select([{ key: 'k', paths: ['住宿 / 房租'] }], '住房水电 / 房租', '房租'));
});

test('family page switches cleanly between bills, report and assets views and filters bills by member', async (t) => {
  const f = cloudFixture(t);
  const store = f.loadStore();
  await store.connect(true);
  const created = await f.api('user-a').familyCreate({});
  const { code } = await f.api('user-a').familyInvite({ id: created.id, revision: created.revision });
  await f.api('user-b').session({ enroll: true });
  const join = await f.api('user-b').familyJoin({ code });
  let fam = await f.api('user-a').familyGet({});
  await f.api('user-a').familyApprove({ id: fam.id, revision: fam.revision, check: join.check });
  fam = await f.api('user-a').familyGet({});
  fam = await f.api('user-a').familyChange({
    id: fam.id, revision: fam.revision,
    change: { type: 'add', id: 'fexp0001', kind: 'expense', month: '2027-01', cents: 12000, owner: 'joint', payer: 'a', name: '午餐', category: '餐饮 / 工作日午餐' },
  });
  fam = await f.api('user-b').familyChange({
    id: fam.id, revision: fam.revision,
    change: { type: 'add', id: 'fexp0002', kind: 'expense', month: '2027-01', cents: 8000, owner: 'joint', payer: 'b', name: '买菜', category: '购物 / 日常用品' },
  });
  await store.connect();
  const page = f.open('pages/family/index', { month: '2027-01' });
  await page.read();
  assert.equal(page.data.viewTab, 'bills');
  assert.equal(page.data.rows.length, 2);
  page.pickDetailWho(tap({ who: 'a' }));
  assert.equal(page.data.rows.length, 1);
  assert.equal(page.data.rows[0].ownerSide, 'self');
  page.pickDetailWho(tap({ who: 'b' }));
  assert.equal(page.data.rows.length, 1);
  assert.equal(page.data.rows[0].ownerSide, 'partner');
  page.pickDetailWho(tap({ who: 'all' }));
  assert.equal(page.data.rows.length, 2);
  page.switchViewTab(tap({ view: 'report' }));
  assert.equal(page.data.viewTab, 'report');
  assert.equal(page.data.whoExpense, '¥200');
  assert.ok(page.data.spendCategories.every((c) => typeof c.icon === 'string' && c.icon.length > 0));
  page.switchViewTab(tap({ view: 'assets' }));
  assert.equal(page.data.viewTab, 'assets');
});

test('overview hides hero summary and month picker, and member-jar expenses are excluded from family unassigned bucket', () => {
  const overviewWxml = readFileSync(new URL('../miniprogram/pages/overview/index.wxml', import.meta.url), 'utf8');
  assert.doesNotMatch(overviewWxml, /jar-hero|monthChange|账单支出|钱罐总额度|共同钱罐额度/);
  assert.match(overviewWxml, /未归入钱罐/);

  const familyBook = {
    id: 'fam-member-other',
    self: 'a',
    paired: true,
    jars: [{ key: 'custom-food', name: '共同餐饮', cents: 200000, cadence: 'month', paths: ['餐饮'] }],
    views: {
      a: {
        jars: [{ key: 'custom-hobby', name: '老公数码', cents: 100000, cadence: 'month', paths: ['购物'] }],
        own: { e_member1: 'custom-hobby' },
        joint: {},
      },
    },
    items: [
      { id: 'e_common1', kind: 'expense', month: '2027-01', cents: 5000, name: '晚餐', category: '餐饮', owner: 'joint', payer: 'a', author: 'a' },
      { id: 'e_member1', kind: 'expense', month: '2027-01', cents: 12000, name: '键盘', category: '购物', owner: 'a', payer: 'a', author: 'a' },
      { id: 'e_other1', kind: 'expense', month: '2027-01', cents: 3000, name: '打车', category: '交通', owner: 'joint', payer: 'b', author: 'b' },
    ],
  };
  const { summary, details } = jars.household(familyBook, '2027-01');
  assert.equal(summary.monthly[0].spent, '¥50');
  assert.equal(summary.members[0].spent, '¥120');
  // e_member1 is already in a member jar, so only e_other1 (¥30) remains unassigned!
  assert.equal(summary.otherCount, 1);
  assert.equal(summary.other, '¥30');
  assert.deepEqual(details.get('other').map((r) => r.id), ['e_other1']);
});

test('family assets and personal assets support group and member folding with expand-all toggle', async (t) => {
  const f = cloudFixture(t);
  const store = f.loadStore();
  await store.connect(true);
  await store.updateJournal((draft) => {
    draft.tools = {
      accounts: {
        card: { day: '2027-01-01', opening: 100000, channel: 'bank', name: '工资卡' },
        yeb: { day: '2027-01-01', opening: 200000, channel: '', name: '余额宝' },
      },
    };
  });
  const assets = f.open('statements/assets', { month: '2027-01' });
  await assets.onLoad({ month: '2027-01' });
  assert.equal(!!assets.data.collapsedGroups.daily, false);
  assets.toggleGroup(tap({ group: 'daily' }));
  assert.equal(assets.data.collapsedGroups.daily, true);
  assets.toggleGroup(tap({ group: 'daily' }));
  assert.equal(assets.data.collapsedGroups.daily, false);

  const fam = f.open('pages/family/index', { month: '2027-01' });
  await fam.read();
  await fam.create();
  await fam.read();
  fam.switchViewTab(tap({ view: 'assets' }));
  assert.ok(fam.data.liveFunds.groups.length >= 2);
  assert.equal(fam.data.allAssetsExpanded, false);
  // Collapse & re-expand a top-level group
  fam.toggleAssetGroup(tap({ key: 'daily' }));
  assert.equal(fam.data.collapsedAssetGroups.daily, true);
  fam.toggleAssetGroup(tap({ key: 'daily' }));
  assert.equal(fam.data.collapsedAssetGroups.daily, false);
  // Expand a member's accounts
  fam.toggleAssetMember(tap({ key: 'daily:self' }));
  assert.equal(fam.data.expandedAssetMembers['daily:self'], true);
  // Toggle expand-all and collapse-all
  fam.toggleAllAssets();
  assert.equal(fam.data.allAssetsExpanded, true);
  assert.equal(fam.data.expandedAssetMembers['savings:self'], true);
  fam.toggleAllAssets();
  assert.equal(fam.data.allAssetsExpanded, false);
  assert.deepEqual(fam.data.expandedAssetMembers, {});
});
