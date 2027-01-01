import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import cloud from '../cloudfunctions/wealth/service.js';
import finance from '../miniprogram/lib/finance-tools.js';
import journal from '../miniprogram/lib/journal.js';
import classes from '../miniprogram/lib/classification.js';
import rules from '../miniprogram/lib/bookkeeping.js';
import family from '../miniprogram/lib/family.js';
import familyPlan from '../miniprogram/lib/family-plan.js';
import catalog from '../miniprogram/lib/catalog.js';
import icons from '../miniprogram/lib/icons.js';
import reconcile from '../miniprogram/lib/reconcile.js';

const require=createRequire(import.meta.url);
const tap=dataset=>({currentTarget:{dataset}});
const change=value=>({detail:{value}});
const day='2025-12-01',month='2025-12';
const accounts={
 card:{day,opening:100000,channel:'bank',name:'工资卡'},
 wallet:{day,opening:20000,channel:'wechat',name:'微信'},
};
const entry=(key,date,reportKind,cents,source='wechat')=>({key,date,reportKind,cents,source});
const feeMove={day:'2025-12-31',from:'card',to:'wallet',cents:10000,fee:50,feeId:'mservice1'};
function fixture(t){
  const cache=new Map(),dbDocs=new Map(),requests=[];
  const db={production:true,get:async k=>structuredClone(dbDocs.get(k)),
    put:async(k,v)=>dbDocs.set(k,structuredClone(v)),remove:async k=>dbDocs.delete(k),
    transaction:async fn=>fn(db),
    countBills:async prefix=>[...dbDocs.keys()].filter(k=>k.startsWith(prefix)).length,
    range:async(prefix,cursor,limit)=>[...dbDocs.keys()].filter(k=>k.startsWith(prefix)&&k>prefix+cursor)
      .sort().slice(0,limit).map(k=>({_id:k,...structuredClone(dbDocs.get(k))}))};
  const api=(user,actor,action)=>cloud.service(db,cloud.APPID,user,{LEDGER_ENCRYPTION_KEY:'12'.repeat(32)},actor,action);
  let definition,online=true;
  globalThis.wx={getStorageSync:k=>structuredClone(cache.get(k)),setStorageSync:(k,v)=>cache.set(k,structuredClone(v)),
    removeStorageSync:k=>cache.delete(k),getStorageInfoSync:()=>({keys:[...cache.keys()]}),showModal:o=>o.success({confirm:true}),
    showToast(){},navigateBack(){},setNavigationBarTitle(){},cloud:{init(){},callFunction:async({data})=>{
      requests.push(data);
      if(!online)throw Error('offline');
      try{return {result:{ok:true,data:await api('first',data.actor,data.action)[data.action](data)}}}
      catch(e){return {result:{ok:false,error:e.message,code:e.code}}}
    }}};
  globalThis.Page=d=>{definition=d};
  globalThis.App=d=>d.onLaunch();
  function fresh(file){
    const path=require.resolve('../miniprogram/'+file);
    delete require.cache[path];return require(path);
  }
  function launch(){
    const store=fresh('lib/store');
    fresh('pages/family/insights');
    fresh('app');
    return store;
  }
  async function page(file,options={}){
    fresh(file);
    const view={...definition,getOpenerEventChannel(){return null},data:structuredClone(definition.data),setData(fields){Object.assign(this.data,fields)}};
    await view.onLoad?.(options);
    await view.onShow?.();
    return view;
  }
  t.after(()=>{delete globalThis.App;delete globalThis.Page;delete globalThis.wx});
  return {launch,page,cache,api,requests,offline:()=>online=false};
}

test('a fresh installation starts locked and a new WeChat identity has both complete menus without any history',async t=>{
  const {launch,cache,page,offline,requests}=fixture(t);
  const legacy={revision:2,rows:[{id:'mlegacy1',note:'旧机记录'}],accepted:[]};
  cache.set('squirrel-v1-device-journal',legacy);
  const store=launch();
  assert.equal(store.status().signedOut,true);
  assert.equal(store.notebook().rows.length,0);
  await assert.rejects(store.updateJournal(()=>{}),/连接微信/);
  const home=await page('pages/home/index');
  assert.equal(home.data.locked,true);
  assert.equal(requests.length,0);
  await home.login();
  assert.equal(home.data.locked,false);
  assert.equal(store.status().connected,true);
  assert.deepEqual(store.checkedLedger().rows,[]);
  const picker=await page('pages/categories/index',{pick:'1'});
  for(const kind of ['expense','income']){
    picker.kind(tap({kind}));
    assert.deepEqual(picker.data.groups.map(g=>g.name),Object.keys(catalog.couple[kind]));
    for(const [name,subs] of Object.entries(catalog.couple[kind])){
      picker.select(tap({name}));
      assert.deepEqual(picker.data.subs.map(x=>x.name),subs);
      for(const item of picker.data.subs){
        assert.ok(journal.validPath(classes.prefix(kind)+item.path));
        assert.ok(existsSync(new URL('../miniprogram'+icons.picture(item.path,kind),import.meta.url)),item.path);
      }
    }
  }
  assert.equal(picker.data.groups.length,5);
  assert.equal(catalog.couple.income.投资.filter(s=>s==='微信利息').length,1);
  assert.equal(Object.values(catalog.couple.expense).flat().length,69);
  await store.updateJournal(book=>{book.catalog.hidden.push('e:购物');book.catalog.added.push('i:稿费')});
  assert.equal(store.deviceDraft().journal.rows[0].note,'旧机记录');
  assert.ok(requests.every(event=>!JSON.stringify(event).includes('旧机记录')));
  offline();
  const cold=launch();
  await assert.rejects(cold.ensureOnline(),/网络/);
  assert.equal(cold.status().connected,false);
  assert.equal(cold.notebook().rows.length,0);
  cold.clearCloud();
  assert.ok(cold.status().signedOut);
  await assert.rejects(cold.importEntries([]),/连接微信/);
  assert.deepEqual(cache.get('squirrel-v1-device-journal'),legacy);
});

test('the preset respects transaction dates, private tags, separate gift cases and existing hidden items',()=>{
  const menu={...journal.emptyCatalog(),preset:'couple'};
  const suggest=(text,date='2025-12-01')=>rules.category(text,'expense',menu,date);
  assert.equal(suggest('午饭'),'餐饮 / 工作日午餐');
  assert.equal(suggest('午饭外卖','2025-12-07'),'餐饮 / 周末午餐（仅外卖）');
  assert.equal(suggest('晚餐','2025-12-07'),'餐饮');
  assert.equal(suggest('给老婆买礼物'),'购物 / 礼物（仅限夫妻俩）');
  assert.equal(suggest('朋友礼物'),'人情 / 礼物');
  assert.equal(suggest('Claude API调用'),'会员租用 / AI调用（API计费）');
  assert.equal(rules.category('微信利息','income',menu),'投资 / 微信利息');
  assert.equal(rules.category('工资到账','income',menu),'主业收入 / 月薪');
  menu.hidden.push('e:餐饮 / 工作日午餐');
  assert.equal(suggest('午饭'),'');
  menu.tags['wechat:a']='e:餐饮 / 午餐';
  const rows=[{...entry('wechat:a',day,'expense',900),kind:'expense',reportCategory:'餐饮'},
    {...entry('other:xq1:wechat:legacy:1',day,'expense',3500,'other'),kind:'expense',reportCategory:'旅行',description:'旧账本 · 旅行 / 杭州 · 微信'}];
  classes.annotate(rows,menu);
  assert.equal(rows[0].categoryPath,'餐饮 / 午餐');
  assert.equal(rows[1].categoryPath,'旅行 / 杭州');
  const groups=classes.groups('expense',rows,menu);
  assert.deepEqual(groups.map(g=>g.name),Object.keys(catalog.couple.expense));
  const meals=groups.find(x=>x.name==='餐饮');
  assert.deepEqual(meals.children.map(x=>x.name),catalog.couple.expense['餐饮']);
  assert.ok(!meals.children.find(x=>x.name==='午餐'));
  assert.ok(!groups.find(x=>x.name==='旅行'));
  assert.ok(meals.children.find(x=>x.name==='工作日午餐').hidden);
  for(const kind of ['expense','income']){
    for(const [parent,subs] of Object.entries(catalog.couple[kind])){
      const srcs=subs.map(s=>icons.picture(parent+' / '+s,kind,menu));
      assert.equal(new Set(srcs).size,subs.length,parent);
    }
  }
});

