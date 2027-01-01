const finance=require('../../lib/finance-tools');
const holdings=require('../../lib/holdings');
const {cash}=require('../../lib/ledger-view');
const ui=require('../../lib/ui');

const ref=(book,r)=>book.id+':'+r.id;
const mine=(book,r)=>r.keeper===book.self;
const presets={微信:'wechat',支付宝:'alipay',现金:'cash'};
function options(book,sheet,tools){
  const baseline=Object.values(book.coop?.sheets||{}).find(s=>s.opening&&s.opening.day<=sheet.day)?.opening;
  const accounts=Object.entries(tools?.accounts||{}).map(([id,x])=>({id,...x}));
  return sheet.rows.filter(r=>mine(book,r)).map(r=>{
    const holding=ref(book,r);
    const available=accounts.filter(x=>(!x.holding||x.holding===holding)&&!!x.credit===(r.group==='debt'));
    const current=available.find(x=>x.holding===holding);
    const match=current||available.find(x=>x.name===r.name);
    const opening=baseline?.rows.find(x=>x.id===r.id&&x.group===r.group&&mine(book,x));
    const taken=accounts.some(x=>x.name===r.name);
    const choices=[{name:'不关联'},{name:'新建 · '+r.name,create:true},...available];
    const index=match?choices.findIndex(x=>x.id===match.id):opening&&!taken&&holdings.personal(r.group)?1:0;
    return {holding,id:r.id,label:r.name,value:cash(opening?.cents??r.cents),
      day:opening?baseline.day:sheet.day,opening:opening?.cents??r.cents,credit:r.group==='debt',
      initial:!!opening,linked:!!current,choices,names:choices.map(o=>o.name),index};
  });
}
function apply(draft,items){
  const accounts=draft.tools?.accounts||{};
  const refs=new Set(items.map(x=>x.holding)),used=new Set();
  for(const a of Object.values(accounts))if(refs.has(a.holding))delete a.holding;
  for(const x of items){
    const option=x.choices[x.index];
    if(x.index===0)continue;
    if(option?.create){
      if(x.label.length>20||Object.values(draft.tools?.accounts||{}).some(a=>a.name===x.label))
        throw Error('请使用已有同名渠道，或在「我的资金」先建一个不超过 20 字的渠道。');
      const channel=Object.prototype.hasOwnProperty.call(presets,x.label)?presets[x.label]:/银行|工资卡/.test(x.label)?'bank':'';
      finance.set(draft,'accounts',ui.id(),{name:x.label,day:x.day,channel,credit:x.credit,
        opening:x.credit?-x.opening:x.opening,holding:x.holding});
    }else{
      const a=accounts[option?.id];
      if(!a||used.has(option.id)||a.holding||!!a.credit!==x.credit)throw Error('请为每一项选择不同的资金渠道。');
      a.holding=x.holding;
      used.add(option.id);
    }
  }
}
function sync(book,sheet,tools,ledger){
  const report=finance.balances(tools,ledger,sheet.day);
  const byRef=new Map(report.list.filter(a=>a.holding).map(a=>[a.holding,a]));
  const interest=new Map();
  for(const row of ledger){
    if(row.fundId&&row.reportKind==='income'&&row.date<=sheet.day&&row.date.slice(0,7)===sheet.day.slice(0,7)&&
      /^投资 \/ .+利息$/.test(row.categoryPath||''))interest.set(row.fundId,(interest.get(row.fundId)||0)+row.cents);
  }
  let count=0;
  const rows=sheet.rows.map(r=>{
    if(!mine(book,r))return r;
    const a=byRef.get(ref(book,r));
    if(!a)return r;
    const cents=r.group==='debt'?-a.balance:a.balance;
    if(cents<0||!!a.credit!==(r.group==='debt'))throw Error('「'+r.name+'」方向不一致，请核对资产和应还款。');
    count++;
    // Interest is already in the balance, never add it a second time.
    return {...r,cents,...(r.group==='joint'&&interest.has(a.id)&&{earned:interest.get(a.id)})};
  });
  if(!count)throw Error('当天没有可更新的渠道。先保存盘点，再点「关联我的资金」。');
  return {rows:holdings.lines(rows),count,missing:report.unassigned};
}
module.exports={options,apply,sync};
