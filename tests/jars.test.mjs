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

test('overview edits jars on tap, drills down via viewJarBills, and reflects adjustments after returning', async () => {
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
    await store.updateJournal((book) => {
      book.catalog = { ...(book.catalog || { added: [], hidden: [], tags: {} }),
        jars: [{ key: 'custom-rent', name: '房租', cents: 1440000, cadence: 'quarter', paths: ['住房水电 / 房租'] }] };
    });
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
    const rentJar = overview.data.jars.monthly.find((item) => item.key === 'custom-rent');
    assert.equal(rentJar.balance, '¥0');
    // Tapping the jar card opens jar editing, not bookkeeping.
    overview.openJar({ currentTarget: { dataset: { key: 'custom-rent', count: 1 } } });
    assert.equal(overview.data.jarEdit.key, 'custom-rent');
    assert.equal(url, undefined);
    overview.cancelJar();
    // Explicit details button drills into the jar's bills.
    overview.viewJarBills({ currentTarget: { dataset: { key: 'custom-rent', count: 1 } } });
    assert.equal(url, '/statements/index?kind=jar&month=2027-02&key=custom-rent&start=2027-01-01&end=2027-02-28');

    require('../miniprogram/statements/index.js');
    const ledger = createPage();
    ledger.onLoad(Object.fromEntries(new URLSearchParams(url.split('?')[1])));
    ledger.onShow();
    assert.equal(ledger.data.scopeTitle, '房租');
    assert.deepEqual(ledger.data.details.map((item) => item.key), [entry.key]);
  } finally {
    delete globalThis.Page;
    delete globalThis.wx;
  }
});


test('an exact subcategory beats the parent, manual choices win and refunds follow the original order',()=>{
  const settings=jars.settingsFor({starter:{facts:{spend:4000},items:[]}},[
    {key:'custom-eat',name:'吃饭',cents:120000,paths:['餐饮']},
    {key:'custom-buy',name:'菜场',cents:40000,paths:['餐饮 / 买菜','自定义 / 食材']},
  ]);
  const rows=[
    ['1','expense','餐饮 / 买菜',1100,'A'],['2','expense','餐饮 / 午餐',920,'B'],
    ['3','refund','其他',300,'A'],['4','expense','自定义 / 食材',502,''],
    ['5','expense','餐饮 / 买菜',200,'C'],['6','income','餐饮',100000,''],
    ['7','duplicate','餐饮',1000,''],['8','transfer','餐饮',2000,''],['9','expense','购物',151,''],
  ].map(([key,reportKind,categoryPath,cents,order])=>({key,reportKind,categoryPath,order,cents,
    source:'wechat',date:'2025-06-03',reportCategory:'其他',merchant:'菜场',manualId:key==='5'?'mchoice01':''}));
  const overrides={'manual:mchoice01':'custom-eat'};
  const defs=jars.definitions(settings);
  const assigned=jars.assignments(defs,rows,overrides);
  assert.equal(assigned.get('1'),'custom-buy');
  assert.equal(assigned.get('3'),'custom-buy');
  assert.equal(assigned.get('4'),'custom-buy');
  assert.equal(assigned.get('5'),'custom-eat');
  assert.equal(assigned.get('9'),'living-rest');
  assert.equal(assigned.size,6);
  const data=jars.snapshot(settings,'2025-06',rows,overrides);
  assert.equal(data.find(x=>x.key==='custom-eat').spent,1120);
  assert.equal(data.find(x=>x.key==='custom-buy').spent,1302);
  assert.equal(data.reduce((n,x)=>n+x.allocation,0),400000);
  assert.equal(data.reduce((n,x)=>n+x.spent,0),2573);
});

