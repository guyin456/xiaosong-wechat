import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import cloud from '../cloudfunctions/wealth/service.js';
import {createMigration} from '../miniprogram/lib/migration.js';
import icons from '../miniprogram/lib/icons.js';
import journal from '../miniprogram/lib/journal.js';
import family from '../miniprogram/lib/family.js';
import qing from '../miniprogram/statements/qing.js';
const require=createRequire(import.meta.url);
const tick = () => new Promise(resolve=>setImmediate(resolve));
const rows = n => Array.from({length:n},(_,i)=>({
  key:'other:xq1:wechat:sample:'+i,date:'2026-01-03',time:'12:00:00',source:'other',
  kind:'expense',category:'餐饮',cents:2000+i,merchant:'食堂',description:'餐饮 / 午餐 · 微信'
}));
const info={month:'2026-01',skipped:0,range:'2026-01-01 至 2026-01-31'};
function fixture(t) {
  const cache = new Map(), docs = new Map(), calls = [];
  const db = {
    production:true,
    get:async key=>structuredClone(docs.get(key)),
    put:async (key,row)=>docs.set(key,structuredClone(row)),
    transaction:async work=>work(db),
    countBills:async prefix=>[...docs.keys()].filter(k=>k.startsWith(prefix)).length,
    range:async (prefix,cursor,limit)=>[...docs.keys()].filter(k=>k.startsWith(prefix)&&k>prefix+cursor)
      .sort().slice(0,limit).map(k=>({_id:k,...structuredClone(docs.get(k))})),
  };
  const env={LEDGER_ENCRYPTION_KEY:'12'.repeat(32)};
  const who='synthetic';
  const api=(actor,action)=>cloud.service(db,cloud.APPID,who,env,actor,action);
  globalThis.wx = {
    getStorageSync:k=>structuredClone(cache.get(k)),
    setStorageSync:(k,v)=>cache.set(k,structuredClone(v)),removeStorageSync:k=>cache.delete(k),
    getStorageInfoSync:()=>({keys:[...cache.keys()]}),
    showModal:o=>o.success({confirm:true}),showToast(){},navigateBack(){},setNavigationBarTitle(){},
    cloud:{callFunction:async ({data})=>{
      calls.push(data.action);
      return {result:{ok:true,data:await api(data.actor,data.action)[data.action](data)}};
    }},
  };
  const load = () => {
    for(const file of ['statements/check','pages/family/insights','statements/organize']){
      if(existsSync(new URL('../miniprogram/'+file+'.js',import.meta.url)))delete require.cache[require.resolve('../miniprogram/'+file)];
    }
    delete require.cache[require.resolve('../miniprogram/pages/overview/buckets')];
    delete require.cache[require.resolve('../miniprogram/lib/store')];
    return require('../miniprogram/lib/store');
  };
  let definition;
  globalThis.Page=d=>{definition=d;};
  function page(file,options={}) {
    const name='../miniprogram/'+file;
    delete require.cache[require.resolve(name)];
    require(name);
    const instance={...definition,data:structuredClone(definition.data),setData(data){Object.assign(this.data,data);},
      getOpenerEventChannel(){return null;}};
    instance.onLoad?.(options);
    instance.onShow?.();
    return instance;
  }
  t.after(()=>{delete globalThis.wx;delete globalThis.Page;});
  return {load,docs,cache,calls,page,api};
}
const tap=dataset=>({currentTarget:{dataset}});
test('migration leaves the page, pauses, restarts from the cached checkpoint and keeps new hand entries',async t=>{
  const {load,page,cache,calls}=fixture(t);
  const store=load();
  await store.connect();
  const p=page('statements/migrate');
  const entries=rows(173);
  p.preview={entries};p.token=store.importToken();
  p.setData({ready:true,summary:info});
  await p.save();
  p.onUnload();
  store.migration.pause();
  await tick();
  const progress=store.migration.status();
  assert.equal(progress.state,'paused');
  assert.equal(progress.done,80);
  assert.equal(store.ledger().length,80);
  await store.updateJournal(draft=>{draft.rows.push({id:'mexample01',date:'2026-01-10',kind:'expense',
    cents:500,channel:'cash',note:'地铁',category:'交通出行'});});
  const next=load();
  assert.equal(next.migration.status(),null);
  await next.connect();
  assert.equal(next.migration.status().state,'paused');
  await next.migration.resume();
  assert.equal(next.migration.status().percent,100);
  assert.equal(next.ledger().length,173);
  assert.equal(next.checkedLedger().rows.length,174);
  assert.equal(calls.filter(x=>x==='importBills').length,5);
  assert.ok(![...cache.keys()].some(k=>k.includes('qing-job-')));
  assert.ok(!calls.includes('classifyBills'));
  await next.connect();
  assert.equal(next.ledger().length,173);
});
test('no successful reply after a cloud write, cold launch reads the committed keys and skips resending them',async t=>{
  const {load,calls}=fixture(t);
  const store=load();
  await store.connect();
  const call=wx.cloud.callFunction;
  let release;
  const gate=new Promise(r=>{release=r;});
  wx.cloud.callFunction=async args=>{
    const result=await call(args);
    if(args.data.action==='importBills') await gate;
    return result;
  };
  const original=store.migration.begin(rows(105),info);
  await tick();
  store.device();
  release();
  await original;
  assert.equal(store.ledger().length,0);
  assert.equal(store.migration.status(),null);
  const reboot=load();
  await reboot.connect();
  await reboot.migration.auto();
  assert.equal(reboot.ledger().length,105);
  assert.equal(new Set(reboot.ledger().map(r=>r.key)).size,105);
  assert.equal(calls.filter(x=>x==='importBills').length,3);
  reboot.clearCloud();
  assert.ok(!wx.getStorageInfoSync().keys.some(k=>k.includes('qing-job')));
});
test('storage full, wrong reply and account switch cannot advance a checkpoint',async()=>{
  const cache=new Map();
  let fail=true, sent=0;
  const task=createMigration({owner:()=> 'a',load:k=>structuredClone(cache.get(k)),remove:k=>cache.delete(k),
    save:(k,v)=>{if (fail && k.endsWith('-40')) throw Error('quota');cache.set(k,structuredClone(v));},
    append:()=>assert.fail('no write'),keys:()=>[],send:async entries=>{
      sent++;return {added:entries.length,entries:entries.map(e=>({...e,key:'wrong'}))};
    }});
  assert.throws(()=>task.begin(rows(60),info),/空间/);
  assert.equal(sent,0);assert.equal(cache.size,0);
  fail=false;
  await task.begin(rows(60),info);
  assert.equal(task.status().state,'paused');
  assert.equal(task.status().done,0);
  task.discard();
  assert.equal(cache.size,0);
});
test('import edit, recycle, re-import and restore use one stable transaction and encrypted corrections',async t=>{
  const {load,page,docs,api}=fixture(t);
  const store=load();
  await store.connect();
  const [bill]=rows(1);
  await store.importEntries([bill]);
  const edit=()=>page('pages/entry/index',{bill:encodeURIComponent(bill.key)});
  const entry=edit();
  entry.setData({amount:'13.50',date:'2026-02-05',note:'改后备注',kind:'income',category:'工资 / 奖金'});
  entry.picked=true;
  await entry.save();
  assert.equal(entry.data.error,'');
  await store.connect();
  let row=store.checkedLedger().rows[0];
  assert.equal(row.reportKind,'income');assert.equal(row.cents,1350);
  assert.equal(row.categoryPath,'工资 / 奖金');assert.equal(row.date,'2026-02-05');
  assert.equal(store.ledger()[0].cents,2000);
  assert.ok(!JSON.stringify([...docs]).includes('改后备注'));
  const legacy=store.notebook();
  delete legacy.changes;
  await api().saveJournal({journal:legacy});
  await store.connect();
  assert.equal(store.checkedLedger().rows[0].cents,1350);
  await edit().remove();
  assert.equal(store.checkedLedger().rows.length,0);
  assert.equal((await store.importEntries([bill])).added,0);
  await store.connect();
  const migration=page('statements/migrate');
  assert.equal(qing.preview([{entry:bill,date:bill.date}],migration.known()).repeat,1);
  migration.onUnload();
  const settings=page('pages/account/index');
  assert.equal(settings.data.removed.length,1);
  await settings.bringBack(tap({key:bill.key}));
  assert.equal(store.checkedLedger().rows[0].cents,1350);
  await edit().resetBill();
  assert.equal(store.checkedLedger().rows[0].cents,2000);
  assert.equal(store.checkedLedger().rows[0].reportKind,'expense');
  assert.throws(()=>journal.validate({...journal.empty(),changes:{[bill.key]:{date:bill.date,cents:-1}}}));
});
test('custom pictograms work across import, reports, sync, and legacy saves',async t=>{
  const {load,page,api}=fixture(t);
  const store=load(); await store.connect();
  await store.importEntries(rows(1));
  const settings=page('pages/categories/index');
  settings.configure(tap({path:'餐饮 / 午餐'}));
  settings.chooseIcon(tap({icon:'heart'}));
  await settings.add();
  await store.connect();
  assert.match(store.checkedLedger().rows[0].icon,/heart\.svg$/);
  const old=store.notebook();
  delete old.catalog.icons;
  await api().saveJournal({journal:old});
  await store.connect();
  assert.equal(store.notebook().catalog.icons['e:餐饮 / 午餐'],'heart');
  assert.ok(icons.palette.length>=65);
  assert.equal(new Set(icons.palette.map(i=>i.id)).size,icons.palette.length);
  for (const item of icons.palette) assert.ok(existsSync(new URL('../miniprogram'+item.src,import.meta.url)));
  assert.throws(()=>journal.validate({...old,catalog:{...old.catalog,icons:{'e:餐饮':'../../bad'}}}));
});
test('family edits preserve source identity, authorship and member permissions',async t=>{
  const {api}=fixture(t);
  const entry={id:'shared_sample',kind:'expense',name:'家庭用品',month:'2026-01',owner:'joint',payer:'a',cents:1000,source:'shared_key'};
  const first=family.change(family.empty(),{type:'add',...entry},'a',true);
  const edit={type:'edit',id:entry.id,month:entry.month,name:'家用',cents:2500,payer:'b',source:'other_key',author:'b'};
  assert.throws(()=>family.change(first,edit,'b',true),/记录/);
  const book=await api().familyCreate({initial:{items:[entry]}});
  const changed=await api().familyChange({id:book.id,revision:book.revision,change:edit});
  assert.deepEqual(changed.items,[{...entry,name:'家用',cents:2500,payer:'b',author:'a'}]);
  await assert.rejects(api().familyChange({id:book.id,revision:book.revision,change:edit}),{code:'CONFLICT'});
});

test('3,000 unchanged bills open with one verified request, no ledger writes, and one reconciliation', async t=>{
  const {load,cache,calls}=fixture(t);
  const first=load();
  await first.connect();
  await first.importEntries(rows(3000));
  calls.length=0;
  const writes=[];
  const write=wx.setStorageSync;
  wx.setStorageSync=(key,value)=>{writes.push(key);write(key,value);};
  const cold=load();
  assert.equal(cold.checkedLedger().rows.length,0);
  await Promise.all([cold.ensureOnline(),cold.ensureOnline(),cold.ensureOnline()]);
  assert.deepEqual(calls,['session']);
  const report=cold.checkedLedger();
  assert.equal(report.rows.length,3000);
  assert.equal(report,cold.checkedLedger());
  assert.deepEqual(writes,[]);
  assert.ok(cache.has('squirrel-v1-'+cold.agentScope()+'-bill-version'));
  cold.clearCloud();
  assert.equal(cold.checkedLedger().rows.length,0);
});

