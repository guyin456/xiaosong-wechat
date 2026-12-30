import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import family from '../miniprogram/lib/family.js';
import cloud from '../cloudfunctions/wealth/service.js';
import basic from '../miniprogram/lib/basic-plan.js';
import dialog from '../miniprogram/lib/dialog-plan.js';
const require = createRequire(import.meta.url);

function clients() {
  const docs = new Map();
  let pending = Promise.resolve();
  const storage = {
    async get(key) { return structuredClone(docs.get(key) || null); },
    async put(key, value) { docs.set(key, structuredClone(value)); },
    async range() { return []; },
    transaction(work) {
      const next = pending.then(async () => {
        const writes = new Map();
        const result = await work({
          async get(key) {
            assert.equal(writes.size, 0);
            return storage.get(key);
          },
          async put(key, value) { writes.set(key, structuredClone(value)); },
        });
        for (const [key, value] of writes) docs.set(key, value);
        return result;
      });
      pending = next.catch(() => {});
      return next;
    },
  };
  return ['first', 'second', 'third'].map(name => ({
    ...cloud.service(storage,cloud.APPID,name),
    as:(actor,action)=>cloud.service(storage,cloud.APPID,name,{},actor,action),
  }));
}
const month = '2026-12';
let serial = 0;
function row(kind, owner, name, cents, extra = {}) {
  return { type: 'add', id: 'record' + (++serial), month, kind, owner, payer: 'a', cents, name, ...extra };
}
const ref = ({ id, revision }) => ({ id, revision });
async function joined() {
  const [first, second, stranger] = clients();
  const initial = await first.familyCreate({});
  const invitation = await first.familyInvite(ref(initial));
  const { check } = await second.familyJoin({ code: invitation.code });
  assert.equal(await second.familyGet(), null);
  const pending = await first.familyGet();
  assert.equal(pending.pending, check);
  await assert.rejects(first.familyApprove({ ...ref(pending), check: 'invalid' }));
  const book = await first.familyApprove({ ...ref(pending), check });
  return { first, second, stranger, book, invitation };
}