test('household totals reconcile once through holds, payments, refunds and unassigned spending',()=>{
  const book={self:'a',jars:[{key:'custom-home',name:'共同生活',paths:['餐饮','房租'],cents:20000}],items:[
    {kind:'fixed',id:'rent1',name:'房租',owner:'joint',cents:95000},
    {kind:'fixed',id:'phone1',name:'话费',owner:'a',cents:5000},
    {kind:'payment',id:'paid1',fixedId:'rent1',name:'房租',owner:'joint',payer:'b',cents:90000},
    {kind:'expense',id:'meal1',name:'午餐',category:'餐饮',owner:'joint',payer:'a',cents:3000},
    {kind:'refund',id:'back1',name:'餐饮',owner:'joint',payer:'a',cents:700},
    {kind:'expense',id:'taxi1',name:'出行',owner:'joint',payer:'b',cents:2900},
  ].map(r=>({...r,month:'2025-03'}))};
  const {summary:s,details}=jars.household(book,'2025-03');
  assert.equal(s.spent,'¥23');
  assert.equal(s.paid,'¥952');
  assert.equal(s.held,'¥50');
  assert.equal(s.fixed,'¥900');
  assert.equal(s.other,'¥29');
  assert.equal(s.monthly[0].balance,'¥177');
  assert.equal(details.get('custom-home').length,2);
  assert.equal(jars.household(book,'2025-04').summary.held,'¥1,000');
});

test('annual plans collect items across categories, distinguish parents, and let pins and refunds follow their original',()=>{
  const {annualMatcher,category}=require('../miniprogram/lib/bookkeeping');
  const defs=[
    {key:'custom-gifts',name:'平时送礼',paths:['人情往来']},
    {key:'fixed-mom',name:'母亲节礼物',rule:{interval:12}},
    {key:'repeat-dad',name:'父亲节预算',annual:{reserveFrom:'2025-01-01'}},
    {key:'repeat-insurance',name:'汽车保险',annual:{reserveFrom:'2025-01-01'}},
    {key:'living-rest',name:'其他生活费'}
  ];
  const row=(key,date,note)=>({key,date,merchant:note,categoryPath:'人情往来 / 礼物',reportKind:'expense'});
  const entries=[row('x','2026-05-10','给妈妈买鲜花'),row('y','2026-06-20','送爸爸礼物'),
    row('z','2026-05-10','妈妈生日礼物'),row('a','2026-05-10','给妈妈生活费'),
    row('b','2026-05-10','鲜花'),row('c','2026-05-01','母亲节大餐'),row('d','2026-05-11','车险续保'),
    {key:'r',refundOf:'x',reportKind:'refund',date:'2026-06-03'}];
  assert.deepEqual([...jars.assignments(defs,entries).values()],['fixed-mom','repeat-dad','custom-gifts','custom-gifts',
    'custom-gifts','fixed-mom','repeat-insurance','fixed-mom']);
  assert.equal(jars.assignments(defs,entries,{x:'custom-gifts'}).get('r'),'custom-gifts');
  assert.equal(annualMatcher([...defs,{key:'another',name:'母亲节鲜花',annual:{}}])(entries[0]),null);
  assert.equal(category('送妈妈鲜花'),'人情往来 / 礼物');
  assert.equal(category('花店晚香玉','expense',{added:['e:自定义 / 晚香玉'],hidden:[]}),'自定义 / 晚香玉');
});
test('removing generated budget cards updates their source and keeps unrelated settings',()=>{
  const {remove}=require('../miniprogram/lib/jar-plan');
  const defs=jars.definitions(profile.settings);
  for (const key of ['fixed-rent','fixed-internet','living-food','repeat-birthday','living-fixedOther']) {
    const def=defs.find(d=>d.key===key);
    assert.ok(def,key);
    const state=remove({profile},def,null);
    const next=finance.settingsFrom(state.profile.settings);
    assert.ok(!jars.definitions(next).some(item=>item.key===key),key);
    assert.equal(next.spend,profile.settings.spend);
    assert.ok(next.recurring.some(r=>r.id==='fund'));
    if(key!=='repeat-birthday') assert.equal(next.annualExpenses.length,1);
    else assert.ok(!state.agent.draft.items.some(item=>item.id==='birthday'));
  }
  assert.throws(()=>remove({profile},{key:'living-rest'}),/预算/);
});