test('a correction on another device and a deleted record sync in the session without downloading history',async t=>{
  const {load,api,calls,docs}=fixture(t);
  const store=load();
  await store.connect();
  const [bill,second]=rows(2);
  await store.importEntries([bill,second]);
  await api().correct({key:bill.key,field:'chosenKind',value:'income'});
  await api().correct({key:bill.key,field:'chosenCategory',value:'医疗健康'});
  await api().saveJournal({journal:{...journal.empty(),changes:{[second.key]:{deleted:true}}}});
  assert.ok([...docs].find(([id])=>id.endsWith('-bill-updates'))[1].vault===1);
  calls.length=0;
  const cold=load();
  await cold.ensureOnline();
  assert.deepEqual(calls,['session']);
  assert.equal(cold.ledger()[0].chosenCategory,'医疗健康');
  assert.equal(cold.checkedLedger().rows.length,1);
  assert.equal(cold.checkedLedger().rows[0].reportKind,'income');
  await api().correct({key:bill.key,field:'chosenKind',value:''});
  await api().correct({key:bill.key,field:'chosenCategory',value:''});
  const again=load();
  await again.ensureOnline();
  assert.equal(again.ledger()[0].chosenCategory,undefined);
  assert.equal(again.checkedLedger().rows[0].reportKind,'expense');
  assert.deepEqual(calls,['session','session']);
});

test('legacy cache appears only after verification, then background pages arrive without erasing new notes',async t=>{
  const {load,api,calls,cache}=fixture(t);
  const first=load();
  await first.connect();
  await first.importEntries(rows(641));
  const old=first.agentScope();
  cache.delete('squirrel-v1-'+old+'-bill-version');
  await api().importBills({entries:rows(642).slice(-1)});
  calls.length=0;
  const request=wx.cloud.callFunction;
  let release;
  const block=new Promise(r=>{release=r;});
  wx.cloud.callFunction=async args=>{
    if (args.data.action==='listBills') await block;
    return request(args);
  };
  const cold=load();
  assert.deepEqual(cold.ledger(),[]);
  await cold.ensureOnline();
  assert.equal(cold.status().syncing,true);
  assert.equal(cold.checkedLedger().rows.length,641);
  await cold.updateJournal(d=>{d.rows.push({id:'mmanual1',date:'2026-01-04',kind:'expense',
    cents:1500,channel:'cash',note:'刚写的手记',category:'餐饮'});});
  release();
  await cold.waitForBills();
  assert.equal(cold.status().syncing,false);
  assert.equal(cold.checkedLedger().rows.length,643);
  assert.equal(calls.filter(action=>action==='listBills').length,3);
  calls.length=0;
  const next=load();
  await next.ensureOnline();
  assert.deepEqual(calls,['session']);
  assert.equal(next.checkedLedger().rows.length,643);
});

test('missing pages, expired delta history and different account id cannot pass the cache check',async t=>{
  const {load,api,calls,cache}=fixture(t);
  const first=load();
  await first.connect();
  const [bill] = rows(1);
  await first.importEntries([bill]);
  const scope='squirrel-v1-'+first.agentScope()+'-';
  const id=Object.values(cache.get(scope+'ledger'))[0];
  cache.delete(scope+'batch-'+id);
  const cold=load();
  await cold.ensureOnline();
  assert.equal(cold.ledger().length,1);
  for(let i=0;i<33;i++) await api().correct({key:bill.key,field:'chosenKind',value:i%2 ? 'expense':'income'});
  calls.length=0;
  const again=load();
  await again.ensureOnline();
  await again.waitForBills();
  assert.ok(calls.includes('listBills'));
  assert.equal(again.ledger()[0].chosenKind,'income');
  cache.set(scope+'uid','different-account');
  calls.length=0;
  const fresh=load();
  await fresh.ensureOnline();
  assert.deepEqual(calls,['session','listBills']);
  assert.equal(fresh.ledger().length,1);
});

test('logout in flight cannot revive the old book or its cache',async t=>{
  const {load,api,cache}=fixture(t);
  const first=load();
  await first.connect();
  await first.importEntries(rows(1));
  await api().importBills({entries:rows(2).slice(1)});
  const request=wx.cloud.callFunction;
  let release;
  const block=new Promise(r=>{release=r;});
  wx.cloud.callFunction=async args=>{
    if(args.data.action==='listBills') await block;
    return request(args);
  };
  const cold=load();
  await cold.ensureOnline();
  assert.equal(cold.status().syncing,true);
  cold.clearCloud();
  release();
  await tick();
  assert.equal(cold.status().cloud,false);
  assert.equal(cold.checkedLedger().rows.length,0);
  assert.ok(![...cache.keys()].some(k=>k.includes('wx-')));
});

test('an interrupted refresh keeps the last complete ledger until a successful retry',async t=>{
  const {load,api,calls}=fixture(t);
  const first=load();
  await first.connect();
  await first.importEntries(rows(320));
  await api().importBills({entries:rows(321).slice(-1)});
  const request=wx.cloud.callFunction;
  wx.cloud.callFunction=async args=>{
    if(args.data.action==='listBills' && args.data.cursor) throw new Error('offline');
    return request(args);
  };
  const cold=load();
  await cold.ensureOnline();
  await assert.rejects(cold.waitForBills(),/下拉重试/);
  assert.equal(cold.ledger().length,320);
  assert.equal(cold.status().connected,true);
  wx.cloud.callFunction=request;
  await cold.connect();
  assert.equal(cold.checkedLedger().rows.length,321);
  assert.equal(cold.status().syncMessage,'');
  calls.length=0;
  await load().ensureOnline();
  assert.deepEqual(calls,['session']);
});

test('new entries sync by default without exposing notes or custom labels, edits, unshare and delete follow',async t=>{
  const {load,page,api,calls}=fixture(t);
  const first=load();
  await first.connect();
  const home=await api().familyCreate({});
  calls.length=0;
  const store=load();
  await store.ensureOnline();
  assert.deepEqual(calls,['session']);
  assert.equal(store.familyLink().id,home.id);
  const entry=page('pages/entry/index');
  assert.equal(entry.data.sharing,true);
  entry.setData({amount:'58.80',date:'2025-03-20',category:'餐饮 / 私有标签',note:'不公开的备注'});
  await entry.save();
  assert.equal(entry.data.error,'');
  const key=entry.id;
  assert.deepEqual(calls,['session','saveFamilyNote']);
  const get=()=>api().familyGet({});
  let book=await get();
  assert.equal(book.items.length,1);
  assert.equal(book.items[0].name,'餐饮 / 私有标签');
  assert.equal(book.items[0].cents,5880);
  assert.doesNotMatch(JSON.stringify(book),/不公开/);
  const edit=page('pages/entry/index',{id:key});
  assert.equal(edit.data.linked,true);
  edit.setData({amount:'60',date:'2025-04-15'});
  await edit.save();
  book=await get();
  assert.equal(book.items.length,1);
  assert.equal(family.report(book,'2025-03').total,0);
  assert.equal(family.report(book,'2025-04').total,6000);
  const unshare=page('pages/entry/index',{id:key});
  unshare.toggle();
  await unshare.save();
  assert.equal((await get()).items.length,0);
  assert.equal(store.notebook().rows.length,1);
  const other=page('pages/entry/index');
  other.setData({amount:'12',date:'2025-04-25'});
  await other.save();
  const remove=page('pages/entry/index',{id:other.id});
  await remove.remove();
  assert.equal((await get()).items.length,0);
  assert.equal(store.notebook().rows.length,1);
  await store.importEntries(rows(3));
  assert.equal((await get()).items.length,0);
  const privateEntry=page('pages/entry/index');
  privateEntry.toggle();
  privateEntry.setData({amount:'100'});
  await privateEntry.save();
  assert.equal((await get()).items.length,0);
  await api().familyPreference({id:home.id,enabled:false});
  const cold=load();await cold.ensureOnline();
  assert.equal(page('pages/entry/index').data.sharing,false);
  cold.device();
  assert.equal(cold.familyLink(),null);
});

test('one-time receipts do not repeat, refunds offset spending and rent replaces the monthly hold once',async t=>{
  const {load,page,api}=fixture(t);
  await api().familyCreate({initial:{items:[
    {kind:'income',id:'incomeA1',month:'2025-01',name:'月工资',cents:500000,owner:'a',payer:'a'},
    {kind:'income',id:'incomeB1',month:'2025-01',name:'月工资',cents:400000,owner:'b',payer:'b'},
    {kind:'fixed',id:'fixedrent',month:'2025-01',name:'房租',cents:150000,owner:'joint',payer:'a'},
  ]}});
  const store=load();
  await store.connect();
  async function add(kind,amount,category) {
    const entry=page('pages/entry/index');
    entry.setData({kind,amount,category,date:'2025-04-15'});
    await entry.save();
    return entry;
  }
  for (const values of [['income','5000','工资'],['expense','1460','住房水电 / 房租'],['refund','60','餐饮']]) {
    assert.equal((await add(...values)).data.error,'');
  }
  const book=await api().familyGet({});
  const april=family.report(book,'2025-04');
  assert.equal(april.receipts.a,500000);
  assert.equal(april.paid,140000);
  assert.equal(april.held,0);
  assert.equal(april.forecast,760000);
  assert.equal(family.report(book,'2025-05').receipts.a,0);
  assert.equal(family.report(book,'2025-05').held,150000);
  const failed=await add('expense','1000','住房水电 / 房租');
  assert.ok(failed.data.error);
  assert.equal(store.notebook().rows.length,3);
  assert.equal((await api().getJournal()).rows.length,3);
  assert.equal((await api().familyGet()).items.length,6);
});

test('new family never inherits an old household draft or retroactively shares existing notes', async t=>{
  const {load,page,api}=fixture(t);
  const store=load();
  await store.connect();
  const draft=page('pages/entry/index');
  draft.setData({amount:'12'}); await draft.save();
  const book=await api().familyCreate({});
  await store.connect();
  const stale=page('pages/entry/index');
  stale.setData({amount:'42'});
  await api().familyLeave({id:book.id,revision:book.revision});
  await api().familyCreate({});
  await stale.save();
  assert.ok(stale.data.error);
  assert.equal((await api().familyGet()).items.length,0);
  assert.equal((await api().getJournal()).rows.length,1);
});

test('export page shares selected CSV and full backup separately, removes temporary files and restores JSON',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.importEntries(rows(2));
  await store.updateJournal(d=>{d.rows.push({id:'mbackup1',date:'2025-02-10',kind:'income',
    channel:'cash',cents:235700,note:'测试',category:'其他'});});
  const files=new Map(),sent=[];
  wx.env={USER_DATA_PATH:'test'};
  wx.getFileSystemManager=()=>({
    writeFile({filePath,data,success}){files.set(filePath,data);success();},
    unlink({filePath}){files.delete(filePath);},
    readFile({filePath,success}){success({data:files.get(filePath)});},
  });
  wx.shareFileMessage=({filePath,fileName,success})=>{sent.push({fileName,data:files.get(filePath)});success();};
  const screen=page('statements/export',{month:'2025-02'});
  await tick();
  assert.equal(screen.data.count,3);
  screen.range(tap({index:0}));
  assert.equal(screen.data.count,1);
  await screen.send(tap({}));
  await screen.send(tap({full:1}));
  assert.equal(files.size,0);
  assert.match(sent[0].fileName,/2025-02.*\.csv$/);
  assert.match(sent[0].data,/2357\.00/);
  assert.doesNotMatch(sent[0].data,/2026/);
  assert.equal(JSON.parse(sent[1].data).bills.entries.length,2);
  store.clearLocal();
  files.set('test',sent[1].data);
  wx.chooseMessageFile=({success})=>success({tempFiles:[{path:'test',size:1000}]});
  const restore=page('statements/migrate');
  await restore.restore();
  assert.equal(restore.data.error,'');
  assert.equal(store.checkedLedger().rows.length,3);
});


