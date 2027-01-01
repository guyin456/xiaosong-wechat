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
  assert.equal(dashboard.data.recent.length,3);
  assert.ok(dashboard.data.recent.every(row=>row.date.startsWith(date.slice(0,7))));
  assert.equal(dashboard.data.recent.filter(e=>e.memo==='午餐'&&e.label.startsWith('餐饮')).length,1);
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

test('month selection follows the home ledger, annual reports drill into full-year categories and individual months',async()=>{
  store.clearLocal();
  const rows = [
    ['2024-12-02','expense',100],['2025-01-01','expense',710],['2025-02-02','expense',505],
    ['2025-04-04','refund',220],['2025-06-20','income',500000],['2025-06-22','transfer',2000],
    ['2025-06-22','review',1100],['2025-06-22','expense',1030],
  ].map(([date,kind,cents],i)=>({date,kind,cents,source:'wechat',key:'wechat:period'+i,
    time:'10:00:00',category:'餐饮',merchant:'测试'+i}));
  await store.importEntries(rows);
  const main=openPage(home);
  main.pickMonth({detail:{value:'2025-01'}});
  assert.equal(main.data.pending,0);
  assert.equal(main.data.net,'¥7.10');
  assert.equal(main.data.recent.length,1);
  main.navigate(tap({to:'bills'}));
  assert.equal(followLink().data.month,'2025-01');
  main.navigate(tap({to:'summary'}));
  const stat=followLink();
  assert.equal(stat.data.mode,'统计');
  assert.equal(stat.data.summary.comparison,'较上月多 ¥6.10');
  stat.periodType(tap({type:'year'}));
  assert.equal(stat.data.summary.months.length,12);
  assert.equal(stat.data.summary.months[3].net,-220);
  assert.equal(stat.data.net,'¥20.25');
  assert.equal(stat.data.summary.count,5);
  assert.equal(stat.data.summary.balance,'¥4,979.75');
  assert.equal(stat.data.summary.comparison,'较上年多 ¥19.25');
  stat.drill(tap({kind:'category',key:'餐饮'}));
  const detail=followLink();
  assert.equal(detail.data.count,4);
  assert.equal(detail.data.scopeAmount,stat.data.net);
  stat.periodChange({detail:{value:'2024'}});
  assert.equal(stat.data.net,'¥1');
  stat.periodChange({detail:{value:'2025'}});
  stat.monthReport(tap({key:'2025-06'}));
  assert.equal(stat.data.annual,false);
  assert.equal(stat.data.net,'¥10.30');
  assert.equal(stat.data.income,'¥5,000');
  main.pickMonth({detail:{value:'2025-03'}});
  assert.equal(main.data.recent.length,0);
  main.navigate(tap({to:'summary'}));
  assert.equal(followLink().data.net,'¥0');
  main.thisMonth();
  assert.equal(main.data.month,CashPlan.today().slice(0,7));
});

test('CSV follows the net ledger, escapes spreadsheet formulas and preserves cents and the chosen date',async()=>{
  const {csv,confirmed}=require('../miniprogram/statements/csv');
  const qing=require('../miniprogram/statements/qing');
  const records=['income','refund','expense','review','transfer','duplicate'].map((reportKind,i)=>({
    reportKind,categoryPath:'餐饮 / 咖啡',date:'2025-06-20',source:'manual',channel:'cash',time:'',
    note:' =test,"line"',cents:1001+i
  }));
  assert.equal(confirmed(records,'2024').length,0);
  const text=csv(confirmed(records,'2025-06'));
  assert.equal(text[0],'\ufeff');
  assert.ok(text.includes('"\' =test,""line"""'));
  const [tab]=await qing.read({name:'账单.csv',size:500},()=>Buffer.from(text));
  const lines=qing.parse(tab,tab.head.map,false);
  assert.deepEqual(lines.map(r=>r.entry?.cents),[1001,1002,1003]);
  assert.equal(lines[0].date,'2025-06-20');
});

