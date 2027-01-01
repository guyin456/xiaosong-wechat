import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import store from '../miniprogram/lib/store.js';
import journal from '../miniprogram/lib/journal.js';
import categories from '../miniprogram/lib/classification.js';
import fixed from '../miniprogram/lib/fixed.js';
import personal from '../miniprogram/lib/personal.js';
import plan from '../miniprogram/lib/plan.js';
import engine from '../miniprogram/lib/engine.js';
import report from '../miniprogram/statements/report.js';
import qing from '../miniprogram/statements/qing.js';
import cloud from '../cloudfunctions/wealth/service.js';

const require = createRequire(import.meta.url);
let next, nav, confirm = true;
const data = new Map();
globalThis.wx = {
  getStorageSync:key=>structuredClone(data.get(key)),
  setStorageSync:(key,value)=>data.set(key,structuredClone(value)),
  removeStorageSync:key=>data.delete(key), getStorageInfoSync:()=>({keys:[...data.keys()]}),
  navigateTo:params=>{nav=params;}, navigateBack(){}, setNavigationBarTitle(){}, showToast(){},
  showModal:opts=>opts.success({confirm}),
};
globalThis.Page = definition=>{next=definition;};
const pages = {};
for (const name of ['pages/categories','pages/entry','pages/fixed','statements']) {
  require('../miniprogram/'+name+'/index.js');
  pages[name.split('/').pop()] = next;
}
const tap = dataset=>({currentTarget:{dataset}});
const today = engine.CashPlan.today();
function open(name,options={},channel=null) {
  const def = pages[name];
  const page = {...def, data:structuredClone(def.data),setData(fields){Object.assign(this.data,fields);},
    getOpenerEventChannel(){return channel;}};
  page.onLoad(options);
  page.onShow?.();
  return page;
}
function pickPage() {
  const events = nav.events;
  return open('categories',Object.fromEntries(new URLSearchParams(nav.url.split('?')[1])),{
    emit:(event,...args)=>events[event]?.(...args),
  });
}
const bill = {date:today,time:'11:02:03',source:'wechat',key:'wechat:personal1',cents:3200,
  merchant:'咖啡馆',kind:'expense',category:'餐饮'};
const fixedInput = (name,amount,interval=1,anchor='')=>({name,amount,interval,anchor});
test.beforeEach(()=>{store.clearCloud();store.clearLocal();nav=null;confirm=true;delete wx.cloud;});

test('add two levels during entry, remember and hide them without changing old transactions',async()=>{
  const entry = open('entry');
  entry.setData({amount:'24.60'});
  entry.category();
  const picker = pickPage();
  picker.start(tap({type:'main'}));
  picker.input({detail:{value:'小花园'}});
  await picker.add();
  assert.equal(picker.data.main,'小花园');
  picker.start(tap({type:'sub'}));
  picker.input({detail:{value:'花肥'}});
  await picker.add();
  assert.equal(entry.data.category,'小花园 / 花肥');
  await entry.save();
  assert.equal(entry.data.error,'');
  const row = store.checkedLedger().rows[0];
  assert.equal(row.categoryPath,'小花园 / 花肥');
  assert.equal(row.reportCategory,'其他');
  const settings = open('categories');
  await settings.toggle(tap({path:'小花园 / 花肥'}));
  const edit = open('entry',{id:row.manualId});
  edit.category();
  assert.ok(!pickPage().data.subs.some(e=>e.name==='花肥'));
  assert.equal(edit.data.category,row.categoryPath);
  edit.setData({amount:'26',note:'绣球花'});
  await edit.save();
  assert.equal(store.checkedLedger().rows[0].categoryPath,row.categoryPath);
  assert.equal(open('statements').data.details[0].label,'小花园 / 花肥');
  assert.equal(open('statements').data.details[0].memo,'绣球花');
  const backup = plan.backup({version:1,settings:null,records:[],bills:{entries:[],files:[]},journal:store.notebook()});
  store.clearLocal();
  await store.mergeJournal(backup.journal);
  assert.equal(store.checkedLedger().rows[0].categoryPath,row.categoryPath);
  const last = open('entry',{id:row.manualId});
  await last.remove();
  assert.equal(Object.keys(store.notebook().catalog.tags).length,0);
  assert.ok(store.notebook().catalog.added.includes('e:小花园 / 花肥'));
});