test('personal toggle shares only this entry without changing an opt-out, and refreshes family totals',async t=>{
  const {load,page,api}=fixture(t);
  const home=await api().familyCreate({});
  await api().familyPreference({id:home.id,enabled:false});
  const store=load();
  await store.connect();
  const familyPage=page('pages/family/index',{month:'2025-02'});
  await tick();
  assert.equal(store.cachedFamily().id,home.id);
  const form=page('pages/entry/index',{date:'2025-02-01'});
  assert.equal(form.data.sharing,false);
  form.toggle();
  assert.equal(form.data.sharing,true);
  assert.equal(form.data.date,'2025-02-01');
  form.setData({amount:'22',note:'不公开'});
  await form.save();
  assert.equal(form.data.error,'');
  await familyPage.onShow();
  assert.equal(familyPage.data.paid,'¥22');
  assert.doesNotMatch(JSON.stringify(familyPage.data.rows),/不公开/);
  assert.equal(store.notebook().rows.length,1);
  assert.equal(page('pages/entry/index').data.sharing,false);
  const personal=page('pages/entry/index',{date:'2025-02-10'});
  personal.setData({amount:'10',category:'日用购物'});
  await personal.save();
  assert.equal((await api().familyGet()).items.length,1);
  const later=page('pages/entry/index',{id:personal.id});
  assert.equal(later.data.sharing,false);
  later.toggle();
  await later.save();
  await familyPage.onShow();
  assert.equal(familyPage.data.paid,'¥32');
  assert.equal(store.notebook().rows.length,2);
  store.device();
  assert.equal(store.cachedFamily(),null);
});


test('custom jars persist across cloud reconnect without any legacy global budget cap',async t=>{
  const {load,page,api}=fixture(t);
  const store=load();
  await store.connect();
  const jars=page('pages/overview/index',{month:'2025-08'});
  jars.editJar(tap({}));
  jars.jarInput({...tap({field:'name'}),detail:{value:'日常餐食'}});
  jars.jarInput({...tap({field:'amount'}),detail:{value:'7500'}});
  jars.jarPick(tap({path:'餐饮'}));
  await jars.saveJar();
  assert.equal(jars.data.error,'');
  assert.equal(jars.data.jars.jarQuota,'¥7,500');
  jars.onUnload();
  const again=load();
  await again.ensureOnline();
  assert.equal(again.notebook().catalog.jars.length,1);
  assert.equal(again.notebook().catalog.jars[0].cents,750000);
  assert.equal((await api().getJournal()).rows.length,0);
});


test('jar editor persists separate private and family budgets, with private subcategories kept off the family ledger',async t=>{
  const {load,page,api}=fixture(t);
  const book=await api().familyCreate({});
  const store=load();
  await store.connect();
  const screen=page('pages/overview/index',{month:'2025-03'});
  await tick();
  const add=async (name,amount,path)=>{
    screen.editJar(tap({}));
    for (const [field,value] of Object.entries({name,amount}))
      screen.jarInput({...tap({field}),detail:{value}});
    screen.jarPick(tap({path}));
    await screen.saveJar();
  };
  await add('买菜钱','400','餐饮 / 买菜');
  assert.equal(screen.data.error,'');
  const rule=store.notebook().catalog.jars[0];
  assert.equal(rule.cents,40000);
  await add('另一个','300','餐饮 / 买菜');
  assert.match(screen.data.error,/买菜钱/);
  screen.cancelJar();
  await add('日用大罐','7400','日用购物');
  assert.equal(screen.data.error,'');
  await screen.switchTab(tap({tab:'family'}));
  await add('家里吃饭','1600','餐饮');
  assert.equal(screen.data.error,'');
  const shared=await api().familyGet();
  assert.equal(shared.jars[0].name,'家里吃饭');
  assert.equal(shared.jars[0].cents,160000);
  assert.doesNotMatch(JSON.stringify(shared),/买菜钱|买菜/);
  const note=page('pages/entry/index',{share:'1',date:'2025-03-15'});
  note.setData({amount:'32.80',category:'餐饮 / 买菜',note:'私人文字'});
  note.previewJar();
  assert.equal(note.data.personalJar,'买菜钱');
  assert.equal(note.data.sharedJar,'家里吃饭');
  await note.save();
  assert.equal(note.data.error,'');
  await screen.onShow();
  assert.equal(screen.data.jars.spent,'¥32.80');
  assert.equal(screen.data.house.paid,'¥32.8');
  assert.equal(screen.data.house.monthly[0].balance,'¥1,567.2');
  assert.equal(screen.data.jars.monthly.find(j=>j.key===rule.key).balance,'¥367.2');
  assert.doesNotMatch(JSON.stringify(await api().familyGet()),/私人文字|买菜钱/);
  assert.equal(screen.data.jars.jarQuota,'¥7,800');
  assert.ok((await api().getJournal()).catalog.jars.some(j=>j.key===rule.key));
  const changed=page('pages/entry/index',{id:note.id});
  changed.setData({category:'餐饮 / 午餐'});changed.picked=true;
  await changed.save();
  await screen.onShow();
  assert.equal(screen.data.jars.monthly.find(j=>j.key===rule.key).spent,'¥0');
  assert.equal(screen.data.house.monthly[0].spent,'¥32.8');
  assert.equal(screen.familyBook.id,book.id);
  screen.editJar(tap({key:shared.jars[0].key}));
  await screen.deleteJar();
  assert.equal((await api().familyGet()).jars.length,0);
  assert.equal(screen.data.house.other,'¥32.8');
  assert.equal(store.notebook().catalog.jars.length,2);
  screen.onUnload();
});

test('refund editor links across months, supports over-refunds, follows the original jar and survives restart',async t=>{
  const {load,page,api}=fixture(t);
  const store=load();
  await store.connect();
  const purchase=page('pages/entry/index');
  purchase.setData({amount:'55.50',channel:'cash',category:'餐饮 / 早餐',note:'小面馆',date:'2025-04-29'});
  await purchase.save();
  const key='manual:'+purchase.id;
  const first=page('pages/entry/index',{refundOf:encodeURIComponent(key)});
  assert.equal(first.data.kind,'refund');
  assert.equal(first.data.amount,'55.5');
  first.setData({date:'2025-04-28',amount:'20.12'});
  await first.save();
  assert.match(first.data.error,/早于/);
  first.setData({date:'2025-05-02'});
  await first.save();
  assert.equal(first.data.error,'');
  const second=page('pages/entry/index');
  second.select(tap({key:'kind',value:'refund'}));
  second.chooseOrder();
  second.searchOrders({detail:{value:'面馆'}});
  assert.equal(second.data.orders[0].balance,'¥35.38');
  second.pickOrder(tap({key}));
  second.setData({date:'2025-05-10',amount:'45.38'});
  await second.save();
  assert.equal(second.data.error,'');
  const reloaded=load();
  await reloaded.connect();
  const paid=page('pages/entry/index',{id:purchase.id});
  assert.equal(paid.data.purchase.full,true);
  assert.equal(paid.data.purchase.over,'¥10');
  assert.equal(paid.data.purchase.returns.length,2);
  paid.setData({amount:'50'});
  await paid.save();
  assert.equal(paid.data.error,'');
  const paid2=page('pages/entry/index',{id:purchase.id});
  assert.equal(paid2.data.purchase.over,'¥15.50');
  paid2.setData({amount:'55.50'});
  await paid2.save();
  assert.equal(paid2.data.error,'');
  const paid3=page('pages/entry/index',{id:purchase.id});
  await paid3.remove();
  assert.match(paid3.data.error,/解除关联/);
  // Already over-refunded purchase stays selectable for additional refunds.
  const extra=page('pages/entry/index',{refundOf:encodeURIComponent(key)});
  assert.equal(extra.data.disabled,undefined);
  assert.equal(extra.data.amount,'');
  const all=reloaded.checkedLedger().rows;
  assert.deepEqual(all.map(r=>r.categoryPath),Array(3).fill('餐饮 / 早餐'));
  const assignments=require('../miniprogram/lib/jars').assignments([{key:'test',name:'随心'}],all,{[key]:'test'});
  assert.deepEqual([...assignments.values()],['test','test','test']);
  const report=require('../miniprogram/lib/ledger-view');
  assert.equal(report.totals(all).net,'¥-10');
  assert.equal(report.totals(all.filter(r=>r.date.startsWith('2025-05'))).net,'¥-65.50');
  const edit=page('pages/entry/index',{id:first.id});
  assert.equal(edit.data.original.statusText,'已退 ¥45.38');
  edit.setData({amount:'10.01'});
  await edit.save();
  assert.equal(reloaded.checkedLedger().rows[0].returnedCents,5539);
  const detach=page('pages/entry/index',{id:second.id});
  detach.clearOrder();
  await detach.save();
  assert.equal(reloaded.checkedLedger().rows[0].returnedCents,1001);
  const last=page('pages/entry/index',{id:first.id});
  await last.remove();
  assert.equal(reloaded.checkedLedger().rows[0].returnedCents,undefined);
  assert.equal((await api().getJournal()).refunds['manual:'+first.id],undefined);
});

test('statement auto-links can be detached and retargeted, including an imported refund on an unrelated order',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  const purchase={...rows(1)[0],key:'wechat:pay100',source:'wechat',order:'transaction100',cents:8000};
  const other={...purchase,key:'wechat:pay200',order:'transaction200',category:'日用购物'};
  const credit={...purchase,key:'wechat:credit100',kind:'refund',cents:3200,date:'2026-02-04'};
  await store.importEntries([credit,purchase,other]);
  const open=key=>page('pages/entry/index',{bill:encodeURIComponent(key)});
  const edit=open(credit.key);
  assert.equal(edit.data.original.key,purchase.key);
  edit.clearOrder();
  await edit.save();
  assert.equal(open(credit.key).data.original,undefined);
  const attach=open(credit.key);
  attach.chooseOrder();
  attach.pickOrder(tap({key:other.key}));
  await attach.save();
  assert.equal(attach.data.error,'');
  assert.equal(open(credit.key).data.original.key,other.key);
  assert.equal(open(purchase.key).data.purchase.returns.length,0);
  assert.equal(open(other.key).data.purchase.balance,'¥48');
  const old=store.notebook();
  assert.deepEqual(journal.merge(journal.empty(),old).refunds,old.refunds);
  assert.throws(()=>journal.validate({...old,refunds:{[credit.key]:credit.key}}),/原订单/);
  const next=load();
  await next.connect();
  assert.equal(next.checkedLedger().rows.find(r=>r.key===credit.key).categoryPath,'日用购物');
});

