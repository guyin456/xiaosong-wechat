import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import engine from '../miniprogram/lib/engine.js';
import plan from '../miniprogram/lib/plan.js';
import cloud from '../cloudfunctions/wealth/service.js';
import decoder from '../miniprogram/statements/gb18030.js';
import backend from '../cloudfunctions/wealth/engine.js';
const require = createRequire(import.meta.url);
const facts = {
  basis: 'gross',
  start: '2026-02-01',
  pay: 16000,
  cash: 25000,
  spend: 6400,
  bonusMonths: 2.5,
  bonusMonth: '2026-01',
  savingsTarget: 160000,
  insurance: 2200,
  recurring: [{ id: 'rent', type: 'rent', amount: 6600, interval: 3, anchor: '2026-01-23' }],
  annualExpenses: [{ id: 'trip', name: '旅行', amount: 2400, firstDue: '2026-07-20' }],
  goals: [{ type: 'car', name: '代步车', amount: 50000 }],
};
const profile = engine.CashAdvice.profileFromFacts(facts);
const rows = [
  ['交易时间', '金额', '收/支', '交易对方', '交易类型'],
  ['2026-03-16 09:20:00', '28.50', '支出', '示例餐厅', '餐饮'],
];
const entry = engine.CashBills.parseRows(rows, { source: 'wechat' }).entries[0];
function database() {
  const data = new Map();
  let queue = Promise.resolve();
  const db = {
    data,
    async get(id) {
      return structuredClone(data.get(id) || null);
    },
    async put(id, value) {
      data.set(id, structuredClone(value));
    },
    async remove(id) {
      data.delete(id);
    },
    async range(prefix, cursor, limit) {
      return [...data.keys()]
        .filter((id) => id.startsWith(prefix) && id > prefix + cursor)
        .sort()
        .slice(0, limit)
        .map((id) => ({ _id: id, ...structuredClone(data.get(id)) }));
    },
    async transaction(work) {
      const next = queue.then(async () => {
        const patch = new Map();
        let writing = false;
        const tx = {
          async get(id) {
            assert.equal(writing, false, 'transaction read after a write');
            return db.get(id);
          },
          async put(id, doc) {
            writing = true;
            patch.set(id, doc);
          },
        };
        const result = await work(tx);
        for (const [id, v] of patch) await db.put(id, v);
        return result;
      });
      queue = next.catch(() => {});
      return next;
    },
  };
  return db;
}
test('native finance profile agrees with the original web sources', async (context) => {
  if (!existsSync(new URL('../../web/', import.meta.url))) {
    context.skip('此独立微信项目未附带 web 目录，跳过与原版网页源码的对照。');
    return;
  }
  for (const module of ['recurring', 'finance', 'payroll', 'wealth']) {
    await import('../../web/' + module + '.js');
  }
  const web = globalThis.CashAdvice.profileFromFacts(facts);
  assert.deepEqual(profile, web);
  assert.deepEqual(engine.CashAdvice.project(profile.settings, null, profile.tax),
    globalThis.CashAdvice.project(web.settings, null, web.tax));
});
test('native AppID, mainland payroll, annual bonus and goal forecast agree with the backend', () => {
  const config = JSON.parse(readFileSync(fileURLToPath(new URL('../project.config.json', import.meta.url))));
  assert.equal(config.appid, cloud.APPID);
  const server = backend.CashAdvice.profileFromFacts(facts);
  assert.deepEqual(profile, server);
  const forecast = backend.CashAdvice.project(server.settings, null, server.tax);
  const first = forecast.rows[0],
    screen = plan.overview(profile, first.month);
  assert.equal(screen.monthly, plan.money(forecast.monthlySavingTarget));
  assert.equal(screen.invest, plan.money(forecast.investable));
  assert.equal(screen.month, first.month);
  assert.equal(screen.income, plan.money(first.wages));
  assert.match(screen.eta, /预计/);
  assert.equal(screen.scheduled.length, 2);
  assert.equal(screen.goals[0].name, '代步车');
  assert.equal(engine.PayrollTax.calculate(profile.tax, { year: 2028 }).months[0].bonus, 40000);
  assert.equal(plan.factsFrom(profile).bonusMonths, 2.5);
  assert.ok(plan.assessment(profile, '现在买一辆 7 万的车合适吗？').answer.length > 20);
});
test('cloud principals, revision conflicts, idempotent imports and corrections stay separate', async () => {
  const db = database();
  assert.throws(() => cloud.service(db, 'another', 'a'), /本人微信/);
  assert.throws(() => cloud.service(db, cloud.APPID, ''), /本人微信/);
  const a = cloud.service(db, cloud.APPID, 'a'),
    b = cloud.service(db, cloud.APPID, 'b');
  assert.notEqual((await a.session()).scope, (await b.session()).scope);
  await a.savePlan({ revision: 0, profile });
  assert.equal((await b.getPlan()).profile, null);
  assert.equal((await a.savePlan({ revision: 0, profile })).revision, 1);
  const changed = engine.CashAdvice.profileFromFacts({ ...facts, cash: 26000 });
  await assert.rejects(a.savePlan({ revision: 0, profile: changed }), (error) => error.code === 'CONFLICT');
  const imported = await Promise.all([
    a.importBills({ entries: [entry, entry] }),
    a.importBills({ entries: [entry] }),
  ]);
  assert.equal(imported[0].added + imported[1].added, 1);
  assert.equal(imported[0].duplicates + imported[1].duplicates, 2);
  assert.deepEqual((await b.listBills({})).entries, []);
  await assert.rejects(b.correct({ key: entry.key, field: 'chosenCategory', value: '待分类' }), /找不到/);
  await a.correct({ key: entry.key, field: 'chosenKind', value: 'review' });
  assert.equal((await a.importBills({ entries: [entry] })).entries[0].chosenKind, 'review');
  const response = await a.ask({ message: '现在买车合适吗？' });
  assert.equal(response.engine, 'calculator');
});
test('encrypted statement chunks and paginated import support retries and isolate attachment tickets', async () => {
  const db = database(),
    a = cloud.service(db, cloud.APPID, 'mine'),
    other = cloud.service(db, cloud.APPID, 'else');
  const lines = Array.from({ length: 83 }, (_, i) =>
    ['2026-03-16 09:20:00', String(i + 1), '支出', '示例餐厅', '餐饮'].join(','),
  );
  const bytes = Buffer.from([rows[0].join(','), ...lines].join('\n'));
  const { token } = await a.fileStart({ size: bytes.length });
  await assert.rejects(other.filePart({ ticket: token, index: 0, bytes: bytes.toString('base64') }), /过期/);
  await a.filePart({ ticket: token, index: 0, bytes: bytes.toString('base64') });
  assert.ok(!JSON.stringify([...db.data]).includes('示例餐厅'));
  const result = await a.fileFinish({ ticket: token, name: '微信.csv' });
  assert.deepEqual(result, { batches: 3, skipped: 0 });
  assert.deepEqual(await a.fileFinish({ ticket: token, name: '微信.csv' }), result);
  assert.ok(!JSON.stringify([...db.data]).includes('示例餐厅'));
  let count = 0;
  for (let i = 0; i < result.batches; i++) count += (await a.fileBatch({ ticket: token, index: i })).added;
  assert.equal(count, 83);
  assert.equal((await a.fileBatch({ ticket: token, index: 0 })).added, 0);
  const first = await a.listBills({});
  assert.equal(first.entries.length, 80);
  assert.equal((await a.listBills({ cursor: first.next })).entries.length, 3);
  await a.fileDelete({ ticket: token });
  assert.equal([...db.data.keys()].filter((k) => k.includes('-f-')).length, 0);
  await assert.rejects(a.fileBatch({ ticket: token, index: 0 }), /过期/);
});
test('device draft, cloud account and replayed imports keep independent storage', async (t) => {
  const cache = new Map(),
    db = database();
  let identity = 'A';
  globalThis.wx = {
    getStorageSync: (k) => structuredClone(cache.get(k)),
    setStorageSync: (k, v) => cache.set(k, structuredClone(v)),
    removeStorageSync: (k) => cache.delete(k),
    cloud: {
      callFunction: async ({ data }) => ({
        result: { ok: true, data: await cloud.service(db, cloud.APPID, identity)[data.action](data) },
      }),
    },
  };
  t.after(() => {
    delete globalThis.wx;
    delete require.cache[require.resolve('../miniprogram/lib/store.js')];
  });
  const store = require('../miniprogram/lib/store.js');
  await store.saveProfile(profile, 0);
  await store.importEntries([entry]);
  assert.equal((await store.importEntries([entry])).added, 0);
  await store.connect();
  assert.equal(store.status().profile, null);
  assert.equal(store.ledger().length, 0);
  const draft = store.deviceDraft();
  await store.saveProfile(draft.profile, 0);
  await store.importEntries(draft.entries);
  identity = 'B';
  await store.connect();
  assert.equal(store.status().profile, null);
  assert.equal(store.ledger().length, 0);
  identity = 'A';
  await store.connect();
  assert.equal(store.ledger().length, 1);
  store.device();
  assert.equal(store.status().cloud, false);
  assert.equal(store.ledger().length, 1);
});
test('GB18030 CSV fallback covers Chinese headers, punctuation and four-byte characters', () => {
  const bytes = Uint8Array.from([
    0xbd, 0xbb, 0xd2, 0xd7, 0xca, 0xb1, 0xbc, 0xe4, 0x2c, 0x94, 0x39, 0xfc, 0x36,
  ]);
  assert.equal(decoder.decodeGb18030(bytes), new TextDecoder('gb18030').decode(bytes));
  assert.ok(decoder.decodeGb18030(bytes).startsWith('交易时间,'));
});

