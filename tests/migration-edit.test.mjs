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
    instance.onLoad(options);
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
  assert.equal(new Set(icons.palette.map(i=>i.id)).size,39);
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
  assert.equal(book.items[0].name,'餐饮');
  assert.equal(book.items[0].cents,5880);
  assert.doesNotMatch(JSON.stringify(book),/不公开|私有标签/);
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


test('family shortcut shares just this entry without changing an opt-out, and refreshes the same month',async t=>{
  const {load,page,api}=fixture(t);
  const home=await api().familyCreate({});
  await api().familyPreference({id:home.id,enabled:false});
  const store=load();
  await store.connect();
  const familyPage=page('pages/family/index',{month:'2025-02'});
  await tick();
  assert.equal(familyPage.data.canShare,true);
  assert.equal(store.cachedFamily().id,home.id);
  let target;
  wx.navigateTo=opts=>{target=opts;};
  familyPage.sharedEntry();
  const options=Object.fromEntries(new URLSearchParams(target.url.split('?')[1]));
  const form=page('pages/entry/index',options);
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
  familyPage.start(tap({kind:'expense'}));
  familyPage.chooseName(tap({name:'日用'}));
  familyPage.setData({draft:'10'});
  await familyPage.save();
  assert.equal(familyPage.data.paid,'¥32');
  assert.equal(store.notebook().rows.length,1);
  store.device();
  assert.equal(store.cachedFamily(),null);
});


test('quick budget survives cloud reconnect and respects a later increase in fixed costs',async t=>{
  const {load,page,api}=fixture(t);
  const store=load();
  await store.connect();
  const jars=page('pages/overview/index',{month:'2025-08'});
  jars.editBudget();
  jars.input({detail:{value:'1500'}});
  await jars.saveBudget();
  assert.equal(jars.data.error,'');
  assert.equal(jars.data.jars.allocation,'¥1,500');
  const fixed=page('pages/fixed/index');
  fixed.edit(tap({}));
  fixed.setData({name:'房租',amount:'1800'});
  await fixed.save();
  assert.equal(fixed.data.error,'');
  assert.equal(store.agentState().draft.facts.spend,1800);
  jars.onUnload();
  const again=load();
  await again.ensureOnline();
  assert.equal(again.status().starter.facts.spend,1800);
  assert.equal(again.status().profile,null);
  assert.equal(again.status().starter.items.length,1);
  assert.equal((await api().getJournal()).rows.length,0);
});


test('jar editor persists separate private and family budgets, with private subcategories kept off the family ledger',async t=>{
  const {load,page,api}=fixture(t);
  const book=await api().familyCreate({});
  const store=load();
  await store.connect();
  const screen=page('pages/overview/index',{month:'2025-03'});
  await tick();
  screen.editBudget();
  screen.input({detail:{value:'4500'}});
  await screen.saveBudget();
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
  await add('超额','4400','日用购物');
  assert.match(screen.data.error,/可分配/);
  screen.cancelJar();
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
  assert.doesNotMatch(JSON.stringify(await api().familyGet()),/私人文字|买菜钱|买菜/);
  assert.equal(screen.data.jars.allocation,'¥4,500');
  assert.equal((await api().getJournal()).catalog.jars[0].key,rule.key);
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
  assert.equal(store.notebook().catalog.jars.length,1);
  screen.onUnload();
});