test('opening date, prior postings, future channels, leap month and ambiguous refunds are isolated',()=>{
  const tools={accounts:{...accounts,second:{day:'2026-01-01',name:'第二张卡',channel:'bank',opening:300},
    later:{day:'2026-02-18',name:'另一个渠道',channel:'cash',opening:500}},
    bindings:{'manual:mtest001':'card'}};
  const rows=[entry('wechat:old','2025-11-30','expense',99999),entry('bank:1',day,'income',10000,'bank'),
    {...entry('wechat:d','2025-12-30','expense',2345),manualId:'mtest001'},
    {...entry('wechat:r','2026-01-01','refund',300),refundOf:'wechat:d'},
    entry('bank:2','2026-01-04','expense',75,'bank'),entry('wechat:t','2026-01-05','transfer',40000),
    entry('wechat:p','2026-01-05','review',10),entry('wechat:i','2026-02-01','income',5000)];
  const dec=finance.snapshot(tools,rows,month);
  assert.equal(dec.total,127655);
  assert.equal(dec.prior,1);
  assert.equal(dec.list.length,2);
  assert.equal(dec.unassigned,0);
  const jan=finance.snapshot(tools,rows,'2026-01');
  assert.equal(jan.list[0].start,107655);
  assert.equal(jan.list[0].balance,107955);
  assert.equal(jan.list[1].balance,20000);
  assert.equal(jan.missing[0].key,'bank:2');
  assert.equal(jan.total,128255);
  tools.bindings['wechat:r']='wallet';
  assert.equal(finance.snapshot(tools,rows,'2026-01').list[1].balance,20300);
  assert.equal(finance.monthEnd('2024-02','2025-01-01'),'2024-02-29');
  assert.equal(finance.monthEnd('2025-12','2025-12-10'),'2025-12-10');
  assert.throws(()=>finance.monthEnd('2026-02','2026-01-31'));
});

test('a transfer and its only fee persist and reverse as one validated journal operation',()=>{
  const book={...journal.empty(),tools:{accounts}};
  finance.addMove(book,'transfer01',feeMove);
  const saved=journal.validate(book);
  assert.deepEqual(journal.merge(saved,saved).rows,saved.rows);
  const {rows}=reconcile.reconcile([],saved);
  classes.annotate(rows,saved.catalog);
  assert.equal(rows.length,1);
  assert.equal(rows[0].categoryPath,'日常 / 手续费');
  const report=finance.snapshot(saved.tools,rows,month);
  assert.deepEqual(report.list.map(x=>x.balance),[89950,30000]);
  assert.equal(report.total,119950);
  assert.equal(report.list[0].expense,50);
  assert.equal(report.list[1].income,0);
  assert.throws(()=>journal.validate({...saved,rows:[]}),/手续费/);
  for(const fee of [-1,0.5,100,'1']){
    const invalid=structuredClone(saved);
    invalid.tools.moves.transfer01.fee=fee;
    assert.throws(()=>journal.validate(invalid));
  }
  finance.removeMove(saved,'transfer01');
  assert.equal(journal.validate(saved).rows.length,0);
  assert.equal(finance.snapshot(saved.tools,[],month).total,120000);
  finance.addMove(saved,'noFee',{...feeMove,feeId:undefined,fee:0});
  assert.equal(journal.validate(saved).rows.length,0);
  assert.equal(finance.snapshot(saved.tools,[],month).total,120000);
});

test('real controllers bind WeChat-paid income and spending to a card, and restore fees after a cold start',async t=>{
  const {launch,page,cache}=fixture(t);
  const store=launch();
  await store.connect(true);
  const assets=await page('statements/assets',{month});
  for(const [name,channel,opening] of [['工资卡',3,'1000'],['微信',1,'200']]){
    assets.add(tap({}));
    assets.setData({name,channel,opening,day});
    await assets.saveAccount();
    assert.equal(assets.data.error,'');
  }
  for(const [kind,note,amount] of [['income','月薪','800'],['expense','午餐','25']]){
    const form=await page('pages/entry/index',{date:day});
    form.select(tap({key:'kind',value:kind}));
    form.setData({note,amount});
    form.wallet(change(0));
    assert.equal(form.data.walletNames[form.data.walletIndex],'工资卡');
    assert.equal(form.data.channel,'bank');
    form.previewJar();
    await form.save();
    assert.equal(form.data.error,'');
  }
  const moveForm=await page('pages/entry/index',{date:day});
  moveForm.select(tap({key:'kind',value:'move'}));
  moveForm.setData({amount:'100',moveFee:'0.50'});
  await moveForm.save();
  assert.equal(moveForm.data.error,'');
  const reloaded=await page('statements/assets',{month});
  assert.equal(reloaded.data.total,'¥1,974.50');
  assert.equal(reloaded.data.accounts[0].value,'¥1,674.50');
  assert.equal(reloaded.data.accounts[1].value,'¥300');
  cache.clear();
  const next=launch();
  await next.connect(true);
  const report=await page('statements/index',{month,stats:'1'});
  assert.equal(report.data.funds.total,'¥1,974.50');
  assert.equal(report.data.net,'¥25.50');
  assert.equal(report.data.income,'¥800');
  const card=report.data.funds.list.find(a=>a.name==='工资卡');
  const activity=await page('statements/index',{kind:'fund',month,key:card.id});
  assert.equal(activity.data.scopeTitle,'工资卡');
  assert.equal(activity.data.count,4);
  assert.equal(activity.data.fundReport.balance,'¥1,674.50');
  assert.equal(activity.data.fundReport.outgoing,'¥100');
  assert.equal(activity.data.fundReport.expense,'¥25.50');
  const wallet=report.data.funds.list.find(a=>a.name==='微信');
  const walletActivity=await page('statements/index',{kind:'fund',month,key:wallet.id});
  assert.equal(walletActivity.data.count,1);
  assert.equal(walletActivity.data.details[0].isMove,true);
  assert.equal(walletActivity.data.fundReport.incoming,'¥100');
  const home=await page('pages/home/index');
  home.pickMonth(change(month));
  assert.equal(home.data.funds,'¥1,974.50');
  assert.ok(home.data.recent.some(r=>r.isMove&&r.label==='工资卡 → 微信'));
  const savings=await page('pages/savings/index',{month:'2026-01'});
  assert.equal(savings.data.priorCash,'¥1,974.50');
  savings.useBalance();
  assert.equal(savings.data.form.opening,'1974.5');
  const moveId=Object.keys(next.notebook().tools.moves)[0];
  const editMove=await page('pages/entry/index',{move:moveId});
  assert.equal(editMove.data.editingMove,true);
  editMove.setData({amount:'120',moveFee:'1.00'});
  await editMove.save();
  assert.equal(editMove.data.error,'');
  assert.equal((await page('statements/assets',{month})).data.total,'¥1,974');
  const delMove=await page('pages/entry/index',{id:next.notebook().tools.moves[moveId].feeId});
  assert.equal(delMove.data.editingMove,true);
  await delMove.remove();
  assert.equal(delMove.data.error,'');
  const restored=await page('statements/assets',{month});
  assert.equal(restored.data.total,'¥1,975');
  assert.equal(next.notebook().rows.length,2);
});

test('a family role and each monthly summary belong exclusively to the verified side',()=>{
  const apply=(b,side,data)=>family.change(b,{type:'coop',...data},side,true);
  let book=apply(family.empty(),'a',{op:'role',role:'老公',self:'b'});
  book=apply(book,'b',{op:'role',role:'老婆'});
  assert.deepEqual(familyPlan.labels({...book,self:'b'}),{a:'老公',b:'老婆',joint:'共同'});
  assert.throws(()=>apply(book,'b',{op:'role',role:'老公'}));
  assert.throws(()=>apply(book,'b',{op:'role',role:'a'.repeat(9)}));
  const row={name:'微信',balance:0,expense:1,income:2,refund:3,incoming:4,outgoing:5,privateNote:'不可见'};
  const share={op:'funds',month,day:'2025-12-31',channels:[row]};
  book=apply(book,'a',share);
  book=apply(book,'b',{...share,channels:[{...row,balance:777}]});
  assert.doesNotMatch(JSON.stringify(book),/不可见/);
  assert.throws(()=>apply(book,'b',{...share,channels:[{...row,expense:-20}]}));
  assert.throws(()=>apply(book,'a',{...share,day:'2025-11-30'}));
  book=apply(book,'a',{op:'assets',cents:1234});
  book=apply(book,'a',{op:'funds',month,channels:null,self:'b'});
  assert.equal(book.coop.funds[month].a,undefined);
  assert.equal(book.coop.funds[month].b.list[0].balance,777);
  assert.equal(book.coop.roles.b,'老婆');
  assert.equal(book.coop.assets.a.cents,1234);
});

