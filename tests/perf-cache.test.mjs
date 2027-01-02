import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import cloud from '../cloudfunctions/wealth/service.js';
import disk from '../miniprogram/lib/family-storage.js';

const require = createRequire(import.meta.url);
const tap = (dataset) => ({ currentTarget: { dataset } });
const day = '2027-01-01';
const month = '2027-01';

function fixture(t) {
  const cache = new Map();
  const dbDocs = new Map();
  const requests = [];
  const dbGets = [];
  const dbTxs = [];
  let storageReads = 0;

  const db = {
    production: true,
    get: async (k) => {
      dbGets.push(k);
      return structuredClone(dbDocs.get(k));
    },
    put: async (k, v) => dbDocs.set(k, structuredClone(v)),
    remove: async (k) => dbDocs.delete(k),
    transaction: async (fn) => {
      dbTxs.push(true);
      return fn(db);
    },
    countBills: async (prefix) => [...dbDocs.keys()].filter((k) => k.startsWith(prefix)).length,
    range: async (prefix, cursor, limit) =>
      [...dbDocs.keys()]
        .filter((k) => k.startsWith(prefix) && k > prefix + cursor)
        .sort()
        .slice(0, limit)
        .map((k) => ({ _id: k, ...structuredClone(dbDocs.get(k)) })),
  };
  const api = (user, actor, action) =>
    cloud.service(db, cloud.APPID, user, { LEDGER_ENCRYPTION_KEY: '34'.repeat(32) }, actor, action);

  let definition;
  globalThis.wx = {
    getStorageSync: (k) => {
      storageReads++;
      return structuredClone(cache.get(k));
    },
    setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
    removeStorageSync: (k) => cache.delete(k),
    getStorageInfoSync: () => ({ keys: [...cache.keys()] }),
    showModal: (o) => o.success({ confirm: true }),
    showToast() {},
    navigateBack() {},
    setNavigationBarTitle() {},
    pageScrollTo() {},
    cloud: {
      init() {},
      callFunction: async ({ data }) => {
        requests.push(data);
        try {
          return {
            result: { ok: true, data: await api('first', data.actor, data.action)[data.action](data) },
          };
        } catch (e) {
          return { result: { ok: false, error: e.message, code: e.code } };
        }
      },
    },
  };
  globalThis.Page = (d) => {
    definition = d;
  };
  globalThis.App = (d) => d.onLaunch();

  function fresh(file) {
    const path = require.resolve('../miniprogram/' + file);
    delete require.cache[path];
    return require(path);
  }
  function launch() {
    const store = fresh('lib/store');
    fresh('pages/family/insights');
    fresh('app');
    return store;
  }
  async function page(file, options = {}) {
    fresh(file);
    let setDataCalls = 0;
    const readyHistory = [];
    const view = {
      ...definition,
      getOpenerEventChannel() {
        return null;
      },
      data: structuredClone(definition.data),
      setData(fields, cb) {
        setDataCalls++;
        if ('ready' in fields) readyHistory.push(fields.ready);
        Object.assign(this.data, fields);
        cb?.();
      },
      get _setDataCalls() {
        return setDataCalls;
      },
      resetMetrics() {
        setDataCalls = 0;
        readyHistory.length = 0;
      },
      _readyHistory: readyHistory,
    };
    await view.onLoad?.(options);
    await view.onShow?.();
    return view;
  }
  t.after(() => {
    delete globalThis.App;
    delete globalThis.Page;
    delete globalThis.wx;
  });
  return {
    launch,
    page,
    cache,
    api,
    requests,
    dbGets,
    dbTxs,
    getStorageReads: () => storageReads,
    resetStorageReads: () => {
      storageReads = 0;
    },
  };
}

test('familyGet skips DB transaction and page reads when knownId and knownRevision match, yet refreshes coop and blocks strangers', async (t) => {
  const { api, dbGets, dbTxs } = fixture(t);
  const a = api('first');
  const stranger = api('stranger');
  await a.session();
  await stranger.session();
  const initial = {
    items: Array.from({ length: 220 }, (_, i) => ({
      type: 'add',
      kind: 'expense',
      name: '午餐 ' + i,
      id: 'entry_' + i,
      owner: 'joint',
      month,
      payer: 'a',
      cents: 1000 + i,
    })),
  };
  const book = await disk.receive((act, data) => a[act](data), 'familyCreate', { initial });
  assert.equal(book.blocks.length, 2);

  // Sync live funds (does not bump revision, only updates coop.live)
  const syncRes = await a.familySyncFunds({
    id: book.id,
    day,
    list: [{ name: '工资卡', balance: 500000, tier: 'daily' }],
    debts: [],
  });
  assert.equal(syncRes.synced, true);
  assert.equal(syncRes.changed, true);
  assert.equal(syncRes.live.a.list[0].balance, 500000);

  // Cached familyGet should NOT open a DB transaction and should NOT read any hp-* page
  dbGets.length = 0;
  dbTxs.length = 0;
  const calls = [];
  const same = await disk.receive(
    (act, data) => {
      calls.push({ act, data });
      return a[act](data);
    },
    'familyGet',
    {},
    book,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].act, 'familyGet');
  assert.equal(calls[0].data.knownId, book.id);
  assert.equal(calls[0].data.knownRevision, book.revision);
  assert.equal(dbTxs.length, 0);
  assert.equal(dbGets.filter((k) => k.startsWith('hp-')).length, 0);
  assert.equal(same.items, book.items);
  // Fresh coop.live MUST still arrive on unchanged header!
  assert.equal(same.coop.live.a.list[0].balance, 500000);

  // Stranger passing knownId/knownRevision still gets null
  assert.equal(
    await disk.receive((act, data) => stranger[act](data), 'familyGet', {}, book),
    null,
  );
});