test('home opens the payment picker directly, relays files once, and reconciles the selected month',async t=>{
  store.clearLocal();
  const old=globalThis.wx;
  t.after(()=>{globalThis.wx=old;});
  let route,delivered,selection,receiver;
  globalThis.wx={...old,
    chooseMessageFile(options){
      assert.equal(options.extension.includes('json'),false);
      assert.equal(options.count,6);
      if (!selection) return options.fail({errMsg:'cancel'});
      options.success({tempFiles:selection});
    },
    navigateTo({url,success}){
      route=url;
      success({eventChannel:{emit(name,files){assert.equal(name,'statements');delivered=files;}}});
    },
    getFileSystemManager:()=>({readFile({success}){success({data:Buffer.from(
      '交易时间,交易类型,收/支,金额,交易对方,当前状态\n2025-03-12,餐饮,支出,20,午餐店,支付成功\n2025-04-15,餐饮,支出,8,早餐店,支付成功')});}}),
  };
  await store.updateJournal(book=>{book.rows.push({id:'mhome88',date:'2025-03-12',kind:'expense',channel:'wechat',category:'餐饮',cents:2000,note:'午餐'});});
  const dashboard=openPage(home);
  dashboard.pickMonth({detail:{value:'2025-03'}});
  await dashboard.importBills();
  assert.equal(route,undefined);
  assert.equal(dashboard.data.busy,false);
  selection=[{name:'微信支付.csv',size:200,path:'temp'}];
  await dashboard.importBills();
  assert.equal(route,'/statements/index?check=1&month=2025-03');
  assert.deepEqual(delivered,selection);
  const page=openPage({...statements,onLoad(opts){
    this.getOpenerEventChannel=()=>({on(name,fn){assert.equal(name,'statements');receiver=fn;}});
    statements.onLoad.call(this,opts);
  }},{check:'1',month:'2025-03'});
  await receiver(delivered);
  assert.equal(page.data.mode,'对账');
  assert.equal(page.data.month,'2025-03');
  assert.equal(page.data.check.matched,1);
  assert.equal(page.data.net,'¥20');
  assert.equal(store.ledger().length,2);
  page.onUnload();
  dashboard.onUnload();
});

test('history sheets and JSON backups cannot enter through the reconciliation picker',async t=>{
  store.clearLocal();
  const old=globalThis.wx;
  t.after(()=>{globalThis.wx=old;});
  let navigation;
  globalThis.wx={...old,navigateTo:o=>{navigation=o.url;},
    getFileSystemManager:()=>({readFile({success}){success({data:Buffer.from(
      '日期,收支类型,金额,一级分类,二级分类,备注\n2025-03-12,支出,20,餐饮,午餐,测试')});}}),
  };
  const ledger=openPage(statements);
  await ledger.pick([{name:'明细.csv',path:'test',size:60},{name:'备份.json',path:'backup',size:100}]);
  assert.equal(navigation,undefined);
  assert.match(ledger.data.status,/我的 → 账单导入/);
  assert.match(ledger.data.status,/恢复备份/);
  assert.equal(store.ledger().length,0);
  assert.equal(store.notebook().rows.length,0);
  ledger.onUnload();
});


