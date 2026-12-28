import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import engine from '../miniprogram/lib/engine.js';
import jars from '../miniprogram/lib/jars.js';

const require = createRequire(import.meta.url);
const { CashAdvice: advice, CashBills: bills, CashPlan: finance } = engine;
const profile = advice.profileFromFacts({
  basis: 'net', pay: 25000, cash: 43000, start: '2026-11-30', spend: 9000,
  livingItems: { rent: 1000, food: 1000, fixedOther: 800 },
  recurring: [
    { id: 'rent', type: 'rent', amount: 14400, interval: 3, anchor: '2026-11-23' },
    { id: 'internet', type: 'expense', name: '宽带', amount: 300, interval: 1 },
    { id: 'fund', type: 'fund', amount: 4000, interval: 1 },
  ],
  annualExpenses: [{ id: 'birthday', name: '妈妈生日', amount: 1200, firstDue: '2027-01-09' }],
});

function transaction(key, date, yuan, text = {}, kind = 'expense') {
  return {
    key, date, time: '', cents: Math.round(yuan * 100), source: 'wechat',
    category: '待分类', merchant: '', description: '', kind, ...text,
  };
}

function amounts(month, entries = [], choices) {
  return new Map(jars.snapshot(profile.settings, month, bills.joined(entries), choices)
    .map((item) => [item.key, [item.allocation / 100, item.spent / 100, item.balance / 100]]));
}

test('quarterly rent consumes the cycle reserve exactly once and monthly living excludes the recurring budgets', () => {
  const rent = transaction('rent', '2027-02-23', 14400, { description: '房屋租金' });
  assert.deepEqual(amounts('2026-12').get('fixed-rent'), [4800, 0, 4800]);
  assert.deepEqual(amounts('2027-01').get('fixed-rent'), [4800, 0, 9600]);
  assert.deepEqual(amounts('2027-02').get('fixed-rent'), [4800, 0, 14400]);
  assert.deepEqual(amounts('2027-02', [rent]).get('fixed-rent'), [4800, 14400, 0]);
  assert.deepEqual(amounts('2027-03', [rent]).get('fixed-rent'), [4800, 0, 4800]);
  const month = amounts('2026-12');
  assert.equal(month.get('living-fixedOther')[0], 500);
  assert.equal(month.has('living-rent'), false);
  assert.equal(month.has('fixed-fund'), false);
  assert.equal([...month.values()].reduce((sum, [allocation]) => sum + allocation, 0), 9600);
});

test('annual prepayments and refunds follow one jar, with no charge from ignored cash movements', () => {
  const early = transaction('gift', '2026-12-20', 1200, { description: '给妈妈生日挑的礼物', order: 'birthday' });
  const refund = transaction('refund', '2027-01-03', 200, { order: 'birthday' }, 'refund');
  const food = transaction('food', '2027-01-04', 1120, { category: '餐饮' });
  const transfer = transaction('transfer', '2027-01-05', 4000, {}, 'transfer');
  const uncertain = transaction('review', '2027-01-06', 600, {}, 'review');
  const entries = [early, refund, food, transfer, uncertain];
  assert.deepEqual(amounts('2026-12', entries).get('repeat-birthday'), [600, 1200, -600]);
  const january = amounts('2027-01', entries);
  assert.deepEqual(january.get('repeat-birthday'), [600, -200, 200]);
  assert.deepEqual(january.get('living-food'), [1000, 1120, -120]);
  assert.equal([...january.values()].reduce((sum, [, spent]) => sum + spent, 0), 920);
  assert.deepEqual(amounts('2027-02', entries).get('repeat-birthday'), [100, 0, 100]);
  assert.deepEqual(amounts('2027-01', entries, { gift: 'living-rest' }).get('repeat-birthday'), [600, 0, 1200]);
});

test('overview opens the same bill group and reflects adjustments after returning', async () => {
  const data = new Map();
  let pageDef, url;
  globalThis.wx = {
    getStorageSync: (key) => data.get(key),
    setStorageSync: (key, value) => data.set(key, value),
    removeStorageSync: (key) => data.delete(key),
    navigateTo: (options) => { url = options.url; },
    setNavigationBarTitle() {},
  };
  globalThis.Page = (definition) => { pageDef = definition; };
  try {
    const store = require('../miniprogram/lib/store.js');
    await store.saveProfile(profile);
    const imported = bills.parseRows([
      ['交易时间', '交易对方', '商品', '收/支', '金额(元)', '交易单号'],
      ['2027-02-23 12:00:00', '住房', '房租', '支出', '14400', 'rent-example'],
    ], { name: '微信账单.csv' });
    assert.equal((await store.importEntries(imported.entries)).added, 1);
    const [entry] = store.ledger();
    const createPage = () => ({
      ...pageDef,
      data: { ...pageDef.data },
      setData(fields) { Object.assign(this.data, fields); },
      getOpenerEventChannel() { return null; },
    });

    require('../miniprogram/pages/overview/index.js');
    const overview = createPage();
    overview.onShow();
    assert.equal(overview.data.month, finance.today().slice(0, 7));
    overview.monthChange({ detail: { value: overview.data.months.indexOf('2027-02') } });
    assert.equal(overview.data.jars.cycles.find((item) => item.key === 'fixed-rent').balance, '¥0');
    overview.openJar({ currentTarget: { dataset: { key: 'fixed-rent', count: 1 } } });
    assert.equal(url, '/statements/index?kind=jar&month=2027-02&key=fixed-rent');

    require('../miniprogram/statements/index.js');
    const ledger = createPage();
    ledger.onLoad(Object.fromEntries(new URLSearchParams(url.split('?')[1])));
    ledger.onShow();
    assert.equal(ledger.data.scopeTitle, '房租');
    assert.deepEqual(ledger.data.details.map((item) => item.key), [entry.key]);
    ledger.chooseCorrection(entry.key, 'jar', jars.definitions(profile.settings));
    const choice = ledger.data.choices.findIndex((item) => item.value === 'living-rest');
    await ledger.apply({ currentTarget: { dataset: { index: choice } } });
    assert.equal(ledger.data.count, 0);
    overview.onShow();
    assert.equal(overview.data.jars.cycles.find((item) => item.key === 'fixed-rent').balance, '¥14,400');
    assert.equal(overview.data.jars.monthly.find((item) => item.key === 'living-rest').spent, '¥14,400');
  } finally {
    delete globalThis.Page;
    delete globalThis.wx;
  }
});