test('source for offline computations agrees with both deployed modules', () => {
  for (const name of ['family', 'basic-plan']) {
    assert.equal(readFileSync(new URL('../miniprogram/lib/' + name + '.js', import.meta.url), 'utf8'),
      readFileSync(new URL('../cloudfunctions/wealth/' + name + '.js', import.meta.url), 'utf8'));
  }
});
test('two identities need approval, cannot access personal data or modify a different family', async () => {
  const { first, second, stranger, book, invitation } = await joined();
  assert.equal(book.paired, true);
  assert.equal(book.self, 'a');
  const spouse = await second.familyGet();
  assert.equal(spouse.self, 'b');
  assert.equal(spouse.members, undefined);
  assert.equal(spouse.code, undefined);
  await assert.rejects(stranger.familyJoin({ code: invitation.code }));
  await assert.rejects(first.familyInvite(ref(book)));
  await assert.rejects(stranger.familyChange({ ...ref(book), change: row('deposit','a','旅行',1234) }));
  assert.equal(await stranger.familyGet({ id: book.id }), null);
  await assert.rejects(first.familyChange({ ...ref(book), change: row('income','b','工资',1800000) }));
  const settled = await Promise.allSettled([
    first.familyChange({ ...ref(book), change: row('deposit','a','旅行',1234) }),
    second.familyChange({ ...ref(book), change: row('deposit','b','旅行',9876) }),
  ]);
  assert.equal(settled.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(settled.find((item) => item.status === 'rejected').reason.code, 'CONFLICT');
  const current = await second.familyGet();
  assert.equal(current.items.length, 1);
  await second.familyLeave(ref(current));
  assert.equal(await first.familyGet(), null);
  assert.equal(await second.familyGet(), null);
  assert.deepEqual((await first.familyArchive()).items, current.items);
  assert.equal(await stranger.familyArchive(), null);
  await assert.rejects(first.familyChange({ ...ref(current), change: row('expense','joint','蔬菜',100) }));
  assert.deepEqual((await first.familyCreate({})).items, []);
});
test('invite replacement, rejection, and approval only expose the intended household', async () => {
  const [first, second, stranger] = clients();
  const initial = await first.familyCreate({ initial: { goal: { name: '度假', cents: 500000 }, items: [] } });
  const old = await first.familyInvite(ref(initial));
  const fresh = await first.familyInvite(ref(old));
  await assert.rejects(second.familyJoin({ code: old.code }));
  const rejected = await stranger.familyJoin({ code: fresh.code });
  const waiting = await first.familyGet();
  const revoked = await first.familyCancel(ref(waiting));
  await assert.rejects(first.familyApprove({ ...ref(revoked), check: rejected.check }));
  const final = await first.familyInvite(ref(revoked));
  const response = await second.familyJoin({ code: final.code });
  await first.familyApprove({ ...ref(await first.familyGet()), check: response.check });
  assert.equal((await second.familyGet()).goal.cents, 500000);
  assert.equal(await stranger.familyGet(), null);
});
test('monthly fixed expenses are replaced by payments once, deposits never inflate income or forecast', () => {
  let book = family.empty();
  const rent = row('fixed','joint','房租',480000);
  const mobile = row('fixed','a','话费',9900);
  const payment = row('payment','joint','房租',470000,{ fixedId: rent.id, payer: 'b' });
  const market = row('expense','joint','买菜',8060,{ source: 'wechat_expense_123' });
  for (const entry of [rent, mobile, row('income','a','收入',1500000), market, payment])
    book = family.change(book,entry,'a',true);
  assert.equal(family.report(book,month).forecast,null);
  for (const entry of [row('income','b','收入',1300000), row('fixed','b','通勤',30000), row('deposit','b','存入',200000)])
    book = family.change(book,entry,'b',true);
  const result = family.report(book,month);
  assert.deepEqual(result.groups,{ joint: 478060, a: 9900, b: 30000 });
  assert.deepEqual(result.paidBy,{ a: 8060, b: 470000 });
  assert.equal(result.total, result.paid + result.held);
  assert.equal(result.forecast, 2282040);
  assert.equal(result.saved, 200000);
  assert.throws(() => family.change(book, { ...payment, id:'recordAgain' },'b',true), /已记/);
  assert.throws(() => family.change(book, { ...market, id:'recordRepeat' },'b',true), /已经记入/);
  assert.throws(() => family.change(book, row('expense','joint','房租',480000),'a',true));
  assert.throws(() => family.change(book, { type:'remove', id:mobile.id, month },'b',true));
  const stopped = family.change(book,{ type:'remove', id: mobile.id, month:'2027-01' },'a',true);
  assert.equal(family.report(stopped,month).total, result.total);
  assert.equal(family.report(stopped,'2027-01').total,510000);
  assert.equal(family.report(stopped,'2027-01').saved,200000);
  assert.equal(family.report(stopped,'2026-11').saved,0);
});
test('no external model key is activated and the free parser can create and update a plan', async () => {
  const [first] = clients();
  const message = '每月到手12000，存款3万，生活费4500，想存到10万';
  const reply = await first.agentTurn({body:{message}});
  const draft = dialog.applyTurn(dialog.draftFrom(null),reply).draft;
  assert.equal(draft.facts.pay,12000);
  assert.equal(draft.facts.basis,'net');
  assert.equal(draft.facts.cash,30000);
  assert.equal(draft.facts.savingsTarget,100000);
  assert.equal(dialog.materialize(draft,null).profile.settings.spend,4500);
  assert.equal(basic.interpret({message:'如果工资20000会怎样？'}).intent,'ask');
  assert.equal(basic.interpret({message:'家庭买菜100'}).intent,'ask');
  assert.equal(basic.interpret({message:'房租四千八'}).changes[0].amount,4800);
});
test('cloud voice splits long MP3 input, joins the overlap, and never scans a computer', async () => {
  const requests = [];
  globalThis.wx = { cloud: { async callFunction({ name, data }) {
    requests.push({name,data});
    return { result: {ok:true, data:{text: requests.length===1 ? '我每月到手' : '到手两万'}} };
  } } };
  try {
    const agent = require('../miniprogram/lib/agent-client');
    const response = await agent.dictate({format:'mp3',audio:'A'.repeat(78000)});
    assert.equal(requests.length,2);
    assert.equal(response.text,'我每月到手两万');
    assert.ok(requests.every((item)=>item.name==='speech' && item.data.audio.length<=45000));
  } finally { delete globalThis.wx; }
});
test('two page instances can invite, jointly save, and apply a selected statement against rent once', async () => {
  const [first, second] = clients();
  const memory = new Map();
  let page, actor = first;
  globalThis.Page = (value) => { page = value; };
  globalThis.wx = {
    getStorageSync(key) { return structuredClone(memory.get(actor)?.get(key)); },
    setStorageSync(key, value) {
      if (!memory.has(actor)) memory.set(actor, new Map());
      memory.get(actor).set(key, structuredClone(value));
    },
    showToast() {},
    showModal(options) { options.success({ confirm: true }); },
    cloud: {
      async callFunction({ name, data }) {
        assert.equal(name, 'wealth');
        try {
          return { result: { ok: true, data: await actor[data.action](data) } };
        } catch (error) {
          return { result: { ok: false, error: error.message, code: error.code } };
        }
      },
    },
  };
  const location = require.resolve('../miniprogram/pages/family/index.js');
  const instance = async () => {
    const screen = { ...page, data: structuredClone(page.data),
      setData(fields) { Object.assign(this.data, fields); } };
    screen.onLoad();
    await screen.onShow();
    assert.equal(screen.data.ready, true);
    return screen;
  };
  try {
    require(location);
    const owner = await instance();
    const oldPage=page;
    require('../miniprogram/pages/savings/index.js');
    const savings=page;
    page=oldPage;
    const plan={...savings,data:structuredClone(savings.data),setData:owner.setData};
    plan.onLoad({scope:'family',local:'1'});
    await plan.onShow();
    plan.setData({form:{...plan.data.form,name:'旅行',target:'20000'}});
    await plan.save();
    assert.equal(plan.data.error,'');
    await owner.refresh();
    owner.compose('fixed', '房租 4800');
    await owner.save();
    assert.equal(owner.data.held, '¥4,800');
    assert.equal(await first.familyGet(), null);
    await owner.create();
    await owner.invite();
    assert.match(owner.data.invite, /^[A-F0-9]{16}$/);
    actor = second;
    const partner = await instance();
    partner.enterCode({ detail: { value: owner.data.invite } });
    await partner.join();
    assert.equal(partner.data.rows.length, 0);
    actor = first;
    await owner.refresh();
    assert.match(owner.data.pending, /^[0-9]{6}$/);
    assert.equal(owner.data.pending, partner.data.challenge);
    await owner.approve();
    actor = second;
    await partner.refresh();
    assert.equal(partner.data.goal, '旅行');
    assert.equal(partner.data.paired, true);
    partner.compose('deposit', '3000');
    await partner.save();
    assert.equal(partner.data.curve.percent,0); // old transfers are not explicit goal confirmations
    const shared={...savings,data:structuredClone(savings.data),setData:owner.setData};
    shared.onLoad({scope:'family'});
    await shared.onShow();
    shared.review();
    shared.setData({form:{value:'3000'}});
    await shared.save();
    assert.equal(shared.data.error,'');
    await partner.refresh();
    assert.equal(partner.data.curve.percent,15);
    partner.compose('fixed', '手机 99');
    partner.select({ currentTarget: { dataset: { key: 'owner', side: 'b' } } });
    await partner.save();
    const entry = { name: '居住', key: 'wechat_expense_12345', month: partner.data.month, cents: 472050 };
    const importRent = () => {
      partner.imported = entry;
      partner.prepareImport();
      const value = partner.data.openFixed.findIndex((row) => row.name === '房租');
      partner.linkFixed({ detail: { value } });
    };
    importRent();
    assert.equal(partner.data.draft,'4720.5');
    await partner.save();
    assert.equal(partner.data.error, '');
    assert.equal(partner.data.total, '¥4,819.50');
    assert.equal(partner.data.held, '¥99');
    assert.equal(partner.data.members[0].paid,'¥4,720.50');
    partner.imported = entry;
    partner.prepareImport();
    await partner.save();
    assert.match(partner.data.error, /已经记入/);
    actor = first;
    await owner.refresh();
    assert.equal(owner.data.members[1].paid, '¥4,720.50');
    assert.equal(owner.data.members[1].saved, '¥3,000');
    assert.equal(owner.data.groups[2].value, '¥99');
    assert.equal(owner.data.saved,'¥3,000');
    await owner.leave();
    await owner.archive();
    assert.equal(owner.data.archive,true);
    assert.equal(owner.data.curve.percent,15);
    assert.equal(owner.data.total,'¥4,819.50');
  } finally {
    delete require.cache[location];
    delete globalThis.wx;
    delete globalThis.Page;
  }
});
test('free conversation sends limited context and treats a rent date separately from its price', async () => {
  const agent = require('../miniprogram/lib/agent-client');
  const [first] = clients();
  const scenario = { history: ['personal history'], bills: { categories: ['private'], month, net: '¥100' },
    draft: { items: [{ kind: 'rent', months: 3, amount: 7000 }, { kind: 'goal', name: 'private' }] } };
  globalThis.wx = { cloud: { async callFunction({ data }) {
    assert.deepEqual(data.body.draft.items, [{ kind: 'rent', months: 3 }]);
    assert.equal(data.body.history, undefined);
    assert.equal(data.body.bills.categories, undefined);
    return { result: { ok: true, data: await first.agentTurn(data) } };
  } } };
  try {
    const changed = await agent.turn({ ...scenario, message: '目标存款10万，房租季付9000' });
    assert.deepEqual(changed.changes, [{ op:'fact', key:'savingsTarget', value:100000 },
      { op:'upsert', kind:'rent', amount:3000, months:3 }]);
    const date = await agent.turn({ ...scenario, message: '上次房租是2026年12月15日' });
    assert.deepEqual(date.changes, [{ op:'upsert', kind:'rent', anchor:'2026-12-15' }]);
    wx.cloud = null;
    assert.deepEqual(await agent.turn({ ...scenario, message: '上次房租是2026年12月15日' }), date);
  } finally { delete globalThis.wx; }
});

test('couple can set defaults independently and concurrent personal saves commit once per member',async()=>{
  const {first,second,stranger,book}=await joined();
  const logins=await Promise.all([first.session(),second.session(),stranger.session()]);
  const api=[first,second,stranger].map((client,i)=>client.as(logins[i].uid,'saveFamilyNote'));
  await first.familyPreference({id:book.id,enabled:false});
  assert.equal((await second.familyGet()).sync.enabled,true);
  assert.equal((await first.familyGet()).sync.enabled,false);
  const create=(note,cents)=>({journal:{revision:0,accepted:[],rows:[
    {id:note,cents,kind:'expense',note:'不要分享',category:'餐饮',date:month+'-17',channel:'cash'}
  ]},family:{note,id:book.id,share:true,defaultOn:true}});
  const a=create('mfirst01',1800), b=create('msecond2',3200);
  await assert.rejects(api[0].saveFamilyNote(a),{code:'CONFLICT'});
  await assert.rejects(api[2].saveFamilyNote(b),{code:'MEMBERSHIP'});
  assert.equal((await api[2].getJournal()).rows.length,0);
  a.family.defaultOn=false;
  await Promise.all([api[0].saveFamilyNote(a),api[1].saveFamilyNote(b)]);
  await assert.rejects(api[1].saveFamilyNote(b),{code:'CONFLICT'});
  const read=await first.familyGet();
  assert.equal(read.items.length,2);
  assert.doesNotMatch(JSON.stringify(read),/不要分享/);
  assert.deepEqual(read.sync.linked,['mfirst01']);
  assert.deepEqual((await second.familyGet()).sync.linked,['msecond2']);
  assert.deepEqual(family.report(read,month).paidBy,{a:1800,b:3200});
  await assert.rejects(first.familyChange({...ref(read),change:{type:'remove',id:'auto_msecond2',month}}));
  assert.equal((await second.familyGet()).items.length,2);
});


test('family jar settings use shared categories only, require membership and keep optimistic revisions',async()=>{
  const {first,second,stranger,book}=await joined();
  const jars=[{key:'custom-meals',name:'菜篮子',cents:180000,paths:['餐饮']}];
  const change={type:'jars',jars};
  await assert.rejects(stranger.familyChange({...ref(book),change}));
  const saved=await first.familyChange({...ref(book),change});
  assert.deepEqual((await second.familyGet()).jars,jars);
  await assert.rejects(second.familyChange({...ref(book),change}),{code:'CONFLICT'});
  await assert.rejects(second.familyChange({...ref(saved),change:{type:'jars',jars:[{...jars[0],paths:['私人分类 / 餐饮']}]}}));
  const next=await second.familyChange({...ref(saved),change:{type:'add',kind:'expense',id:'lunch11',
    name:'午饭',category:'餐饮',month:'2025-05',owner:'joint',payer:'b',cents:4100}});
  assert.equal(next.items[0].category,'餐饮');
  assert.deepEqual(next.jars,jars);
  await first.familyLeave(ref(next));
  assert.deepEqual((await second.familyArchive()).jars,jars);
});

const {household}=require('../miniprogram/lib/jars.js');
const savings=require('../miniprogram/lib/savings.js');
function jar(key,name,paths,cents=10000) {return {key:'custom-'+key,name,cents,paths};}
async function member(client) {
  const {uid}=await client.session();
  const api=client.as(uid,'saveFamilyNote');
  return async (id,target,change=()=>{})=>{
    const journal=await api.getJournal();
    journal.catalog ||= {tags:{},added:[],hidden:[],jars:[]};
    change(journal);
    return api.saveFamilyNote({family:{id,share:true,...target},journal});
  };
}
function addNote(id,cents,categoryPath,extra={}) {
  return journal=>{
    journal.rows.push({id,cents,date:month+'-10',kind:'expense',category:'餐饮',channel:'cash',note:'个人备注',...extra});
    if (categoryPath) journal.catalog.tags['manual:'+id]='e:'+categoryPath;
  };
}

test('two owners with identical jar keys and names, shared child priority, refunds, edits and revocation',async()=>{
  const {first,second,book}=await joined();
  const a=await member(first), b=await member(second);
  const mine=jar('same','零花钱',['餐饮 / 买菜','餐饮 / 私人标签']);
  const theirs=jar('same','零花钱',['餐饮'],50000);
  await a(book.id,{note:'maaaaaa1'},addNote('maaaaaa1',4800,'餐饮 / 买菜'));
  await b(book.id,{note:'mbbbbbb1'},addNote('mbbbbbb1',3000,'餐饮 / 外卖'));
  await a(book.id,{jar:mine.key},j=>j.catalog.jars=[mine]);
  await b(book.id,{jar:theirs.key},j=>j.catalog.jars=[theirs]);
  const stale=await first.familyGet();
  const common=[jar('meals','一起吃饭',['餐饮']),jar('basket','菜篮子',['餐饮 / 买菜','餐饮 / 水果'])];
  let view=await first.familyChange({...ref(stale),change:{type:'jars',jars:common}});
  await assert.rejects(second.familyChange({...ref(stale),change:{type:'jars',jars:[]}}),{code:'CONFLICT'});
  let result=household(view,month);
  assert.equal(result.summary.paid,'¥78');
  assert.equal(result.summary.spent,'¥78');
  assert.deepEqual(result.summary.monthly.map(j=>j.spent),['¥30','¥48']);
  assert.deepEqual(result.summary.members.map(j=>[j.owner,j.spent,j.allocation]),[['我','¥48','¥100'],['另一半','¥30','¥500']]);
  assert.deepEqual(household(await second.familyGet(),month).summary.members.map(j=>j.spent),['¥30','¥48']);
  assert.equal(result.details.get('member-a-custom-same')[0].id,'auto_maaaaaa1');
  assert.match(result.routes.get('auto_maaaaaa1'),/菜篮子.*零花钱/);
  assert.doesNotMatch(JSON.stringify(await second.familyGet()),/私人标签|个人备注|manual:|catalog/);
  await a(book.id,{note:'maaaaaa2'},j=>{
    addNote('maaaaaa2',1800,null,{kind:'refund',date:'2027-01-04'})(j);
    j.refunds={'manual:maaaaaa2':'manual:maaaaaa1'};
  });
  const refund=household(await second.familyGet(),'2027-01').summary;
  assert.equal(refund.paid,'¥-18');
  assert.equal(refund.members[1].spent,'¥-18');
  assert.equal(refund.monthly[1].spent,'¥-18');
  await a(book.id,{note:'maaaaaa1'},j=>j.catalog.tags['manual:maaaaaa1']='e:餐饮 / 外卖');
  view=await first.familyGet();
  assert.equal(household(view,month).summary.monthly[0].spent,'¥78');
  assert.equal(household(view,month).summary.members[0].spent,'¥0');
  assert.equal(household(view,'2027-01').summary.monthly[0].spent,'¥-18');
  await a(book.id,{jar:mine.key},j=>j.catalog.jars=[{...mine,name:'新名字',paths:['餐饮']}]);
  assert.equal(household(await second.familyGet(),month).summary.members[1].name,'新名字');
  await a(book.id,{jar:mine.key,share:false});
  assert.doesNotMatch(JSON.stringify(await second.familyGet()),/新名字/);
  assert.equal(household(await first.familyGet(),month).summary.members.length,1);
  await b(book.id,{note:'mbbbbbb1',share:false});
  view=await second.familyGet();
  assert.equal(household(view,month).summary.paid,'¥48');
  assert.equal(household(view,month).summary.members[0].spent,'¥0');
  await first.familyLeave(ref(view));
  assert.equal(household(await second.familyArchive(),month).summary.paid,'¥48');
  const fresh=await first.familyCreate({});
  assert.equal(household(fresh,month).summary.members.length,0);
  await assert.rejects(a(book.id,{jar:mine.key}),{code:'MEMBERSHIP'});
});

test('a guessed custom category cannot reclassify someone else’s shared notes without their permission',async()=>{
  const {first,second,book}=await joined();
  const a=await member(first);
  const category='餐饮 / 约会餐厅';
  await a(book.id,{note:'maaaaaaaaa'},addNote('maaaaaaaaa',2900,category));
  const joint={...jar('date','约会',[category]),published:[category]};
  const rules=[joint,jar('food','餐费',['餐饮'])];
  const edit=async jars=>second.familyChange({...ref(await second.familyGet()),change:{type:'jars',jars,allow:[category]}});
  let view=await edit(rules);
  assert.equal(household(view,month).summary.monthly[0].spent,'¥0');
  assert.equal(household(view,month).summary.monthly[1].spent,'¥29');
  await a(book.id,{note:'mbbbbbbbb',familyPath:category},addNote('mbbbbbbbb',3100,category));
  assert.equal(household(await second.familyGet(),month).summary.monthly[0].spent,'¥60');
  await edit([]);
  view=await edit(rules);
  assert.equal(household(view,month).summary.monthly[0].spent,'¥0');
  assert.equal(household(view,month).summary.paid,'¥60');
  await assert.rejects(a(book.id,{jar:'custom-absent'}));
  assert.equal((await second.familyGet()).revision,view.revision);
});

test('savings curve counts actual cash only, caps future months and handles negative progress and legacy goals',async()=>{
  const action={type:'goal',name:'旅行',cents:50000,opening:1000,start:'2026-12',end:'2027-02'};
  const book=family.change(family.empty(),action,'a',true);
  book.items=[
    row('income','a','计划收入',50000),row('fixed','joint','预留',3000),row('deposit','a','旧版转存',9000),
    row('expense','joint','已付',5000),row('expense','joint','过往',7000,{month:'2026-11'}),
    row('payment','joint','实付',1000),row('receipt','b','奖金',8000,{month:'2027-01'}),
    row('refund','joint','退款',500,{month:'2027-01'}),row('receipt','b','薪资',55000,{month:'2027-02'}),
    row('expense','joint','计划外月份',9000,{month:'2027-03'}),
  ];
  assert.deepEqual(savings.series(book,'2026-11','2027-02').actual,[1000]);
  const dec=savings.series(book,'2026-12','2027-02');
  assert.deepEqual(dec.actual,[1000,-5000]);
  assert.equal(dec.caption.percent,0);
  const jan=savings.series(book,'2027-03','2027-01');
  assert.deepEqual(jan.actual,[1000,-5000,3500]);
  assert.deepEqual(jan.planned,[1000,17333,33667,50000]);
  assert.equal(jan.caption.percent,7);
  assert.equal(savings.series(book,'2027-05','2027-06').saved,58500);
  assert.equal(savings.offset('2026-12',11),'2027-11');
  assert.equal(savings.series({goal:{name:'旧计划',cents:10}},month,month),null);
  for (const bad of [{end:'2026-11'},{opening:-1},{start:'2026-13'},{end:'2036-12'}])
    assert.throws(()=>family.change(book,{...action,...bad},'a',false));
  const {first,second,book:remote}=await joined();
  await first.familyChange({...ref(remote),change:action});
  assert.deepEqual((await second.familyGet()).goal,book.goal);
});

test('shared goal reviews serialize concurrent partners, protect existing months and keep legacy edits safe',async()=>{
  const {first,second,stranger,book}=await joined();
  const goal={type:'goal',name:'共同目标',cents:450000,start:'2025-01',end:'2025-12',opening:100};
  let view=await first.familyChange({...ref(book),change:goal});
  const change={type:'reviewGoal',month:'2025-01',cents:20000};
  await assert.rejects(stranger.familyChange({...ref(view),change}));
  const saved=await first.familyChange({...ref(view),change});
  await assert.rejects(second.familyChange({...ref(view),change:{...change,cents:25000}}),{code:'CONFLICT'});
  view=await second.familyChange({...ref(saved),change:{...change,cents:25000}});
  assert.deepEqual(view.goal.reviews,{'2025-01':25000});
  await assert.rejects(first.familyChange({...ref(view),change:{...goal,start:'2025-02'}}));
  view=await first.familyChange({...ref(view),change:{type:'goal',name:'新名字',cents:450000}});
  assert.equal(view.goal.opening,100);
  assert.equal(view.items.length,0);
  assert.deepEqual(view.goal.reviews,{'2025-01':25000});
  assert.deepEqual((await second.familyGet()).goal,view.goal);
});

test('author may merge only their own duplicated share, both devices see one payment and a shared provision',async()=>{
  const {first,second,book}=await joined();
  for(const [i,client] of [first,second].entries()){
    const note='mdupe123'+i;
    await client.as((await client.session()).uid,'saveFamilyNote').saveFamilyNote({
      family:{id:book.id,share:true,note},journal:{revision:0,accepted:[],rows:[
        {id:note,cents:6800,kind:'expense',channel:'cash',category:'餐饮',date:month+'-15',note:'私密'}]}});
  }
  const before=await first.familyGet();
  const change={type:'coop',op:'duplicate',mode:'merge',ref:'auto_mdupe1230',other:'auto_mdupe1231'};
  await assert.rejects(second.familyChange({...ref(before),change}));
  await first.familyChange({...ref(before),change});
  const after=await second.familyGet();
  assert.equal(family.report(after,month).paid,6800);
  assert.equal((await first.getJournal()).rows.length,1);
  assert.ok(!JSON.stringify(after).includes('私密'));
  await second.familyChange({...ref(after),change:{type:'coop',op:'reserve',ref:'plan01',name:'房租',payer:'joint',cents:900000,interval:3,from:month,due:month}});
  assert.equal((await first.familyGet()).coop.rules[0].author,'b');
  const journal=await second.getJournal();
  journal.rows[0].cents=7200;
  await second.as((await second.session()).uid,'saveFamilyNote').saveFamilyNote({
    family:{id:book.id,share:true,note:journal.rows[0].id},journal});
  const current=await first.familyGet();
  assert.deepEqual(current.coop.decisions,[]);
  assert.equal(family.report(current,month).paid,14000);
});