test('two cloud identities see roles, shared fee and explicit snapshots, never private details or principal as income',async t=>{
  const {launch,page,api}=fixture(t);
  const store=launch();
  await store.connect(true);
  const home=await page('pages/family/index',{month});
  assert.ok(home.data.showJoinCard);
  await home.create();
  await home.invite();
  const partner=api('second');
  await partner.session();
  const {check}=await partner.familyJoin({code:home.data.invite});
  await home.refresh();
  assert.equal(home.data.pending,check);
  await home.approve();
  await home.setRole(tap({role:'老公'}));
  assert.equal(home.data.error,'');
  const other=await partner.familyGet();
  await partner.familyChange({id:other.id,revision:other.revision,change:{type:'coop',op:'role',role:'老婆',self:'a'}});
  await store.updateJournal(book=>{book.tools={accounts}});
  const moveForm=await page('pages/entry/index',{date:day});
  moveForm.select(tap({key:'kind',value:'move'}));
  moveForm.setData({amount:'100'});
  moveForm.inputMoveFee(change('0.5'));
  assert.equal(moveForm.data.sharing,true);
  await moveForm.save();
  assert.equal(moveForm.data.error,'');
  const prior=await partner.familyGet();
  assert.doesNotMatch(JSON.stringify(prior),/wallet|资金周转手续费/);
  assert.equal(prior.items.length,1);
  assert.equal(prior.items[0].cents,50);
  assert.equal(prior.items[0].name,'日常 / 手续费');
  assert.equal(prior.coop.live.a.list.find(x=>x.name==='工资卡').balance,89950);
  await home.refresh();
  home.toggleSummary(tap({}));
  assert.deepEqual([home.data.selfName,home.data.partnerName],['老公','老婆']);
  await home.shareFunds(tap({}));
  assert.equal(home.data.error,'');
  const snapshot=(await partner.familyGet()).coop.funds[month].a;
  assert.equal(snapshot.list[0].balance,89950);
  assert.equal(snapshot.list[1].incoming,10000);
  assert.equal(snapshot.list[1].income,0);
  await home.shareFunds(tap({cancel:1}));
  assert.equal((await partner.familyGet()).coop.funds,undefined);
  const moveId=Object.keys(store.notebook().tools.moves)[0];
  const delForm=await page('pages/entry/index',{move:moveId});
  await delForm.remove();
  assert.equal(delForm.data.error,'');
  assert.deepEqual((await partner.familyGet()).items,[]);
  assert.equal(store.notebook().rows.length,0);
  const assets=await page('statements/assets',{month});
  assert.equal(assets.data.total,'¥1,200');
});

test('only a uniquely labelled statement charge offsets a fee, never an equal purchase',()=>{
  const book={...journal.empty(),tools:{accounts}};
  finance.addMove(book,'transfer01',feeMove);
  const saved=journal.validate(book);
  const bill={date:feeMove.day,time:'11:00:00',source:'bank',key:'bank:fee1',kind:'expense',
    category:'其他',cents:50,merchant:'转账手续费',description:''};
  const food={...bill,key:'bank:tea',merchant:'便利店'};
  const {rows}=reconcile.reconcile([bill,food],saved);
  assert.equal(rows.length,2);
  classes.annotate(rows,saved.catalog);
  finance.labelRows(rows,saved.tools);
  const charge=rows.find(r=>r.manualId===feeMove.feeId);
  assert.equal(charge.key,bill.key);
  assert.equal(charge.categoryPath,'日常 / 手续费');
  assert.equal(charge.fundName,'工资卡');
  assert.equal(finance.snapshot(saved.tools,rows,month).total,119900);
  const duplicates=reconcile.reconcile([bill,{...bill,key:'bank:fee2'}],saved);
  assert.equal(duplicates.rows.length,3);
  saved.rows[0].separate=true;
  assert.equal(reconcile.reconcile([bill],saved).rows.length,2);
});

test('card-funded wallet payments retain their source, distinct fund and refund destination in the CSV',()=>{
  const tools={accounts:{...accounts,credit:{name:'信用卡',channel:'bank',credit:true,opening:0,day}}};
  const payment={...entry('wechat:a',day,'expense',8800),method:'银行信用卡'};
  const rows=[payment,{...entry('wechat:b',day,'refund',1500),refundOf:payment.key},
    {...entry('wechat:c',day,'income',10000),method:'银行卡'},
    {...entry('wechat:d',day,'expense',50),method:'零钱'}];
  finance.labelRows(rows,tools);
  assert.deepEqual(rows.map(r=>r.fundName),['信用卡','信用卡',undefined,'微信']);
  const totals=finance.snapshot(tools,rows,month);
  assert.equal(totals.debt,7300);
  assert.equal(totals.deposit,119950);
  assert.equal(totals.unassigned,1);
  const csv=require('../miniprogram/statements/csv').csv(rows);
  assert.match(csv,/资金渠道/);
  assert.match(csv,/"微信".*"信用卡"/);
});

test('batch entry accepts individual fund choices and ambiguous payments can be assigned retroactively',async t=>{
  const {launch,page}=fixture(t);
  const store=launch();
  await store.connect(true);
  await store.updateJournal(book=>{
    book.tools={accounts:{...accounts,other:{name:'储蓄卡',channel:'bank',day,opening:0}}};
    book.rows.push({id:'munassigned',date:day,channel:'bank',kind:'expense',category:'其他',cents:100,note:'旧付款'});
  });
  const receipts=await page('statements/receipts');
  receipts.setData({text:'午餐 28 元\n咖啡 13 元'});
  await receipts.preview();
  assert.equal(receipts.data.error,'');
  for(const i of [0,1]){
    receipts.chooseFund({...tap({i}),...change(i+1)});
    await receipts.confirm(tap({i}));
    assert.equal(receipts.data.error,'');
    assert.ok(receipts.data.lines[i].saved);
  }
  const {rows}=store.checkedLedger();
  assert.equal(rows.find(r=>r.cents===2800).fundName,'工资卡');
  assert.equal(rows.find(r=>r.cents===1300).fundName,'微信');
  const assets=await page('statements/assets',{month:'2026-01'});
  assert.equal(assets.data.earlier,1);
  assets.changeMonth(tap({}));
  assert.equal(assets.data.month,month);
  assert.equal(assets.data.missingCount,1);
  await assets.assign({...tap({index:0}),...change(2)});
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.unassigned,0);
  assert.equal(store.checkedLedger().rows.find(r=>r.cents===100).fundName,'储蓄卡');
});

test('entering today’s holdings excludes posted activity from opening and leaves the stored plan intact',async t=>{
  const {launch,page}=fixture(t);
  const store=launch();
  await store.connect(true);
  await store.updateJournal(book=>{
    book.rows.push({id:'mearnings',date:day,channel:'bank',kind:'income',category:'其他',cents:80000,note:'工资'});
  });
  const assets=await page('statements/assets',{month});
  assets.add(tap({}));
  assets.setData({name:'工资卡',channel:3,day,opening:'500'});
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.total,'¥500');
  assert.equal(assets.accounts[0].opening,-30000);
  assets.add(tap({id:assets.accounts[0].id}));
  assert.equal(assets.data.opening,'500');
  await assets.saveAccount();
  assert.equal(assets.data.total,'¥500');
  const engine=require('../miniprogram/lib/engine');
  const profile=engine.CashAdvice.profileFromFacts({basis:'net',pay:12000,cash:1800,start:day,spend:5000});
  await store.saveProfile(profile);
  assert.equal(store.status().profile.settings.cash,1800);
});

test('upgrading a pre-template cloud ledger and signing out retains private labels, assignments and selected month',async t=>{
  const {api,launch,page,cache}=fixture(t);
  const {uid}=await api('first').session({enroll:true});
  const old=api('first',uid,'saveJournal');
  const legacy={...journal.empty(),catalog:{added:['e:纪念日'],hidden:['e:餐饮 / 咖啡'],
    order:{'e:':['纪念日','交通出行']},tags:{'manual:mhistory':'e:纪念日'}},
    rows:[{id:'mhistory',kind:'expense',channel:'wechat',date:day,category:'其他',note:'花店',cents:5500}],
    tools:{accounts,bindings:{'manual:mhistory':'card'}}};
  await old.saveJournal({journal:legacy});
  const store=launch();
  await store.connect(true);
  const home=await page('pages/home/index');
  home.pickMonth(change(month));
  let opened;
  wx.navigateTo=({url})=>{opened=url};
  home.navigate(tap({to:'assets'}));
  assert.equal(opened,'/statements/assets?month='+month);
  assert.equal(home.data.funds,'¥1,145');
  assert.equal(store.checkedLedger().rows[0].categoryPath,'纪念日');
  const view=await page('pages/entry/index',{date:day});
  view.select(tap({key:'kind',value:'move'}));
  view.setData({amount:'100',moveFee:'0.5'});
  await view.save();
  assert.equal(view.data.error,'');
  const book=await old.getJournal();
  assert.equal(book.catalog.preset,'couple');
  assert.deepEqual(book.catalog.order,legacy.catalog.order);
  assert.deepEqual(book.catalog.hidden,legacy.catalog.hidden);
  assert.equal(book.tools.bindings['manual:mhistory'],'card');
  await assert.rejects(old.saveJournal({journal:{...legacy,revision:book.revision}}),/升级/);
  store.clearCloud();
  home.render();
  assert.equal(home.data.funds,'');
  assert.equal(store.checkedLedger().rows.length,0);
  assert.ok([...cache.keys()].every(k=>!k.startsWith('squirrel-v1-wx-')));
  await store.connect(true);
  assert.equal(store.checkedLedger().rows.find(r=>r.manualId==='mhistory').fundName,'工资卡');
  assert.equal(finance.snapshot(store.notebook().tools,store.checkedLedger().rows,month).total,114450);
  const stranger=api('second');
  await stranger.session({enroll:true});
  assert.deepEqual(await stranger.getJournal(),journal.empty());
});