test('shared refunds keep private details private and return to the original fixed payment across months',async t=>{
  const {load,page,api}=fixture(t);
  await api().familyCreate({initial:{items:[
    {kind:'fixed',id:'myrent1',month:'2025-01',name:'房租',cents:50000,owner:'a',payer:'a'}]}});
  const store=load();
  await store.connect();
  const purchase=page('pages/entry/index');
  purchase.setData({amount:'500',channel:'cash',category:'住房水电 / 房租',note:'私人房东',date:'2025-04-29'});
  await purchase.save();
  const credit=page('pages/entry/index',{refundOf:'manual:'+purchase.id});
  assert.equal(credit.data.sharing,true);
  credit.setData({date:'2025-05-08',amount:'150',note:'私人备注'});
  await credit.save();
  assert.equal(credit.data.error,'');
  const book=await api().familyGet({});
  const refund=book.items.find(r=>r.kind==='refund');
  assert.equal(refund.refundOf,'auto_'+purchase.id);
  assert.doesNotMatch(JSON.stringify(book),/私人/);
  assert.deepEqual(family.report(book,'2025-05').groups,{joint:0,a:35000,b:0});
  assert.equal(require('../miniprogram/lib/jars').household(book,'2025-05').summary.fixed,'¥-150');
  const adjust=page('pages/entry/index',{id:purchase.id});
  adjust.setData({amount:'550'});
  await adjust.save();
  assert.equal(adjust.data.error,'');
  assert.equal(family.report(await api().familyGet({}),'2025-04').paid,55000);
  const hidden=page('pages/entry/index');
  hidden.setData({amount:'10',sharing:false,channel:'cash',date:'2025-04-30'});
  await hidden.save();
  const back=page('pages/entry/index',{refundOf:'manual:'+hidden.id});
  assert.equal(back.data.sharing,false);
  await back.save();
  assert.equal((await api().familyGet({})).items.length,3);
});

test('family refund links support over-refunds across separate pages on add, edit and removal',async t=>{
  const {api}=fixture(t);
  const seed=Array.from({length:193},(_,i)=>({kind:'expense',id:'order'+i,month:'2025-01',cents:7000,
    owner:'joint',payer:'a',name:'买菜',category:'餐饮'}));
  let book=await api().familyCreate({initial:{items:seed}});
  const change=async action=>book=await api().familyChange({id:book.id,revision:book.revision,change:action});
  const refund={type:'add',kind:'refund',month:'2025-03',id:'return1',name:'退款',cents:3200,owner:'joint',payer:'b',refundOf:'order0'};
  await change(refund);
  await change({type:'edit',month:'2025-03',id:'return1',cents:4000});
  // Second refund exceeds original order amount (4000 + 5000 = 9000 > 7000).
  await change({...refund,id:'return2',cents:5000});
  const stats=family.report(book,'2025-03');
  assert.equal(stats.paidBy.a,-9000);
  assert.equal(stats.paidBy.b,0);
  // Original expense can also be edited below refunded total, but cannot be removed while linked.
  await change({type:'edit',month:'2025-01',id:'order0',name:'买菜',cents:6000,payer:'a',category:'餐饮'});
  await assert.rejects(change({type:'remove',month:'2025-01',id:'order0'}),/关联退款/);
  for (const id of ['return1','return2']) await change({type:'remove',month:'2025-03',id});
  await change({type:'remove',month:'2025-01',id:'order0'});
  assert.equal(book.items.length,192);
});

test('ambiguous or placeholder orders never link, and matching an imported pair preserves the manual refund',()=>{
  const {reconcile}=require('../miniprogram/lib/reconcile');
  const {CashBills}=require('../miniprogram/lib/engine');
  const placeholder=CashBills.parseRows([['交易时间','交易类型','交易对方','收/支','金额(元)','商户单号'],
    ['2026-01-01','扫码付款','商家','支出','55','/'],['2026-01-02','退款','商家','收入','10','/']],{source:'wechat'});
  assert.equal(reconcile(placeholder.entries,journal.empty()).rows[1].refundOf,'');
  const purchase={...placeholder.entries[0],order:'order1'};
  const refund={...placeholder.entries[1],order:'order1'};
  const other={...purchase,key:'wechat:second'};
  assert.equal(reconcile([purchase,other,refund],journal.empty()).rows[2].refundOf,'');
  assert.equal(reconcile([purchase,{...refund,cents:5600}],journal.empty()).rows[1].refundIssue,true);
  const notes=journal.validate({...journal.empty(),rows:[purchase,refund].map((r,i)=>({
    id:'morder0'+i,kind:r.kind,channel:'wechat',cents:r.cents,date:r.date,note:'',category:'餐饮'})),
    refunds:{'manual:morder01':'manual:morder00'}});
  const result=reconcile([refund,purchase],notes);
  assert.equal(result.rows.length,2);
  assert.equal(result.rows[0].refundOf,purchase.key);
  assert.equal(result.rows[1].returnedCents,1000);
  assert.equal(CashBills.summarize(result.rows).refund,1000);
});

test('household-only purchases accept partial refunds from their detail actions',async t=>{
  const {load,page}=fixture(t);
  load();
  const instance=page('pages/family/index',{month:'2025-03'});
  await tick();
  const order={id:'expense1',kind:'expense',month:'2025-03',name:'家具',cents:40000,owner:'joint',payer:'a',author:'a'};
  instance.paint({self:'a',items:[order]});
  wx.showActionSheet=({itemList,success})=>success({tapIndex:itemList.indexOf('记退款')});
  instance.inspect(tap({id:order.id}));
  assert.equal(instance.data.draft,'400');
  instance.setData({refundMonth:'2025-04',draft:'120'});
  await instance.save();
  assert.equal(instance.data.error,'');
  assert.equal(instance.book.items[1].refundOf,order.id);
  assert.equal(instance.data.month,'2025-04');
  assert.equal(instance.data.paid,'¥-120');
});

test('legacy Qing refunds appear on cold start, can be filtered, detached or confirmed, and never write on read',async t=>{
  const {load,page,api,calls}=fixture(t);
  const raw=['账本,记账时间,收支类型,金额（元）,一级分类,账户,备注',
    '个人,2026/01/05,支出,18.00,午餐,微信,林间面馆',
    '个人,2026/01/08,支出,18.00,午餐,微信,林间面馆',
    '个人,2026/02/02,退款,18.00,退款,微信,退款-林间面馆',
    '个人,2026/01/31,支出,108.80,购物,支付宝,溪谷服饰',
    '个人,2026/02/06,退款,108.80,退款,支付宝,溪谷服饰退款',
    '个人,2026/02/12,支出,11.00,其他,现金,早餐',
  ].map(r=>r.split(','));
  const {entries}=qing.preview(qing.parse({rows:raw,head:{i:0}},qing.columns(raw[0])),[]);
  const [first,,unclear,unique,credit]=entries;
  await api().importBills({entries});
  const store=load();
  await store.connect();
  calls.length=0;
  const list=page('statements/index',{month:'2026-02'});
  assert.equal(list.data.details.length,3);
  list.toggleRefunds();
  assert.equal(list.data.details.length,2);
  assert.equal(list.data.linkedCount,1);
  assert.equal(list.data.smartCount,1);
  assert.match(list.data.details.find(r=>r.key===credit.key).refundLabel,/智能关联/);
  const open=key=>page('pages/entry/index',{bill:encodeURIComponent(key)});
  const automatic=open(credit.key);
  assert.equal(automatic.data.original.key,unique.key);
  assert.ok(automatic.data.smartReason);
  assert.equal(open(unique.key).data.purchase.full,true);
  assert.deepEqual(calls,[]);
  automatic.clearOrder();
  await automatic.save();
  assert.equal(automatic.data.error,'');
  const candidate=open(unclear.key);
  assert.equal(candidate.data.suggestions.length,2);
  candidate.pickSuggested(tap({key:first.key}));
  assert.equal(candidate.data.original.key,first.key);
  await candidate.save();
  assert.equal(candidate.data.error,'');
  assert.deepEqual((await api().getJournal()).refunds,{[credit.key]:'',[unclear.key]:first.key});
  const reload=load();
  await reload.connect();
  assert.equal(open(unclear.key).data.original.key,first.key);
  assert.ok(!open(credit.key).data.original);
  assert.equal(reload.checkedLedger().rows.length,entries.length);
  list.onUnload();
});

test('first jar without a global cap, consent, multi-select, shared drill-down and savings from personal records',async t=>{
  const {load,page,api}=fixture(t);
  const book=await api().familyCreate({});
  const store=load();
  await store.connect();
  const month='2025-03';
  const screen=page('pages/overview/index',{month});
  await tick();
  screen.editJar(tap({}));
  assert.equal(screen.data.jarEdit.canSync,true);
  assert.equal(screen.data.jarEdit.publish,false);
  screen.jarInput({...tap({field:'name'}),detail:{value:'日常'}});
  screen.jarInput({...tap({field:'amount'}),detail:{value:'500'}});
  for (const path of ['餐饮 / 买菜','交通出行 / 打车','餐饮 / 水果']) {
    screen.focusGroup(tap({path:path.split(' / ')[0]}));
    assert.ok(screen.data.jarEdit.children.find(c=>c.path===path));
    screen.jarPick(tap({path}));
  }
  assert.equal(screen.data.jarEdit.main.find(c=>c.path==='餐饮').count,2);
  screen.jarPublish();
  wx.showModal=o=>o.success({confirm:false});
  await screen.saveJar();
  assert.equal((await api().familyGet()).views,undefined);
  wx.showModal=o=>o.success({confirm:true});
  await screen.saveJar();
  assert.equal(screen.data.error,'');
  assert.equal(screen.data.jars.allocation,'¥500');
  const key=store.notebook().catalog.jars[0].key;
  assert.equal(screen.data.jars.monthly.find(j=>j.key===key).published,true);
  await screen.switchTab(tap({tab:'family'}));
  assert.equal(screen.data.house.members[0].name,'日常');
  screen.editJar(tap({}));
  screen.setData({jarEdit:{...screen.data.jarEdit,name:'一起买菜',amount:'300'}});
  screen.jarPick(tap({path:'餐饮 / 买菜'}));
  await screen.saveJar();
  assert.equal(screen.data.error,'');
  for(const [kind,amount,category] of [['income','200','工资 / 月薪'],['expense','45','餐饮 / 买菜']]){
    const form=page('pages/entry/index',{date:month+'-20'});
    form.setData({kind,amount,category,note:'不公开的内容',channel:'cash'});
    await form.save();
    assert.equal(form.data.error,'');
  }
  const home=page('pages/family/index',{month});
  await tick();
  assert.equal(home.data.net,'¥155');
  assert.equal(home.data.commonCount,1);
  assert.equal(home.data.memberCount,1);
  assert.match(home.data.rows[0].route,/一起买菜.*我的日常/);
  const detail=page('pages/overview/index',{scope:'family',month,jar:home.data.rows[0].jar,book:book.id});
  await tick();
  assert.equal(detail.data.breakdown.label,'一起买菜');
  assert.equal(detail.data.breakdown.entries.length,1);
  assert.doesNotMatch(JSON.stringify(detail.data.house),/不公开的内容/);
  const plan=page('pages/savings/index',{scope:'family',month});
  await tick();
  assert.equal(plan.data.mode,'goal',plan.data.error);
  plan.setData({form:{...plan.data.form,name:'一起旅行',target:'1200',opening:'55'}});
  await plan.save();
  assert.equal(plan.data.error,'');
  await home.onShow();
  assert.equal(home.data.curve.amount,'¥55');
  assert.equal(home.data.curve.estimated,'¥210');
  assert.equal(home.data.curve.end,'2026-02');
  assert.equal((await api().familyGet()).goal.opening,5500);
  await screen.switchTab(tap({tab:'jars'}));
  screen.editJar(tap({key}));
  screen.jarPublish();
  await screen.saveJar();
  assert.equal(screen.data.error,'');
  await home.onShow();
  assert.equal(home.data.memberCount,0);
  assert.equal(home.data.net,'¥155');
  assert.equal(home.data.curve.amount,'¥55');
  assert.equal(home.data.curve.estimated,'¥210');
  assert.equal(store.notebook().catalog.jars.length,1);
});

