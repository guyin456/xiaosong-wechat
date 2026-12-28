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