test('old family records require an explicit import before they can appear on a new account',async t=>{
  const {launch,cache,page,requests}=fixture(t);
  const legacy=family.change(family.empty(),{type:'add',id:'oldfamily1',kind:'expense',name:'旧版支出',
    month,owner:'joint',payer:'a',cents:1300},'a',false);
  cache.set('squirrel-family-device-v1',legacy);
  const store=launch();
  await store.connect(true);
  const home=await page('pages/family/index',{month});
  assert.ok(home.data.hasLegacy);
  assert.equal(home.book.items.length,0);
  await assert.rejects(home.commit({type:'coop',op:'role',role:'老婆'}),/创建或加入/);
  assert.ok(requests.every(event=>!JSON.stringify(event).includes('旧版支出')));
  await home.restoreFamily(tap({legacy:'1'}));
  assert.equal(home.data.error,'');
  assert.ok(home.data.remote);
  assert.equal(home.book.items[0].name,'旧版支出');
  assert.deepEqual(cache.get('squirrel-family-device-v1'),legacy);
});

test('cloud-imported card payments preserve enough method information without account numbers',async t=>{
  const {launch,cache}=fixture(t);
  const store=launch();
  await store.connect(true);
  await store.updateJournal(book=>{
    book.tools={accounts:{...accounts,credit:{name:'信用卡',channel:'bank',credit:true,day,opening:0}}};
  });
  const debit={key:'wechat:debit01',date:day,source:'wechat',time:'10:15:00',kind:'expense',
    cents:1234,category:'餐饮',merchant:'食堂',description:'早餐',method:'建设银行储蓄卡(1234)'};
  const credit={...debit,key:'wechat:credit1',cents:2400,method:'建行信用卡(4455)'};
  assert.equal((await store.importEntries([debit,credit])).added,2);
  function verify(view){
    const rows=view.checkedLedger().rows;
    assert.equal(rows.find(x=>x.key===debit.key).fundName,'工资卡');
    assert.equal(rows.find(x=>x.key===credit.key).fundName,'信用卡');
    assert.ok(rows.every(x=>!/[0-9]/.test(x.method)));
    const balance=finance.snapshot(view.notebook().tools,rows,month);
    assert.equal(balance.total,116366);
    assert.equal(balance.debt,2400);
    assert.equal(balance.unassigned,0);
  }
  verify(store);
  cache.clear();
  const next=launch();
  await next.connect(true);
  verify(next);
});

