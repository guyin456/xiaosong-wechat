import test from 'node:test';
import assert from 'node:assert/strict';
import goals from '../miniprogram/lib/saving-goal.js';
import savings from '../miniprogram/lib/savings.js';
import budget from '../miniprogram/lib/saving-budget.js';
import jars from '../miniprogram/lib/jars.js';
import engine from '../miniprogram/lib/engine.js';
import journal from '../miniprogram/lib/journal.js';
import plan from '../miniprogram/lib/plan.js';

const month='2025-03';
const goal={name:'装修',start:'2024-09',end:'2025-08',opening:1000000,cents:6000000,
  reviews:{'2024-09':300000,'2024-10':300000,'2024-11':400000,'2024-12':400000,'2025-01':300000,'2025-02':300000}};
const row=(reportKind,cents,key='k',name='餐饮',m=month)=>({key,reportKind,cents,date:m+'-01',reportCategory:name});
const personal=(state,rows,m=month,today=month)=>budget.context({state,rows,settings:jars.settingsFor(state),month:m,today});

test('prototype figures, dates, trial, backfill and confirmed-only progress agree to the cent',()=>{
  const source={budget:{income:2000000,net:1160000,held:130000,reserve:120000,daily:70000,release:0},
    future:{basis:'预算',next:()=>500000}};
  const {info,chart}=savings.view(goal,month,month,source);
  assert.equal(info.amount,'¥30,000');
  assert.equal(info.percent,50);
  assert.equal(info.need,'¥5,000');
  assert.equal(info.available,'¥5,200');
  assert.equal(info.eta,'2025 年 8 月');
  assert.equal(chart.estimate,3520000);
  assert.equal(chart.planned.length,13);
  assert.equal(chart.actual.length,7);
  assert.equal(chart.missing,0);
  const trial=savings.view(goal,month,month,source,20001);
  assert.equal(trial.info.available,'¥4,999.99');
  assert.equal(trial.info.eta,'2025 年 9 月');
  assert.equal(trial.chart.saved,chart.saved);
  assert.equal(trial.info.status,'本月还差 ¥0.01');
  const zero=goals.change(goal,{type:'reviewGoal',month,cents:0});
  const checked=savings.view(zero,month,month,source);
  assert.equal(checked.info.need,'¥6,000');
  assert.equal(checked.chart.estimate,null);
  assert.equal(checked.info.canTry,false);
  const revised=goals.change(zero,{type:'reviewGoal',month,cents:500000});
  assert.equal(savings.view(revised,month,month,source).info.amount,'¥35,000');
  assert.equal(savings.view(revised,'2025-01',month,source).info.amount,'¥27,000');
  assert.deepEqual(goals.change(revised,{type:'reviewGoal',month,cents:null}),goal);
  assert.equal(savings.view(goal,'2025-07','2025-07',source).info.missing,4);
});

test('personal monthly figures keep income actual, daily envelopes current, transfers neutral and fixed expenses single',()=>{
  const state={starter:{facts:{pay:12000,basis:'net',spend:4500},items:[
    {id:'rent',kind:'rent',amount:3000,months:3,anchor:'2025-03-01',name:'房租'},
    {id:'mobile',kind:'expense',amount:100,months:1,name:'话费'}]}};
  const rows=[row('income',1000000,'income'),row('expense',900000,'rent','房租'),
    row('expense',60000,'food'),row('refund',20000,'food-refund'),row('transfer',800000,'other')];
  const {budget:cost,future}=personal(state,rows);
  assert.deepEqual(cost,{income:1000000,net:940000,held:10000,reserve:0,daily:100000,release:600000,baseline:450000});
  assert.equal(budget.available(cost),550000);
  assert.equal(future.next('2025-04'),750000);
  assert.equal(budget.available(personal(state,rows,month,'2025-04').budget),650000);
  assert.equal(personal(state,[],month).budget.income,0);
  assert.equal(personal(state,[],month).budget.reserve,300000);
  const prior=row('expense',10000,'mobile','话费','2025-02');
  const refund={...row('refund',10000,'return','其他'),refundOf:prior.key};
  assert.equal(personal(state,[prior,refund]).budget.held,10000);
  assert.equal(personal(state,[prior,refund,row('expense',9900,'paid','话费')]).budget.held,0);
  const early=row('expense',900000,'early','房租','2025-02');
  assert.equal(personal(state,[early]).budget.reserve,0);
  assert.equal(personal(state,[early]).budget.release,0);
});

