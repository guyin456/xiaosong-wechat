import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import engine from '../miniprogram/lib/engine.js';
import reconcileModule from '../miniprogram/lib/reconcile.js';
import journal from '../miniprogram/lib/journal.js';
import cloud from '../cloudfunctions/wealth/service.js';
import check from '../miniprogram/statements/check.js';
import reader from '../miniprogram/statements/reader.js';

const require = createRequire(import.meta.url);
const { CashBills: bills } = engine;
const { reconcile, byMonth } = reconcileModule;
const date = '2026-12-23', month = '2026-12';
let n = 0;
const note = (fields = {}) => ({ id:'manual' + ++n, cents:3800, kind:'expense', date, note:'午饭', category:'餐饮', channel:'wechat', ...fields });
function payment(fields = {}) {
  const source = fields.source || 'wechat';
  return { key:source + ':test' + ++n, source, date, time:'12:10:00', cents:3800, kind:'expense',
    merchant:'示例餐厅', description:'午餐', category:'餐饮', ...fields };
}
function run(notes, entries, accepted = []) {
  return reconcile(entries, journal.validate({rows:notes, accepted, revision:0}));
}
const total = (result) => bills.summarize(result.rows).spend;

test('manual records count immediately, cash stays separate, only comparable kinds are matched', () => {
  const rows = [note(), note({channel:'cash'}), note({kind:'refund'}), note({kind:'income'})];
  const first = run(rows, []);
  assert.equal(total(first),7600);
  assert.equal(byMonth(first,month).missing.length,3);
  const data = [payment(), payment({kind:'transfer'}), payment({kind:'income'}), payment({kind:'refund'})];
  const result = run(rows, data);
  assert.equal(total(result),7600);
  assert.equal(byMonth(result,month).matched.length,3);
  assert.equal(byMonth(result,month).separate.length,1);
  assert.equal(result.only.length,0);
  assert.equal(bills.summarize(result.rows).refund,3800);
  assert.equal(data[0].manualId,undefined);
});
test('ambiguous equal transactions never pair automatically or multiply the total', () => {
  const a = payment(), b = payment();
  const m = note(), m2 = note();
  for (const [notes,entries] of [[[m,m2],[a]],[[m],[a,b]],[[m,m2],[a,b]]]) {
    const result = run(notes, entries);
    assert.equal(byMonth(result,month).check.length,notes.length);
    assert.equal(total(result),entries.length*3800);
    assert.equal(result.only.length,0);
  }
  const result = run([{...m,link:a.key},m2],[a,b]);
  assert.equal(byMonth(result,month).matched.length,2);
  assert.equal(result.cases[1].bill.key,b.key);
  assert.throws(() => run([{...m,link:a.key},{...m2,link:a.key}],[a,b]));
  assert.throws(() => run([{...m,link:a.key}],[a,b],[a.key]));
});
test('amount, nearby date, channel and category discrepancies require review, decisions can be undone', () => {
  const m = note();
  const b = payment({ cents:3600 });
  for (const item of [b, payment({date:'2026-12-24'}), payment({source:'alipay'}), payment({category:'其他类别'})]) {
    const result = run([m],[item]);
    assert.equal(byMonth(result,month).check.length,1);
    assert.equal(total(result),item.cents);
  }
  const draft = {revision:0,rows:[m],accepted:[]};
  assert.equal(check.monthView(reconcile([b],draft),month,'check',20).cards[0].gap,'相差 ¥2');
  assert.equal(total(run([{...m,separate:true}],[b])),7400);
  const paired = run([{...m,link:b.key}],[b]);
  assert.equal(total(paired),3600);
  assert.equal(paired.cases[0].row.cents,3800);
  assert.equal(byMonth(run([m],[b],[b.key]),month).confirmed.length,1);
  assert.equal(byMonth(run([],[b]),month).only.length,1);
  assert.equal(byMonth(run([m],[b]),month).check.length,1);
});
test('confirmed pairs use the statement month even when the note is the only row on its date', () => {
  const paymentOnFirst = payment({ date: '2027-01-01' });
  const record = note({date:'2026-12-31'});
  assert.equal(byMonth(run([record],[paymentOnFirst]),month).check.length,1);
  const paired = run([{...record,link:paymentOnFirst.key}],[paymentOnFirst]);
  assert.equal(byMonth(paired,month).matched.length,0);
  assert.equal(byMonth(paired,'2027-01').matched[0].row.date,'2026-12-31');
  assert.equal(total(paired),3800);
});
test('CSV, Excel and card exports work together including repeated files and linked wallet debits', async () => {
  const xlsx = require('../miniprogram/statements/vendor/xlsx-0.20.3.min');
  const book = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([
    ['交易时间','收/支','金额(元)','交易对方','支付方式','商户单号'],
    [date + ' 12:10:00','支出',38,'示例餐厅','建设银行储蓄卡','wx101']
  ]);
  xlsx.utils.book_append_sheet(book,sheet,'明细');
  const files = [
    ['微信支付.xlsx',xlsx.write(book,{bookType:'xlsx',type:'array'})],
    ['支付宝.csv', '交易时间,交易分类,商品说明,交易对方,收/支,金额,交易订单号\n' + date + ' 18:30:00,交通出行,乘车,公交,支出,3.50,ali03'],
    ['建设银行.csv','交易日期,交易时间,借方发生额(元),贷方发生额(元),对方账户名称,摘要\n' + date + ',12:10:03,38.00,,示例餐厅,财付通微信支付\n' + date + ',18:55:12,56,,商场,购物'],
  ];
  const parsed = [];
  for (const [name,file] of files) {
    const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file;
    const {entries} = await reader.parse({name},() => bytes);
    parsed.push(...entries);
  }
  assert.deepEqual(parsed.map((e)=>e.source),['wechat','alipay','bank','bank']);
  const entries = bills.normalize({ entries:parsed.concat(parsed),files:[] }).entries;
  const notes = [note(),note({channel:'bank', category:'日用购物', cents:5600}),note({channel:'alipay',category:'交通出行',cents:350})];
  const result = run(notes,entries);
  assert.equal(byMonth(result,month).matched.length,3);
  assert.equal(result.duplicates.length,1);
  assert.equal(total(result),9750);
  const uncertain = run([], [payment({method:''}),payment({source:'bank',channel:'微信支付'})]);
  assert.equal(uncertain.reviews.length,1);
  assert.equal(total(uncertain),3800);
});
test('backup restores pairing and manual-only entries, does not duplicate or overwrite edited notes', async () => {
  const b = payment();
  const original = note({ link:b.key });
  const data = {version:1,settings:null,records:[],bills:{entries:[b],files:[]},journal:{...journal.empty(),rows:[original,note({channel:'cash'})]}};
  const restored = await reader.parse({name:'个人备份.json'},() => JSON.stringify(data));
  const once = journal.merge(journal.empty(),restored.journal);
  once.rows[0].note = '已改备注';
  const again = journal.merge(once,restored.journal);
  assert.equal(again.rows.length,2);
  assert.equal(again.rows[0].note,'已改备注');
  assert.equal(total(reconcile(restored.entries,again)),7600);
});
test('journal sync enforces account scope and optimistic revision, rejects invalid amounts and IDs',async () => {
  const docs = new Map();
  const db = { async get(id) {return structuredClone(docs.get(id))}, async put(id,v) {docs.set(id,structuredClone(v))}, async transaction(work) { return work(db) } };
  const one = cloud.service(db,cloud.APPID,'alice'), other = cloud.service(db,cloud.APPID,'bob');
  const file = {...journal.empty(),rows:[note()]};
  assert.equal((await one.saveJournal({journal:file})).revision,1);
  await assert.rejects(one.saveJournal({journal:file}),{code:'CONFLICT'});
  assert.deepEqual((await one.getJournal()).rows,file.rows);
  assert.deepEqual(await other.getJournal(),journal.empty());
  for(const change of [{cents:-1},{cents:1.2},{id:'../bad'},{date:'nope'},{channel:'invalid'}]) {
    await assert.rejects(other.saveJournal({journal:{...file,rows:[note(change)]}}));
  }
});
test('daily form, import, reconcile and undo operate across real page controllers', async (t) => {
  const memory = new Map();
  const store = require('../miniprogram/lib/store');
  let definition, familyEntry;
  const content = '交易时间,交易类型,收/支,金额,交易对方,当前状态\n' + date + ' 12:00:00,餐饮,支出,36,午餐店,支付成功';
  globalThis.Page = (value) => { definition = value; };
  globalThis.wx = {
    getStorageSync: (key) => structuredClone(memory.get(key)),
    setStorageSync: (key,v) => memory.set(key,structuredClone(v)),
    removeStorageSync: (key) => memory.delete(key),
    showModal: (options) => options.success({confirm:true}),
    navigateBack: () => {}, showToast() {},setNavigationBarTitle() {},
    navigateTo: ({success}) => success?.({eventChannel:{emit(event,entry) {if (event === 'expense') familyEntry = entry;}}}),
    getFileSystemManager: () => ({ readFile(args) {args.success({data:new TextEncoder().encode(content).buffer});} }),
  };
  t.after(() => {delete globalThis.Page;delete globalThis.wx;});
  const pages = {};
  function open(path,options = {}) {
    if(!pages[path]) { require('../miniprogram/' + path); pages[path] = definition; }
    const page = {...pages[path],data:structuredClone(pages[path].data),
      setData(update) {Object.assign(this.data,update);}, getOpenerEventChannel(){return null;}};
    page.onLoad(options);
    page.onShow();
    return page;
  }
  const entry = open('pages/entry/index');
  entry.setData({ amount:'38.123',date,note:'私人午餐', category:'餐饮', sharing:true });
  await entry.save();
  assert.equal(store.notebook().rows.length,0);
  entry.setData({amount:'38'});
  await entry.save();
  const id = store.notebook().rows[0].id;
  assert.equal(familyEntry.cents,3800);
  assert.ok(!JSON.stringify(familyEntry).includes('私人'));
  assert.equal(familyEntry.key,'manual_' + id);
  const screen = open('statements/index');
  const files = [{name:'微信支付.csv',path:'wechat',size:500}];
  assert.equal(screen.data.net,'¥38');
  await screen.pick(files);
  assert.equal(screen.data.net,'¥36');
  assert.equal(screen.data.mode,'对账');
  assert.equal(screen.data.check.cards[0].gap,'相差 ¥2');
  const key = screen.data.check.cards[0].bill.key;
  const event = (dataset) => ({currentTarget:{dataset}});
  screen.mode(event({mode:'统计'}));
  screen.reviewRows(event({kind:'review',key:'review'}));
  assert.equal(screen.data.mode,'对账');
  assert.equal(screen.data.check.tab,'check');
  await screen.pair(event({id,key}));
  assert.equal(store.notebook().rows[0].link,key);
  await screen.pick(files);
  assert.equal(store.ledger().length,1);
  assert.equal(screen.data.check.matched,1);
  assert.equal(screen.data.net,'¥36');
  await screen.separate(event({id,action:'split'}));
  assert.equal(screen.data.net,'¥74');
  await screen.accept(event({key}));
  assert.deepEqual(store.notebook().accepted,[key]);
  await screen.accept(event({key,undo:true}));
  await screen.separate(event({id,action:'auto'}));
  assert.equal(screen.data.net,'¥36');
  const editor = open('pages/entry/index',{id});
  editor.setData({amount:'36'});
  await editor.save();
  screen.onShow();
  assert.equal(screen.data.check.matched,1);
  await open('pages/entry/index',{id}).remove();
  screen.onShow();
  assert.equal(store.notebook().rows.length,0);
  assert.equal(screen.data.net,'¥36');

  store.clearLocal();
  const payments = require('./fixtures/ledger.cjs').entries().map(row=>({...row,key:row.source+':'+row.key}));
  await store.importEntries(payments);
  await store.updateJournal(d=>{
    d.rows = [
      ['01','早餐',22,'wechat','餐饮'],['04','打车',48,'alipay','交通出行'],
      ['11','午餐',36,'wechat','餐饮'],['21','买花',55,'bank','日用购物'],
    ].map(([day,note,yuan,channel,category],index)=>({
      id:'mfixture'+index, date:'2026-12-'+day, cents:yuan*100, kind:'expense',category,note,channel
    }));
  });
  const review = open('statements/index',{check:'1'});
  const lunch = review.data.check.cards[0];
  const net = review.data.net;
  assert.equal(review.data.check.matched,2);
  await review.pair(event({id:lunch.id,key:lunch.bill.key}));
  assert.equal(review.data.check.matched,3);
  assert.equal(review.data.check.pending,0);
  assert.equal(review.data.net,net);
  assert.equal(open('statements/index',{check:'1'}).data.check.matched,3);
});