const holdings=require('../miniprogram/lib/holdings');
const imports=require('../miniprogram/pages/worth/import');
const disk=require('../miniprogram/lib/family-storage');
const table=[
  ['分类','资产项','总和','详细项','','上月数额','增长','增长比','占比'],
  ['从头开始计算（记录日期1.12.2025）'],
  ['全部总数','','1,293.00'],['共同存款总数','','990'],
  ['共同存款','','500','余额宝总数','450','0','0'],
  ['','','','余额宝收益','7','0'],['','','','小荷包总数','50','0'],['','','','小荷包收益','2','0'],
  ['公积金','','100','一号','75','50'],['','','','二号','25','25'],
  ['外债','','400','示例借款人','400','390'],
  ['应还款','','10','示例银行','10','10'],
  ['老婆个人存款','总计','202'],['','流动性','202','微信','202','0'],
  ['老公个人存款','总计','101'],['','流动性','101','微信','100','0','99999'],['','','','支付宝','1','0'],
].map(x=>x.join('\t')).join('\r\n');
function initial(husband='a'){
  const parsed=imports.parse(table,husband);
  return holdings.change({}, {...parsed,month,opening:true})[month];
}
test('family sheet imports a tabular opening, isolates yield and principal, and ignores stale formulas',()=>{
  const sheet=initial();
  assert.equal(sheet.day,day);
  assert.equal(sheet.rows.length,9);
  const report=holdings.report(sheet);
  assert.equal(report.common.cents,99000);
  assert.equal(report.total.cents,129300);
  assert.equal(report.liquid.cents,80300);
  assert.equal(report.parts.debt.cents,-1000);
  assert.equal(report.parts.lent.cents,40000);
  assert.equal(report.parts.joint.rows[0].earned,700);
  assert.equal(report.parts.a.cents,10100);
  assert.equal(holdings.report(initial('b')).parts.a.cents,20200);
  assert.equal(report.total.delta,null);
  assert.equal(report.total.known,3500);
  assert.equal(report.parts.housing.rate,'33.33%');
  assert.equal(report.parts.housing.rows[0].rate,'50.00%');
  assert.equal(report.parts.joint.rows[0].rate,'—');
  assert.equal(report.parts.a.share,'7.81%');
  assert.throws(()=>imports.parse(table.replace('1,293.00','1302'),'a'),/合计/);
  assert.throws(()=>imports.parse(table.replace('450','450.135'),'a'),/金额/);
  assert.throws(()=>imports.parse(table.replace('小荷包收益','未知收益'),'a'),/收益/);
  assert.throws(()=>imports.parse(table,''),/属于谁/);
  assert.throws(()=>imports.parse(table.replace('1.12.2025','31.2.2025'),'a'),/日期/);
  assert.throws(()=>holdings.change({[month]:sheet},{...sheet,month,opening:true}));
  assert.throws(()=>holdings.change({}, {month,day,rows:[sheet.rows[0],sheet.rows[0]]}));
  assert.throws(()=>holdings.change({}, {month,day,rows:[{...sheet.rows[0],cents:-5}]}));
});
test('December to January uses the last saved balances, carries no yield and protects the opening history',()=>{
  const dec=initial(),jan=holdings.carry(dec);
  assert.equal(jan[0].earned,0);
  assert.equal(jan[0].prior,undefined);
  jan[0].cents+=6000;
  jan.find(x=>x.group==='lent').cents-=5000;
  jan.find(x=>x.group==='debt').cents=0;
  const snapshot={day:'2026-01-01',rows:jan};
  const r=holdings.report(snapshot,dec);
  assert.equal(r.total.delta,2000);
  assert.equal(r.total.prior,129300);
  assert.equal(r.total.rate,'1.55%');
  assert.equal(r.parts.lent.delta,-5000);
  assert.equal(r.parts.debt.delta,1000);
  assert.equal(holdings.report(snapshot).total.prior,null);
  const sheets=holdings.change({[month]:dec},{...snapshot,month:'2026-01'});
  const updated=holdings.change(sheets,{month,day,rows:jan});
  assert.equal(holdings.report(updated[month].opening).total.cents,129300);
  assert.equal(holdings.report(updated[month]).total.cents,131300);
  assert.equal(holdings.report(updated['2026-01'],updated[month]).total.delta,0);
  assert.equal(holdings.latest(sheets,'2025-11'),'');
  assert.equal(holdings.latest(sheets,'2026-02'),'2026-01');
  const restored=disk.restore({format:'squirrel-family-v1',self:'b',items:[],coop:{sheets}});
  const swapped=restored.coop.sheets[month];
  assert.equal(holdings.report(swapped).parts.a.cents,20200);
  assert.equal(holdings.report(swapped.opening).parts.b.cents,10100);
  assert.equal(holdings.report(swapped).total.cents,129300);
});
test('family screen imports only after confirmation, links own funds and updates without duplicating spending',async t=>{
  const {launch,page,api,requests,cache}=fixture(t);
  const store=launch();await store.connect(true);
  const familyPage=await page('pages/family/index',{month});
  await familyPage.create();await familyPage.invite();
  const other=api('second');await other.session();
  const {check}=await other.familyJoin({code:familyPage.data.invite});
  await familyPage.refresh();
  assert.equal(familyPage.data.pending,check);
  await familyPage.approve();
  await familyPage.setRole(tap({role:'老公'}));
  const worth=await page('pages/worth/index',{month});
  assert.equal(worth.data.husband,'a');
  assert.ok(worth.data.roleFixed);
  const n=requests.length;
  worth.importStart();
  worth.paste(change(table));
  await worth.preview();
  assert.equal(worth.data.error,'');
  assert.equal(worth.data.summary.total,'¥1,293');
  assert.equal(requests.length,n);
  wx.showModal=o=>o.success({confirm:false});
  await worth.save();
  assert.equal(requests.length,n);
  wx.showModal=o=>o.success({confirm:true});
  await worth.save();
  assert.equal(worth.data.error,'');
  assert.equal(worth.data.saved,true);
  assert.equal(store.notebook().tools,undefined);
  const partner=await other.familyGet();
  assert.equal(holdings.report(partner.coop.sheets[month]).total.cents,129300);
  assert.equal(partner.items.length,0);
  assert.equal(family.report(partner,month).paid,0);
  assert.equal(store.checkedLedger().rows.length,0);
  await worth.connect();
  assert.deepEqual(worth.data.linkRows.map(x=>x.label),['微信','支付宝']);
  await worth.saveLinks();
  assert.equal(worth.data.error,'');
  assert.equal(finance.snapshot(store.notebook().tools,[],month).total,10100);
  assert.equal(store.notebook().rows.length,0);
  const moveForm=await page('pages/entry/index',{date:day});
  moveForm.select(tap({key:'kind',value:'move'}));
  moveForm.setData({amount:'10',moveFee:'0.20',sharing:false});
  await moveForm.save();
  assert.equal(moveForm.data.error,'');
  await store.updateJournal(b=>{b.rows.push({id:'mdinner1',channel:'wechat',date:day,category:'餐饮',note:'个人备注',kind:'expense',cents:700})});
  assert.equal(holdings.report((await other.familyGet()).coop.sheets[month]).total.cents,129300);
  worth.start();await worth.pull();
  assert.equal(worth.data.error,'');
  assert.equal(worth.data.summary.total,'¥1,285.80');
  await worth.save();
  const fresh=await other.familyGet();
  assert.doesNotMatch(JSON.stringify(fresh),/个人备注|manual:|holding"/);
  assert.equal(fresh.items.length,0);
  assert.equal(holdings.report(fresh.coop.sheets[month]).parts.a.cents,9380);
  assert.equal(holdings.report(fresh.coop.sheets[month]).parts.b.cents,20200);
  worth.original();
  assert.equal(worth.data.summary.total,'¥1,293');
  cache.clear();
  const next=launch();await next.connect(true);
  const jan=await page('pages/worth/index',{month:'2026-01'});
  assert.equal(jan.data.stale,true);
  jan.start();await jan.pull();await jan.save();
  assert.equal(jan.data.error,'');
  assert.equal(jan.data.summary.delta,'¥0');
  await jan.remove();
  assert.equal(jan.data.stale,true);
  assert.equal(next.checkedLedger().rows.length,2);
  assert.ok((await other.familyGet()).coop.sheets[month]);
});
test('editor, shared keeper assignment, stale revision and family backup use the verified household',async t=>{
  const {launch,page,api}=fixture(t);
  const store=launch();await store.connect(true);
  const host=await page('pages/family/index',{month});await host.create();
  const worth=await page('pages/worth/index',{month});
  worth.start();worth.row(tap({}));
  for(const [field,v] of Object.entries({name:'共管账户',amount:'400',keeper:'1',earned:'5'}))
    worth.field({...tap({field}),...change(v)});
  await worth.acceptRow(tap({}));await worth.save();
  assert.equal(worth.data.error,'');
  assert.equal(worth.data.summary.total,'¥400');
  const old=await page('pages/worth/index',{month});
  old.start();
  worth.start();worth.row(tap({id:worth.draft.rows[0].id}));
  worth.field({...tap({field:'amount'}),...change('405')});
  await worth.acceptRow(tap({}));await worth.save();
  await old.save();
  assert.equal(old.data.conflict,true);
  const summary=await api('first').familyGet();
  assert.equal(holdings.report(summary.coop.sheets[month]).total.cents,40500);
  const initial=disk.restore({format:'squirrel-family-v1',items:[],self:'a',coop:summary.coop});
  const separate=api('third');await separate.session();
  const result=await separate.familyCreate({initial});
  assert.equal(result.coop.sheets[month].rows[0].cents,40500);
  assert.equal(result.coop.sheets[month].opening.rows[0].cents,40000);
});
test('a managed shared asset gets its principal and interest once, and another member cannot pull its balance',()=>{
  const bridge=require('../miniprogram/pages/worth/channels');
  const sheet=initial(),joint=sheet.rows[0];
  joint.keeper='a';
  const book={self:'a',id:'f'.repeat(32),coop:{sheets:{[month]:sheet}}};
  const mine=bridge.options(book,sheet,{accounts});
  assert.equal(mine.length,3);
  assert.equal(mine[0].label,'余额宝');
  const partner={...book,self:'b'};
  assert.deepEqual(bridge.options(partner,sheet,{accounts}).map(x=>x.label),['微信']);
  const privateBook={...journal.empty(),tools:{accounts:structuredClone(accounts)}};
  mine[0].index=1;
  bridge.apply(privateBook,mine);
  const saved=journal.validate(privateBook);
  const dest=Object.keys(saved.tools.accounts).find(id=>saved.tools.accounts[id].name==='余额宝');
  const interest={...entry('alipay:y1',day,'income',350,'alipay'),categoryPath:'投资 / 余额宝利息'};
  finance.set(saved,'bindings',interest.key,dest);
  finance.addMove(saved,'transfer001',{day,from:'wallet',to:dest,cents:1500});
  finance.labelRows([interest],saved.tools);
  const updated=bridge.sync(book,sheet,saved.tools,[interest]);
  assert.equal(updated.rows[0].earned,350);
  assert.equal(updated.rows[0].cents,45000+1500+350);
  assert.equal(updated.rows.find(x=>x.group==='a'&&x.name==='微信').cents,18500);
  assert.throws(()=>bridge.sync(partner,sheet,saved.tools,[interest]),/没有可更新/);
  const again=bridge.options(book,sheet,saved.tools);
  bridge.apply(saved,again);
  assert.equal(Object.keys(saved.tools.accounts).length,4);
  const duplicate=structuredClone(saved.tools);
  duplicate.accounts.card.holding=duplicate.accounts[dest].holding;
  assert.throws(()=>journal.validate({...saved,tools:duplicate}));
});

test('balance calibration aligns current balance silently or via record without altering earlier months',async t=>{
  const {launch,page}=fixture(t);
  const store=launch();
  await store.connect(true);
  const assets=await page('statements/assets',{month});
  assets.add(tap({}));
  assets.selectKind(change(2)); // 储蓄卡
  assets.setData({name:'招商银行',opening:'1000',day:'2025-12-01'});
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  const today=require('../miniprogram/lib/engine').CashPlan.today();
  const cur=await page('statements/assets',{month:today.slice(0,7)});
  cur.add(tap({id:cur.accounts[0].id}));
  cur.startCalibrate();
  assert.equal(cur.data.mode,'calibrate');
  cur.calibrateInput(change('965.50'));
  assert.match(cur.data.calibrateDiff,/-¥34\.50|34\.50/);
  await cur.saveCalibrate();
  assert.equal(cur.data.error,'');
  assert.equal(cur.data.total,'¥965.50');
  assert.equal(store.checkedLedger().rows.length,0);
  // Historical month before calibration remains unchanged
  const dec=await page('statements/assets',{month:'2025-12'});
  assert.equal(dec.data.total,'¥1,000');
  // Calibrate via record creates an expense/income row
  cur.add(tap({id:cur.accounts[0].id}));
  cur.startCalibrate();
  cur.calibrateInput(change('950'));
  cur.setCalibrateMode(tap({mode:'record'}));
  await cur.saveCalibrate();
  assert.equal(cur.data.error,'');
  assert.equal(cur.data.total,'¥950');
  assert.equal(store.checkedLedger().rows.length,1);
  assert.equal(store.checkedLedger().rows[0].cents,1550);
});

test('direct share invite joins in one click and live family funds auto-aggregate cleanly by member',async t=>{
  const {launch,page,api}=fixture(t);
  const store=launch();
  await store.connect(true);
  const host=await page('pages/family/index',{month});
  await host.create();
  await host.invite();
  const card=host.onShareAppMessage();
  assert.equal(card.path,'/pages/family/index?invite='+host.data.invite);
  // Partner joins directly with one click
  const partnerApi=api('second');
  await partnerApi.session();
  const joined=await partnerApi.familyJoin({code:host.data.invite,direct:true});
  assert.equal(joined.joined,true);
  assert.equal(joined.paired,true);
  // Each spouse records the accounts under their name (no shared/joint toggle needed)
  const today=require('../miniprogram/lib/engine').CashPlan.today();
  await partnerApi.familySyncFunds({id:joined.id,day:today,list:[
    {name:'小荷包',balance:50000,tier:'savings'},
    {name:'老婆微信',balance:25000,tier:'daily'},
  ]});
  await store.updateJournal(b=>{
    b.tools={accounts:{
      yeb:{name:'余额宝',opening:100000,day:'2025-12-01',channel:'',credit:false},
      wx:{name:'老公微信',opening:15000,day:'2025-12-01',channel:'wechat',credit:false},
    }};
  });
  await host.refresh();
  // 余额宝 1000 + 小荷包 500 + 老婆微信 250 + 老公微信 150 = 1900
  assert.equal(host.data.liveFunds.total,'¥1,900');
  assert.equal(host.data.liveFunds.members.length,2);
  // Toggling autoFunds off removes host's live balances
  await host.toggleAutoFunds();
  assert.equal(host.data.autoFunds,false);
  assert.equal(host.data.liveFunds.total,'¥750');
});

test('3-tier assets isolate daily accounts, savings/housing, and independent debt lifecycle with family sync',async t=>{
  const {launch,page,api}=fixture(t);
  const store=launch();
  await store.connect(true);
  const today=require('../miniprogram/lib/engine').CashPlan.today();
  const curMonth=today.slice(0,7);
  const assets=await page('statements/assets',{month:curMonth});
  // Add 1 daily account (招商银行), 1 custom-named savings account (定期储蓄), and 1 housing fund (上海部分)
  assets.add(tap({}));
  assets.selectKind(change(2)); // 储蓄卡
  assets.setData({name:'招商银行',opening:'5000',day:today});
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  assets.add(tap({tier:'savings'}));
  assert.equal(assets.data.kindIndex,4); // 余额宝
  assets.setData({name:'定期储蓄',opening:'10000',day:today});
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  assets.add(tap({tier:'provident'}));
  assert.equal(assets.data.kindIndex,7); // 公积金
  assets.setData({name:'上海部分',opening:'30000',day:today});
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.dailyAccounts.length,1);
  assert.equal(assets.data.savingsAccounts.length,1);
  assert.equal(assets.data.providentAccounts.length,1);
  assert.equal(assets.data.savingsTotal,'¥10,000');
  assert.equal(assets.data.providentTotal,'¥30,000');
  // Daily entry: expense includes all daily + all savings (even custom names), excludes provident; income includes provident too!
  const entryForm=await page('pages/entry/index',{date:today});
  assert.ok(entryForm.data.walletNames.includes('招商银行'));
  assert.ok(entryForm.data.walletNames.includes('定期储蓄'));
  assert.ok(!entryForm.data.walletNames.includes('上海部分'));
  entryForm.select(tap({key:'kind',value:'income'}));
  assert.ok(entryForm.data.walletNames.includes('上海部分'));
  entryForm.select(tap({key:'kind',value:'expense'}));
  assert.ok(!entryForm.data.walletNames.includes('上海部分'));
  // Transfer (资金周转) still sees all accounts including 公积金
  assert.ok(entryForm.data.walletLabels.includes('上海部分'));
  // 1) Register an existing lent debt (¥10,000) — does not touch bank balance, and check 4-tier assetPie slices!
  assets.addDebt();
  assets.setData({debtName:'示例好友A',debtAmount:'10000',debtNote:'期初外债',debtJoint:true});
  await assets.saveDebt();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.total,'¥55,000');
  assert.equal(assets.data.dailyAccounts[0].value,'¥5,000');
  assert.equal(assets.data.activeDebts.length,1);
  assert.equal(store.checkedLedger().rows.length,0);
  // Asset pie chart covers the 4 categories cleanly without per-account mode
  assert.equal(assets.data.assetPie.slices.length,4);
  assert.equal(assets.data.assetPie.slices[0].name,'公积金');
  assert.equal(assets.data.assetPie.slices[0].share,'54.5%');
  // 2) Record a partial repayment of ¥4,000 into 招商银行 (index 1 because index 0 is 不关联账户) -> bank becomes ¥9,000, debt becomes ¥6,000, total stays ¥55,000
  const debtId=assets.data.activeDebts[0].id;
  assets.openDebt(tap({id:debtId}));
  assets.openDebtEvent(tap({kind:'repay'}));
  assets.setData({debtEventAmount:'4000',debtEventAccount:1,debtEventNote:'转回招行'});
  await assets.saveDebtEvent();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.debtDetail.value,'¥6,000');
  assets.close();
  assert.equal(assets.data.total,'¥55,000');
  assert.equal(assets.data.dailyAccounts[0].value,'¥9,000');
  // 3) Full payoff of remaining ¥6,000 into 招商银行 moves debt to settledDebts
  assets.openDebt(tap({id:debtId}));
  assets.openDebtEvent(tap({kind:'repay'}));
  assets.setData({debtEventAccount:1});
  await assets.saveDebtEvent();
  assert.equal(assets.data.debtDetail.settled,true);
  assets.close();
  assert.equal(assets.data.activeDebts.length,0);
  assert.equal(assets.data.settledDebts.length,1);
  assert.equal(assets.data.dailyAccounts[0].value,'¥15,000');
  assert.equal(assets.data.total,'¥55,000');
  // 4) Record another debt (¥2,000) directly without account-link toggle
  assets.addDebt();
  assets.setData({debtName:'示例好友B',debtAmount:'2000',debtJoint:true,debtDay:today});
  await assets.saveDebt();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.dailyAccounts[0].value,'¥15,000');
  assert.equal(assets.data.activeDebts[0].value,'¥2,000');
  assert.equal(assets.data.total,'¥57,000');
  // 5) Family auto-aggregation groups by the 4 categories (储蓄 / 公积金 / 日常流动 / 外债) with member badges, plus standalone family manage page!
  const host=await page('pages/family/index',{month:curMonth});
  await host.create();
  await host.invite();
  const partner=api('second');
  await partner.session();
  const joined=await partner.familyJoin({code:host.data.invite,direct:true});
  await partner.familySyncFunds({id:joined.id,day:today,list:[
    {name:'北京部分',balance:2000000,group:'provident',tier:'provident'},
    {name:'老婆微信',balance:100000,tier:'daily'},
  ],debts:[
    {name:'欠款人C',kind:'owed',balance:50000},
  ]});
  // Standalone family manage page: creator is admin, can set own and partner nicknames
  const manage=await page('pages/family/manage',{});
  await manage.refresh();
  assert.equal(manage.data.isAdmin,true);
  assert.equal(manage.data.memberCards.length,2);
  assert.equal(manage.data.memberCards[0].isAdmin,true);
  assert.equal(manage.data.memberCards[1].isAdmin,false);
  manage.startEdit(tap({side:'a'}));
  manage.pickPreset(tap({role:'老公'}));
  await manage.saveNick();
  manage.startEdit(tap({side:'b'}));
  manage.pickPreset(tap({role:'老婆'}));
  await manage.saveNick();
  assert.equal(manage.data.memberCards[0].name,'老公');
  assert.equal(manage.data.memberCards[1].name,'老婆');
  await host.refresh();
  // 招商银行 15000 + 老婆微信 1000 + 定期储蓄 10000 + 上海部分 30000 + 北京部分 20000 + 示例好友B 2000 - 欠款人C 500 = 77500
  assert.equal(host.data.liveFunds.total,'¥77,500');
  assert.deepEqual(host.data.liveFunds.groups.map(g=>g.title),['储蓄','公积金','日常流动','外债']);
  assert.equal(host.data.liveFunds.groups.find(g=>g.key==='daily').total,'¥16,000');
  assert.equal(host.data.liveFunds.groups.find(g=>g.key==='daily').rows.find(r=>r.name==='招商银行').badge,'老公');
  assert.equal(host.data.liveFunds.groups.find(g=>g.key==='daily').rows.find(r=>r.name==='老婆微信').badge,'老婆');
  // 3-level hierarchy: Tier -> Member -> Accounts
  const dailyMembers=host.data.liveFunds.groups.find(g=>g.key==='daily').members;
  assert.equal(dailyMembers.length,2);
  assert.equal(dailyMembers[0].owner,'老公');
  assert.equal(dailyMembers[0].total,'¥15,000');
  assert.equal(dailyMembers[0].items[0].name,'招商银行');
  assert.equal(dailyMembers[1].owner,'老婆');
  assert.equal(dailyMembers[1].total,'¥1,000');
  assert.equal(dailyMembers[1].items[0].name,'老婆微信');
  assert.equal(host.data.liveFunds.groups.find(g=>g.key==='provident').total,'¥50,000');
  assert.equal(host.data.liveFunds.pie.slices.length,4);
  assert.equal(host.data.liveFunds.pie.slices[0].name,'公积金');
  assert.match(host.data.liveFunds.pieNote,/另含负债 ¥500/);
  assert.doesNotMatch(JSON.stringify(await partner.familyGet()),/期初外债|转回招行/);
  // 6) Family custom time range aggregates both members' income/spending & category pie while keeping liveFunds latest
  const prevMonth=require('../miniprogram/lib/saving-goal').offset(curMonth,-1);
  const pBook=await partner.familyGet();
  const c1=await partner.familyChange({id:pBook.id,revision:pBook.revision,change:{
    type:'add',id:'exp_p_prev1',kind:'expense',month:prevMonth,cents:60000,name:'聚餐',category:'餐饮',owner:'joint',payer:'b'}});
  const c2=await partner.familyChange({id:c1.id,revision:c1.revision,change:{
    type:'add',id:'inc_p_prev1',kind:'receipt',month:prevMonth,cents:500000,name:'月薪',owner:'b',payer:'b'}});
  await partner.familyChange({id:c2.id,revision:c2.revision,change:{
    type:'add',id:'exp_p_cur1',kind:'expense',month:curMonth,cents:40000,name:'打车',category:'交通出行',owner:'joint',payer:'b'}});
  await host.refresh();
  const hBook=host.book;
  await host.commit({type:'add',id:'exp_h_cur1',kind:'expense',month:curMonth,cents:20000,name:'买菜',category:'餐饮',owner:'joint',payer:'a'});
  // Apply custom range covering prevMonth ~ curMonth
  host.toggleRange();
  host.pickPeriod(tap({key:'custom'}));
  host.editRangeMonth({currentTarget:{dataset:{field:'rangeStart'}},detail:{value:prevMonth}});
  host.editRangeMonth({currentTarget:{dataset:{field:'rangeEnd'}},detail:{value:curMonth}});
  host.applyCustomRange();
  assert.equal(host.data.isMultiMonth,true);
  assert.equal(host.data.paid,'¥1,200');
  assert.equal(host.data.income,'¥5,000');
  const partnerSummary=host.data.members.find(m=>m.side==='b');
  assert.equal(partnerSummary.paid,'¥1,000');
  assert.equal(partnerSummary.received,'¥5,000');
  // Switch category pie to partner ('b'): 餐饮 600 (60%) + 交通 400 (40%)
  host.pickSpendWho(tap({who:'b'}));
  assert.equal(host.data.spendCategories.length,2);
  assert.equal(host.data.spendCategories[0].name,'餐饮');
  assert.equal(host.data.spendCategories[0].share,'60%');
  assert.equal(host.data.spendCategories[1].name,'交通');
  assert.equal(host.data.spendCategories[1].share,'40%');
  // Click into category breakdown opens detail items
  host.openCategoryDetail(tap({name:'餐饮'}));
  assert.equal(host.data.categoryDetail.name,'餐饮');
  assert.equal(host.data.categoryDetail.count,1);
  assert.equal(host.data.categoryDetail.total,'¥600');
  host.closeCategoryDetail();
  assert.equal(host.data.categoryDetail,null);
  // Switch breakdown to income ('income'): 主业收入 5000 (100%)
  host.pickFlowKind(tap({kind:'income'}));
  assert.equal(host.data.spendCategories.length,1);
  assert.equal(host.data.spendCategories[0].name,'主业收入');
  assert.equal(host.data.spendCategories[0].share,'100%');
  host.openCategoryDetail(tap({name:'主业收入'}));
  assert.equal(host.data.categoryDetail.items[0].title,'主业收入 / 月薪');
  // Live funds remain latest even under custom historical range
  assert.equal(host.data.liveFunds.total,'¥77,500');
  // 7) Excluding an account and a debt from net worth removes them from personal & family totals while keeping balance tracking
  const assetsPage=await page('statements/assets',{month:curMonth});
  const provAcc=assetsPage.data.providentAccounts[0];
  assetsPage.add(tap({id:provAcc.id}));
  assert.equal(assetsPage.data.exclude,false);
  assetsPage.toggleExclude({detail:{value:false}});
  assert.equal(assetsPage.data.exclude,true);
  await assetsPage.saveAccount();
  assert.equal(assetsPage.data.error,'');
  assert.equal(assetsPage.data.providentAccounts[0].exclude,true);
  assert.equal(assetsPage.data.providentTotal,'¥0');
  // Also exclude the lent debt (¥2,000)
  const lentDebt=assetsPage.data.activeDebts.find(d=>d.kind==='lent');
  assetsPage.openDebt(tap({id:lentDebt.id}));
  assetsPage.editDebt();
  assetsPage.toggleDebtExclude({detail:{value:false}});
  await assetsPage.saveDebt();
  assert.equal(assetsPage.data.error,'');
  assert.equal(assetsPage.data.activeDebts.find(d=>d.id===lentDebt.id).exclude,true);
  assert.equal(assetsPage.data.lentTotal,'');
  // Personal total drops by 30,000 (provident) + 2,000 (lent debt): 57,000 -> 25,000
  assert.equal(assetsPage.data.total,'¥25,000');
  assert.match(assetsPage.data.heroSummary,/另有 2 项不计入/);
  // Family total also drops by 32,000: 77,500 -> 45,500
  await host.refresh();
  assert.equal(host.data.liveFunds.total,'¥45,500');
});