test('category search retains parents, icons and private subcategories; nonmembers start with personal entry only',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  await store.updateJournal(draft=>{draft.catalog={added:['e:休闲娱乐 / 陶艺课'],tags:{},hidden:[]};});
  const pick=page('pages/categories/index',{pick:'1'});
  pick.search({detail:{value:'陶艺'}});
  assert.equal(pick.data.main,'休闲娱乐');
  assert.deepEqual(pick.data.subs.map(s=>s.name),['陶艺课']);
  pick.search({detail:{value:'打车'}});
  assert.equal(pick.data.main,'交通出行');
  assert.match(pick.data.subs[0].src,/taxi.svg$/);
  pick.resetQuery();
  assert.ok(pick.data.groups.length>=16);
  assert.equal(page('pages/entry/index').data.canSync,false);
  const jars=page('pages/overview/index');
  assert.equal(jars.data.activeFamily,false);
  jars.editJar(tap({}));
  assert.equal(jars.data.jarEdit.canSync,false);
});

test('real savings page isolates household and personal confirmations, even after new shared entries',async t=>{
  const {load,page,api}=fixture(t);
  await api().familyCreate({});
  const store=load();
  await store.connect();
  const month='2025-03';
  const screen=page('pages/savings/index',{month});
  await tick();
  assert.equal(screen.data.mode,'goal',screen.data.error);
  assert.ok(screen.data.canSwitch);
  screen.setData({form:{...screen.data.form,name:'个人旅行',target:'1200',opening:'55'}});
  await screen.save();
  assert.equal(screen.data.error,'');
  assert.equal(screen.data.info.amount,'¥55');
  screen.review();
  screen.input({...tap({field:'value'}),detail:{value:'125.35'}});
  await screen.save();
  assert.equal(screen.data.info.amount,'¥180.35',screen.data.error);
  assert.equal(store.notebook().rows.length,0);
  const form=page('pages/entry/index',{date:month+'-20'});
  form.setData({kind:'income',amount:'200',category:'工资 / 月薪',channel:'cash'});
  await form.save();
  assert.equal(form.data.error,'');
  await screen.onShow();
  assert.equal(screen.data.info.amount,'¥180.35');
  assert.equal(screen.data.info.available,'¥200');
  await screen.switchScope(tap({scope:'family'}));
  assert.equal(screen.data.mode,'goal',screen.data.error);
  screen.setData({form:{name:'一起旅行',target:'1000',opening:'0',start:month,end:'2025-12'}});
  await screen.save();
  assert.equal(screen.data.info.amount,'¥0',screen.data.error);
  assert.equal(screen.data.info.estimated,'¥200');
  for (const [value,expected] of [['100','¥100'],['0','¥0'],['80','¥80']]) {
    screen.review();
    screen.setData({form:{value}});
    await screen.save();
    assert.equal(screen.data.info.done,true,screen.data.error);
    assert.equal(screen.data.info.amount,expected);
  }
  const remote=await api().familyGet();
  assert.deepEqual(remote.goal.reviews,{[month]:8000});
  assert.doesNotMatch(JSON.stringify(remote),/个人旅行|12535/);
  assert.equal(remote.items.length,1);
  screen.review();
  await screen.undo();
  assert.equal(screen.data.info.done,false);
  assert.equal(screen.data.info.estimated,'¥200');
  await screen.switchScope(tap({scope:'personal'}));
  screen.pickMonth({detail:{value:month}});
  assert.equal(screen.data.info.amount,'¥180.35');
  const notes=await api().getJournal();
  assert.equal(notes.rows.length,1);
  assert.equal(notes.saving.reviews[month],12535);
  const {saving,...legacy}=notes;
  await api().saveJournal({journal:legacy});
  await store.connect();
  assert.deepEqual(store.notebook().saving,saving);
  assert.deepEqual(journal.merge(journal.empty(),notes).saving,saving);
  assert.deepEqual(journal.merge(notes,{...notes,saving:remote.goal}).saving,saving);
});

test('expense trial stays on screen and never changes the suggested review or persisted ledger',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  const month=require('../miniprogram/lib/engine').CashPlan.today().slice(0,7);
  const income=page('pages/entry/index',{date:month+'-01'});
  income.setData({kind:'income',amount:'1000',category:'工资 / 月薪',channel:'cash'});
  await income.save();
  const screen=page('pages/savings/index',{month});
  await tick();
  screen.setData({form:{...screen.data.form,name:'相机',target:'12000'}});
  await screen.save();
  assert.equal(screen.data.info.available,'¥1,000',screen.data.error);
  const before=structuredClone(store.notebook());
  screen.toggleTrial();
  screen.slide({detail:{value:200}});
  assert.equal(screen.data.info.available,'¥800');
  assert.equal(screen.data.info.amount,'¥0');
  assert.deepEqual(store.notebook(),before);
  screen.review();
  assert.equal(screen.data.form.value,'1000');
  assert.equal(screen.data.trial,false);
  screen.cancel();
  assert.equal(screen.data.info.available,'¥1,000');
  assert.deepEqual(store.notebook(),before);
});

function enterKeys(form,keys) {
  for (const key of keys) form.amountKey(tap({key}));
}
test('a slow cold start admits a draft immediately, shares one session and restores family defaults before saving',async t=>{
  const {load,page,api,calls}=fixture(t);
  const first=load();
  await first.connect();
  await api().familyCreate({});
  const before=page('pages/entry/index');
  before.setData({amount:'35',note:'旧记录'});
  await before.save();
  page('pages/home/index').onUnload();
  const cold=load();
  let resume;
  const blocked=new Promise(resolve=>{resume=resolve;});
  const request=wx.cloud.callFunction;
  calls.length=0;
  wx.cloud.callFunction=async args=>{
    if (args.data.action==='session') await blocked;
    return request(args);
  };
  let destination;
  wx.navigateTo=({url})=>{destination=url;};
  const start=cold.ensureOnline();
  const home=page('pages/home/index');
  assert.equal(home.data.locked,false);
  assert.equal(home.data.warming,true);
  assert.equal(home.data.syncing,true);
  assert.equal(home.data.net,'¥35');
  home.navigate(tap({to:'summary'}));
  assert.equal(destination,undefined);
  home.navigate(tap({to:'entry'}));
  assert.equal(destination,'/pages/entry/index');
  home.onHide();
  const form=page('pages/entry/index');
  enterKeys(form,'18.5×2+6.8');
  form.input({...tap({key:'note'}),detail:{value:'午饭和饮料'}});
  form.channel({detail:{value:3}});
  assert.equal(form.data.total,'43.80');
  assert.equal(form.data.waiting,true);
  assert.equal(form.data.canSync,undefined);
  await form.save();
  assert.equal(calls.length,0);
  resume();
  await start;
  await tick();
  assert.equal(form.data.waiting,false);
  assert.equal(form.data.sharing,true);
  assert.equal(form.data.channel,'cash');
  assert.equal(form.data.note,'午饭和饮料');
  assert.equal(form.data.total,'43.80');
  await form.save();
  assert.deepEqual(calls,['session','saveFamilyNote']);
  assert.equal(cold.notebook().rows.at(-1).cents,4380);
  const shared=await api().familyGet({});
  assert.equal(shared.items.at(-1).cents,4380);
  assert.doesNotMatch(JSON.stringify(shared),/午饭和饮料/);
  home.onShow();
  assert.equal(home.data.locked,false);
  assert.equal(home.data.net,'¥78.80');
  home.onUnload();
});

test('a verified summary precedes async reads, skips full reconciliation, and expires with each source',async t=>{
  const {load,page,api,calls,cache}=fixture(t);
  const first=load();
  await first.connect();
  const today=require('../miniprogram/lib/engine').CashPlan.today();
  const bills=rows(721).map(r=>({...r,date:today}));
  await first.importEntries(bills);
  const home=page('pages/home/index');
  const net=home.data.net;
  home.onUnload();
  const scope='squirrel-v1-'+first.agentScope()+'-';
  assert.ok(cache.get(scope+'home'));
  const cold=load();
  const queue=[];
  wx.getStorage=options=>queue.push(options);
  calls.length=0;
  let builds=0;
  const checked=cold.checkedLedger;
  cold.checkedLedger=()=>{builds++;return checked();};
  const screen=page('pages/home/index');
  await tick();
  assert.equal(queue.length,6);
  assert.equal(screen.data.warming,true);
  assert.equal(screen.data.net,net);
  assert.equal(screen.data.recent.length,5);
  assert.equal(cold.status().connected,false);
  while (queue.length) {
    for (const {key,success} of queue.splice(0)) success({data:structuredClone(cache.get(key))});
    await tick();
  }
  delete wx.getStorage;
  assert.deepEqual(calls,['session']);
  assert.equal(screen.data.warming,false);
  assert.equal(screen.data.net,net);
  assert.equal(screen.data.recent.length,5);
  assert.equal(builds,0);
  assert.equal(screen.data.preview,null);
  screen.onUnload();
  const note=page('pages/entry/index');
  note.setData({amount:'19',channel:'cash'});
  await note.save();
  const edited=page('pages/home/index');
  assert.notEqual(edited.data.net,net);
  edited.onUnload();
  const prior=cache.get(scope+'home');
  await api().correct({key:bills[0].key,field:'chosenKind',value:'income'});
  const newer=load();
  let previews=0;
  newer.watchSync(()=>{},()=>{previews++;});
  await newer.ensureOnline();
  const changed=page('pages/home/index');
  assert.equal(previews,0);
  assert.notEqual(changed.data.income,prior.view.income);
  assert.notEqual(cache.get(scope+'home').stamp,prior.stamp);
  changed.onUnload();
  newer.clearCloud();
  assert.ok(!cache.has(scope+'home'));
});

test('a failed connection leaves the draft editable, retry preserves it and switching books blocks writes',async t=>{
  const {load,page,calls}=fixture(t);
  const first=load();
  await first.connect();
  const cold=load();
  const request=wx.cloud.callFunction;
  wx.cloud.callFunction=async()=>{throw Error('offline');};
  const draft=page('pages/entry/index');
  enterKeys(draft,'20÷3');
  await tick();
  assert.ok(draft.data.connectionError);
  assert.equal(draft.data.waiting,true);
  await draft.save();
  assert.equal(cold.notebook().rows.length,0);
  wx.cloud.callFunction=request;
  await draft.resumeEntry();
  assert.equal(draft.data.total,'6.67');
  await draft.save();
  assert.equal(cold.notebook().rows[0].cents,667);
  const next=load();
  calls.length=0;
  const pending=page('pages/entry/index');
  next.device();
  await tick();
  enterKeys(pending,'50');
  await pending.save();
  assert.ok(pending.data.connectionError);
  assert.equal(next.notebook().rows.length,0);
  assert.deepEqual(calls,['session']);
});

