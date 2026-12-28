import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import qing from '../miniprogram/statements/qing.js';
import engine from '../miniprogram/lib/engine.js';
import history from '../miniprogram/lib/history.js';
import matching from '../miniprogram/lib/reconcile.js';
import journal from '../miniprogram/lib/journal.js';
import reader from '../miniprogram/statements/reader.js';
import report from '../miniprogram/statements/report.js';
import cloud from '../cloudfunctions/wealth/service.js';

const require = createRequire(import.meta.url);
const XLSX = require('../miniprogram/statements/vendor/xlsx-0.20.3.min.js');
const day = '2026-10-03';
const csv = '\uFEFF小青账导出\r\n账本,记账时间,收支类型,金额（元）,一级分类,二级分类,账户,备注,币种,不计收支\r\n';
const lunch = '个人,2026/10/3 12:10,支出,-18.60,餐饮,午餐,微信支付,"公司,附近\n小店",CNY,否';
const file = { name:'小青账.csv', path:'local', size:100 };
const rows = async (raw, name = '小青账.csv') => {
  const [tab] = await qing.read({ ...file, name }, () => Buffer.from(raw));
  return qing.parse(tab,tab.head.map);
};
const run = entries => matching.reconcile(entries, journal.empty());
const bill = { key:'wechat:example', date:day, time:'12:10:00', source:'wechat', kind:'expense',
  cents:1860, merchant:'小店', description:'工作餐', category:'餐饮' };

test('CSV and XLSX route to preview, preserve date, cents, original category and note without exposing account identifiers', async () => {
  const raw = csv + lunch + '\r\n个人,2026年10月1日,收入,"￥3,240.50",工资,,某银行12345678,月薪,人民币,否\r\n' +
    '个人,20261004,退款,2.08,餐饮,,支付宝,退款,CNY,0';
  const set = await rows(raw);
  const {entries, skipped, totals} = qing.preview(set,[]);
  assert.equal(skipped.length,0);
  assert.deepEqual(totals,{expense:1860,income:324050,refund:208});
  assert.equal(entries[0].date,day);
  assert.equal(entries[0].time,'12:10:00');
  assert.equal(entries[0].merchant,'公司,附近\n小店');
  assert.equal(entries[0].description,'个人 · 餐饮 / 午餐 · 微信');
  assert.equal(entries[0].category,'餐饮');
  assert.equal(history.channel(entries[1]),'bank');
  assert.ok(!JSON.stringify(entries).includes('12345678'));
  assert.equal(report.selectRows(entries,null,'小青账').length,3);
  await assert.rejects(reader.parse({...file,name:'随手改名.csv'},()=>Buffer.from(raw)),{code:'QING'});
  const usual = await reader.parse({name:'微信.csv'},()=>Buffer.from('交易时间,交易类型,收/支,金额,当前状态\n2026-10-01,餐饮,支出,12,支付成功'));
  assert.equal(usual.entries[0].source,'wechat');
});

test('Excel chooses the detail sheet over the summary and handles split amounts, time fractions and 1904 dates', async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['分类','支出合计'],['餐饮',56]]),'分类汇总');
  const serial = Date.parse(day + 'T00:00:00Z') / 86400000 + 25569;
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['日期','时间','收入','支出','分类','子分类','账户','备注'],
    [serial,.5,0,1.09,'交通','公交','现金','返程'],
    [serial,.625,500,null,'工资','','银行卡',''],
    [serial,.5,350,12,'转账','','',''],
  ]),'明细');
  for (const type of ['xlsx','xls']) {
    const bytes = XLSX.write(book,{type:'buffer',bookType:type});
    const tabs = await qing.read({name:'年账.'+type},()=>bytes);
    const tab = tabs[0];
    assert.equal(tab.name,'明细');
    const lines = qing.parse(tab, tab.head.map);
    assert.equal(lines[0].entry.date,day);
    assert.equal(lines[0].entry.time,'12:00:00');
    assert.equal(lines[0].entry.cents,109);
    assert.equal(lines[0].entry.category,'交通出行');
    assert.equal(lines[1].entry.kind,'income');
    assert.match(lines[2].reason,/转账/);
    tab.date1904 = true;
    tab.rows[1][0] -= 1462;
    assert.equal(qing.parse(tab,tab.head.map)[0].date,day);
    await assert.rejects(reader.parse({name:'年账.'+type},()=>bytes),{code:'QING'});
  }
});