test('custom category survives reconciliation, net refunds, income, statement edits and drill-down',async()=>{
  const entry = open('entry');
  entry.setData({amount:'32',category:'餐饮 / 手冲咖啡',sharing:true,note:'私密备注'});
  await entry.save();
  let shared;
  nav.success({eventChannel:{emit:(_,payload)=>{shared=payload;}}});
  assert.equal(shared.name,'餐饮');
  assert.doesNotMatch(JSON.stringify(shared),/手冲咖啡|私密备注/);
  await store.importEntries([bill]);
  const credit = open('entry');
  credit.select(tap({key:'kind',value:'refund'}));
  credit.setData({amount:'3.50',category:'餐饮 / 手冲咖啡',channel:'cash'});
  await credit.save();
  const wage = open('entry');
  wage.select(tap({key:'kind',value:'income'}));
  wage.setData({amount:'1200',category:'工资 / 奖金'});
  await wage.save();
  const result=store.checkedLedger();
  assert.equal(result.cases[0].state,'matched');
  assert.equal(result.rows.length,3);
  const page = open('statements');
  page.mode(tap({mode:'统计'}));
  assert.equal(page.data.net,'¥28.50');
  assert.equal(page.data.categories[0].key,'餐饮');
  assert.equal(page.data.categories[0].value,'¥28.50');
  const scoped = open('statements',{kind:'category',key:'餐饮',month:today.slice(0,7)});
  assert.equal(scoped.data.subgroups[0].name,'手冲咖啡');
  assert.equal(scoped.data.subgroups[0].value,'¥28.50');
  page.statsKind(tap({kind:'income'}));
  assert.equal(page.data.categories[0].key,'工资');
  assert.equal(open('statements',{kind:'income',key:'工资',month:today.slice(0,7)}).data.scopeAmount,'¥1,200');
  assert.equal(report.selectRows(result.rows,null,'手冲咖啡').length,2);
  page.category(result.rows.find(row=>row.key===bill.key));
  await nav.events.pick('休闲娱乐 / 聚会');
  assert.equal(store.checkedLedger().rows.find(row=>row.key===bill.key).categoryPath,'休闲娱乐 / 聚会');
  assert.equal(page.data.net,'¥28.50');
});

test('original Qing export becomes a selectable category and matching stats on legacy descriptions',async()=>{
  const raw = '账本,交易日期,收支类型,一级分类,二级分类,金额,账户\n日常,2026-10-15,支出,交通,跨城拼车,78,微信\n日常,2026-10-16,收入,副业,摄影,450,支付宝\n日常,2026-10-16,支出,,,12,微信';
  const [tab] = await qing.read({name:'小青账.csv',path:'mock',size:400},()=>Buffer.from(raw));
  const entries = qing.preview(qing.parse(tab,tab.head.map),[]).entries;
  await store.importEntries(entries);
  const groups=categories.groups('expense',store.ledger());
  assert.equal(groups[0].name,'交通');
  assert.ok(groups[0].children.some(i=>i.name==='跨城拼车'));
  assert.ok(!groups.some(i=>['交通出行','日常','副业'].includes(i.name)));
  assert.equal(categories.groups('income',store.ledger())[0].name,'副业');
  const rows=store.checkedLedger().rows;
  assert.equal(report.breakdown(rows,{key:'交通'})[0].value,'¥78');
  assert.equal(report.breakdown(rows,{key:'副业'},true)[0].name,'摄影');
  assert.equal(categories.original({ ...entries[0],description:'旧账本 · 交通 / 跨城拼车 · 微信' }),'交通 / 跨城拼车');
  assert.equal((await store.importEntries(entries)).added,0);
});