test('the same calculator edits bills and notes and respects the linked refund balance',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  const [bill]=rows(1);
  await store.importEntries([bill]);
  const change=page('pages/entry/index',{bill:encodeURIComponent(bill.key)});
  enterKeys(change,'+10=÷2');
  assert.equal(change.data.total,'15.00');
  await change.save();
  assert.equal(store.notebook().changes[bill.key].cents,1500);
  const paid=page('pages/entry/index');
  enterKeys(paid,'4÷0');
  await paid.save();
  assert.match(paid.data.error,/除数/);
  enterKeys(paid,'⌫2+');
  await paid.save();
  assert.ok(paid.data.error);
  enterKeys(paid,'8');
  await paid.save();
  assert.equal(store.notebook().rows[0].cents,1000);
  const edit=page('pages/entry/index',{id:paid.id});
  enterKeys(edit,'24÷2');
  await edit.save();
  assert.equal(store.notebook().rows[0].cents,1200);
  const refund=page('pages/entry/index',{refundOf:encodeURIComponent('manual:'+paid.id)});
  enterKeys(refund,'+0.01');
  await refund.save();
  assert.equal(refund.data.error,'');
  assert.equal(store.notebook().rows.at(-1).cents,1201);
  assert.equal(store.notebook().refunds['manual:'+refund.id],'manual:'+paid.id);
  const editRefund=page('pages/entry/index',{id:refund.id});
  editRefund.amountKey(tap({key:'AC'}));
  enterKeys(editRefund,'15÷2');
  await editRefund.save();
  assert.equal(store.notebook().rows.at(-1).cents,750);
  assert.equal(store.notebook().refunds['manual:'+refund.id],'manual:'+paid.id);
});

test('wrong identity wipes any cached summary on AUTH rejection, and clearing the book cancels pending local reads',async t=>{
  const {load,page,cache}=fixture(t);
  const first=load();
  await first.connect();
  await first.importEntries(rows(1));
  page('pages/home/index').onUnload();
  const key='squirrel-v1-'+first.agentScope()+'-home';
  assert.ok(cache.has(key));
  const request=wx.cloud.callFunction, read=wx.getStorageSync;
  wx.cloud.callFunction=async()=>({result:{ok:false,code:'AUTH',error:'微信身份已切换'}});
  load();
  const locked=page('pages/home/index');
  await tick();
  assert.equal(locked.data.locked,true);
  assert.equal(locked.data.warming,false);
  assert.equal(locked.data.preview,null);
  assert.equal(locked.data.net,'');
  assert.deepEqual(locked.data.recent,[]);
  assert.equal(cache.has(key),false);
  locked.onUnload();
  wx.cloud.callFunction=request;
  await load().connect();
  page('pages/home/index').onUnload();
  assert.ok(cache.has(key));
  const cold=load();
  let release;
  wx.getStorage=({key,success})=>{const data=read(key);release=()=>success({data});};
  const home=page('pages/home/index');
  await tick();
  assert.equal(home.data.warming,true);
  assert.ok(home.data.net);
  cold.clearCloud();
  release();
  await tick();
  assert.equal(cold.status().cloud,false);
  assert.equal(home.data.preview,null);
  assert.deepEqual(home.data.recent,[]);
  assert.equal(cache.has(key),false);
  home.onUnload();
});

test('a remote journal edit and a date rollover both bypass cached home data',async t=>{
  const {load,page,cache}=fixture(t);
  const first=load();await first.connect();
  const note=page('pages/entry/index');
  enterKeys(note,'34');
  await note.save();
  const home=page('pages/home/index');
  const key='squirrel-v1-'+first.agentScope()+'-home';
  const cached=structuredClone(cache.get(key));
  assert.equal(home.data.net,'¥34');
  home.onUnload();
  const edited=page('pages/entry/index',{id:note.id});
  enterKeys(edited,'50');
  await edited.save();
  const next=load();
  let previews=0;
  next.watchSync(()=>{},()=>{previews++;});
  await next.ensureOnline();
  const fresh=page('pages/home/index');
  assert.equal(previews,0);
  assert.equal(fresh.data.net,'¥50');
  assert.notEqual(cache.get(key).stamp,cached.stamp);
  assert.equal(next.homeView('2099-12-31',()=>({today:'2099-12-31',net:'¥0'})).net,'¥0');
  fresh.onUnload();
});

test('a single assistant payment uses the same household journal, personal annual event and reversible receipt',async t=>{
  const {load,page,api,calls}=fixture(t);
  wx.hideKeyboard=()=>{};
  const store=load();
  await store.connect();
  await api().familyCreate({});
  await store.connect();
  const {CashAdvice,CashPlan}=require('../miniprogram/lib/engine');
  const year=CashPlan.today().slice(0,4);
  const profile=CashAdvice.profileFromFacts({basis:'net',pay:18000,cash:4000,spend:3000,start:year+'-01-01',
    annualExpenses:[{name:'母亲节礼物',id:'mom',amount:600,firstDue:year+'-05-11'}]});
  await store.saveProfile(profile,0);
  const assistant=page('pages/assistant/index');
  calls.length=0;
  await assistant.submit('记一笔 母亲节给妈妈买了鲜花268元');
  assert.equal(assistant.data.error,'');
  assert.deepEqual(calls,['saveFamilyNote']);
  const saved=store.notebook(),row=saved.rows[0];
  assert.equal(row.cents,26800);
  assert.equal(saved.catalog.tags['manual:'+row.id],'e:人情往来 / 礼物');
  const receipt=assistant.data.messages.at(-1).receipt;
  assert.match(receipt.detail,/母亲节礼物/);
  const home=await api().familyGet({});
  assert.equal(home.items.length,1);
  assert.doesNotMatch(JSON.stringify(home),/母亲节|妈妈|鲜花/);
  assert.equal(store.status().revision,1);
  await assistant.undoReceipt(tap({id:row.id}));
  assert.equal(assistant.data.error,'');
  assert.equal(store.notebook().rows.length,0);
  assert.equal((await api().familyGet({})).items.length,0);
  assert.equal(store.status().profile.settings.annualExpenses.length,1);
  await assistant.submit('记一笔 昨天午饭28.5元，仅个人');
  assert.equal(assistant.data.error,'');
  assert.equal(store.notebook().rows[0].cents,2850);
  assert.equal((await api().familyGet({})).items.length,0);
});

test('assistant skips a duplicate, asks for shorthand, refuses invalid input, and drops a delayed suggestion after logout',async t=>{
  const {load,page}=fixture(t);
  wx.hideKeyboard=()=>{};
  const store=load();await store.connect();
  const assistant=page('pages/assistant/index');
  wx.showModal=o=>o.success({confirm:false,cancel:true});
  await assistant.submit('午饭28');
  assert.equal(store.notebook().rows.length,0);
  await assistant.submit('记一笔 早餐20元，午餐50元');
  assert.match(assistant.data.error,/一次/);
  await Promise.all([assistant.submit('记一笔 午饭28'),assistant.submit('记一笔 午饭28')]);
  assert.equal(store.notebook().rows.length,1);
  await assistant.submit('记一笔 午饭28');
  assert.equal(store.notebook().rows.length,1);
  store.setAI('chat',true);
  const request=wx.cloud.callFunction;
  let release;
  wx.cloud.callFunction=async args=>{
    if (args.data.action!=='agentTurn') return request(args);
    assert.deepEqual(args.data.body,{message:'小松测试店',task:'expenseCategory'});
    await new Promise(resolve=>{release=resolve;});
    return {result:{ok:true,data:{path:'餐饮 / 咖啡',cents:100}}};
  };
  const pending=assistant.submit('记一笔 小松测试店 42');
  await tick();
  assert.equal(typeof release,'function');
  store.device();
  release();
  await pending;
  assert.equal(store.notebook().rows.length,0);
});

test('one tap deletes published, joint and fixed jars without destroying transactions or other budgets',async t=>{
  const {load,page,api}=fixture(t);
  const store=load();await store.connect();
  await api().familyCreate({});await store.connect();
  const view=page('pages/overview/index');
  await tick();
  const add=async name=>{
    view.editJar(tap({}));
    view.setData({jarEdit:{...view.data.jarEdit,name,amount:'400'}});
    view.jarPick(tap({path:'餐饮'}));
    if (view.data.tab==='jars') view.jarPublish();
    await view.saveJar();
    assert.equal(view.data.error,'');
  };
  await add('餐费');
  const key=store.notebook().catalog.jars[0].key;
  const entry=page('pages/entry/index');
  entry.setData({amount:'48',note:'午饭',category:'餐饮 / 午餐'});
  await entry.save();
  await store.chooseJar('manual:'+entry.id,key);
  await view.switchTab(tap({tab:'family'}));
  await add('一起吃饭');
  const shared=view.data.house.monthly[0].key;
  await view.deleteJar(tap({key:shared}));
  assert.equal(view.data.error,'');
  assert.equal((await api().familyGet({})).jars.length,0);
  await view.switchTab(tap({tab:'jars'}));
  wx.showModal=o=>o.success({confirm:false});
  await view.deleteJar(tap({key}));
  assert.equal(store.notebook().catalog.jars.length,1);
  wx.showModal=o=>o.success({confirm:true});
  await view.deleteJar(tap({key}));
  assert.equal(view.data.error,'');
  assert.equal(store.notebook().catalog.jars.length,0);
  assert.equal(store.notebook().rows.length,1);
  assert.deepEqual(store.jarChoices(),{});
  assert.equal((await api().familyGet({})).views.a.jars.length,0);
  assert.equal((await api().familyGet({})).items.length,1);
  const next=load();await next.ensureOnline();
  assert.equal(next.notebook().rows.length,1);
});

test('normal form suggests a subcategory and a custom jar, and respects explicit choices after note changes',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  await store.updateJournal(book=>{
    book.catalog={...(book.catalog||{added:[],hidden:[],tags:{}}),
      jars:[{key:'custom-gift',name:'人情礼物',cents:60000,cadence:'year',paths:['人情往来 / 礼物']}]};
  });
  const entry=page('pages/entry/index');
  const type=(key,value)=>entry.input({...tap({key}),detail:{value}});
  type('note','母亲节给妈妈买鲜花');
  assert.equal(entry.data.autoCategory,'人情往来 / 礼物');
  assert.equal(entry.data.personalJar,'人情礼物');
  type('amount','268');
  await entry.save();
  assert.equal(entry.data.error,'');
  assert.equal(store.notebook().catalog.tags['manual:'+entry.id],'e:人情往来 / 礼物');
  const another=page('pages/entry/index');
  another.setData({category:'餐饮 / 聚餐',amount:'216'});
  another.input({...tap({key:'note'}),detail:{value:'父亲节午饭'}});
  assert.equal(another.data.autoCategory,'');
  await another.save();
  assert.equal(another.data.error,'');
  assert.equal(store.notebook().catalog.tags['manual:'+another.id],'e:餐饮 / 聚餐');
});

