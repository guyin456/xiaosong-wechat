const {cash}=require('../../lib/ledger-view');
const plan=require('../../lib/family-plan');
const family=require('../../lib/family');
const ui=require('../../lib/ui');
const store=require('../../lib/store');
const assetPie=require('../../lib/asset-pie');
const {offset}=require('../../lib/saving-goal');
const {tone}=require('../../lib/icons');
const {tones}=require('../../lib/accents');

function enumerateMonths(start,end){
  if(!start||!end||start>end)return [];
  const list=[];
  let cur=start;
  while(cur<=end&&list.length<60){
    list.push(cur);
    cur=offset(cur,1);
  }
  return list;
}
function resolveMonths(book,month,periodKey,rangeStart,rangeEnd,todayMonth){
  if(periodKey==='last')return [offset(todayMonth,-1)];
  if(periodKey==='three')return enumerateMonths(offset(todayMonth,-2),todayMonth);
  if(periodKey==='six')return enumerateMonths(offset(todayMonth,-5),todayMonth);
  if(periodKey==='year')return enumerateMonths(todayMonth.slice(0,4)+'-01',todayMonth);
  if(periodKey==='all'){
    const ms=[...new Set((book.items||[]).map(r=>r.month).filter(Boolean))].sort();
    return ms.length?ms:[todayMonth];
  }
  if(periodKey==='custom'&&rangeStart&&rangeEnd&&rangeStart<=rangeEnd){
    return enumerateMonths(rangeStart,rangeEnd);
  }
  return [month];
}
function formatPeriodLabel(periodKey,months){
  const fmt=m=>m.slice(0,4)+' 年 '+Number(m.slice(5))+' 月';
  if(periodKey==='all')return months.length>1?'全部（'+months[0]+' ~ '+months[months.length-1]+'）':'全部时间';
  if(months.length===1)return fmt(months[0]);
  if(periodKey==='three')return '近 3 个月';
  if(periodKey==='six')return '近 6 个月';
  if(periodKey==='year')return months[0].slice(0,4)+' 年至今';
  return months[0]+' ~ '+months[months.length-1];
}
function buildSpendBreakdown(expenses,who){
  const map=new Map();
  let total=0;
  for(const r of expenses){
    if(!r.payment)continue;
    if(who!=='all'&&r.payment.payer!==who)continue;
    const cat=r.kind==='fixed'?'固定开销':family.categoryOf(r);
    map.set(cat,(map.get(cat)||0)+r.amount);
    total+=r.amount;
  }
  const positive=[...map.entries()].filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]);
  const posTotal=positive.reduce((n,[,v])=>n+v,0);
  const rawItems=positive.map(([name,cents])=>({name,cents,tone:tone(name,'expense')}));
  const pie=assetPie.buildSlices(rawItems);
  const max=positive[0]?.[1]||1;
  const rows=positive.map(([name,cents])=>{
    const pct=posTotal?cents*100/posTotal:0;
    const color=(tones[tone(name,'expense')]||tones.slate).mark;
    return {
      name,cents,value:cash(cents),color,
      share:pct<0.1?'<0.1%':Number(pct.toFixed(1))+'%',
      width:Math.max(4,Math.round(cents*100/max)),
    };
  });
  return {total:cash(total),pie:pie.slices.length?pie:null,rows};
}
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
  resolveMonths,
  formatPeriodLabel,
  insights(book,stats,budget,rangeExpenses){
    const m=this.data.month;
    const {pending,decisions}=plan.matches(book,m);
    const view=x=>({...x,key:x.ref+'|'+x.other,value:cash(x.cents)});
    this.dupes=pending.concat(decisions);
    const lines=plan.budget(book,m,stats).lines;
    this.funds=lines;
    const names=plan.labels(book);
    const holdings=require('../../lib/holdings');
    const sheets=book.coop?.sheets||{},last=holdings.latest(sheets,m);
    const worth=last&&holdings.report(sheets[last],sheets[holdings.previous(last)]);
    const assets=book.coop?.assets||{},side=book.self,partner=family.other(side);
    const sharedAssets=[side,partner].filter(k=>assets[k]).map(k=>({side:k,name:names[k],
      day:assets[k].day,value:cash(assets[k].cents)}));
    const who=['all',side,partner].includes(this.data.spendWho)?this.data.spendWho:'all';
    const spendView=buildSpendBreakdown(rangeExpenses||stats.expenses,who);
    this.spendPieSlices=spendView.pie?.slices||[];
    const spendVersion=this.spendPieVersion=(this.spendPieVersion||0)+1;
    const spendTitle=who==='all'?'合计支出':names[who]+'支出';
    this.spendPieTitle=spendTitle;
    const live = book.coop?.live || {};
    const tierOf = a => {
      if (a.tier && ['daily', 'savings', 'provident'].includes(a.tier)) return a.tier;
      if (a.group === 'provident' || (!a.credit && /公积金/.test(a.name))) return 'provident';
      if (a.credit || /微信|支付宝|银行|招行|工行|建行|农行|中行|交行|现金|储蓄卡|工资卡|花呗|信用卡/.test(a.name)) return 'daily';
      return 'savings';
    };
    const buckets = { savings: [], provident: [], daily: [] };
    const jointSeen = { savings: new Map(), provident: new Map(), daily: new Map() };
    const debtSeen = new Map(), personalDebts = [];
    const jointLegacy = new Map(), memberLegacy = [];
    for (const k of [side, partner]) {
      const entry = live[k];
      if (!entry) continue;
      const personal = [];
      for (const a of entry.list || []) {
        const tier = tierOf(a);
        const item = { name: a.name, cents: a.balance, balance: cash(a.balance), day: entry.day,
          owner: a.joint ? '共同' : names[k], joint: !!a.joint, credit: !!a.credit,
          order: a.joint ? 0 : k === side ? 1 : 2 };
        if (a.joint) {
          const prev = jointSeen[tier].get(a.name);
          if (!prev || entry.day >= prev.day) jointSeen[tier].set(a.name, item);
          if (tier !== 'provident') {
            const p = jointLegacy.get(a.name);
            if (!p || entry.day >= p.day) jointLegacy.set(a.name, item);
          }
        } else {
          buckets[tier].push(item);
          if (tier !== 'provident') personal.push(item);
        }
      }
      if (personal.length) {
        memberLegacy.push({ side: k, owner: names[k], day: entry.day,
          total: cash(personal.reduce((n, x) => n + x.cents, 0)), rows: personal });
      }
      for (const d of entry.debts || []) {
        if (d.joint) {
          const key = d.kind + '|' + d.name;
          const prev = debtSeen.get(key);
          if (!prev || entry.day >= prev.day) debtSeen.set(key, { ...d, day: entry.day, owner: '共同', order: 0 });
        } else {
          personalDebts.push({ ...d, day: entry.day, owner: names[k], order: k === side ? 1 : 2 });
        }
      }
    }
    const assemble = tier => [...jointSeen[tier].values(), ...buckets[tier]]
      .sort((a, b) => a.order - b.order || b.cents - a.cents);
    const savingsRows = assemble('savings');
    const providentRows = assemble('provident');
    const dailyRows = assemble('daily');
    let lentCents = 0, owedCents = 0, debtNet = 0;
    const debtRows = [...debtSeen.values(), ...personalDebts]
      .sort((a, b) => a.order - b.order || b.balance - a.balance)
      .map(d => {
        const signed = d.kind === 'lent' ? d.balance : -d.balance;
        if (d.kind === 'lent') lentCents += d.balance;
        else owedCents += d.balance;
        debtNet += signed;
        return { name: d.name, kind: d.kind, owner: d.owner,
          badge: (d.kind === 'lent' ? '借出' : '借入') + ' · ' + d.owner,
          tag: (d.kind === 'lent' ? '借出' : '借入') + ' · ' + d.owner,
          owed: d.kind === 'owed', cents: signed,
          balance: (d.kind === 'owed' ? '−' : '') + cash(d.balance) };
      });
    const sum = arr => arr.reduce((n, x) => n + x.cents, 0);
    const savingsCents = sum(savingsRows), providentCents = sum(providentRows), dailyCents = sum(dailyRows);
    const liveTotal = savingsCents + providentCents + dailyCents + debtNet;
    const groups = [
      { key: 'savings', title: '储蓄', color: tones.blue.mark, cents: savingsCents, total: cash(savingsCents),
        rows: savingsRows.map(x => ({ name: x.name, badge: x.owner, balance: x.balance, owed: x.cents < 0 })) },
      { key: 'provident', title: '公积金', color: tones.apricot.mark, cents: providentCents, total: cash(providentCents),
        rows: providentRows.map(x => ({ name: x.name, badge: x.owner, balance: x.balance, owed: x.cents < 0 })) },
      { key: 'daily', title: '日常流动', color: tones.mint.mark, cents: dailyCents, total: cash(dailyCents),
        rows: dailyRows.map(x => ({ name: x.name, badge: x.owner + (x.credit ? ' · 信用卡' : ''), balance: x.balance, owed: x.cents < 0 })) },
      { key: 'debt', title: '外债', color: tones.violet.mark, cents: debtNet, total: cash(debtNet),
        rows: debtRows.map(x => ({ name: x.name, badge: x.badge, balance: x.balance, owed: x.owed })) },
    ].filter(g => g.rows.length > 0);
    const hasLive = groups.length > 0;
    const pieItems = [
      { name: '储蓄', cents: savingsRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'blue' },
      { name: '公积金', cents: providentRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'apricot' },
      { name: '日常流动', cents: dailyRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'mint' },
      { name: '外债（借出）', cents: lentCents, tone: 'violet' },
    ];
    const negAccounts = [...savingsRows, ...providentRows, ...dailyRows]
      .reduce((n, x) => n - Math.min(0, x.cents), 0);
    const totalDebt = negAccounts + owedCents;
    const familyPie = assetPie.buildSlices(pieItems);
    const pieNote = familyPie.slices.length && totalDebt ? '按正资产 ' + familyPie.totalText + ' 计算占比，另含负债 ' + cash(totalDebt) : '';
    this.familyPieSlices = familyPie.slices;
    const pieVersion = this.familyPieVersion = (this.familyPieVersion || 0) + 1;
    const jointRows = [...jointLegacy.values()];
    const jointCents = sum(jointRows);
    this.setData({
      spendWho:who,spendPie:spendView.pie,spendCategories:spendView.rows,spendTotal:spendView.total,
      liveFunds: hasLive ? {
        total: cash(liveTotal),
        summary: groups.map(g => g.title + ' ' + g.total).join(' · '),
        groups,
        jointTotal: cash(jointCents), jointRows,
        providentTotal: cash(providentCents), providentRows,
        members: memberLegacy,
        debtTotal: cash(debtNet), debtRows,
        pie: familyPie.slices.length ? familyPie : null, pieNote,
      } : null,
      worthTotal:worth?cash(worth.total.cents):'',worthCommon:worth?cash(worth.common.cents):'',
      worthAsOf:last?sheets[last].day:'',worthStale:!!last&&last!==m,
      role:book.coop?.roles?.[side]||'',selfName:names[side],partnerName:names[partner],
      canPublish:m<=require('../../lib/engine').CashPlan.today().slice(0,7),
      ownFunds:!!book.coop?.funds?.[m]?.[side],
      channelReports:[side,partner].flatMap(k=>{
        const report=book.coop?.funds?.[m]?.[k];
        if(!report)return [];
        return [{side:k,owner:names[k],day:report.day,total:cash(report.list.reduce((n,x)=>n+x.balance,0)),
          rows:report.list.map(a=>({name:a.name,balance:cash(a.balance),income:cash(a.income),expense:cash(a.expense),
            refund:cash(a.refund),incoming:cash(a.incoming),outgoing:cash(a.outgoing)}))}];
      }),
      sharedAssets,ownAssets:!!assets[side],assetsSum:sharedAssets.length===2?cash(assets.a.cents+assets.b.cents):'',
      insightsRows:this.data.showSummary?summary(book,m,this.data.summaryAnnual):[],
      dupes:pending.map(view),resolved:decisions.map(view),canSave:cash(require('../../lib/saving-budget').available(budget)),
      funds:lines.map(x=>({key:x.key,name:x.name,canStop:book.self===x.author,due:x.next===m,
        current:x.paid?'已付 · 抵回 '+cash(x.release):'预留 '+cash(x.amount),
        sub:names[x.payer]+' · '+x.next+' 到期 '+cash(x.cents)}))
    },()=>{
      if(this.data.showLiveFunds&&familyPie.slices.length)this.paintFamilyPie(pieVersion);
      if(this.spendPieSlices?.length)this.paintSpendPie(spendVersion);
    });
  },
  paintSpendPie(version){
    const slices=this.spendPieSlices;
    if(!wx.createSelectorQuery||!slices?.length||version!==this.spendPieVersion)return;
    wx.createSelectorQuery().in(this).select('#familySpendPie').fields({node:true,size:true},box=>{
      if(!box?.node||!box.width||version!==this.spendPieVersion)return;
      assetPie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio||2,slices,this.spendPieTitle||'支出占比',slices.length+' 类');
    }).exec();
  },
  pickSpendWho(e){
    const who=e.currentTarget.dataset.who;
    if(!who||who===this.data.spendWho||!this.book)return;
    this.setData({spendWho:who});
    this.paint(this.book);
  },
  paintFamilyPie(version){
    const slices=this.familyPieSlices;
    if(!wx.createSelectorQuery||!slices?.length||version!==this.familyPieVersion)return;
    wx.createSelectorQuery().in(this).select('#familyAssetPie').fields({node:true,size:true},box=>{
      if(!box?.node||!box.width||version!==this.familyPieVersion)return;
      assetPie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio||2,slices,'家庭资产',slices.length+' 项');
    }).exec();
  },
  toggleLiveFunds(){
    const open=!this.data.showLiveFunds;
    const version=this.familyPieVersion=(this.familyPieVersion||0)+1;
    this.setData({showLiveFunds:open},()=>{
      if(open&&this.familyPieSlices?.length)this.paintFamilyPie(version);
    });
  },
  openAssets(){wx.navigateTo({url:'/statements/assets?month='+this.data.month})},
  editRole(){
    this.setData({editingRole:!this.data.editingRole,roleDraft:this.data.role});
  },
  roleInput(e){this.setData({roleDraft:e.detail.value})},
  setRole(e){
    const role=e.currentTarget.dataset.role??this.data.roleDraft;
    if(!this.book?.id||this.book.archived)return;
    return this.run(async()=>{
      await this.commit({type:'coop',op:'role',role});
      this.setData({editingRole:false});
    });
  },
  shareFunds(e){
    const book=this.book,month=this.data.month;
    if(!book?.id||book.archived||!store.status().connected||this.scope!==store.agentScope())return;
    return this.run(async()=>{
      const cancel=!!e.currentTarget.dataset.cancel;
      if(!cancel)await store.waitForBills();
      const token=store.importToken();
      const change={type:'coop',op:'funds',month,channels:null};
      let message='撤回你在 '+month+' 分享的渠道汇总，不影响个人账本。';
      if(!cancel){
        const report=require('../../lib/finance-tools').snapshot(store.notebook().tools,store.checkedLedger().rows,month);
        if(!report.list.length)return wx.navigateTo({url:'/statements/assets?month='+month});
        change.day=report.day;
        change.channels=report.list.map(({name,balance,income,expense,refund,incoming,outgoing})=>
          ({name,balance,income,expense,refund,incoming,outgoing}));
        message='对方将看到截至 '+report.day+' 的全部渠道名称、余额、收支、退款和周转汇总，包括仅个人可见的收支金额，不含流水明细。后续变化需手动更新。'+
          (report.unassigned?'还有 '+report.unassigned+' 笔未纳入余额。':'')+'\n'+
          report.list.map(x=>x.name+' '+cash(x.balance)).join('，');
      }
      if(!await ui.confirm(cancel?'撤回资金月报？':'分享 '+month+' 资金月报？',message,cancel?'撤回':'分享'))return;
      if(book!==this.book||month!==this.data.month||token!==store.importToken())throw Error('账本已更新，请重新核对。');
      await this.commit(change);
    });
  },
  shareBalance(e){
    const book=this.book;
    if(!book?.id||book.archived||!store.status().connected)return;
    return this.run(async()=>{
      await store.waitForBills();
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
      text:plan.labels(this.book)[r.payer]+' · '+r.name+' '+cash(r.cents)+(r.id===fund.payment?' ✓':'')}))]});
  },
  applyPayment(e){
    const {fundKey,month}=this.data;
    return this.run(async()=>{
      await this.commit({type:'coop',op:'payment',ref:fundKey,month,payment:e.currentTarget.dataset.id});
      this.closeFunds();
    });
  }
};