test('quarterly plans reserve only, record and reconcile actual once, keep history on removal',async()=>{
  const fixedPage = open('fixed');
  fixedPage.edit(tap({}));
  fixedPage.setData({name:'房租',amount:'9000',index:1});
  await fixedPage.save();
  assert.match(fixedPage.data.error,/周期|日期/);
  fixedPage.setData({anchor:'2026-10-05'});
  await fixedPage.save();
  assert.equal(fixedPage.data.error,'');
  assert.equal(fixedPage.data.total,'¥3,000');
  assert.equal(store.checkedLedger().rows.length,0);
  assert.equal(personal.summarize(null,store.status().starter).fixedMonthly,3000);
  const key=fixedPage.data.rows[0].key;
  await fixedPage.pay(tap({key}));
  let charge;
  nav.success({eventChannel:{emit:(_,value)=>{charge=value;}}});
  const actual = open('entry',{fixed:'1'},{on:(_,fn)=>fn(charge)});
  assert.equal(actual.data.amount,'9000');
  assert.equal(actual.data.note,'房租');
  await actual.save();
  await store.importEntries([{...bill,merchant:'房租',category:'房租',cents:900000}]);
  assert.equal(open('statements').data.net,'¥9,000');
  nav=null;confirm=false;
  await fixedPage.pay(tap({key}));
  assert.equal(nav,null);
  confirm=true;
  fixedPage.edit(tap({key}));
  await fixedPage.remove();
  assert.equal(store.status().starter,null);
  assert.equal(open('statements').data.net,'¥9,000');
});

test('editing a complete plan preserves other recurring rules, fixed remainder, goals and assistant chat',async()=>{
  const profile=engine.CashAdvice.profileFromFacts({...plan.factsFrom(null),pay:9000,cash:30000,spend:4800,
    start:'2026-01-01',basis:'net',livingItems:{rent:2300,fixedOther:1200,food:500},
    recurring:[{type:'rent',interval:3,amount:6900,anchor:'2026-01-01'},
      {type:'expense',id:'car',name:'车贷',amount:1000,interval:1},
      {type:'income',id:'side',name:'副业',amount:500,interval:1}]});
  const agent=fixed.refreshAgent(null,{},{profile});
  agent.messages.push({role:'user',text:'本机聊天'});
  await store.saveAgent(profile,agent,0,store.agentScope());
  const page=open('fixed');
  assert.equal(page.data.total,'¥3,500');
  page.edit(tap({key:'expense:car'}));
  page.setData({amount:'1200'});
  await page.save();
  assert.equal(page.data.total,'¥3,700');
  assert.equal(personal.summarize(store.status().profile,null).fixedMonthly,3700);
  assert.equal(store.agentState().messages.length,1);
  assert.equal(store.status().profile.settings.livingItems.food,500);
  assert.equal(store.status().profile.settings.recurring.find(i=>i.type==='income').amount,500);
  page.edit(tap({key:'rent:rent'}));
  await page.remove();
  assert.equal(page.data.total,'¥1,400');
  assert.equal(personal.summarize(store.status().profile,null).fixedMonthly,1400);
  page.edit(tap({}));
  page.setData({name:'保险',amount:'4000'});
  confirm=false;
  await page.save();
  assert.equal(store.status().profile.settings.spend,4800);
  confirm=true;
  await page.save();
  assert.equal(page.data.error,'');
  assert.equal(store.status().profile.settings.spend,5900);
});

test('a plan can start before income or cash are known, and preserves non-divisible payments',()=>{
  const next=fixed.change({},'',fixedInput('房租','10000',3,'2026-03-31'),'apt');
  assert.equal(fixed.list(next)[0].cents,1000000);
  assert.equal(fixed.list(next)[0].monthly,333333);
  assert.throws(()=>fixed.change(next,'',fixedInput('房租','10000'),'second'),/同名/);
  assert.throws(()=>fixed.change(next,'',fixedInput('会员','8.999'),'third'),/金额/);
});