test('rejects ambiguous amounts, transfers, excluded rows, foreign currency, invalid dates and unknown directions', async () => {
  const raw = ['日期,类型,金额,分类,不计收支,币种',
    '2026/2/29,支出,1,超市,否,CNY',day+',支出,0.001,超市,否,CNY',day+',转账,100,日常,否,CNY',
    day+',支出,1200,信用卡还款,否,CNY',day+',收入,42,工资,是,CNY',day+',收入,42,工资,否,USD',
    day+',支出,0,午餐,否,元',day+',未知,18,晚餐,否,元',day+',收入,-120,工资,否,元',
    day+',支出,"1,00",午餐,否,元',day+',支出,18,晚餐,否,元'].join('\n');
  const lines = await rows(raw);
  assert.equal(lines.filter(line => line.reason).length,10);
  assert.equal(lines.at(-1).entry.cents,1800);
  assert.equal(lines[0].number,2);
  assert.throws(()=>qing.parse({}, {date:1,amount:1}),/同一列/);
  assert.throws(()=>qing.parse({}, {date:1}),/金额列/);
  await assert.rejects(qing.read({...file,size:13000000},()=>assert.fail()),/12 MB/);
});

test('renaming, reordering and reimport do not collapse genuine equal purchases or overwrite user changes', async () => {
  const item = lunch.replace('公司','另外');
  const a = await rows(csv + [lunch,lunch,item].join('\n'));
  const b = await rows(csv + [item,lunch,lunch].join('\n'),'new.csv');
  const { entries } = qing.preview(a,[]);
  assert.equal(new Set(entries.map(e=>e.key)).size,3);
  entries[0].chosenCategory = '其他';
  assert.equal(qing.preview(b,entries).repeat,3);
  const restored = await reader.parse({name:'旧账.json'}, () => JSON.stringify({
    version:1, settings:null,records:[], bills:{entries,files:[]},journal:journal.empty(),
  }));
  assert.equal(restored.entries[0].chosenCategory,'其他');
  assert.equal(qing.preview(b,restored.entries).entries.length,0);
  assert.equal(qing.preview(b,[entries[0]]).entries.length,2);
  assert.equal(run(entries).only.length,0);
});

test('one later payment holds only one old copy, review and explicit decisions work in both directions', async () => {
  const lines = await rows(csv + [lunch,lunch,lunch.replace('微信支付','现金')].join('\n'));
  const {entries} = qing.preview(lines,[]);
  const result = run([...entries,bill]);
  assert.equal(result.reviews.length,1);
  assert.equal(engine.CashBills.summarize(result.rows).spend,3*1860);
  assert.equal(run([{...entries[0],chosenKind:'transfer'},entries[1],bill]).reviews.length,0);
  assert.equal(run([{...entries[0],chosenKind:'expense'},bill]).reviews.length,0);
  assert.equal(qing.preview(lines,run([bill]).rows).conflict,2);
  const manual = {id:'mtest001',date:day,cents:1860,kind:'expense',channel:'wechat',category:'餐饮',note:'午餐'};
  const original = { ...journal.empty(), rows:[manual] };
  const prior = matching.reconcile([],original);
  assert.equal(qing.preview([lines[0]],prior.rows).conflict,1);
  const separate = qing.preview([lines[0]],prior.rows,new Set([entries[0].key]));
  assert.equal(engine.CashBills.summarize(matching.reconcile(separate.entries,original).rows).spend,3720);
  assert.equal(matching.reconcile([entries[0]],original).cases[0].state,'matched');
});