test('my income page calculates progressive China IIT from base, allowance, rates and bonus months', async t => {
  const {launch,page}=fixture(t);
  const store=launch();
  await store.connect(true);
  const inc=await page('pages/account/income',{});
  assert.equal(inc.data.ready,true);
  inc.input({currentTarget:{dataset:{field:'base'}},detail:{value:'30000'}});
  inc.input({currentTarget:{dataset:{field:'housing'}},detail:{value:'1500'}});
  inc.pickCity(tap({key:'bj'})); // 社保 10.5% (3150), 公积金 12% (3600)
  assert.equal(inc.data.socialRate,'10.5');
  assert.equal(inc.data.providentRate,'12');
  inc.input({currentTarget:{dataset:{field:'bonusMonths'}},detail:{value:'3'}}); // 3 * 30000 = 90000
  inc.input({currentTarget:{dataset:{field:'stock'}},detail:{value:'200000'}}); // ¥200,000 equity -> tax 200000*20% - 16920 = 23080, net 176920
  assert.equal(inc.data.hasBonus,true);
  assert.equal(inc.data.hasStock,true);
  assert.ok(inc.data.preview);
  assert.equal(inc.data.preview.months.length,12);
  assert.equal(inc.data.preview.social,'¥3,150');
  assert.equal(inc.data.preview.provident,'¥3,600');
  assert.equal(inc.data.preview.annualProvident,'¥86,400'); // (3600 + 3600) * 12
  assert.equal(inc.data.preview.bonusGross,'¥90,000');
  assert.equal(inc.data.preview.mode,'separate'); // bonus standalone tax is better for ¥90k on ¥30k base
  assert.equal(inc.data.preview.bonusTax,'¥8,790'); // 90000 * 10% - 210
  assert.equal(inc.data.preview.bonusNet,'¥81,210');
  assert.equal(inc.data.preview.stockGross,'¥200,000');
  assert.equal(inc.data.preview.stockTax,'¥23,080');
  assert.equal(inc.data.preview.stockNet,'¥176,920');
  // Cumulative withholding: later month tax is higher than early month wage tax
  assert.ok(inc.data.preview.months[11].taxCents > inc.data.preview.months[1].taxCents);
  await inc.save();
  assert.equal(inc.data.error,'');
  assert.equal(inc.data.saved,true);
  // Account page displays live income summary
  const acc=await page('pages/account/index',{});
  assert.match(acc.data.incomeSummary,/^月均税后 ¥/);
  // Reload income page restores saved rates, bonus months & stock cleanly
  const inc2=await page('pages/account/income',{});
  assert.equal(inc2.data.base,'30000');
  assert.equal(inc2.data.housing,'1500');
  assert.equal(inc2.data.bonusMonths,'3');
  assert.equal(inc2.data.stock,'200000');
  assert.equal(inc2.data.providentRate,'12');
  await inc2.clear();
  assert.equal(inc2.data.saved,false);
  assert.equal(store.notebook().tools?.income,undefined);
});