test('cloud keeps categories private and protects newer tags from legacy saves, incl. backup validation',async()=>{
  const docs=new Map();
  const db={async get(id){return structuredClone(docs.get(id));},async put(id,v){docs.set(id,structuredClone(v));},async transaction(fn){return fn(db);}};
  const one=cloud.service(db,cloud.APPID,'one'), other=cloud.service(db,cloud.APPID,'other');
  assert.equal((await one.session()).catalogSync,true);
  const book={...journal.empty(),catalog:{added:['e:手作'],hidden:[],tags:{[bill.key]:'e:手作 / 材料'}}};
  await one.saveJournal({journal:book});
  await one.saveJournal({journal:{...journal.empty(),revision:1}});
  assert.deepEqual((await one.getJournal()).catalog,book.catalog);
  assert.equal((await other.getJournal()).catalog,undefined);
  await assert.rejects(one.saveJournal({journal:book}),{code:'CONFLICT'});
  assert.throws(()=>journal.validate({...book,catalog:{...book.catalog,added:['e:食 / 早 / 粥']}}),/分类/);
  assert.throws(()=>journal.validate({...book,catalog:{...book.catalog,tags:{bad:'e:手作'}}}),/分类/);
});

test('client keeps labels on reconnect to an older cloud function, scoped to the same user',async()=>{
  let remote=journal.empty(), uid='alice';
  wx.cloud={callFunction:async({data})=>{
    const api={session:()=>({scope:'a'.repeat(32),uid}), getPlan:()=>({revision:0,profile:null}),
      getJournal:()=>remote,listBills:()=>({entries:[]}),saveJournal:()=>{
        assert.equal(data.journal.catalog,undefined);
        remote={...data.journal,revision:data.journal.revision+1};
        return remote;
      }};
    return {result:{ok:true,data:api[data.action]()}};
  }};
  await store.connect();
  assert.equal(store.catalogLocalOnly(),true);
  await store.updateJournal(draft=>{draft.catalog={...journal.emptyCatalog(),added:['e:球赛']};});
  await store.connect();
  assert.deepEqual(store.notebook().catalog.added,['e:球赛']);
  uid='newuser';
  await store.connect();
  assert.equal(store.notebook().catalog,undefined);
});

test('a matched order carries the custom path to refunds unless explicitly changed',async()=>{
  const purchase={...bill,order:'order314'};
  const refund={...purchase,key:'wechat:refund314',kind:'refund',cents:2000};
  await store.importEntries([refund,purchase]);
  await store.updateJournal(draft=>{categories.tag(draft,purchase.key,'expense','零食 / 蛋糕');});
  assert.deepEqual(report.breakdown(store.checkedLedger().rows,null).map(r=>[r.key,r.value]),[['零食','¥12']]);
  await store.updateJournal(draft=>{categories.tag(draft,refund.key,'refund','其他 / 退差价');});
  assert.equal(store.checkedLedger().rows.find(row=>row.key===refund.key).categoryPath,'其他 / 退差价');
});

test('cloud-capable client recovers imported labels and starter schedules after a fresh sign-in',async()=>{
  const docs=new Map();
  const db={async get(id){return structuredClone(docs.get(id));},async put(id,v){docs.set(id,structuredClone(v));},async transaction(fn){return fn(db);},
    async range(){return [];}};
  wx.cloud={callFunction:async({data})=>{
    const api=cloud.service(db,cloud.APPID,'private',{},data.actor,data.action);
    return {result:{ok:true,data:await api[data.action](data)}};
  }};
  await store.connect();
  const page=open('fixed');
  page.edit(tap({}));
  page.setData({name:'视频会员',amount:'25'});
  await page.save();
  assert.equal(page.data.error,'');
  const e=open('entry');
  e.setData({amount:'25',category:'爱好 / 订阅'});
  await e.save();
  assert.equal(e.data.error,'');
  store.clearCloud();
  assert.equal(store.checkedLedger().rows.length,0);
  await store.connect();
  assert.equal(store.catalogLocalOnly(),false);
  assert.equal(store.checkedLedger().rows[0].categoryPath,'爱好 / 订阅');
  assert.equal(open('fixed').data.total,'¥25');
});