test('unknown columns can be mapped, signed amounts require opt-in and split amount conflicts stay out', async () => {
  const raw = '日期\t金额\t分类\n2026/01/12\t-12.30\t早餐\n2026/01/13\t100\t工资';
  const [tab] = await qing.read({name:'new.tsv'},()=>Buffer.from(raw));
  const map = tab.head.map;
  assert.equal(qing.parse(tab,map).filter(line => line.entry).length,0);
  assert.deepEqual(qing.parse(tab,map,true).map(line => line.entry.kind),['expense','income']);
  assert.throws(()=>qing.parse(tab,{date:0,category:2}),/选择日期和金额/);
  const lines = await rows('日期,支出,收入,类型,账单编号\n' + day + ',9,0,收入,a\n' + day + ',9,0,支出,b\n' + day + ',9,0,支出,b');
  assert.equal(lines.filter(line=>line.entry).length,1);
  assert.match(lines[2].reason,/编号重复/);
});

test('legacy CSV decoding still works for the original payment import and the migration preview', async () => {
  // GB18030 encoding of 日期,金额,收支,分类 and 支出,餐饮
  const legacy = Buffer.concat([Buffer.from('c8d5c6da2cbdf0b6ee2ccad5d6a72cb7d6c0e0','hex'),
    Buffer.from('\n2026-10-03,9.25,'), Buffer.from('d6a7b3f62cb2cdd2fb','hex')]);
  const migrated = await rows(legacy);
  assert.equal(migrated[0].entry.cents,925);
  assert.equal(migrated[0].entry.category,'餐饮');
  const standard = await reader.parse({name:'微信.csv'},()=>legacy);
  assert.equal(standard.entries[0].cents,925);
  assert.equal(standard.entries[0].kind,'expense');
});

function mockWechat(t) {
  const cache = new Map();
  const storePath = require.resolve('../miniprogram/lib/store');
  delete require.cache[storePath];
  globalThis.wx = {
    getStorageSync:k=>structuredClone(cache.get(k)),setStorageSync:(k,v)=>cache.set(k,structuredClone(v)),
    removeStorageSync:k=>cache.delete(k),
  };
  t.after(()=>{ delete globalThis.wx; delete globalThis.Page; delete require.cache[storePath]; });
  return require(storePath);
}

test('page defaults to one month, cancel writes nothing, preview-all skips the pilot, ledger changes invalidate confirmation', async t => {
  const store = mockWechat(t);
  let ctrl, confirm = false;
  const content = csv + [lunch,lunch.replace('10/3','9/3'),lunch.replace('个人','旅行')].join('\n');
  globalThis.Page = value=>{ctrl=value;};
  wx.showModal = opt=>opt.success({confirm});
  wx.getFileSystemManager = ()=>({readFile:opt=>opt.success({data:Buffer.from(content)})});
  require('../miniprogram/statements/migrate');
  const page = { ...ctrl,data:structuredClone(ctrl.data),setData(u){Object.assign(this.data,u)},getOpenerEventChannel(){return null;} };
  page.onLoad();
  await page.open(file);
  assert.equal(page.data.summary.count,1);
  assert.equal(page.data.months[page.data.month],'2026-10');
  assert.equal(page.data.books[page.data.book],'个人');
  await page.save();
  assert.equal(store.ledger().length,0);
  confirm = true;
  await page.save();
  assert.equal(page.data.saved.count,1);
  page.all();
  assert.equal(page.data.summary.repeat,1);
  assert.equal(page.data.summary.count,1);
  await page.save();
  assert.equal(store.ledger().length,2);
  assert.deepEqual(store.notebook(),journal.empty());
  page.all();
  assert.equal(page.data.summary.repeat,2);
  page.chooseBook(2);
  page.separate({currentTarget:{dataset:{key:page.preview.skipped[0].entry.key}}});
  assert.equal(page.data.summary.count,1);
  store.device();
  await page.save();
  assert.match(page.data.error,/账本有更新/);
  assert.equal(store.ledger().length,2);
  page.onUnload();
});