test('native statement picker supports an offline PDF, an ordinary ZIP and a ledger-only backup', async () => {
  const { parse } = require('../miniprogram/statements/reader');
  const pdf = require('../miniprogram/statements/vendor/pdf-lib-1.17.1.min');
  const { zipSync } = require('../miniprogram/statements/vendor/fflate-0.8.2');
  const doc = await pdf.PDFDocument.create(),
    ctx = doc.context,
    page = doc.addPage();
  const columns = [
    ['记账日期', '货币', '交易金额', '余额', '交易摘要', '对手信息'],
    ['2026-01-12', '人民币', '-12.00', '80.00', '消费', '超市'],
  ];
  const glyphs = [...new Set(columns.flat().join(''))],
    hex = (c) => c.charCodeAt(0).toString(16).padStart(4, '0');
  const mapping = glyphs.map((c) => '<' + hex(c) + '> <' + hex(c) + '>').join('\n');
  const cmap = ctx.register(ctx.flateStream(glyphs.length + ' beginbfchar\n' + mapping + '\nendbfchar'));
  const font = ctx.register(
    ctx.obj({ Type: 'Font', Subtype: 'Type0', Encoding: 'Identity-H', ToUnicode: cmap }),
  );
  page.node.set(pdf.PDFName.of('Resources'), ctx.obj({ Font: { F1: font } }));
  const lines = columns.flatMap((row, r) =>
    row.map(
      (s, i) =>
        'BT /F1 10 Tf 1 0 0 1 ' +
        i * 75 +
        ' ' +
        (680 - 20 * r) +
        ' Tm <' +
        [...s].map(hex).join('') +
        '> Tj ET',
    ),
  );
  page.node.set(pdf.PDFName.of('Contents'), ctx.register(ctx.flateStream(lines.join('\n'))));
  const bytes = await doc.save(),
    pdfResult = await parse({ name: '招商银行.pdf' }, () => bytes.buffer);
  assert.equal(pdfResult.entries.length, 1);
  assert.equal(pdfResult.entries[0].cents, 1200);
  assert.equal(pdfResult.entries[0].merchant, '超市');
  const archive = zipSync({
    '招商银行.pdf': bytes,
    '微信.csv': Buffer.from(rows.map((r) => r.join(',')).join('\n')),
  });
  const bundle = await parse({ name: '账单.zip' }, () => archive.buffer);
  assert.deepEqual(
    bundle.entries.map((e) => e.cents),
    [1200, 2850],
  );
  const json = JSON.stringify({
    version: 1,
    settings: null,
    records: [],
    bills: { entries: bundle.entries, files: [] },
  });
  const restored = await parse({ name: '账单.json' }, () => json);
  assert.equal(restored.entries.length, 2);
});
