import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import engine from '../miniprogram/lib/engine.js';
import logic from '../miniprogram/lib/plan.js';
import dialog from '../miniprogram/lib/dialog-plan.js';
import report from '../miniprogram/statements/report.js';

const require = createRequire(import.meta.url);
const { CashSchedule: cal, CashPlan: plan } = engine;
const initial = {
  id: 'visit',
  name: '探亲',
  amount: 1200,
  firstDue: '2027-01-31',
  reserveFrom: '2026-11-30',
  intervalMonths: 4,
};

test('recurring expenses prorate the first cycle, preserve the original day, and charge exactly once', () => {
  const [item] = cal.annualExpenses([initial], initial.reserveFrom);
  const period = (m) => cal.annualMonth([item], m);
  assert.deepEqual(
    [period('2026-12').setAside, period('2027-01').setAside, period('2027-02').setAside],
    [600, 600, 300],
  );
  assert.equal(period('2027-01').paid, 1200);
  assert.equal(period('2027-01').held, 0);
  assert.equal(cal.annualNext(item, '2027-05-31'), '2027-09-30');
  assert.equal(cal.annualNext(item, '2027-05-31', true), '2027-05-31');
  assert.equal(cal.annualNext(item, '2027-09-30'), '2028-01-31');
  assert.equal(period('2027-09').events[0].date, '2027-09-30');
  assert.equal(period('2027-06').paid, 0);
  const leap = { ...item, firstDue: '2028-01-31', intervalMonths: 1 };
  assert.equal(cal.annualNext(leap, '2028-01-31'), '2028-02-29');
  assert.equal(cal.annualNext(leap, '2028-02-29'), '2028-03-31');
  const { intervalMonths, ...yearly } = initial;
  assert.deepEqual(cal.annualExpenses([yearly], yearly.reserveFrom), [yearly]);
  assert.equal(cal.annualNext(yearly, yearly.firstDue), '2028-01-31');
  for (const bad of [0, 1.5, -1, 121])
    assert.throws(() => cal.annualExpenses([{ ...item, intervalMonths: bad }], item.reserveFrom), /间隔/);
});

test('calendar and category drilldowns reconcile expenses and refunds, ignoring duplicate spending', () => {
  const transactions = [
    {
      date: '2028-02-29',
      source: 'wechat',
      merchant: '早餐',
      reportCategory: '餐饮',
      reportKind: 'expense',
      cents: 3000,
    },
    {
      date: '2028-02-29',
      source: 'cmb',
      merchant: '早餐',
      reportCategory: '餐饮',
      reportKind: 'duplicate',
      cents: 3000,
    },
    {
      date: '2028-02-29',
      source: 'wechat',
      merchant: '退款',
      reportCategory: '餐饮',
      reportKind: 'refund',
      cents: 500,
    },
    {
      date: '2028-02-28',
      source: 'alipay',
      merchant: '转账',
      reportCategory: '转账',
      reportKind: 'transfer',
      cents: 9000,
    },
  ];
  const totals = engine.CashBills.summarize(transactions);
  const grid = report.calendar('2028-02', totals.days, transactions);
  assert.equal(grid.filter((c) => c.day).length, 29);
  assert.equal(grid.find((c) => c.day === 29).value, '25');
  assert.equal(grid.find((c) => c.day === 28).value, '0');
  assert.equal(grid.find((c) => c.day === 27).active, false);
  const category = report.selectRows(transactions, { kind: 'category', key: '餐饮' });
  assert.equal(category.length, 2);
  assert.deepEqual(engine.CashBills.summarize(category).spend, 3000);
  assert.equal(report.categoryRows(totals)[0].value, '¥25');
  assert.equal(report.selectRows(transactions, { kind: 'day', key: '2028-02-29' }).length, 3);
  assert.equal(report.selectRows(transactions, null, '早餐').length, 2);
});