test('ring chart draws gross expenses, resolves taps to the same year and excludes transfers and refunds',async t=>{
  const pie=require('../miniprogram/statements/pie');
  const rows=['expense','expense','refund','income','transfer','duplicate','review'].map((reportKind,i)=>({
    reportKind,categoryGroup:i===1?'交通':'餐饮',cents:i===1?100:300,
  }));
  const {slices,total}=pie.distribution(rows,false);
  assert.equal(total,400);
  assert.deepEqual(slices.map(s=>s.share),['75%','25%']);
  assert.equal(pie.hit(slices,-.55,-.55).key,'交通');
  assert.equal(pie.hit(slices,.8,0).key,'餐饮');
  assert.equal(pie.hit(slices,0,0),null);
  assert.equal(pie.hit(slices,1,1),null);
  assert.equal(pie.distribution(rows,true).total,300);
  assert.deepEqual(pie.distribution(rows.slice(2),false),{total:0,slices:[]});
  const arcs=[], labels=[];
  const ctx={beginPath(){},closePath(){},fill(){},arc(...a){arcs.push(a);},fillText(...a){labels.push(a[0]);}};
  const canvas={getContext:()=>ctx};
  pie.draw(canvas,100,3,slices,'支出');
  assert.equal(canvas.width,300);
  assert.equal(arcs.length,4);
  assert.deepEqual(labels,['支出','2 类']);
  store.clearLocal();
  await store.importEntries(fixture.entries());
  const stats=openPage(statements,{stats:'1',month:fixture.month});
  assert.equal(stats.data.chartTotal,'¥945');
  stats.statsKind(tap({kind:'income'}));
  assert.equal(stats.data.legend.length,0);
  stats.statsKind(tap({kind:'expense'}));
  stats.periodType(tap({type:'year'}));
  wx.createSelectorQuery=()=>({in(){return this;},select(){return this;},
    boundingClientRect(cb){cb({width:100,height:100,left:20,top:30});return this;},exec(){}});
  t.after(()=>{delete wx.createSelectorQuery;});
  stats.slice({changedTouches:[{clientX:110,clientY:80}]});
  const detail=followLink();
  assert.equal(detail.data.scopeTitle,stats.data.legend[0].key);
  assert.equal(detail.data.annual,true);
  assert.equal(detail.data.scopeAmount,'¥780');
});

test('a first budget, quarterly rent and actual payments work without a full plan, including drilldown',async()=>{
  store.clearLocal();
  const date='2025-02-22';
  await store.updateJournal(d=>{d.rows.push({id:'mtestrent01',date,kind:'expense',channel:'cash',
    note:'房租',cents:900000,category:'住房水电'});});
  const page=openPage(overview,{month:'2025-02'});
  assert.equal(page.data.jars.spent,'¥9,000');
  assert.equal(page.data.groups.length,1);
  page.group(tap(page.data.groups[0]));
  assert.equal(followLink().data.count,1);
  const fixed=require('../miniprogram/lib/fixed');
  const next=fixed.change(store.status(),'',{name:'房租',amount:'9000',interval:3,anchor:date},'rent');
  await store.saveProfile(null,store.status().revision,next.starter);
  page.onShow();
  assert.equal(page.data.jars.cycles[0].balance,'¥0');
  assert.equal(page.data.jars.allocation,'¥3,000');
  page.editBudget();
  page.input({detail:{value:'2800'}});
  await page.saveBudget();
  assert.match(page.data.error,/固定开销/);
  page.input({detail:{value:'5000'}});
  await page.saveBudget();
  assert.equal(page.data.error,'');
  assert.equal(page.data.plan,null);
  assert.equal(page.data.jars.allocation,'¥5,000');
  assert.equal(page.data.jars.monthly[0].balance,'¥2,000');
  assert.equal(store.agentState().draft.facts.spend,5000);
  assert.equal(store.status().starter.facts.pay,undefined);
  page.openJar(tap(page.data.jars.cycles[0]));
  assert.equal(followLink().data.scopeAmount,'¥9,000');
  page.monthChange({detail:{value:'2025-03'}});
  assert.equal(page.data.jars.cycles[0].balance,'¥3,000');
  page.onUnload();
});

