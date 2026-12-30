import test from 'node:test';
import assert from 'node:assert/strict';
import family from '../miniprogram/lib/family.js';
import shared from '../miniprogram/lib/family-plan.js';
import money from '../miniprogram/lib/finance-tools.js';
import allocation from '../miniprogram/lib/allocation.js';
import budget from '../miniprogram/lib/saving-budget.js';
import jarRules from '../miniprogram/lib/jar-rules.js';
import jars from '../miniprogram/lib/jars.js';
import journal from '../miniprogram/lib/journal.js';
import pie from '../miniprogram/statements/pie.js';
import ocr from '../miniprogram/statements/ocr.js';
import parts from '../miniprogram/lib/journal-parts.js';
import {annotate} from '../miniprogram/lib/classification.js';
const purchase={id:'dinner1',author:'a',kind:'expense',owner:'joint',month:'2026-03',name:'餐饮',payer:'a',cents:6800};
test('double entry needs confirmation, stale or refunded pairs remain reviewable',()=>{
  const book={self:'a',items:[purchase,{...purchase,author:'b',payer:'b',id:'dinner2'}]};
  const action={type:'coop',op:'duplicate',ref:'dinner1',other:'dinner2',mode:'merge'};
  assert.equal(family.report(book,purchase.month).paid,13600);
  assert.equal(shared.matches(book,purchase.month).pending.length,1);
  assert.throws(()=>family.change(book,action,'b',true));
  const merged=family.change(book,action,'a',true);
  assert.equal(family.report(merged,purchase.month).paid,6800);
  assert.equal(merged.items.length,2);
  assert.equal(shared.matches(merged,purchase.month).pending.length,0);
  const undo=family.change(merged,{...action,mode:'undo'},'a',true);
  assert.equal(family.report(undo,purchase.month).paid,13600);
  const changed={...merged,items:[{...purchase,cents:6500},book.items[1]]};
  assert.equal(family.report(changed,purchase.month).paid,13300);
  const distinct=family.change(book,{...action,mode:'keep'},'a',true);
  assert.equal(shared.matches(distinct,purchase.month).pending.length,0);
  assert.equal(family.report(distinct,purchase.month).paid,13600);
});
test('shared quarterly rent releases prior reserves only once and preserves raw cash flow',()=>{
  const items=['01','02','03'].map(n=>({month:'2026-'+n,kind:'receipt',id:'income'+n,owner:'a',cents:1200000}));
  items.push({...purchase,name:'房租',cents:900000});
  const action={type:'coop',op:'reserve',name:'房租',cents:900000,payer:'joint',ref:'plan01',due:'2026-03',from:'2026-01',interval:3};
  const book=family.change({items},action,'a',true);
  for(const m of ['2026-01','2026-02','2026-03']){
    const b=budget.familyBudget(book,m,m);
    assert.equal(budget.available(b),900000);
    assert.equal(b.release,m==='2026-03'?600000:0);
  }
  assert.equal(family.report(book,'2026-03').paid,900000);
  assert.throws(()=>family.change(book,{...action,ref:'plan02'},'b',true));
  const stopped=family.change(book,{type:'coop',op:'stop',ref:action.ref,from:'2026-04'},'a',true);
  assert.equal(budget.familyBudget(stopped,'2026-04','2026-04').reserve,0);
  assert.equal(budget.familyBudget(stopped,'2026-03','2026-04').release,600000);
});
test('month-specific custom jar amounts apply to previous months and future changes',()=>{
  const old={key:'custom-med',name:'医疗',paths:['医疗'],cents:30000};
  const a={...old,cents:32000},b={...old,cents:35000};
  jarRules.schedule(old,a,'2026-02');jarRules.schedule(a,b,'2026-04');
  const [final]=jarRules.validate([b],journal.validPath);
  assert.deepEqual(['2026-01','2026-03','2026-04'].map(m=>jarRules.amountAt(final,m)),[30000,32000,35000]);
});
const row=(key,cents,reportKind='expense',categoryGroup='餐饮')=>({date:'2026-03-20',source:'wechat',reportKind,categoryGroup,cents,key});
test('net pie removes fully returned categories, handles negative net periods and keeps gross selectable',()=>{
  const rows=[row('wechat:buy',50000),row('wechat:refund',50000,'refund'),row('wechat:bar',10000,'expense','购物')];
  const net=pie.distribution(rows,false,null,true);
  assert.equal(net.total,10000);
  assert.equal(net.slices.length,1);
  assert.equal(net.slices[0].share,'100%');
  assert.equal(pie.distribution(rows,false).total,60000);
  assert.ok(pie.distribution(rows.slice(1),false,null,true).signed);
});
test('a transfer changes balances but not net assets, ambiguous channels require a choice',()=>{
  const day='2026-03-01';
  const tools={accounts:{card1:{name:'信用卡',credit:true,day,channel:'bank',opening:-30000},
    wx:{name:'微信',opening:150000,channel:'wechat',day,check:135000,asOf:'2026-03-31'}},
    moves:{pay01:{from:'wx',to:'card1',cents:10000,day}}};
  const rows=[row('wechat:a',7500),row('wechat:b',2500,'refund'),row('wechat:c',5000,'transfer')];
  const b=money.balances(journal.validate({...journal.empty(),tools}).tools,rows,'2026-03-31');
  assert.equal(b.total,115000);assert.equal(b.list[0].balance,-20000);
  assert.equal(b.list[1].atCheck,b.list[1].check);
  tools.accounts.cash2={...tools.accounts.wx};
  assert.equal(money.balances(tools,rows,'2026-03-31').unassigned,2);
  tools.bindings={'wechat:a':'cash2'};
  assert.equal(money.balances(tools,rows,'2026-03-31').unassigned,1);
  tools.moves.pay01.to='wx';
  assert.throws(()=>journal.validate({...journal.empty(),tools}));
});
test('split payment has one debit and multiple refund slices conserve cents across months and jars',()=>{
  const expense={total:6800,parts:[{name:'餐饮',cents:2700},{name:'日用购物',cents:4100}],reimbursed:0};
  const tools={expenses:{'wechat:a':expense}};
  const rows=[row('wechat:a',6800),{...row('wechat:b',2600,'refund'),refundOf:'wechat:a'},
    {...row('wechat:c',500,'refund'),refundOf:'wechat:a',date:'2026-04-19'}];
  allocation.mark(rows,tools);
  const expanded=allocation.expand(rows);
  assert.deepEqual(expanded.map(r=>r.cents),[2700,4100,2600,100,400]);
  const settings={spend:1000,jarRules:[{key:'custom-a',name:'吃饭',paths:['餐饮'],cents:50000}],livingItems:{},livingCategories:[]};
  assert.equal(jars.snapshot(settings,'2026-03',rows,{}).find(x=>x.key==='custom-a').spent,100);
  assert.equal(jars.snapshot(settings,'2026-04',rows,{}).find(x=>x.key==='custom-a').spent,-100);
  expense.total++;
  assert.throws(()=>journal.validate({...journal.empty(),tools}));
});
test('merchant rule does not override manual tags or hidden categories',()=>{
  const tools={rules:{test:{merchant:'单位食堂',tag:'e:餐饮 / 午餐'}}};
  const items=[row('wechat:a',2800),row('wechat:b',2100)].map(r=>({...r,kind:'expense',merchant:'单位食堂',reportCategory:'待分类'}));
  const catalog=journal.emptyCatalog();catalog.tags['wechat:b']='e:日用购物';
  annotate(items,catalog,tools);
  assert.equal(items[0].categoryPath,'餐饮 / 午餐');assert.equal(items[1].categoryPath,'日用购物');
});
test('image hints never import ambiguous amounts or failed payments; chunk boundary handles emoji',()=>{
  assert.equal(ocr.hint([{text:'松果奶茶'},{text:'2026年3月1日'},{text:'实付 ￥28.80'}]),'2026-03-01 松果奶茶 28.80元');
  assert.equal(ocr.hint([{text:'支付失败'},{text:'松果奶茶'},{text:'￥28.80'}]),'');
  assert.equal(ocr.hint([{text:'松果奶茶'},{text:'￥19.00'},{text:'￥4.50'}]),'');
  assert.equal(ocr.hint([{text:'松果奶茶'},{text:'合计 ￥19.00'},{text:'实付 ￥16.00'}]),'松果奶茶 16.00元');
  const obj={text:'a'.repeat(parts.SIZE-10)+'😀',revision:3};
  const xs=parts.split(obj);assert.equal(xs.length,2);
  assert.deepEqual(parts.join(xs,3),obj);
});