test('assistant checks server support and allows an AI label only, preserving payment amount and privacy',async t=>{
  const {load,page}=fixture(t);
  wx.hideKeyboard=()=>{};
  wx.showModal=o=>o.success({confirm:false,cancel:true});
  const store=load();
  const dispatch=wx.cloud.callFunction;
  let supported=false, count=0;
  wx.cloud.callFunction=async args=>{
    if (args.data.action==='agentTurn') {
      count++;
      assert.deepEqual(args.data.body,{message:'小松测试店',task:'expenseCategory'});
      return {result:{ok:true,data:{path:'餐饮 / 咖啡',cents:1,kind:'income',channel:'bank'}}};
    }
    const response=await dispatch(args);
    if (args.data.action==='session' && !supported) delete response.result.data.expenseCategory;
    return response;
  };
  await store.connect();
  store.setAI('chat',true);
  await page('pages/assistant/index').submit('记一笔 小松测试店 42元');
  assert.equal(count,0);
  assert.equal(store.notebook().rows.length,0);
  supported=true;
  await store.connect();
  const assistant=page('pages/assistant/index');
  await assistant.submit('记一笔 支付宝小松测试店 42元，仅个人');
  assert.equal(assistant.data.error,'');
  assert.equal(count,1);
  const book=store.notebook(),row=book.rows[0];
  assert.equal(row.kind,'expense');
  assert.equal(row.channel,'alipay');
  assert.equal(row.cents,4200);
  assert.equal(book.catalog.tags['manual:'+row.id],'e:餐饮 / 咖啡');
  assert.match(assistant.data.messages.at(-1).receipt.detail,/仅个人/);
});

test('assistant detects an imported payment even if its merchant differs from the new note',async t=>{
  const {load,page}=fixture(t);
  wx.hideKeyboard=()=>{};
  const store=load();
  await store.connect();
  await store.importEntries(rows(1));
  const assistant=page('pages/assistant/index');
  await assistant.submit('记一笔 2026年1月3日午饭20元');
  assert.match(assistant.data.error,/已有同金额的流水/);
  assert.equal(store.notebook().rows.length,0);
  assert.equal(store.checkedLedger().rows.length,1);
});

test('removing and restoring a parent survives a fresh device, keeps jar totals and never shares its text label',async t=>{
  const {load,cache,api,page}=fixture(t);
  let store=load();
  await store.connect();
  await api().familyCreate({});
  await store.connect();
  const path='灵感 / 陶艺';
  const jar={key:'custom-hobby',name:'兴趣',paths:[path],cents:30000};
  await store.updateJournal(d=>{
    d.catalog={added:['e:灵感','e:'+path,'i:灵感'],tags:{},hidden:[],icons:{['e:'+path]:'text'},jars:[jar]};
  });
  const form=page('pages/entry/index');
  form.setData({amount:'58',category:path,note:'陶艺课'});
  await form.save();
  assert.equal(form.data.error,'');
  const saved=store.notebook();
  const view=page('pages/categories/index');
  view.configure(tap({path:'灵感'}));
  await view.remove();
  assert.equal(view.data.error,'');
  assert.doesNotMatch(JSON.stringify(await api().familyGet({})),/陶艺课/);
  cache.clear();
  store=load();
  await store.connect();
  const now=store.notebook();
  assert.deepEqual(now.rows,saved.rows);
  assert.deepEqual(now.catalog.jars,[jar]);
  assert.deepEqual(now.catalog.tags,saved.catalog.tags);
  assert.ok(now.catalog.hidden.includes('e:灵感'));
  const rows=store.checkedLedger().rows;
  assert.equal(rows[0].categoryPath,path);
  assert.match(rows[0].icon,/^text:\w+:陶$/);
  const jars=require('../miniprogram/lib/jars');
  assert.equal(jars.snapshot(jars.settingsFor(store.status(),now.catalog.jars),rows[0].date.slice(0,7),rows)
    .find(r=>r.key===jar.key).spent,5800);
  const choose=page('pages/categories/index',{pick:'1'});
  assert.ok(!choose.data.groups.some(g=>g.name==='灵感'));
  const overview=page('pages/overview/index');
  await tick();
  overview.editJar(tap({}));
  assert.ok(!overview.data.jarEdit.main.some(g=>g.path==='灵感'));
  overview.cancelJar();
  overview.editJar(tap({key:jar.key}));
  assert.deepEqual(overview.data.jarEdit.selected,[path]);
  const manage=page('pages/categories/index');
  assert.ok(manage.data.removed.some(g=>g.path==='灵感'));
  await manage.toggle(tap({path:'灵感'}));
  assert.equal(manage.data.error,'');
  assert.ok(manage.data.subs.some(g=>g.path===path));
  const backup=await api().getJournal();
  assert.ok(!backup.catalog.hidden.includes('e:灵感'));
  assert.equal(backup.catalog.icons['e:'+path],'text');
  assert.ok(backup.catalog.added.includes('i:灵感'));
});

test('deleted labels from Qing statements stay in the report and out of the category picker',async t=>{
  const {load,page}=fixture(t);
  const store=load();await store.connect();
  await store.importEntries(rows(1));
  const before=store.checkedLedger().rows[0];
  assert.equal(before.categoryPath,'餐饮 / 午餐');
  const settings=page('pages/categories/index');
  settings.configure(tap({path:before.categoryPath}));
  await settings.remove();
  assert.equal(settings.data.error,'');
  await store.connect();
  assert.equal(store.checkedLedger().rows[0].categoryPath,before.categoryPath);
  const picker=page('pages/categories/index',{pick:'1'});
  picker.search({detail:{value:'午餐'}});
  assert.equal(picker.data.groups.length,0);
});

test('personal category order follows the user across devices and jar selection, survives old clients and resets',async t=>{
  const {load,cache,page,api}=fixture(t);
  await api().familyCreate({});
  let store=load();
  await store.connect();
  const settings=page('pages/categories/index');
  settings.openSort(tap({level:'sub'}));
  assert.equal(settings.data.sorting.local,false);
  const index=settings.data.sorting.items.findIndex(x=>x.name==='咖啡');
  const gesture={...tap({level:'sub',index}),touches:[{clientX:60+65*(index%5),clientY:100+72*Math.floor(index/5)}]};
  settings.prepareDrag(gesture);
  settings.dragStart(gesture);
  settings.dragMove({touches:[{clientX:60,clientY:100}]});
  settings.dragEnd();
  await settings.saveSort();
  assert.equal(settings.data.error,'');
  const legacy=await api().getJournal();
  assert.equal(legacy.catalog.order['e:餐饮'][0],'咖啡');
  delete legacy.catalog.order;
  await api().saveJournal({journal:legacy});
  assert.doesNotMatch(JSON.stringify(await api().familyGet()),/咖啡|e:餐饮/);
  cache.clear();
  store=load();
  await store.connect();
  const fresh=page('pages/categories/index');
  assert.equal(fresh.data.subs[0].name,'咖啡');
  const screen=page('pages/overview/index');
  await tick();
  screen.editJar(tap({}));
  screen.focusGroup(tap({path:'餐饮'}));
  assert.equal(screen.data.jarEdit.children[0].path,'餐饮 / 咖啡');
  fresh.openSort(tap({level:'sub'}));
  fresh.autoSort();
  await fresh.saveSort();
  assert.deepEqual((await api().getJournal()).catalog.order,{});
  await store.connect();
  assert.equal(page('pages/categories/index').data.subs[0].name,'早餐');
});

test('10k private hand entries and tags survive page writes, a new phone, lost stage and retry',async t=>{
  const {load,docs,cache,calls}=fixture(t);
  const store=load();await store.connect();
  await store.updateJournal(book=>{
    book.catalog=journal.emptyCatalog();
    for(let i=0;i<10000;i++){
      const id='mtestlarge'+i;
      book.rows.push({id,date:'2026-11-12',note:'工作午餐'+i,channel:'cash',kind:i%5?'expense':'income',cents:i+1,category:'餐饮'});
      book.catalog.tags['manual:'+id]=i%5?'e:餐饮 / 午餐':'i:工资';
    }
  });
  assert.ok(calls.includes('putJournalPart'));
  assert.ok([...docs].filter(([k])=>k.includes('-j-')).every(([,v])=>v.vault===1));
  const old=store.notebook();
  assert.equal(old.rows.length,10000);
  const cloud=wx.cloud.callFunction;
  wx.cloud.callFunction=req=>req.data.action==='putJournalPart'?Promise.reject(Error('offline')):cloud(req);
  await assert.rejects(store.updateJournal(b=>{b.rows[10].cents=9000}));
  wx.cloud.callFunction=cloud;
  assert.deepEqual(store.notebook(),old);
  await store.updateJournal(b=>{b.rows[10].cents=9000});
  cache.clear();
  const second=load();await second.connect();
  assert.ok(calls.includes('getJournalPart'));
  assert.equal(second.notebook().rows[10].cents,9000);
  assert.equal(second.notebook().catalog.tags['manual:mtestlarge9999'],'e:餐饮 / 午餐');
  assert.deepEqual(second.notebook(),store.notebook());
  await second.updateJournal(b=>{b.rows=b.rows.slice(0,3)});
  assert.equal(second.notebook().rows.length,3);
});
test('confirmed shared payment changes amount and month together and can be undone',async t=>{
  const {load,page,api}=fixture(t);
  await api().familyCreate({});
  const store=load();await store.connect();
  const note=page('pages/entry/index');
  note.setData({amount:'65',date:'2026-11-30',channel:'wechat',category:'餐饮 / 外卖',note:'外卖'});
  await note.save();
  const key='wechat:meal2026';
  await store.importEntries([{key,date:'2026-12-01',time:'08:00:00',cents:6800,source:'wechat',kind:'expense',category:'餐饮',merchant:'外卖'}]);
  const view=page('statements/index',{month:'2026-11',check:'1'});await tick();
  await view.pair(tap({id:note.id,key}));
  assert.equal(view.data.error,'');
  const remote=()=>api().familyGet();
  assert.equal(family.report(await remote(),'2026-11').paid,0);
  assert.equal(family.report(await remote(),'2026-12').paid,6800);
  assert.equal(store.notebook().rows[0].note,'外卖');
  await view.separate(tap({id:note.id,action:'undo'}));
  assert.equal(family.report(await remote(),'2026-11').paid,6500);
});
test('imported shared refund requires opt-in, re-import is safe and private jar pin follows the same account',async t=>{
  const {load,page,api,cache}=fixture(t);
  await api().familyCreate({});
  const store=load();await store.connect();
  const note=page('pages/entry/index');
  note.setData({amount:'68',date:'2026-11-30',channel:'wechat',category:'餐饮 / 外卖',note:'外卖'});
  await note.save();
  const bill={key:'wechat:meal2026',order:'order54321',date:'2026-11-30',time:'08:00:00',cents:6800,source:'wechat',kind:'expense',category:'餐饮',merchant:'外卖'};
  const entries=[bill,{...bill,date:'2026-12-01',key:'wechat:back12345678',kind:'refund'}];
  await store.importEntries(entries);
  await store.setJar(bill.key,'living-rest');
  assert.equal(store.checkedLedger().household.length,1);
  const view=page('statements/index',{month:'2026-12',check:'1'});await tick();
  await view.reviewShared(tap({key:entries[1].key}));
  assert.equal(view.data.error,'');
  assert.equal(family.report(await api().familyGet(),'2026-12').paid,-6800);
  await store.importEntries(entries);
  assert.equal(store.checkedLedger().household.length,0);
  cache.clear();const next=load();await next.connect();
  assert.equal(next.jarChoices()['manual:'+note.id],'living-rest');
  assert.deepEqual(journal.merge(journal.empty(),next.notebook()).tools.pins,next.jarChoices());
});