test('selected report month reaches the assistant only after send, failed questions and existing drafts survive',async t=>{
  store.clearLocal();
  store.enableAssistant();
  const agent=require('../miniprogram/lib/agent-client');
  const turn=agent.turn, requests=[];
  wx.hideKeyboard=()=>{};
  t.after(()=>{agent.turn=turn;delete wx.hideKeyboard;});
  agent.turn=async body=>{
    requests.push(body);
    if (requests.length===2) throw new Error('网络中断');
    return {model:'deepseek-flash',intent:'update',reply:'分析完成',changes:[{kind:'pay',amount:9000}]};
  };
  require('../miniprogram/pages/assistant/index');
  const assistant=nextPage;
  const rows=['2025-01-01','2025-02-02','2025-03-03'].map((date,i)=>({
    key:'wechat:asking'+i,date,kind:'expense',cents:1000*(i+1),time:'11:00:00',source:'wechat',category:'餐饮',merchant:'私人备注',
  }));
  await store.importEntries(rows);
  const stats=openPage(statements,{stats:'1',month:'2025-02'});
  stats.askReport();
  assert.match(destination,/from=stats&month=2025-02/);
  const chat=openPage(assistant,{month:'2025-02',from:'stats'});
  assert.match(chat.data.text,/2025-02/);
  assert.equal(requests.length,0);
  await chat.confirmSend({detail:{value:chat.data.text}});
  assert.equal(chat.data.error,'');
  assert.equal(requests[0].bills.net,'¥20');
  assert.equal(requests[0].bills.previous.net,'¥10');
  assert.doesNotMatch(JSON.stringify(requests[0].bills),/私人备注/);
  assert.equal(chat.data.messages.at(-1).billMonth,'2025-02');
  assert.equal(store.status().starter,null);
  assert.equal(chat.data.inputValue,'');
  chat.chooseMonth({detail:{value:'2025-01'}});
  await chat.submit('这笔消费如何调整？');
  assert.equal(requests[1].bills.month,'2025-01');
  assert.equal(chat.data.inputValue,'这笔消费如何调整？');
  chat.onUnload();
  const again=openPage(assistant,{month:'2025-03',from:'stats'});
  assert.equal(again.data.text,'这笔消费如何调整？');
  again.onUnload();
});


test('budget adjustment protects itemized costs and preserves income, annual reserves and drafts',async()=>{
  store.clearLocal();
  const profile=CashAdvice.profileFromFacts({...fixture.settings,basis:'net',pay:23000,cash:30000,start:'2026-11-30'});
  await store.saveProfile(profile,0);
  store.saveComposerText(store.agentScope(),'未完成的输入');
  const page=openPage(overview,{month:fixture.month});
  page.editBudget();
  page.input({detail:{value:'6900'}});
  await page.saveBudget();
  assert.match(page.data.error,/各项预算合计/);
  page.input({detail:{value:'7600'}});
  await page.saveBudget();
  assert.equal(page.data.error,'');
  assert.equal(store.status().profile.settings.salary,23000);
  assert.equal(store.status().profile.settings.spend,7600);
  assert.deepEqual(store.status().profile.settings.annualExpenses,profile.settings.annualExpenses);
  assert.equal(store.composerText(store.agentScope()),'未完成的输入');
  page.onUnload();
});

test('home balance follows the chosen month and keeps the sign of a net refund',()=>{
  const {dashboard}=require('../miniprogram/lib/ledger-view.js');
  const today='2026-12-01';
  const result={cases:[],reviews:[],rows:[
    ['2026-11-30','income',900000],['2026-11-30','expense',4000],
    [today,'refund',3100],[today,'expense',250],[today,'duplicate',90000],[today,'transfer',66000],
  ].map(([date,reportKind,cents],i)=>({source:'wechat',reportKind,cents,date,key:'k'+i,reportCategory:'餐饮'}))};
  const month=dashboard(result,today,undefined,{key:'week'});
  assert.equal(month.netValue,'-28.50');
  assert.equal(month.balance,'¥28.50');
  assert.equal(dashboard(result,today,'2026-11').balance,'¥8,960');
  assert.equal(dashboard(result,today,'2026-10').balance,'¥0');
});

