import test from 'node:test';
import assert from 'node:assert/strict';
import order from '../miniprogram/lib/category-order.js';
import classes from '../miniprogram/lib/classification.js';
import library from '../miniprogram/lib/category-library.js';
import journal from '../miniprogram/lib/journal.js';

const today='2026-12-30';
const row=(categoryPath,date=today,fields={})=>({categoryPath,reportKind:'expense',date,cents:1200,...fields});
const view=(rows,catalog=journal.emptyCatalog(),kind='expense')=>
  order.layout(classes.groups(kind,[],catalog),kind,rows,catalog,today);
const paths=items=>items.map(x=>x.path);
const names=items=>items.map(x=>x.name);

test('rank actual uses in a 90-day window, not amounts, with recency as tiebreaker',()=>{
  const lunch='餐饮 / 午餐',coffee='餐饮 / 咖啡',transit='交通出行 / 地铁',rent='住房水电 / 房租';
  const rows=[
    row(lunch,'2026-10-02'),row(lunch,'2026-10-01'),row(lunch,'2026-12-21',{returnedCents:200}),
    row(transit),row(coffee,'2026-12-25'),row(rent,'2026-12-24',{cents:10000000}),
    row(rent,'2026-12-31'),row(rent,today,{returnedCents:1200}),row('其他'),row('待分类'),
    ...['review','refund','transfer','duplicate','income'].map(reportKind=>row(rent,today,{reportKind})),
  ];
  const initial=structuredClone(rows);
  const result=view(rows);
  assert.equal(result.period,'近 90 天');
  assert.deepEqual(paths(result.quick),[lunch,transit,coffee,rent]);
  assert.deepEqual(result.groups.slice(0,3).map(g=>[g.name,g.count]),[['餐饮',3],['交通出行',1],['住房水电',1]]);
  assert.equal(result.groups[0].children[0].count,2);
  assert.deepEqual(rows,initial);
  assert.equal(view([...rows,row('宠物'),row('通讯订阅'),row('育儿')]).quick.length,5);
});

test('older custom history is useful, while hidden branches and similarly named income stay separate',()=>{
  const catalog={...journal.emptyCatalog(),added:['e:家里 / 茶叶','e:公司 / 茶叶','i:家里 / 茶叶'],
    hidden:['e:人情往来','e:餐饮 / 咖啡']};
  const rows=[
    row('家里 / 茶叶','2025-01-01',{merchant:'八马茶业'}),
    row('公司 / 茶叶','2025-02-01',{manualNote:'访客招待'}),
    row('家里 / 茶叶',today,{reportKind:'income',note:'老茶回收'}),
    row('人情往来 / 礼物',today,{merchant:'八马茶业'}),row('餐饮 / 咖啡'),
  ];
  const result=view(rows,catalog);
  assert.equal(result.period,'历史');
  assert.deepEqual(paths(result.quick),['公司 / 茶叶','家里 / 茶叶']);
  assert.deepEqual([...result.search('八马')],['家里 / 茶叶']);
  assert.deepEqual([...result.search('访客')],['公司 / 茶叶']);
  assert.equal(result.search('母亲节').size,0);
  assert.equal(result.search('老茶回收').size,0);
  assert.deepEqual(paths(view(rows,catalog,'income').quick),['家里 / 茶叶']);
  assert.doesNotMatch(JSON.stringify(result),/八马|访客|老茶回收/);
});

test('imported names aggregate compatible new transactions and keep original paths',()=>{
  const rows=[{...row('饮食 / 午餐'),kind:'expense',source:'other',key:'other:xq1:wechat:test:1',
    description:'饮食 / 午餐 · 微信'},row('餐饮 / 午餐')];
  const result=classes.catalogView('expense',rows);
  assert.equal(result.quick[0].path,'饮食 / 午餐');
  assert.equal(result.groups[0].children[0].count,2);
  assert.equal(rows[1].categoryPath,'餐饮 / 午餐');
});

test('archives keep the old slot, permanent deletion cleans preferences without affecting income',()=>{
  const catalog={...journal.emptyCatalog(),added:['e:茶室','e:茶室 / 预约','i:茶室']};
  order.save(catalog,'expense','',['茶室','餐饮','交通出行']);
  order.save(catalog,'expense','茶室',['预约']);
  order.save(catalog,'income','',['茶室','工资']);
  const remove=path=>library.removal({kind:'expense',path,groups:view([],catalog).groups,book:{catalog},rows:[]}).apply(catalog);
  remove('餐饮');
  order.save(catalog,'expense','',['交通出行','茶室']);
  library.restore(catalog,'e:餐饮');
  assert.deepEqual(names(view([],catalog).groups.slice(0,3)),['交通出行','餐饮','茶室']);
  remove('茶室');
  assert.deepEqual(catalog.order,{'e:':['交通出行','餐饮'],'i:':['茶室','工资']});
});

test('validate order and merge backup preferences per group without injecting categories',()=>{
  const book=order=>({...journal.empty(),catalog:{...journal.emptyCatalog(),order}});
  for(const bad of [null,[],{'x:':['咖啡']},{'e:餐饮 / 午餐':['晚餐']},{'i:':['']},
    {'e:':['早餐','早餐']},{'e:':['餐饮 / 午餐']},{'i:工资':[23]},{'e:餐饮':['长'.repeat(33)]}])
    assert.throws(()=>journal.validate(book(bad)),/分类排序/);
  const current=book({'e:餐饮':['午餐']});
  const backup=book({'e:餐饮':['早餐'],'i:':['兼职'],'e:':['未知','交通出行']});
  const restored=journal.merge(current,backup);
  assert.deepEqual(restored.catalog.order,{'e:餐饮':['午餐'],'i:':['兼职'],'e:':['未知','交通出行']});
  assert.equal(view([],restored.catalog).groups[0].name,'交通出行');
  assert.ok(!names(view([],restored.catalog).groups).includes('未知'));
  restored.catalog.order['i:'].push('工资');
  assert.deepEqual(backup.catalog.order['i:'],['兼职']);
});
