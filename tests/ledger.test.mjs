import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
let nextPage;
let destination;
const memory = new Map();
globalThis.wx = {
  getStorageSync: (key) => memory.get(key),
  setStorageSync: (key, value) => memory.set(key, structuredClone(value)),
  removeStorageSync: (key) => memory.delete(key),
  showToast() {},
  navigateBack() {},
  navigateTo: ({ url }) => { destination = url; },
  setNavigationBarTitle() {},
};
globalThis.Page = (definition) => { nextPage = definition; };
require('../miniprogram/pages/overview/index.js');
const overview = nextPage;
require('../miniprogram/statements/index.js');
const statements = nextPage;
const store = require('../miniprogram/lib/store.js');
const { CashPlan, CashAdvice } = require('../miniprogram/lib/engine.js');
const fixture = require('./fixtures/ledger.cjs');
require('../miniprogram/pages/home/index.js');
const home = nextPage;
const tap = dataset => ({ currentTarget:{dataset} });

function openPage(definition, options = {}) {
  const instance = {
    ...definition,
    data: structuredClone(definition.data),
    setData(fields) { Object.assign(this.data, fields); },
    getOpenerEventChannel() { return null; },
  };
  instance.onLoad?.(options);
  instance.onShow();
  return instance;
}

function followLink() {
  return openPage(statements, Object.fromEntries(new URLSearchParams(destination.split('?')[1])));
}

test('empty home has no pretend transactions, and calendar drilldown is read-only until a user edits', async () => {
  const initial = openPage(home);
  assert.equal(initial.data.net, '¥0');
  assert.equal(initial.data.hasBills,false);
  assert.deepEqual(initial.data.recent,[]);
  assert.equal(openPage(overview).data.plan,null);
  assert.equal(openPage(statements).data.count,0);
  assert.equal(memory.size,0);
  await store.importEntries(fixture.entries());
  const before = structuredClone(memory);
  const ledger = openPage(statements);
  assert.equal(ledger.data.mode,'流水');
  assert.deepEqual(ledger.data.modes,['流水','统计','对账']);
  ledger.mode(tap({mode:'统计'}));
  assert.equal(ledger.data.net,'¥945');
  assert.equal(ledger.data.categories.length,2);
  const first = ledger.data.calendar.find(cell=>cell.day===1);
  assert.equal(first.value,'28');
  ledger.drill(tap({kind:'day',key:first.key}));
  const day = followLink();
  assert.equal(day.data.scopeAmount,'¥28');
  assert.equal(day.data.count,2);
  assert.deepEqual(memory,before);
});

test('jar balances follow a real journal change, drilldown and reversal, with no live demo path', async ()=>{
  store.clearLocal();
  const profile=CashAdvice.profileFromFacts({ ...fixture.settings, basis:'net',pay:23000,cash:30000,start:'2026-11-30' });
  await store.saveProfile(profile,0);
  await store.importEntries(fixture.entries());
  const page = openPage(overview);
  page.monthChange({detail:{value:page.data.months.indexOf(fixture.month)}});
  const food = () => page.data.jars.monthly.find(item=>item.name==='餐饮');
  assert.equal(food().balance,'¥820');
  await store.updateJournal(d=>{d.rows.push({id:'mlunch1',date:'2026-12-20',kind:'expense',channel:'cash',note:'午餐',cents:6000,category:'餐饮'});});
  page.onShow();
  assert.equal(food().balance,'¥760');
  page.openJar(tap(food()));
  const details = followLink();
  assert.equal(details.data.scopeTitle,'餐饮');
  assert.equal(details.data.scopeAmount,'¥840');
  assert.equal(details.data.count,13);
  await store.updateJournal(d=>{d.rows=[];});
  page.onShow();
  assert.equal(food().balance,'¥820');
  assert.equal(openPage(statements).data.net,'¥945');
});