import {attention} from '../miniprogram/lib/matching.js';
test('review count shows actionable refunds and uncategorized expenses for that month only',()=>{
  const r=row('wechat:ref1',300,'refund'),other={...r,refundIssue:true};
  const candidate={...r,refundSuggestions:['wechat:a']};
  const unknown={...row('wechat:x',200),reportCategory:'待分类'};
  assert.deepEqual(attention([r,other,candidate,{...other,refundOf:'wechat:b'},{...other,date:'2025-03-20'},unknown],'2026-03'),
    [other,candidate,unknown]);
});
test('sharing a dated net balance is voluntary and revocable for each member independently',()=>{
  const submit=(book,self,cents)=>family.change(book,{type:'coop',op:'assets',cents,accounts:['private']},self,true);
  const first=submit({items:[]},'a',12345),both=submit(first,'b',-1100);
  assert.equal(both.coop.assets.a.cents,12345);
  assert.match(both.coop.assets.b.day,/^\d{4}-\d\d-\d\d$/);
  assert.ok(!JSON.stringify(both).includes('private'));
  const removed=submit(both,'b',null);
  assert.deepEqual(removed.coop.assets,first.coop.assets);
  assert.equal(submit(removed,'a',null).coop.assets,undefined);
  assert.throws(()=>submit(removed,'a',Infinity));
});

import {due} from '../miniprogram/lib/fixed.js';
test('due review accepts a private statement as the payment without generating a second debit',()=>{
  const state={starter:{facts:{},items:[{id:'p01',kind:'expense',name:'停车费',amount:100,months:1,anchor:'2026-03-01'}]}};
  const bill={...row('wechat:invoice',10000),merchant:'门店',reportCategory:'其他'};
  assert.deepEqual(due(state,[bill],'2026-03-22')[0].choices,[bill.key]);
  const book={tools:{pins:{[bill.key]:'fixed-p01'}}};
  assert.deepEqual(due(state,[bill],'2026-03-22',book),[]);
  assert.equal(budget.personalBudget(state,[bill],jars.settingsFor(state),book.tools.pins,'2026-03','2026-03').held,0);
  assert.equal(due(state,[bill],'2026-04-02',book).length,1);
  assert.equal(due(state,[{...bill,merchant:'停车费'}],'2026-03-22').length,0);
});