test('recent ranges include both boundary dates, handle leap days and keep the monthly headline intact',()=>{
  const {dashboard,recentRange}=require('../miniprogram/lib/ledger-view.js');
  const today='2024-03-01';
  const result={cases:[],reviews:[],rows:[
    ['2024-01-31','expense',20000],['2024-02-01','expense',3000],['2024-02-23','expense',500],
    ['2024-02-24','income',900000],['2024-02-27','expense',300],['2024-02-28','expense',400],
    ['2024-02-29','refund',200],['2024-03-01','expense',800],['2024-03-01','duplicate',5200],
    ['2024-03-01','transfer',6500],['2024-03-01','review',3750],
  ].map(([date,reportKind,cents],i)=>({source:'wechat',reportKind,cents,date,key:'wechat:date'+i,
    reportCategory:'餐饮',time:'12:00:00'}))};
  const show=filter=>dashboard(result,today,undefined,filter);
  const recent=show({key:'three'});
  assert.deepEqual(recent.recent.map(r=>r.date),['2024-03-01','2024-02-29','2024-02-28']);
  assert.equal(recent.net,'¥8');
  assert.equal(recent.balance,'¥-8');
  assert.equal(recent.recentNet,'¥10');
  assert.equal(show({key:'week'}).recentCount,5);
  assert.equal(show({key:'thirty'}).period.start,'2024-02-01');
  assert.equal(show({key:'thirty'}).recentCount,7);
  assert.equal(show({key:'custom',start:'2024-02-29',end:'2024-02-29'}).recentNet,'¥-2');
  assert.equal(recentRange(today,'2024-02').end,'2024-02-29');
  assert.equal(recentRange('2025-01-01','2025-01',{key:'week'}).start,'2024-12-26');
  for(const [start,end] of [['2023-02-29',today],[today,'2024-03-02'],[today,'2024-02-29'],['',today]])
    assert.throws(()=>show({key:'custom',start,end}));
});

test('home applies custom ranges, keeps earlier filters on cancel, pages past five transactions and resets on month changes',async()=>{
  store.clearLocal();
  const rows=Array.from({length:34},(_,i)=>({source:'wechat',key:'wechat:recent'+i,category:'餐饮',merchant:'明细'+i,
    time:'12:30:00',date:i?'2024-02-01':'2024-01-31',kind:'expense',cents:100+i}));
  await store.importEntries(rows);
  const page=openPage(home);
  page.pickMonth({detail:{value:'2024-02'}});
  const net=page.data.net;
  assert.equal(page.data.recent.length,5);
  const field=(field,value)=>page.editDate({...tap({field}),detail:{value}});
  page.toggleRange();
  page.chooseRange(tap({key:'custom'}));
  field('draftStart','2024-03-01');
  page.customRange();
  assert.match(page.data.rangeError,/起止日期/);
  assert.equal(page.data.period.key,'month');
  field('draftStart','2024-01-31');
  field('draftEnd','2024-02-01');
  page.customRange();
  assert.equal(page.data.rangeOpen,false);
  assert.equal(page.data.recentCount,34);
  assert.equal(page.data.recentPages,3);
  const seen=new Set(page.data.recent.map(r=>r.key));
  for(let i=1;i<=2;i++) {
    page.changePage(tap({step:1}));
    for (const r of page.data.recent) seen.add(r.key);
  }
  assert.equal(seen.size,34);
  page.toggleRange();
  page.chooseRange(tap({key:'custom'}));
  field('draftStart','2024-01-05');
  page.closeRange();
  page.onShow();
  assert.equal(page.data.period.start,'2024-01-31');
  assert.equal(page.data.recentPage,2);
  assert.equal(page.data.net,net);
  page.chooseRange(tap({key:'three'}));
  assert.equal(page.data.period.end,CashPlan.today());
  assert.equal(page.data.net,net);
  page.pickMonth({detail:{value:'2024-01'}});
  assert.equal(page.data.period.key,'month');
  assert.equal(page.data.recentCount,1);
  page.onUnload();
});

const setDateField=(page,field,value)=>page.editDate({...tap({field}),detail:{value}});
function chooseDays(page,start,end) {
  page.openDates();
  setDateField(page,'draftStart',start);
  setDateField(page,'draftEnd',end);
  page.applyDates();
}