test('home and statement totals agree on income, net expenses and refunds and exclude review, prior periods and transfers', async ()=>{
  store.clearLocal();
  const date=CashPlan.today();
  const rows = ['expense','income','refund','transfer','review','expense'].map((kind,i)=>({
    kind,key:'wechat:history'+i,source:'wechat',date:i===5?'2000-01-03':date,time:'11:00:00',
    cents:[3450,100000,250,4000,1100,6900][i],category:'餐饮',merchant:'交易'+i,
  }));
  await store.importEntries(rows);
  await store.updateJournal(d=>{d.rows.push({id:'mtest88',date,kind:'expense',channel:'wechat',note:'午餐',cents:3450,category:'餐饮'});});
  const dashboard=openPage(home), ledger=openPage(statements);
  assert.equal(dashboard.data.net,'¥32');
  assert.equal(dashboard.data.income,'¥1,000');
  assert.equal(dashboard.data.net,ledger.data.net);
  assert.equal(dashboard.data.income,ledger.data.income);
  assert.equal(dashboard.data.pending,1);
  assert.equal(dashboard.data.recent.length,4);
  assert.equal(dashboard.data.recent.filter(e=>e.label==='午餐').length,1);
  dashboard.navigate(tap({to:'day',day:date}));
  assert.equal(followLink().data.scopeAmount,'¥32');
  dashboard.navigate(tap({to:'check'}));
  const audit=followLink();
  assert.equal(audit.data.check.pending,1);
  assert.equal(audit.data.check.matched,1);
  assert.equal(audit.data.check.tab,'check');
  assert.ok(audit.data.check.tabs.every(item=>item.count>0));
});

test('account settings do not probe AI and a locked home never exposes private values',async()=>{
  let calls=0;
  globalThis.wx.cloud={callFunction:async()=>{calls++; throw Error('offline');}};
  require('../miniprogram/pages/account/index');
  const account=openPage(nextPage);
  assert.equal(account.data.assistant,false);
  assert.equal(calls,0);
  const dashboard=openPage(home);
  const original = store.status;
  store.status=()=>({cloud:true,connected:false});
  try {
    dashboard.render();
    assert.equal(dashboard.data.locked,true);
    assert.deepEqual(dashboard.data.recent,[]);
    assert.equal(dashboard.data.net,'');
    assert.equal(dashboard.data.income,'');
  } finally { store.status=original; delete globalThis.wx.cloud; }
});

test('an amount alone saves, and tapping the home row edits it in place',async()=>{
  store.clearLocal();
  require('../miniprogram/pages/entry/index');
  const definition = nextPage;
  const entry = openPage(definition);
  entry.input({ ...tap({key:'amount'}), detail:{value:'52.50'} });
  await entry.save();
  assert.equal(entry.data.error,'');
  const dashboard = openPage(home);
  assert.equal(dashboard.data.net,'¥52.50');
  const item = dashboard.data.recent[0];
  assert.ok(item.editId);
  assert.equal(item.date,CashPlan.today());
  dashboard.navigate(tap({to:'day',day:item.date,id:item.editId}));
  assert.equal(destination,'/pages/entry/index?id=' + item.editId);
  const edit = openPage(definition,{id:item.editId});
  assert.equal(edit.data.editing,true);
  edit.input({ ...tap({key:'amount'}), detail:{value:'42'} });
  await edit.save();
  dashboard.onShow();
  assert.equal(dashboard.data.net,'¥42');
  assert.equal(dashboard.data.recent.length,1);
});

test('direct household expenses stay separate and actual payments replace the reserved amount',async()=>{
  store.clearLocal();
  require('../miniprogram/pages/family/index');
  const f = { ...nextPage, data:{ ...structuredClone(nextPage.data),enabled:false },
    setData(fields){Object.assign(this.data,fields);} };
  f.onLoad();
  await f.onShow();
  const input = (field,value)=>f.type({...tap({field}),detail:{value}});
  f.start(tap({kind:'expense'}));
  input('itemName','超市');
  input('draft','87.40');
  await f.save();
  assert.equal(f.data.paid,'¥87.40');
  f.start(tap({kind:'fixed'}));
  input('itemName','房租');
  input('draft','4500');
  await f.save();
  assert.equal(f.data.held,'¥4,500');
  f.start(tap({kind:'expense'}));
  f.linkFixed({detail:{value:0}});
  assert.equal(f.data.draft,'4500');
  input('draft','4300');
  await f.save();
  assert.equal(f.data.held,'¥0');
  assert.equal(f.data.total,'¥4,387.40');
  assert.equal(f.data.openFixed.length,0);
  assert.equal(store.checkedLedger().rows.length,0);
});
