import test from 'node:test';
import assert from 'node:assert/strict';
import booking from '../miniprogram/lib/bookkeeping.js';
import jars from '../miniprogram/lib/jars.js';
import classes from '../miniprogram/lib/classification.js';
const parse=text=>booking.parse(text,'2026-12-29');
test('the assistant extracts one payment or a spoken amount, without guessing an unmentioned channel',()=>{
  assert.deepEqual(parse('帮我记一笔 昨天支付宝午饭28.50元，仅个人'),{
    explicit:true,kind:'expense',cents:2850,date:'2026-12-28',path:'餐饮 / 午餐',
    channel:'alipay',note:'午饭',privateOnly:true,
  });
  assert.equal(parse('记一笔 早餐十二块五').cents,1250);
  assert.equal(parse('记一笔 午餐二百六十八元').cents,26800);
  assert.equal(parse('记一笔 5月10日给妈妈买了束花，268元').date,'2026-05-10');
  assert.equal(parse('记一笔 5月10日给妈妈买了束花，268元').path,'人情往来 / 礼物');
  assert.equal(parse('记一笔 微信买了束花268元，算到母亲节预算').channel,'wechat');
  assert.equal(parse('记一笔 收到工资 12800 元').kind,'income');
  assert.equal(parse('咖啡 28').explicit,false);
  assert.equal(parse('帮我记 昨晚打车 49').date,'2026-12-28');
  assert.equal(parse('记一笔 收到姐姐发的红包 200 元').kind,'income');
  assert.equal(parse('咖啡 28').channel,'');
});
test('questions, hypothetical plans, invalid dates, multiple amounts and transfers cannot trigger writes',()=>{
  for(const text of ['每月房租 1500','午饭28贵吗','我昨天午饭花了28，怎么省钱','如果吃饭花了28元',
    '记一笔 明天午饭30元','记一笔 转账300元','记一笔 5月10日午饭0元','记一笔 2月30号午饭28元',
    '记一笔 明年给妈妈买花500元','记一笔 预算调整到1000','记一笔 昨天早餐15午餐35',
    '记一笔 咖啡12美元','记一笔 咖啡 $12','记一笔 还没有到账的工资6000元','记一笔 没吃午饭28',
    '记一笔 机票1.2万元','记一笔 昨天咖啡-21元','记一笔 午饭20.333元','不要记一笔午饭20元',
    '记一笔 买了3杯奶茶','记一笔 退款500元','记一笔 300','记一笔 2027-01-01 早餐30元']) {
    assert.ok(!parse(text)?.cents,text);
  }
});
test('import classification keeps user overrides; an annual budget and a regular jar do not double-count a gift',()=>{
  const expense={date:'2026-05-10',reportKind:'expense',kind:'expense',reportCategory:'待分类',source:'wechat',
    merchant:'给妈妈买了束花',key:'wechat:flower',cents:26800};
  const refund={...expense,reportKind:'refund',kind:'refund',key:'wechat:refund',cents:10000,refundOf:expense.key};
  const manual={...expense,key:'wechat:other',chosenCategory:'日用购物',reportCategory:'日用购物'};
  const rows=[expense,refund,manual];
  classes.annotate(rows);
  assert.equal(expense.categoryPath,'人情往来 / 礼物');
  assert.equal(refund.categoryPath,expense.categoryPath);
  assert.equal(manual.categoryPath,'日用购物');
  const settings={spend:2000,recurring:[],livingCategories:[],livingItems:{},
    annualExpenses:[{id:'mom',name:'母亲节',amount:600,reserveFrom:'2026-01-01',firstDue:'2026-05-10'}],
    jarRules:[{key:'custom-gift',name:'日常送礼',cents:30000,paths:['人情往来']}]};
  const result=jars.snapshot(settings,'2026-05',rows.slice(0,2));
  assert.equal(result.find(r=>r.key==='repeat-mom').spent,16800);
  assert.equal(result.find(r=>r.key==='custom-gift').spent,0);
});

test('yearly budgets distinguish holiday uses from broad group names and ambiguous occasions',()=>{
  const events=[{key:'parents',name:'春节给爸妈红包',annual:{}},
    {key:'fee',name:'保险',annual:{}}];
  const match=booking.annualMatcher(events);
  assert.equal(match({merchant:'春节回家给爸妈买礼品',date:'2026-02-16'}),'parents');
  assert.equal(match({categoryPath:'金融保险 / 手续费'}),null);
  assert.equal(match({merchant:'春节回家车票'}),null);
  const early={key:'early',date:'2025-02-01',reportKind:'expense',merchant:'春节给爸妈红包'};
  const defs=[{...events[0],annual:{reserveFrom:'2026-01-01'}},{key:'living-rest'}];
  assert.equal(jars.assignments(defs,[early]).get(early.key),'living-rest');
  assert.equal(booking.annualMatcher([...events,{key:'train',name:'春节回家车票',annual:{}}])(
    {merchant:'春节开销',date:'2026-02-16'}),null);
});