test('large histories use bill pages instead of a single journal, preserve privacy, and resume after partial cloud import',async t=>{
  const store = mockWechat(t);
  const lines = await rows(csv + Array.from({length:1801},(_,i)=>lunch.replace('公司','店'+i)).join('\n'));
  const {entries} = qing.preview(lines,[]);
  await store.importEntries(entries,null,{token:store.importToken()});
  assert.equal(store.ledger().length,1801);
  assert.equal(store.notebook().rows.length,0);

  const docs = new Map();
  const db = {
    get:async id=>structuredClone(docs.get(id)),put:async (id,row)=>docs.set(id,structuredClone(row)),
    transaction:async work=>work(db),
    range:async (prefix,cursor,limit)=>[...docs.keys()].filter(id=>id.startsWith(prefix)&&id>prefix+cursor).sort()
      .slice(0,limit).map(id=>({_id:id,...structuredClone(docs.get(id))})),
  };
  const actions = [];
  let writes = 0, fail = true;
  wx.cloud = {callFunction: async ({data})=>{
    actions.push(data.action);
    if (data.action==='importBills' && ++writes===2 && fail) throw Error('interrupted');
    const api = cloud.service(db,cloud.APPID,'migration-user');
    return {result:{ok:true,data:await api[data.action](data)}};
  }};
  await store.connect();
  store.setAI('classify',true);
  const partial = entries.slice(0,127);
  const migrate = list=>store.importEntries(list,null,{token:store.importToken(),progress(){}});
  await assert.rejects(migrate(partial),/无法连接/);
  fail=false;
  await store.connect();
  assert.equal(store.ledger().length,60);
  const rest = qing.preview(lines.slice(0,127),store.ledger());
  assert.equal(rest.entries.length,67);
  assert.equal((await migrate(rest.entries)).added,67);
  await store.connect();
  assert.equal(store.ledger().length,127);
  assert.equal(store.ledger().every(history.isQing),true);
  assert.equal(actions.some(a=>/classify|family|ask|saveJournal|savePlan/i.test(a)),false);
  assert.equal(qing.preview(lines.slice(0,127),store.ledger()).repeat,127);
  assert.equal((await cloud.service(db,cloud.APPID,'other-user').listBills({})).entries.length,0);
});

test('migration prefers the purchase date across months and skips a clock value with no date', async () => {
  const purchase = await rows('记账时间,消费日期,类型,金额\n2026-12-01 10:18,2026-11-30,支出,50');
  assert.equal(qing.preview(purchase,[]).entries[0].date,'2026-11-30');
  const clock = qing.preview(await rows('记账时间,类型,金额\n10:18,支出,50'),[]);
  assert.equal(clock.entries.length,0);
  assert.equal(clock.skipped.length,1);
});

const historical = async entries => qing.preview(await rows([
  '账本,记账时间,收支类型,金额（元）,一级分类,二级分类,账户,商户,备注',
  ...entries,
].join('\n')),[]).entries;

test('prior Qing imports resolve a cross-year purchase and partial refunds in either file order without writes',async()=>{
  const entries=await historical([
    '日常,2025/12/29,支出,108.70,购物,数码,支付宝,松果数码,蓝牙耳机',
    '日常,2026/01/03,退款,8.70,退款,,支付宝,松果数码,退差价',
    '日常,2026/01/16,退款,100,退款,,支付宝,松果数码,耳机退款',
  ]);
  const [paid,first,last]=entries;
  const input=structuredClone(entries);
  for(const order of [entries,[last,paid,first]]) {
    const {rows}=run(order);
    const credits=rows.filter(r=>r.reportKind==='refund');
    assert.ok(credits.every(r=>r.refundOf===paid.key && r.smartRefund));
    assert.equal(rows.find(r=>r.key===paid.key).returnedCents,10870);
    require('../miniprogram/lib/classification').annotate(rows);
    assert.ok(credits.every(r=>r.categoryPath==='购物 / 数码'));
    assert.deepEqual([...require('../miniprogram/lib/jars').assignments([{key:'gadget',name:'兴趣'}],rows,
      {[paid.key]:'gadget'}).values()],Array(3).fill('gadget'));
    assert.equal(engine.CashBills.summarize(rows).refund,10870);
  }
  assert.deepEqual(entries,input);
});