test('delete an unused custom group with its children and icons, cancel, undo, reuse the name and isolate income', async()=>{
  await store.updateJournal(book=>{
    book.catalog={added:['e:小确幸','e:小确幸 / 陶艺','i:小确幸','e:小确幸集'],tags:{},hidden:[],
      icons:{'e:小确幸 / 陶艺':'heart','i:小确幸':'coin'}};
  });
  const page=open('categories');
  const before=store.notebook();
  page.configure(tap({path:'小确幸'}));
  confirm=false;
  await page.remove();
  assert.deepEqual(store.notebook(),before);
  confirm=true;
  await page.remove();
  assert.equal(page.data.error,'');
  assert.ok(!page.data.groups.some(g=>g.name==='小确幸'));
  assert.deepEqual(store.notebook().catalog,{added:['i:小确幸','e:小确幸集'],hidden:[],tags:{},icons:{'i:小确幸':'coin'}});
  await page.undo();
  assert.deepEqual(store.notebook().catalog,before.catalog);
  page.configure(tap({path:'小确幸 / 陶艺'}));
  await page.remove();
  page.start(tap({type:'sub'}));
  page.input({detail:{value:'陶艺'}});
  await page.add();
  assert.equal(page.data.error,'');
  assert.match(page.data.subs.find(x=>x.name==='陶艺').src,/^text:\w+:陶$/);
});

test('category manager clears a removed draft selection and refreshes the same open entry and its icon',async()=>{
  const entry=open('entry');
  entry.setData({amount:'33',note:'咖啡'});
  entry.previewJar();
  assert.equal(entry.data.autoCategory,'餐饮 / 咖啡');
  entry.category();
  const picker=pickPage();
  picker.manage();
  picker.configure(tap({path:'餐饮 / 咖啡'}));
  picker.chooseIcon(tap({icon:'text'}));
  await picker.add();
  assert.match(entry.data.autoIcon,/^text:apricot:咖$/);
  picker.manage();
  picker.pick(tap({path:'餐饮 / 咖啡'}));
  entry.category();
  const again=pickPage();
  again.manage();
  again.configure(tap({path:'餐饮 / 咖啡'}));
  await again.remove();
  assert.equal(entry.data.category,'');
  assert.notEqual(entry.data.autoCategory,'餐饮 / 咖啡');
  assert.ok(!again.data.subs.some(item=>item.name==='咖啡'));
  assert.equal(entry.data.amount,'33');
  await again.toggle(tap({path:'餐饮 / 咖啡'}));
  assert.equal(entry.data.autoCategory,'餐饮 / 咖啡');
  await entry.save();
  assert.equal(entry.data.error,'');
  assert.equal(store.checkedLedger().rows[0].categoryPath,'餐饮 / 咖啡');
});

test('deleted preset stops future suggestions while old inferred rows keep their subcategory',async()=>{
  const booking=require('../miniprogram/lib/bookkeeping');
  await store.importEntries([bill]);
  assert.equal(store.checkedLedger().rows[0].categoryPath,'餐饮 / 咖啡');
  const list=open('categories');
  list.configure(tap({path:'餐饮 / 咖啡'}));
  await list.remove();
  assert.equal(list.data.error,'');
  assert.equal(store.checkedLedger().rows[0].categoryPath,'餐饮 / 咖啡');
  assert.notEqual(booking.category('咖啡','expense',store.notebook().catalog),'餐饮 / 咖啡');
  assert.ok(list.data.removed.some(row=>row.path==='餐饮 / 咖啡'));
  await list.undo();
  assert.deepEqual(store.notebook().catalog.tags,{});
  list.configure(tap({path:'餐饮'}));
  await list.remove();
  const catalog=store.notebook().catalog;
  assert.equal(booking.category('昨日午餐','expense',catalog),'');
  assert.equal(categories.base('','午餐',catalog),'待分类');
  assert.equal(store.checkedLedger().rows[0].categoryPath,'餐饮 / 咖啡');
  assert.equal(booking.category('午饭','expense',{hidden:['e:餐饮美食']}),'');
});