test('notebook and ledger use in-memory cache and invalidate cleanly on writes and logout', async (t) => {
  const { launch, getStorageReads, resetStorageReads } = fixture(t);
  const store = launch();
  await store.connect(true);
  await store.updateJournal((draft) => {
    draft.rows.push({
      id: 'mperf0001',
      date: day,
      channel: 'wechat',
      kind: 'expense',
      category: '餐饮',
      cents: 2500,
      note: '面条',
    });
  });
  // First read populates cache
  const b1 = store.notebook();
  const l1 = store.ledger();
  assert.equal(b1.rows.length, 1);
  assert.equal(l1.length, 0);

  // Repeated calls should hit memory cache with ZERO wx.getStorageSync calls
  resetStorageReads();
  for (let i = 0; i < 10; i++) {
    assert.equal(store.notebook().rows.length, 1);
    assert.equal(store.ledger().length, 0);
  }
  assert.equal(getStorageReads(), 0);

  // Writing invalidates cache cleanly
  await store.updateJournal((draft) => {
    draft.rows.push({
      id: 'mperf0002',
      date: day,
      channel: 'wechat',
      kind: 'expense',
      category: '餐饮',
      cents: 1800,
      note: '咖啡',
    });
  });
  assert.equal(store.notebook().rows.length, 2);

  // Logging out clears memory cache
  store.device();
  assert.equal(store.notebook().rows.length, 0);
});

test('family cache persists across cold restart, paints immediately without ready:false flash, and filters locally in 1 setData', async (t) => {
  const { launch, page, requests } = fixture(t);
  const store1 = launch();
  await store1.connect(true);
  await store1.updateJournal((draft) => {
    draft.tools = {
      accounts: {
        card: { day, opening: 100000, channel: 'bank', name: '工资卡' },
      },
    };
  });
  const fam1 = await page('pages/family/index', { month });
  await fam1.create();
  await fam1.commit({
    type: 'add',
    id: 'fitem1',
    kind: 'expense',
    month,
    name: '聚餐',
    category: '餐饮 / 聚餐',
    owner: 'joint',
    payer: 'a',
    cents: 8800,
  });
  assert.equal(fam1.data.paid, '¥88');
  assert.equal(fam1.data.liveFunds.total, '¥1,000');

  // Simulate cold restart: fresh store module, same local storage cache
  const store2 = launch();
  await store2.ensureOnline();
  assert.ok(store2.cachedFamily(), 'persisted family snapshot should load on cold start');
  assert.equal(store2.cachedFamily().id, fam1.book.id);

  requests.length = 0;
  const fam2 = await page('pages/family/index', { month });
  // Must NOT have flashed ready:false on open with valid cached family book
  assert.ok(!fam2._readyHistory.includes(false), 'should not flash blank loading state');
  assert.equal(fam2.data.ready, true);
  assert.equal(fam2.data.paid, '¥88');
  assert.equal(fam2.data.liveFunds.total, '¥1,000');
  // Opening should only send 1 familyGet (with knownRevision) + at most 1 syncFunds (no duplicate familyGet, no familyPage!)
  assert.equal(requests.filter((r) => r.action === 'familyGet').length, 1);
  assert.equal(requests.filter((r) => r.action === 'familyPage').length, 0);

  // Re-opening via onShow should NOT flash ready:false and should skip redundant paint when unchanged
  fam2.resetMetrics();
  requests.length = 0;
  await fam2.onShow();
  assert.ok(!fam2._readyHistory.includes(false));
  assert.equal(requests.filter((r) => r.action === 'familyGet').length, 1);
  assert.equal(requests.filter((r) => r.action === 'familySyncFunds').length, 0);

  // Lightweight filter taps should only issue 1 small setData each without touching network
  fam2.resetMetrics();
  fam2.pickDetailWho(tap({ who: 'a' }));
  assert.equal(fam2._setDataCalls, 1);
  assert.equal(fam2.data.rows.length, 1);
  fam2.pickDetailWho(tap({ who: 'b' }));
  assert.equal(fam2._setDataCalls, 2);
  assert.equal(fam2.data.rows.length, 0);
  fam2.pickFlowKind(tap({ kind: 'income' }));
  assert.equal(fam2._setDataCalls, 3);
  assert.equal(fam2.data.flowKind, 'income');

  // Clearing cloud wipes persisted family cache
  store2.clearCloud();
  assert.equal(store2.cachedFamily(), null);
});

test('same-day repeat session avoids DB transaction, and cloud PDF parser rejects gracefully without canvas', async (t) => {
  const { api, dbTxs } = fixture(t);
  const first = api('first', '', 'session');
  // First session of the day records daily active stats in a transaction
  const s1 = await first.session({ sync: 1, journalVersion: 2 });
  assert.ok(s1.uid);
  assert.equal(dbTxs.length, 1);

  // Repeat session on the same day should use 0 DB transactions (fast plain read!)
  dbTxs.length = 0;
  const s2 = await api('first', s1.uid, 'session').session({ sync: 1, journalVersion: 2 });
  assert.equal(s2.uid, s1.uid);
  assert.equal(dbTxs.length, 0);

  // Cloud parseFile rejects PDF cleanly without needing @napi-rs/canvas
  const { parseFile } = require('../cloudfunctions/wealth/parse');
  await assert.rejects(parseFile('招商银行.pdf', new Uint8Array([1, 2, 3])), /暂不支持云端 PDF/);
});