test('Qing smart refunds only link meaningful matches in the right book, channel and date range',async()=>{
  const entries=await historical([
    '日常,2026/04/02 12:00,支出,33,餐饮,午餐,微信,,街角面馆',
    '日常,2026/04/03,退款,33,退款,,微信,,退款-街角面馆',
  ]);
  const [paid,credit]=entries;
  const match=(p=paid,c=credit)=>run([p,c]).rows[1];
  assert.equal(match().refundOf,paid.key);
  assert.equal(match(paid,{...credit,date:'2026-04-02',time:'11:59:59'}).refundOf,'');
  assert.equal(match(paid,{...credit,date:'2026-08-03'}).refundOf,'');
  assert.equal(match({...paid,description:'旅行 · 餐饮 / 午餐 · 微信'}).refundOf,'');
  assert.equal(match({...paid,key:paid.key.replace('wechat','alipay'),description:'日常 · 餐饮 / 午餐 · 支付宝'}).refundOf,'');
  assert.equal(match({...paid,chosenKind:'transfer'}).refundOf,'');
  assert.equal(match({...paid,cents:3299}).refundOf,'');
  assert.equal(match({...paid,merchant:'街角米店'}).refundOf,'');
  for(const merchant of ['微信支付','餐饮 / 午餐','美团','[号码]','[已隐藏]','退款','']) {
    const row=match({...paid,merchant},{...credit,merchant});
    assert.equal(row.refundOf,'');
    assert.ok(row.refundSuggestions?.length);
  }
  const result=run([...entries,{...bill,date:paid.date,cents:paid.cents}]);
  assert.equal(result.rows[0].reportKind,'review');
  assert.equal(result.rows[1].refundOf,'');
});

test('Qing smart refunds respect manual decisions, over-refunds, competing orders, and purchase overrides', async()=>{
  const [pay,credit]=await historical([
    '日常,2026/05/12,支出,180,购物,衣服,微信,松林衣橱,风衣',
    '日常,2026/05/14,退款,120,退款,,微信,松林衣橱,部分退款',
  ]);
  const earlier={...pay,date:'2026-05-11',key:pay.key+'a'};
  const later={...credit,date:'2026-05-15',key:credit.key+'b'};
  const competing=run([pay,earlier,credit]).rows[2];
  assert.equal(competing.refundOf,'');
  assert.deepEqual(competing.refundSuggestions.map(r=>r.key),[pay.key,earlier.key]);
  const over=run([pay,credit,later]).rows;
  assert.ok(over.slice(1).every(r=>!r.refundOf && r.refundSuggestions.length===1));
  assert.equal(over[0].returnedCents,undefined);
  const runWith=refunds=>matching.reconcile([pay,earlier,credit],{...journal.empty(),refunds}).rows[2];
  assert.equal(runWith({[credit.key]:earlier.key}).refundOf,earlier.key);
  const detached=matching.reconcile([pay,credit],{...journal.empty(),refunds:{[credit.key]:''}}).rows[1];
  assert.equal(detached.refundOf,'');
  assert.equal(detached.refundSuggestions,undefined);
  const smaller={...later,cents:6000};
  const partial=matching.reconcile([pay,credit,smaller],{...journal.empty(),refunds:{[credit.key]:pay.key}}).rows;
  assert.equal(partial[2].refundOf,pay.key);
  assert.equal(partial[0].returnedCents,18000);
  assert.equal(matching.reconcile([pay,credit],{...journal.empty(),changes:{[pay.key]:{deleted:true}}}).rows[0].refundOf,'');
});