test('smart refund order search ranks by amount/channel/text context and supports multi-token fuzzy & natural dates', async t => {
  const {rankOrders}=require('../miniprogram/lib/order-search');
  const rows=[
    {key:'manual:m1',date:'2027-01-15',reportKind:'expense',cents:19900,note:'优衣库羽绒外套',categoryPath:'购物 / 鞋服',source:'manual',channel:'alipay',fundName:'支付宝'},
    {key:'manual:m2',date:'2027-01-20',reportKind:'expense',cents:2800,note:'瑞幸生椰拿铁',categoryPath:'餐饮 / 咖啡',source:'manual',channel:'wechat',fundName:'微信'},
    {key:'manual:m3',date:'2027-02-01',reportKind:'expense',cents:19900,note:'盒马生鲜日用品',categoryPath:'购物 / 日常用品',source:'manual',channel:'wechat',fundName:'微信'},
  ];
  // Without query text, refund context (¥199, alipay, note 外套) lifts 优衣库羽绒外套 to #1 over newer ¥199 order
  const auto=rankOrders(rows,'',{amountCents:19900,channel:'alipay',note:'外套',date:'2027-02-05'});
  assert.equal(auto[0].row.key,'manual:m1');
  assert.match(auto[0].matchTag,/智能推荐/);
  // Multi-token natural date + fuzzy subsequence + amount
  const fuzzy=rankOrders(rows,'1月 优衣外套 199元',{date:'2027-02-05'});
  assert.equal(fuzzy.length,1);
  assert.equal(fuzzy[0].row.key,'manual:m1');
  // Dot date + category keyword
  const byDate=rankOrders(rows,'1.20 咖啡',{date:'2027-02-05'});
  assert.equal(byDate.length,1);
  assert.equal(byDate[0].row.key,'manual:m2');
});