test('undoing a category deletion cannot revert newer notes or other devices',async()=>{
  const manage=open('categories');
  manage.configure(tap({path:'餐饮 / 聚餐'}));
  await manage.remove();
  const e=open('entry');
  e.setData({amount:'28',note:'午餐'});
  await e.save();
  const saved=store.notebook();
  await manage.undo();
  assert.match(manage.data.error,/更新/);
  assert.deepEqual(store.notebook(),saved);
});

test('deleting the last unsaved draft choice cannot recreate that category when saving',async()=>{
  const entry=open('entry');
  entry.setData({amount:'47',note:'周末'});
  entry.category();
  const picker=pickPage();
  picker.start(tap({type:'sub'}));
  picker.input({detail:{value:'小确幸'}});
  await picker.add();
  const selected=entry.data.category;
  assert.match(selected,/小确幸$/);
  entry.category();
  const editor=pickPage();
  editor.manage();
  editor.configure(tap({path:selected}));
  await editor.remove();
  assert.equal(editor.data.current,'');
  assert.equal(entry.data.category,'');
  await entry.save();
  assert.equal(entry.data.error,'');
  assert.equal(store.notebook().rows[0].cents,4700);
  assert.equal(store.notebook().rows[0].note,'周末');
  assert.ok(!JSON.stringify(store.notebook().catalog).includes('小确幸'));
});

test('letter icons use the child name, support automatic reset and survive a backup',async()=>{
  const page=open('categories');
  page.configure(tap({path:'交通出行 / 打车'}));
  page.chooseIcon(tap({icon:'text'}));
  assert.equal(page.data.preview,'text:blue:打');
  await page.add();
  const saved=store.notebook();
  assert.equal(saved.catalog.icons['e:交通出行 / 打车'],'text');
  const restored=plan.backup({version:1,settings:null,records:[],bills:{entries:[],files:[]},journal:saved});
  assert.equal(restored.journal.catalog.icons['e:交通出行 / 打车'],'text');
  page.configure(tap({path:'交通出行 / 打车'}));
  page.chooseIcon(tap({icon:'auto'}));
  await page.add();
  assert.match(page.data.subs.find(x=>x.name==='打车').src,/taxi.svg$/);
  assert.ok(!store.notebook().catalog.icons['e:交通出行 / 打车']);
});

test('a reconciled expense appears once and can be found through a merchant, a note or the common shortcut',async()=>{
  const entry=open('entry');
  entry.setData({amount:'32',category:'餐饮 / 午餐',channel:'wechat',note:'研发园快餐'});
  await entry.save();
  assert.equal(entry.data.error,'');
  await store.importEntries([{...bill,merchant:'滨江食堂'}]);
  const nextEntry=open('entry');
  nextEntry.category();
  const picker=pickPage();
  assert.deepEqual(picker.data.quick.map(x=>x.path),['餐饮 / 午餐']);
  assert.equal(picker.data.subs[0].count,1);
  for(const [value,path] of [['滨江','餐饮 / 午餐'],['研发园','餐饮 / 午餐'],['父亲节','人情往来 / 礼物']]){
    picker.search({detail:{value}});
    assert.equal(picker.data.suggested,true);
    assert.deepEqual(picker.data.subs.map(x=>x.path),[path]);
  }
  picker.resetQuery();
  picker.pick(tap({path:picker.data.quick[0].path}));
  assert.equal(nextEntry.data.category,'餐饮 / 午餐');
  assert.doesNotMatch(JSON.stringify(picker.data),/滨江食堂|研发园快餐/);
});

const point=(clientX,clientY,id=7)=>({touches:[{clientX,clientY,identifier:id}]});
const center=index=>point(60+(index%5)*65,100+Math.floor(index/5)*72);
function hold(page,level,index,position=center(index)) {
  const event={...tap({level,index}),...position};
  page.prepareDrag(event);
  page.dragStart(event);
}
function drop(page,level,index,to) {
  hold(page,level,index);
  page.dragMove(center(to));
  page.dragEnd();
}