test('annual estimates reuse previous monthly provisions when payment posts and exclude unrelated transfers',()=>{
  const state={profile:{settings:{salary:6000,spend:0,livingItems:{},livingCategories:[],recurring:[],
    annualExpenses:[{id:'insurance',name:'保险',amount:1200,firstDue:'2025-03-01',reserveFrom:'2024-03-01'}]}}};
  const {budget:cost,future}=personal(state,[row('expense',120000,'insurance','保险'),row('income',600000,'wages')]);
  assert.equal(cost.release,110000);
  assert.equal(cost.reserve,0);
  assert.equal(budget.available(cost),590000);
  assert.equal(future.next('2025-04'),590000);
  assert.equal(personal(state,[],'2025-02').budget.reserve,10000);
});

test('both shared incomes, cross-month refunds and unpaid costs affect family estimate only once',()=>{
  const book={jars:[{name:'一起吃',key:'meal',paths:['餐饮'],cents:70000}],
    views:{a:{jars:[{key:'my',name:'我',cents:800000}],own:{a1:'my'}}},items:[
      {id:'one',kind:'receipt',owner:'a',cents:1200000,month},
      {id:'two',kind:'receipt',owner:'b',cents:800000,month},
      {id:'a1',kind:'expense',owner:'a',payer:'a',category:'餐饮',month,cents:40000},
      {id:'b1',kind:'expense',owner:'b',payer:'b',category:'餐饮',month,cents:15000},
      {id:'origin',kind:'expense',owner:'a',payer:'a',category:'交通出行',month:'2025-02',cents:10000},
      {id:'refund',kind:'refund',owner:'a',payer:'a',month,cents:5000,refundOf:'origin'},
      {id:'oldDeposit',kind:'deposit',owner:'a',cents:20000,month},
      {id:'fixed',kind:'fixed',owner:'joint',month,cents:130000}
    ]};
  const ctx=budget.context({book,month,today:month,state:{starter:{facts:{pay:999999,basis:'net'}}}});
  assert.equal(ctx.future,null);
  assert.equal(ctx.budget.net,50000);
  assert.equal(ctx.budget.held,130000);
  assert.equal(ctx.budget.daily,15000);
  assert.equal(budget.available(ctx.budget),1805000);
  book.items.push({id:'p1',kind:'payment',month,payer:'a',cents:120000,fixedId:'fixed'});
  const next=budget.familyBudget(book,month,month);
  assert.equal(next.held,0);
  assert.equal(budget.available(next),1815000);
  assert.equal(budget.familyBudget(book,month,'2025-04').daily,0);
});

test('future estimates use completed months only, no history invents no cash, and a shortfall never decreases confirmed money',()=>{
  const state={};
  const rows=[row('income',500000,'jan','工资','2025-01'),row('income',600000,'feb','工资','2025-02'),
    row('expense',200000,'grocery','餐饮','2025-02'),row('expense',10000)];
  const ctx=personal(state,rows);
  assert.equal(ctx.future.next('2025-04'),450000);
  const p=savings.view(goal,month,month,ctx);
  assert.equal(p.chart.estimate,p.chart.saved);
  assert.equal(p.info.deficit,true);
  assert.equal(savings.view(goal,month,month,personal(state,[])).info.eta,'资料不足');
  const achieved=savings.view({...goal,cents:500},month,month,ctx);
  assert.equal(achieved.info.percent,100);
  assert.equal(achieved.info.eta,'已完成');
});

test('savings-only backup restores the plan, invalid/future months and invalid amounts are rejected',()=>{
  const notes={...journal.empty(),saving:goal};
  assert.deepEqual(plan.backup({version:1,settings:null,records:[],bills:{files:[],entries:[]},journal:notes}).journal.saving,goal);
  const future=goals.offset(engine.CashPlan.today().slice(0,7),1);
  assert.throws(()=>goals.change({...goal,start:future,end:future,reviews:{}},{type:'reviewGoal',month:future,cents:100}));
  for(const cents of [0.5,-1,'500',NaN,undefined,100000000001])
    assert.throws(()=>goals.change(goal,{type:'reviewGoal',month,cents}));
  assert.throws(()=>goals.validate({...goal,start:'2025-01'}),/已核对/);
  assert.throws(()=>goals.validate({...goal,end:'2034-09'}),/10 年/);
  assert.throws(()=>goals.validate({...goal,reviews:{'2024-13':50}}));
});