test('a custom range follows recent records through search, refunds, net charts and category drill-down',async()=>{
  store.clearLocal();
  const start='2024-12-31',end='2025-01-01';
  await store.importEntries([
    ['2024-12-30','expense',500],[start,'expense',6800],[end,'refund',800],[end,'income',25000],
    ['2025-01-02','expense',1000],['2025-01-02','review',200]
  ].map(([date,kind,cents],i)=>({date,kind,cents,source:'wechat',key:'wechat:span'+i,
    time:'11:29:00',category:'餐饮',merchant:'超市'+i})));
  const main=openPage(home);
  main.pickMonth({detail:{value:'2025-01'}});
  main.applyRange({key:'custom',start,end});
  main.navigate(tap({to:'bills'}));
  const page=followLink();
  assert.equal(page.data.monthLabel,'2024/12/31 – 2025/01/01');
  assert.equal(page.data.count,3);
  assert.equal(page.data.income,'¥250');
  assert.equal(page.data.net,'¥60');
  assert.equal(page.data.review,0);
  assert.equal(page.data.net,main.data.recentNet);
  assert.equal(page.data.details[0].shortDate,end);
  page.search({detail:{value:'超市1'}});
  assert.equal(page.data.count,1);
  page.toggleRefunds();
  assert.equal(page.data.count,1);
  assert.equal(page.data.details[0].key,'wechat:span2');
  page.toggleRefunds();
  page.mode(tap({mode:'统计'}));
  assert.equal(page.data.summary.count,3);
  assert.equal(page.data.summary.balance,'¥190');
  assert.equal(page.data.summary.comparison,'');
  assert.deepEqual(page.data.calendar,[]);
  assert.equal(page.data.chartTotal,'¥60');
  page.drill(tap({kind:'category',key:'餐饮'}));
  const detail=followLink();
  assert.equal(detail.data.count,2);
  assert.equal(detail.data.scopeAmount,page.data.chartTotal);
  assert.equal(detail.data.monthLabel,page.data.monthLabel);
  page.onShow();
  page.mode(tap({mode:'流水'}));
  assert.equal(page.data.count,3);
  page.exportDates();
  const params=Object.fromEntries(new URLSearchParams(destination.split('?')[1]));
  assert.deepEqual([params.start,params.end],[start,end]);
  page.resetDates();
  assert.equal(page.data.month,'2025-01');
  assert.equal(page.data.net,'¥2');
  assert.equal(page.data.review,1);
  main.navigate(tap({to:'summary'}));
  assert.equal(followLink().data.net,'¥2');
});

test('date picker accepts a single day and empty spans, rejects invalid dates and resets paging and month filters',async()=>{
  store.clearLocal();
  await store.importEntries(Array.from({length:65},(_,i)=>({key:'wechat:leap'+i,source:'wechat',
    date:i?'2024-02-29':'2024-03-01',time:'10:00:00',kind:'expense',category:'餐饮',cents:100,merchant:'午餐'+i})));
  const page=openPage(statements,{month:'2024-03'});
  chooseDays(page,'2024-02-29','2024-02-29');
  assert.equal(page.data.monthLabel,'2024/02/29');
  assert.equal(page.data.net,'¥64');
  assert.equal(page.data.details.length,60);
  page.more();
  assert.equal(page.data.details.length,64);
  for(const [start,end] of [['2024-03-01','2024-02-29'],['2025-02-29','2025-03-01'],['2024-03-01','2099-01-01']]){
    chooseDays(page,start,end);
    assert.ok(page.data.rangeError);
    assert.equal(page.data.datePickerOpen,true);
    page.closeDates();
    assert.equal(page.data.count,64);
  }
  chooseDays(page,'2024-02-27','2024-02-28');
  assert.equal(page.data.count,0);
  assert.equal(page.data.net,'¥0');
  assert.equal(page.data.limit,60);
  page.toggleAllMonths();
  assert.equal(page.data.net,'¥65');
  page.mode(tap({mode:'统计'}));
  assert.equal(page.data.chartTotal,'¥65');
  page.periodType(tap({type:'year'}));
  assert.equal(page.data.dateRange,null);
  assert.equal(page.data.summary.months.length,12);
  page.openDates();
  page.quickDates(tap({key:'week'}));
  assert.equal(page.data.annual,false);
  assert.equal(page.data.dateRange.end,CashPlan.today());
  page.periodType(tap({type:'month'}));
  assert.equal(page.data.net,'¥1');
});