test('custom jars support monthly, quarterly and yearly cycles across personal and family views', async t => {
  const jars=require('../miniprogram/lib/jars');
  const jarRules=require('../miniprogram/lib/jar-rules');
  const validated=jarRules.validate([
    {key:'custom-rent',name:'季付房租',cents:1200000,cadence:'quarter',paths:['住宿 / 房租']},
    {key:'custom-gift',name:'过年红包',cents:2000000,cadence:'year',paths:['人情 / 长辈&小孩红包']},
  ],()=>true);
  assert.equal(validated[0].cadence,'quarter');
  assert.equal(validated[1].cadence,'year');
  const settings=jars.settingsFor({profile:null,starter:null},validated,'2027-02');
  const rows=[
    {key:'manual:m1',date:'2027-01-10',reportKind:'expense',cents:1200000,categoryPath:'住宿 / 房租',categoryGroup:'住宿'},
    {key:'manual:m2',date:'2027-01-28',reportKind:'expense',cents:800000,categoryPath:'人情 / 长辈&小孩红包',categoryGroup:'人情'},
  ];
  // In Feb (still Q1 & 2027), both jars carry Jan spending without false over-budget
  const feb=jars.display(settings,'2027-02',rows,{});
  const rentFeb=feb.monthly.find(j=>j.key==='custom-rent');
  const giftFeb=feb.monthly.find(j=>j.key==='custom-gift');
  assert.equal(rentFeb.cadenceTag,'每季');
  assert.equal(rentFeb.spent,'¥12,000');
  assert.equal(rentFeb.balance,'¥0');
  assert.equal(rentFeb.over,false);
  assert.equal(rentFeb.count,1);
  assert.equal(rentFeb.cycleStart,'2027-01');
  assert.equal(rentFeb.monthlyAvg,'折合 ¥4,000/月');
  assert.equal(giftFeb.cadenceTag,'每年');
  assert.equal(giftFeb.spent,'¥8,000');
  assert.equal(giftFeb.balance,'¥12,000');
  assert.equal(giftFeb.count,1);
  // In Apr (Q2), quarterly rent resets while yearly red-packet still carries Jan's ¥8,000
  const apr=jars.display(settings,'2027-04',rows,{});
  assert.equal(apr.monthly.find(j=>j.key==='custom-rent').spent,'¥0');
  assert.equal(apr.monthly.find(j=>j.key==='custom-rent').balance,'¥12,000');
  assert.equal(apr.monthly.find(j=>j.key==='custom-gift').spent,'¥8,000');
  assert.equal(apr.monthly.find(j=>j.key==='custom-gift').balance,'¥12,000');
  // Family household quarterly & yearly jars also accumulate across earlier months in the cycle
  const familyBook={
    id:'fam1',self:'a',paired:true,
    jars:[
      {key:'custom-frent',name:'共同房租',cents:1200000,cadence:'quarter',paths:['住房水电']},
      {key:'custom-fgift',name:'年度人情',cents:2000000,cadence:'year',paths:['人情往来']},
    ],
    items:[
      {id:'e1',kind:'expense',month:'2027-01',cents:1200000,name:'房租',category:'住房水电',owner:'joint',payer:'a',author:'a'},
      {id:'e2',kind:'expense',month:'2027-01',cents:500000,name:'长辈红包',category:'人情往来',owner:'joint',payer:'b',author:'b'},
    ],
  };
  const famFeb=jars.household(familyBook,'2027-02');
  assert.equal(famFeb.summary.monthly[0].spent,'¥12,000');
  assert.equal(famFeb.summary.monthly[0].cadenceTag,'每季');
  assert.equal(famFeb.summary.monthly[1].spent,'¥5,000');
  assert.equal(famFeb.summary.monthly[1].balance,'¥15,000');
  const famApr=jars.household(familyBook,'2027-04');
  assert.equal(famApr.summary.monthly[0].spent,'¥0');
  assert.equal(famApr.summary.monthly[1].spent,'¥5,000');
});

test('simplified current-balance setup auto-anchors existing bills, updates on new/edited bills, and edits cleanly', async t => {
  const {launch,page}=fixture(t);
  const store=launch();
  await store.connect(true);
  const today=require('../miniprogram/lib/engine').CashPlan.today();
  const curMonth=today.slice(0,7);
  // 1) User already recorded lunch (-30) and coffee (-20) on WeChat BEFORE setting up their WeChat balance
  await store.updateJournal(book=>{
    book.rows.push(
      {id:'mlunch1',date:today,channel:'wechat',kind:'expense',category:'餐饮',cents:3000,note:'午餐'},
      {id:'mcoffee1',date:today,channel:'wechat',kind:'expense',category:'餐饮',cents:2000,note:'咖啡'},
    );
  });
  // 2) User simply enters current WeChat balance = 500 (no start date or reverse-calc toggle needed!)
  const assets=await page('statements/assets',{month:curMonth});
  assets.add(tap({})); // defaults to 微信
  assets.balanceInput(change('500'));
  await assets.saveAccount();
  assert.equal(assets.data.error,'');
  assert.equal(assets.data.dailyAccounts[0].value,'¥500');
  // 3) User records a new dinner (-40) -> balance becomes ¥460
  const entry=await page('pages/entry/index',{date:today});
  entry.setData({note:'晚餐',amount:'40'});
  await entry.save();
  assert.equal(entry.data.error,'');
  const afterNew=await page('statements/assets',{month:curMonth});
  assert.equal(afterNew.data.dailyAccounts[0].value,'¥460');
  // 4) User edits the earlier lunch (-30 -> -50, diff -20) -> balance automatically recalculates to ¥440
  await store.updateJournal(book=>{
    book.rows.find(r=>r.id==='mlunch1').cents=5000;
  });
  const afterEdit=await page('statements/assets',{month:curMonth});
  assert.equal(afterEdit.data.dailyAccounts[0].value,'¥440');
  // 5) User opens WeChat account, sees current balance 440, edits directly to 435 -> aligns in 1 tap!
  afterEdit.add(tap({id:afterEdit.accounts[0].id}));
  assert.equal(afterEdit.data.opening,'440');
  afterEdit.balanceInput(change('435'));
  assert.match(afterEdit.data.balanceHint,/少了 ¥5/);
  await afterEdit.saveAccount();
  assert.equal(afterEdit.data.error,'');
  assert.equal(afterEdit.data.dailyAccounts[0].value,'¥435');
});

test('list switches change only inclusion, even in a past month, and failed saves roll back', async t=>{
  const {launch,page,offline}=fixture(t);
  const store=launch();
  await store.connect(true);
  await store.updateJournal(book=>{
    book.tools={accounts:{...accounts,
      reserve:{name:'储蓄',day,opening:50000,channel:''},
      house:{name:'公积金',day,opening:200000,channel:'',group:'provident'}},
      debts:{borrow:{name:'朋友',day,kind:'owed',opening:30000,events:[
        {id:'partial',kind:'repay',day:'2026-01-02',cents:5000,account:'card'}]}}};
  });
  const view=await page('statements/assets',{month});
  const toggle=(field,id)=>view.toggleFund(tap({field,id}));
  const original=store.notebook().tools;
  assert.equal(view.data.total,'¥3,400');
  for(const [field,id,after] of [['accounts','card','¥2,400'],['accounts','reserve','¥1,900'],
    ['accounts','house','¥-100'],['debts','borrow','¥200']]){
    await toggle(field,id);
    assert.equal(view.data.error,'');
    assert.equal(view.data.total,after);
    assert.equal(view.data.mode,'');
    assert.deepEqual(store.notebook().tools[field][id],{...original[field][id],exclude:true});
  }
  assert.deepEqual(view.data.assetPie.slices.map(x=>x.name),['日常流动']);
  assert.equal(view.data.activeDebts[0].value,'−¥300');
  await toggle('debts','borrow');
  await toggle('accounts','house');
  await toggle('accounts','reserve');
  await toggle('accounts','card');
  assert.deepEqual(store.notebook().tools,original);
  assert.equal(view.data.total,'¥3,400');
  offline();
  await toggle('accounts','card');
  assert.ok(view.data.error);
  assert.equal(view.data.busy,false);
  assert.equal(view.data.dailyAccounts.find(a=>a.id==='card').exclude,false);
  assert.equal(view.data.total,'¥3,400');
});

test('quick deletion targets the selected debt, blocks linked accounts and clears the last family balance',async t=>{
  const {launch,page,api}=fixture(t);
  const store=launch();
  await store.connect(true);
  const host=await page('pages/family/index',{month});
  await host.create();
  await store.updateJournal(book=>{
    book.tools={accounts:{card:accounts.card},debts:{
      paid:{day,name:'甲',kind:'lent',opening:5000,events:[{id:'paid1',day,cents:5000,kind:'repay',account:'card'}]},
      open:{day,name:'乙',kind:'owed',opening:10000}}};
  });
  const view=await page('statements/assets',{month});
  const remove=(field,id)=>view.remove(tap({field,id}));
  const toggle=()=>view.toggleFund(tap({field:'accounts',id:'card'}));
  await toggle();
  await toggle();
  await host.refresh();
  assert.equal(host.data.liveFunds.total,'¥950');
  view.openFund(tap({field:'debts',id:'open'}));
  view.close();
  const confirm=wx.showModal;
  wx.showModal=options=>{assert.match(options.content,/甲/);options.success({confirm:false});};
  await remove('debts','paid');
  assert.equal(view.data.settledDebts.length,1);
  wx.showModal=confirm;
  await remove('accounts','card');
  assert.match(view.data.error,/解除关联/);
  assert.equal(view.data.dailyAccounts.length,1);
  await remove('debts','paid');
  assert.equal(view.data.settledDebts.length,0);
  assert.equal(view.data.activeDebts[0].name,'乙');
  assert.equal(view.data.total,'¥900');
  await remove('debts','open');
  await host.refresh();
  assert.equal(host.data.liveFunds.total,'¥1,000');
  await remove('accounts','card');
  assert.equal(view.data.total,'¥0');
  await host.refresh();
  assert.deepEqual((await api('first').familyGet()).coop.live.a.list,[]);
});