test('in-place grid, cross-row gestures, cancel, optional tap actions and per-group reset',async t=>{
  const settings=open('categories');
  const sort=level=>settings.openSort(tap({level}));
  const items=()=>settings.data.sorting.items.map(x=>x.name);
  const original=settings.data.subs.map(x=>x.name);
  hold(settings,'sub',0);
  settings.dragMove(center(7));
  assert.equal(settings.data.dragIndex,7);
  assert.equal(settings.data.dragStyle,'transform:translate3d(130px,72px,0)');
  assert.equal(settings.data.slotStyle,'left:40%;top:72px');
  assert.deepEqual(items(),original);
  settings.onHide();
  assert.equal(settings.data.dragFrom,-1);
  assert.deepEqual(items(),original);
  drop(settings,'sub',0,2);
  assert.equal(items()[2],original[0]);
  settings.cancelSort();
  assert.equal(store.notebook().revision,0);
  const toTop=name=>{
    const level=settings.data.sorting.level;
    drop(settings,level,items().indexOf(name),0);
  };
  sort('sub');
  toTop('咖啡');
  assert.equal(items()[0],'咖啡');
  wx.showActionSheet=({success})=>success({tapIndex:0});
  t.after(()=>{delete wx.showActionSheet;});
  settings.tileTap(tap({level:'sub',index:0}));
  assert.equal(items()[1],'咖啡');
  settings.tileTap(tap({level:'sub',index:1}));
  assert.equal(items()[0],'咖啡');
  await settings.saveSort();
  assert.equal(settings.data.subs[0].name,'咖啡');
  sort('main');
  toTop('住房水电');
  await settings.saveSort();
  assert.equal(settings.data.groups[0].name,'住房水电');
  settings.kind(tap({kind:'income'}));
  sort('sub');
  toTop('年终奖');
  await settings.saveSort();
  const entry=open('entry');
  entry.category();
  const picker=pickPage();
  assert.equal(picker.data.groups[0].name,'住房水电');
  picker.select(tap({name:'餐饮'}));
  assert.equal(picker.data.subs[0].name,'咖啡');
  settings.kind(tap({kind:'expense'}));
  settings.select(tap({name:'餐饮'}));
  sort('sub');
  settings.autoSort();
  await settings.saveSort();
  assert.equal(settings.data.subs[0].name,original[0]);
  const order=store.notebook().catalog.order;
  assert.equal(order['e:餐饮'],undefined);
  assert.equal(order['e:'][0],'住房水电');
  assert.equal(order['i:工资'][0],'年终奖');
});

test('stale sorting drafts cannot undo another change, cancel reloads the new list',async()=>{
  const settings=open('categories');
  settings.openSort(tap({level:'sub'}));
  drop(settings,'sub',1,0);
  await store.updateJournal(book=>{
    book.catalog={...journal.emptyCatalog(),added:['e:餐饮 / 团建']};
  });
  await settings.saveSort();
  assert.match(settings.data.error,/已更新/);
  assert.equal(store.notebook().catalog.order,undefined);
  settings.cancelSort();
  assert.ok(settings.data.subs.some(x=>x.name==='团建'));
});

test('a cloud function that understands categories but drops order keeps the preference local',async()=>{
  let remote=journal.empty();
  wx.cloud={callFunction:async({data})=>{
    const api={session:()=>({scope:'b'.repeat(32),uid:'alice',catalogSync:true}),getPlan:()=>({revision:0,profile:null}),
      getJournal:()=>remote,listBills:()=>({entries:[]}),saveJournal:()=>{
        remote=structuredClone(data.journal);
        remote.revision++;
        delete remote.catalog.order;
        return remote;
      }};
    return {result:{ok:true,data:structuredClone(api[data.action]())}};
  }};
  await store.connect();
  const settings=open('categories');
  settings.openSort(tap({level:'sub'}));
  assert.equal(settings.data.sorting.local,true);
  drop(settings,'sub',1,0);
  await settings.saveSort();
  await store.connect();
  assert.equal(open('categories').data.subs[0].name,'午餐');
  assert.equal(remote.catalog.order,undefined);
});