test('asset page transfer and split editor persist and a failed note resumes once in the same book',async t=>{
  const {load,page}=fixture(t),store=load();await store.connect();
  const asset=page('statements/assets');await tick();
  asset.add(tap({}));
  asset.setData({name:'微信',channel:1,opening:'900',day:'2026-01-01'});
  await asset.saveAccount();assert.equal(asset.data.error,'');
  asset.add(tap({}));asset.setData({name:'信用卡',opening:'200',type:1,channel:3,day:'2026-01-01'});
  await asset.saveAccount();
  const moveForm=page('pages/entry/index',{date:'2026-01-02'});
  moveForm.select(tap({key:'kind',value:'move'}));
  moveForm.setData({amount:'50'});
  await moveForm.save();assert.equal(moveForm.data.error,'');
  const refreshed=page('statements/assets');await tick();
  assert.equal(refreshed.data.total,'¥700');
  assert.equal(refreshed.data.accounts[0].value,'¥850');
  const previous=wx.cloud.callFunction;
  wx.cloud.callFunction=()=>Promise.reject(Error('offline'));
  const draft=page('pages/entry/index');
  draft.setData({amount:'68',note:'超市',category:'日用购物',channel:'wechat',date:'2026-01-05'});
  await draft.save();
  assert.ok(store.failedDraft());
  wx.cloud.callFunction=previous;
  const retry=page('pages/entry/index');
  retry.useFailed(tap({}));await retry.save();
  assert.equal(retry.data.error,'');
  assert.equal(store.failedDraft(),null);
  const key='manual:'+draft.id;
  assert.equal(store.checkedLedger().rows[0].key,key);
  const assign=page('statements/assets',{key});await tick();
  assign.setData({parts:[{name:'餐饮',amount:'20'},{name:'日用购物',amount:'48'}],expenseMode:1});
  await assign.saveAllocation();
  assert.equal(assign.data.error,'');
  const updated=page('statements/assets');await tick();
  assert.equal(updated.data.total,'¥632');assert.equal(updated.data.due,'¥68');
  const stats=page('statements/index',{stats:'1',month:'2026-01'});await tick();
  assert.equal(stats.data.categories.length,2);assert.equal(stats.data.net,'¥68');
  assert.equal(stats.data.summary.count,1);
  const del=page('pages/entry/index',{id:draft.id});
  await del.remove();assert.equal(store.notebook().rows.length,0);
  const account=page('pages/account/index');
  assert.equal(account.data.removed.length,1);
  await account.bringBack(tap({key}));
  assert.equal(store.notebook().rows[0].id,draft.id);
  assert.equal(store.checkedLedger().rows[0].parts.length,2);
});
test('multi-entry preview does not write until individual confirmation and supports private rows',async t=>{
  const {load,page,api}=fixture(t);await api().familyCreate({});
  const store=load();await store.connect();
  const form=page('statements/receipts');
  form.setData({text:'午餐 20 元\n地铁 3 元 仅个人'});
  await form.preview();assert.equal(form.data.error,'');
  assert.equal(store.notebook().rows.length,0);
  await form.confirm(tap({i:0}));assert.equal(form.data.error,'');
  await form.confirm(tap({i:1}));assert.equal(form.data.error,'');
  assert.equal(store.notebook().rows.length,2);
  assert.equal((await api().familyGet()).items.length,1);
  assert.equal(form.data.text,'');
});
test('rollback only covers newly inserted unmodified bills and is recoverable',async t=>{
  const {load,page}=fixture(t);const store=load();await store.connect();
  const [one,two,three]=rows(3);
  await store.importEntries([one]);await store.importEntries([one,two,three]);
  await store.updateJournal(b=>{b.catalog=journal.emptyCatalog();b.catalog.tags[two.key]='e:餐饮'});
  assert.deepEqual(store.reversible(),[three.key]);
  const settings=page('pages/account/index');
  await settings.undoImport();
  assert.equal(store.checkedLedger().rows.length,2);
  assert.equal(settings.data.removed.length,1);
  await settings.bringBack(tap({key:three.key}));
  assert.equal(store.checkedLedger().rows.length,3);
});
test('batch classification crosses months with preview, undo and a separate merchant rule',async t=>{
  const {load,page}=fixture(t);const store=load();await store.connect();
  const [a,b]=rows(2);b.date='2026-02-01';
  await store.importEntries([a,b]);
  const view=page('statements/index',{month:'2026-01'});await tick();
  view.toggleAllMonths();view.batch();view.selectExpenses();
  assert.equal(view.data.chosenCount,2);
  let target;wx.navigateTo=o=>target=o;
  view.pickCategory();await target.events.pick('日用购物');
  assert.equal(view.data.error,'');assert.equal(view.data.undoReady,true);
  assert.equal(store.notebook().catalog.tags[a.key],'e:日用购物');
  await view.undoCategories();
  assert.deepEqual(store.notebook().catalog.tags,{});
  view.category(store.checkedLedger().rows[0]);
  await target.events.pick('餐饮 / 午餐');
  assert.equal(Object.values(store.notebook().tools.rules)[0].merchant,'食堂');
});

test('custom dates bound bulk confirmation, review reminders, paired dates and the export preview',async t=>{
  const {load,page}=fixture(t);
  const store=load();await store.connect();
  const start='2025-01-31',end='2025-02-01';
  const list=['2025-01-30',start,end,'2025-02-02',end,'2025-02-02',start].map((date,i)=>({
    key:'wechat:datecheck'+i,date,time:'13:05:00',source:'wechat',kind:[4,5].includes(i)?'review':'expense',
    category:'餐饮',cents:500+i,merchant:'午餐'+i}));
  await store.importEntries(list);
  await store.updateJournal(book=>{
    book.rows.push({id:'mdatebound',date:'2025-01-30',link:list[6].key,note:'午餐6',kind:'expense',
      category:'餐饮',channel:'wechat',cents:506});
  });
  const view=page('statements/index',{month:'2025-02',start,end,check:'1'});await tick();
  assert.equal(view.data.check.pending,1);
  assert.equal(view.data.check.matched,1);
  view.section(tap({tab:'only'}));
  assert.equal(view.data.check.extra.length,2);
  await view.accept(tap({}));
  assert.deepEqual([...store.notebook().accepted].sort(),[list[1].key,list[2].key]);
  view.mode(tap({mode:'流水'}));view.batch();view.selectExpenses();
  assert.equal(view.data.chosenCount,3);
  view.openDates();
  assert.equal(view.data.datePickerOpen,false);
  const exp=page('statements/export',{month:'2025-02',start,end});await tick();
  assert.equal(exp.data.count,3);
  assert.equal(exp.data.index,3);
  assert.equal(exp.data.period,start+'至'+end);
  const files=new Map(),sent=[];
  wx.env={USER_DATA_PATH:'test'};
  wx.getFileSystemManager=()=>({
    writeFile({filePath,data,success}){files.set(filePath,data);success();},
    unlink({filePath}){files.delete(filePath);},
  });
  wx.shareFileMessage=({filePath,fileName,success})=>{sent.push({fileName,data:files.get(filePath)});success();};
  await exp.send(tap({}));
  assert.equal(sent.length,1);
  assert.match(sent[0].fileName,/2025-01-31至2025-02-01.*\.csv$/);
  assert.doesNotMatch(sent[0].data,/2025-01-30|2025-02-02/);
  assert.equal(sent[0].data.match(/2025-01-31/g).length,2);
  assert.equal(sent[0].data.match(/2025-02-01/g).length,1);
  exp.editDate({...tap({field:'draftEnd'}),detail:{value:'2025-01-30'}});
  assert.ok(exp.data.rangeError);
  assert.equal(exp.data.count,0);
  assert.equal(exp.rows.length,0);
  exp.editDate({...tap({field:'draftEnd'}),detail:{value:start}});
  assert.equal(exp.data.count,2);
  assert.ok(exp.rows.every(r=>r.date===start));
  exp.range(tap({index:2}));
  assert.equal(exp.data.count,5);
});

test('history uses category titles for manual, imported and unclassified records across lists and refunds', async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  const [bill]=rows(1);
  await store.importEntries([bill]);
  await store.updateJournal(book=>{
    book.rows.push({id:'mold0001',date:bill.date,channel:'cash',kind:'expense',category:'待分类',note:'XYZ-378',cents:600});
  });
  const home=page('pages/home/index');
  home.pickMonth({detail:{value:'2026-01'}});
  const statement=page('statements/index',{month:'2026-01'});
  const refund=page('pages/entry/index');
  refund.select(tap({key:'kind',value:'refund'}));
  refund.chooseOrder();
  const small=r=>[r.label,r.memo];
  for(const list of [home.data.recent,statement.data.details,refund.data.orders]){
    assert.deepEqual(small(list.find(r=>r.key===bill.key)),['餐饮 / 午餐','食堂']);
    assert.deepEqual(small(list.find(r=>r.key==='manual:mold0001')),['待分类','XYZ-378']);
  }
  refund.pickOrder(tap({key:bill.key}));
  assert.deepEqual(small(refund.data.original),['餐饮 / 午餐','食堂']);
  statement.mode(tap({mode:'对账'}));
  statement.section(tap({tab:'done'}));
  assert.equal(statement.data.check.cards[0].name,'待分类');
  assert.match(statement.data.check.cards[0].info,/XYZ-378/);
  assert.equal(store.notebook().rows[0].note,'XYZ-378');
});

test('home and history use the recycle bin with cancellation, refund protection, and a stale-key check',async t=>{
  const {load,page}=fixture(t);
  const store=load();
  await store.connect();
  const [bill]=rows(1);
  await store.importEntries([bill]);
  const note=page('pages/entry/index');
  note.setData({date:bill.date,channel:'cash',amount:'55',note:'街角小店',category:'餐饮 / 早餐'});
  await note.save();
  const key='manual:'+note.id;
  const refund=page('pages/entry/index',{refundOf:encodeURIComponent(key)});
  refund.setData({amount:'5',date:bill.date});
  await refund.save();
  const history=page('statements/index',{month:'2026-01'});
  const home=page('pages/home/index');
  home.pickMonth({detail:{value:'2026-01'}});
  let toast;
  wx.showToast=({title})=>{toast=title;};
  await home.removeRecent(tap({key}));
  assert.match(toast,/解除关联/);
  assert.equal(store.notebook().rows.length,2);
  const accept=wx.showModal;
  wx.showModal=o=>o.success({confirm:false});
  await history.removeDetail(tap({key:bill.key}));
  assert.equal(history.data.count,3);
  wx.showModal=accept;
  await history.removeDetail(tap({key:'manual:'+refund.id}));
  assert.equal(history.data.count,2);
  await home.removeRecent(tap({key}));
  assert.match(toast,/记录已变更/);
  assert.equal(home.data.recentCount,2);
  await home.removeRecent(tap({key}));
  assert.equal(home.data.recentCount,1);
  history.onShow();
  await history.removeDetail(tap({key:bill.key}));
  assert.equal(store.checkedLedger().rows.length,0);
  const account=page('pages/account/index');
  const trash=account.data.removed;
  assert.equal(trash.length,3);
  assert.equal(trash.find(r=>r.key===key).memo,'街角小店');
  assert.equal(trash.find(r=>r.key===key).label,'餐饮 / 早餐');
  assert.equal(trash.find(r=>r.key===bill.key).label,'餐饮 / 午餐');
  await account.bringBack(tap({key}));
  await account.bringBack(tap({key:bill.key}));
  assert.equal(store.checkedLedger().rows.length,2);
});