test('multiple conversational facts build a plan incrementally and a later date updates the existing quarterly rent', () => {
  let draft = dialog.draftFrom(null);
  const update = (changes) => ({ intent: 'update', changes });
  const ctx = { today: '2026-11-30', newId: () => 'one' };
  draft = dialog.applyTurn(
    draft,
    update([{ op: 'upsert', kind: 'rent', id: 'rent', name: '房租', amount: 2000, months: 3 }]),
    ctx,
  ).draft;
  assert.deepEqual(dialog.materialize(draft, null, ctx.today).missing, [
    '工资',
    '当前存款',
    '房租上一次收付的日期',
  ]);
  draft = dialog.applyTurn(
    draft,
    update([
      { op: 'fact', key: 'pay', value: 16000 },
      { op: 'fact', key: 'cash', value: 30000 },
    ]),
    ctx,
  ).draft;
  const partial = dialog.materialize(draft, null, ctx.today);
  assert.equal(partial.profile.settings.livingItems.rent, 2000);
  assert.deepEqual(partial.missing, ['房租上一次收付的日期']);
  draft = dialog.applyTurn(
    draft,
    update([{ op: 'upsert', kind: 'rent', id: 'rent', anchor: '2026-11-23' }]),
    ctx,
  ).draft;
  const { profile, missing } = dialog.materialize(draft, partial.profile, ctx.today);
  assert.deepEqual(missing, []);
  assert.deepEqual(
    profile.settings.recurring.map((r) => [r.id, r.amount, r.interval, r.anchor]),
    [['rent', 6000, 3, '2026-11-23']],
  );
  const keep = dialog.applyTurn(
    draft,
    { intent: 'ask', changes: [{ op: 'fact', key: 'cash', value: 900000 }] },
    ctx,
  );
  assert.deepEqual(keep.draft, draft);
  assert.deepEqual(keep.lines, []);
});
test('four-month bills stay separate from one-time goals and cannot drift when the user changes another fact', () => {
  const ctx = { today: '2026-11-30', newId: () => 'trip' };
  const created = dialog.applyTurn(
    dialog.draftFrom(null),
    {
      intent: 'update',
      changes: [
        { op: 'fact', key: 'pay', value: 20000 },
        { op: 'fact', key: 'cash', value: 20000 },
        { op: 'upsert', kind: 'bill', name: '探亲', months: 4, amount: 1200, date: '2027-01-31' },
      ],
    },
    ctx,
  );
  let p = dialog.materialize(created.draft, null, ctx.today).profile;
  const older = p.settings.annualExpenses[0];
  const revised = dialog.applyTurn(
    created.draft,
    { intent: 'update', changes: [{ op: 'upsert', kind: 'goal', name: '自行车', amount: 4000 }] },
    { today: '2026-12-01', newId: () => 'bike' },
  );
  p = dialog.materialize(revised.draft, p, '2026-12-01').profile;
  assert.deepEqual(p.settings.annualExpenses, [older]);
  assert.equal(older.intervalMonths, 4);
  assert.equal(older.reserveFrom, '2026-11-30');
  assert.equal(p.settings.goals[0].amount, 4000);
  assert.throws(() =>
    dialog.applyTurn(
      revised.draft,
      { intent: 'update', changes: [{ op: 'fact', key: 'cash', value: -1 }] },
      ctx,
    ),
  );
  assert.throws(() =>
    dialog.applyTurn(
      revised.draft,
      { intent: 'update', changes: [{ op: 'remove', kind: 'bill', name: '不存在' }] },
      ctx,
    ),
  );
});
test('chat page uses a model on each sent turn, preserves messages on relaunch, supports undo and retries without duplicate updates', async (t) => {
  const bin = new Map();
  global.wx = {
    getStorageSync: (k) => bin.get(k),
    setStorageSync: (k, v) => bin.set(k, structuredClone(v)),
    hideKeyboard() {},
  };
  let page;
  global.Page = (d) => {
    page = d;
  };
  const client = require('../miniprogram/lib/agent-client.js');
  const { turn } = client;
  let calls = 0;
  client.turn = async (body) => {
    calls++;
    assert.ok(body.draft);
    if (body.message === '断线') throw Error('网络中断');
    if (body.message === '如果买车呢') return { intent: 'ask', reply: '可以先试算。', changes: [] };
    return {
      intent: 'update',
      reply: '已整理这句话。',
      changes:
        body.message === '改下奖金'
          ? [{ op: 'fact', key: 'bonusMonths', value: 2.5 }]
          : [
              { op: 'fact', key: 'pay', value: 16000 },
              { op: 'fact', key: 'cash', value: 30000 },
            ],
    };
  };
  t.after(() => {
    delete global.wx;
    delete global.Page;
    client.turn = turn;
  });
  require('../miniprogram/pages/assistant/index.js');
  const make = () => ({
    ...page,
    data: structuredClone(page.data),
    setData(o, cb) {
      Object.assign(this.data, o);
      if (cb) cb();
    },
  });
  const home = make();
  home.onLoad();
  home.onShow();
  await home.submit('工资和存款');
  assert.equal(home.data.messages.length, 2);
  assert.equal(home.data.error, '');
  assert.ok(home.data.summary);
  await home.submit('改下奖金');
  const store = require('../miniprogram/lib/store');
  assert.equal(store.status().profile.settings.bonusMonths, 2.5);
  const revision = store.status().revision;
  await home.submit('断线');
  assert.equal(store.status().revision, revision);
  assert.equal(home.data.text, '断线');
  await home.submit('如果买车呢');
  assert.deepEqual(store.status().profile.settings.goals, []);
  assert.equal(calls, 4);
  const again = make();
  again.onLoad();
  assert.equal(again.data.messages.length, 6);
  await again.undo();
  assert.equal(store.status().profile.settings.bonusMonths, 0);
  assert.equal(store.agentState().undo, null);
});