test('a long press moves just one grid, regular taps, swipes and search results cannot reorder',async()=>{
  const page=open('categories',{pick:'1'});
  const event={...tap({level:'main',index:1}),...center(1)};
  page.prepareDrag(event);
  page.dragMove(point(123,60));
  page.dragStart(event);
  assert.equal(page.data.sorting,null);
  page.dragEnd();
  page.tileTap(tap({level:'main',name:'餐饮'}));
  assert.equal(page.data.main,'餐饮');
  page.search({detail:{value:'餐饮'}});
  hold(page,'sub',2);
  assert.equal(page.data.sorting,null);
  page.resetQuery();
  const original=page.data.subs.map(x=>x.name);
  hold(page,'sub',2);
  page.dragMove(point(80,-300));
  assert.equal(page.data.dragIndex,-1);
  page.dragEnd();
  assert.equal(page.data.sorting.manual,false);
  hold(page,'main',1);
  assert.equal(page.drag,null);
  assert.deepEqual(page.data.sorting.items.map(x=>x.name),original);
  drop(page,'sub',1,14);
  assert.equal(page.data.sorting.items.at(-1).name,original[1]);
  await page.saveSort();
  assert.deepEqual(Object.keys(store.notebook().catalog.order),['e:餐饮']);
  assert.equal(page.data.subs.at(-1).name,original[1]);
  assert.equal(page.data.edit,false);
  assert.equal(store.notebook().rows.length,0);
});

function gridGeometry(t,scroll=()=>0) {
  wx.createSelectorQuery=()=>({
    in(){return this;},select(){return this;},boundingClientRect(){return this;},
    exec(cb){cb([{top:80,bottom:200,height:120},{top:80-scroll(),bottom:260-scroll(),width:300,height:180},{height:300}]);},
  });
  t.after(()=>{delete wx.createSelectorQuery;});
}
test('scroll at grid edges in both directions and ignore an unrelated finger',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const page=open('categories');
  gridGeometry(t,()=>page.scrollY || 0);
  const before=page.data.subs.map(x=>x.name);
  const tick=n=>{for(let i=0;i<n;i++) t.mock.timers.tick(24);};
  hold(page,'sub',0,point(50,110));
  const edge=point(290,198);
  page.dragMove({touches:[...point(180,155,5).touches,...edge.touches]});
  page.dragEnd(edge);
  assert.equal(page.data.dragFrom,0);
  assert.equal(page.data.dragIndex,9);
  tick(90);
  assert.equal(page.data.orderTop,60);
  assert.equal(page.data.dragStyle,'transform:translate3d(240px,127px,0)');
  assert.equal(page.data.dragIndex,before.length-1);
  page.dragEnd({touches:[]});
  assert.deepEqual(page.data.sorting.items.map(x=>x.name),[...before.slice(1),before[0]]);
  hold(page,'sub',before.length-1,point(230,170));
  page.dragMove(point(50,81));
  tick(90);
  assert.equal(page.data.orderTop,0);
  assert.equal(page.data.dragIndex,0);
  page.dragEnd();
  assert.deepEqual(page.data.sorting.items.map(x=>x.name),before);
  page.cancelSort();
  assert.equal(store.notebook().revision,0);
});

test('native scrolling, slight touches and interrupted auto-scroll never save a partial reorder',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  gridGeometry(t);
  for (const interrupt of ['dragCancel','onHide','onUnload','cancelSort','onResize']) {
    const page=open('categories');
    page.sortScroll({detail:{scrollTop:35}});
    const start=()=>hold(page,'sub',2,point(150,110));
    start();
    page.dragMove(point(150,107));
    t.mock.timers.tick(24);
    page.dragEnd();
    assert.equal(page.scrollY,35);
    assert.equal(page.data.sorting.manual,false);
    start();
    page.dragMove(point(150,199));
    t.mock.timers.tick(24);
    assert.ok(page.scrollY>35);
    page.dragMove(point(150,135));
    const stopped=page.scrollY;
    t.mock.timers.tick(24);
    assert.equal(page.scrollY,stopped);
    page.dragMove(point(150,198));
    page[interrupt]();
    t.mock.timers.tick(48);
    assert.equal(page.scrollY,stopped);
    assert.equal(page.drag,null);
    assert.equal(store.notebook().revision,0);
  }
});
