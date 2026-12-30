const {cash}=require('../../lib/ledger-view');
const plan=require('../../lib/family-plan');
const family=require('../../lib/family');
const ui=require('../../lib/ui');
const store=require('../../lib/store');
function summary(book,m,annual){
  const months=annual?Array.from({length:12},(_,i)=>m.slice(0,5)+String(i+1).padStart(2,'0')):[m];
  const values=new Map(),total=[0,0,0],income=[0,0,0];
  const sides=[book.self,family.other(book.self)];
  for(const key of months){
    const stats=family.report(book,key);
    sides.forEach((s,i)=>{income[i]+=stats.receipts[s];income[2]+=stats.receipts[s]});
    for(const r of stats.expenses){
      if(!r.payment)continue;
      const label=r.kind==='fixed'?'固定开销':family.categoryOf(r);
      const sums=values.get(label)||[0,0,0],j=sides.indexOf(r.payment.payer);
      sums[j]+=r.amount;sums[2]+=r.amount;total[j]+=r.amount;total[2]+=r.amount;
      values.set(label,sums);
    }
  }
  return [{name:'到账',nums:income.map(cash)}, {name:'净支出',nums:total.map(cash)},
    {name:'结余',nums:income.map((n,i)=>cash(n-total[i]))},
    ...[...values].sort((a,b)=>b[1][2]-a[1][2]).map(([name,sums])=>({name,nums:sums.map(cash)}))];
}
module.exports={
  insights(book,stats,budget){
    const m=this.data.month;
    const {pending,decisions}=plan.matches(book,m);
    const view=x=>({...x,key:x.ref+'|'+x.other,value:cash(x.cents)});
    this.dupes=pending.concat(decisions);
    const lines=plan.budget(book,m,stats).lines;
    this.funds=lines;
    const assets=book.coop?.assets||{},side=book.self,partner=family.other(side);
    const sharedAssets=[side,partner].filter(k=>assets[k]).map(k=>({side:k,name:k===side?'我':'另一半',
      day:assets[k].day,value:cash(assets[k].cents)}));
    this.setData({
      sharedAssets,ownAssets:!!assets[side],assetsSum:sharedAssets.length===2?cash(assets.a.cents+assets.b.cents):'',
      insightsRows:this.data.showSummary?summary(book,m,this.data.summaryAnnual):[],
      dupes:pending.map(view),resolved:decisions.map(view),canSave:cash(require('../../lib/saving-budget').available(budget)),
      funds:lines.map(x=>({key:x.key,name:x.name,canStop:book.self===x.author,due:x.next===m,
        current:x.paid?'已付 · 抵回 '+cash(x.release):'预留 '+cash(x.amount),
        sub:(x.payer==='joint'?'共同':x.payer===book.self?'我':'另一半')+' · '+x.next+' 到期 '+cash(x.cents)}))
    });
  },
  shareBalance(e){
    const book=this.book;
    if(!book?.id||book.archived||!store.status().connected)return;
    return this.run(async()=>{
      const data=store.notebook().tools;
      const cancel=!!e.currentTarget.dataset.cancel;
      if(!cancel&&!Object.keys(data?.accounts||{}).length)return wx.navigateTo({url:'/statements/assets'});
      const today=require('../../lib/engine').CashPlan.today();
      const {total,unassigned}=require('../../lib/finance-tools').balances(data,store.checkedLedger().rows,today);
      const stamp=store.importToken();
      if(!await ui.confirm(cancel?'停止展示净资产？':'分享今日净资产？',cancel?'将撤回你上次分享的金额。':
        '仅分享合计 '+cash(total)+' 和日期，不含账户名和明细。共同账户请只登记一次。'+
        (unassigned?'有 '+unassigned+' 笔未指定账户，请先核对。':'')+'之后余额变化需主动更新。',cancel?'撤回':'分享合计'))return;
      if(book!==this.book||stamp!==store.importToken())throw Error('账本已更新，请重新核对。');
      await this.commit({type:'coop',op:'assets',cents:cancel?null:total});
    });
  },
  toggleSummary(e){
    this.setData(e.currentTarget.dataset.year?{summaryAnnual:!this.data.summaryAnnual}:{showSummary:!this.data.showSummary});
    this.paint(this.book);
  },
  toggleFunds(){this.setData({showFunds:!this.data.showFunds})},
  settleDuplicate(e){
    const {ref,other,mode}=e.currentTarget.dataset;
    const row=this.dupes.find(x=>x.ref===ref&&x.other===other);
    if(!row||this.data.archive)return;
    if(row.ambiguous&&mode==='merge')return ui.toast('多笔同额，请从个人记录取消多余共享');
    const current=this.book;
    return this.run(async()=>{
      if(mode==='merge'&&!await ui.confirm('两个人记了同一笔？',row.name+' '+cash(row.cents)+'，仅在家庭统计中排除我记的这笔。两人的个人记录均保留。','确认合并'))return;
      if(current!==this.book)return;
      await this.commit({type:'coop',op:'duplicate',ref,other:row.other,mode});
    });
  },
  chooseReserve(){
    const state=store.status();
    if(this.data.archive||this.data.busy)return;
    const annual=(state.profile?.settings.annualExpenses||[]).map(x=>({name:x.name,cents:Math.round(x.amount*100),
      interval:x.intervalMonths||12,anchor:require('../../lib/engine').CashSchedule.annualNext(x,this.data.month+'-01',true)}));
    this.options=[...require('../../lib/fixed').list(state),...annual].filter(r=>r.interval>1&&r.anchor);
    if(!this.options.length)return wx.navigateTo({url:'/pages/fixed/index'});
    this.setData({fundOptions:this.options.map(r=>r.name+' · 每 '+r.interval+' 个月 '+cash(r.cents))});
  },
  closeFunds(){this.setData({fundOptions:null,payOptions:null})},
  adopt(e){
    const r=this.options[Number(e.currentTarget.dataset.i)];
    const from=this.data.month,book=this.book;
    if(!r)return;
    wx.showActionSheet({itemList:['夫妻共同承担','由我支付'],success:({tapIndex})=>this.run(async()=>{
      if(!await ui.confirm('加入家庭预留？','从 '+from+' 开始，双方能看到「'+r.name+'」的金额和周期。不要再把同一份预算放入共同钱罐。','共享预留'))return;
      if(book!==this.book||from!==this.data.month)return;
      await this.commit({type:'coop',op:'reserve',ref:ui.id(),name:r.name,cents:r.cents,interval:r.interval,
        from,due:r.anchor.slice(0,7),payer:tapIndex===0?'joint':book.self});
      this.closeFunds();
    })});
  },
  stopReserve(e){
    const ref=e.currentTarget.dataset.key,from=this.data.month;
    return this.run(async()=>{
      if(await ui.confirm('从本月停止预留？','已记付款和此前月份保留。','停用'))
        await this.commit({type:'coop',op:'stop',ref,from});
    });
  },
  setPayment(e){
    const fund=this.funds.find(x=>x.key===e.currentTarget.dataset.key);
    if(!fund)return;
    const paid=family.report(this.book,this.data.month).expenses.filter(r=>r.kind==='expense'&&
      (fund.payer==='joint'||fund.payer===r.payer));
    this.setData({fundKey:fund.key,payOptions:[{id:'',text:'本月尚未付款'},...paid.map(r=>({id:r.id,
      text:(r.payer===this.book.self?'我':'另一半')+' · '+r.name+' '+cash(r.cents)+(r.id===fund.payment?' ✓':'')}))]});
  },
  applyPayment(e){
    const {fundKey,month}=this.data;
    return this.run(async()=>{
      await this.commit({type:'coop',op:'payment',ref:fundKey,month,payment:e.currentTarget.dataset.id});
      this.closeFunds();
    });
  }
};
