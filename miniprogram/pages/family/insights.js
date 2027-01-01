const {cash}=require('../../lib/ledger-view');
const plan=require('../../lib/family-plan');
const family=require('../../lib/family');
const ui=require('../../lib/ui');
const store=require('../../lib/store');
const assetPie=require('../../lib/asset-pie');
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
    const names=plan.labels(book);
    const holdings=require('../../lib/holdings');
    const sheets=book.coop?.sheets||{},last=holdings.latest(sheets,m);
    const worth=last&&holdings.report(sheets[last],sheets[holdings.previous(last)]);
    const assets=book.coop?.assets||{},side=book.self,partner=family.other(side);
    const sharedAssets=[side,partner].filter(k=>assets[k]).map(k=>({side:k,name:names[k],
      day:assets[k].day,value:cash(assets[k].cents)}));
    const live = book.coop?.live || {};
    const jointSeen = new Map(), providentSeen = new Map(), debtSeen = new Map();
    const memberLive = [], personalProvident = [], personalDebts = [];
    let jointCents = 0, providentCents = 0, liveTotal = 0, debtNet = 0;
    for (const k of [side, partner]) {
      const entry = live[k];
      if (!entry) continue;
      const personal = [];
      for (const a of entry.list || []) {
        const isProvident = a.group === 'provident' || (!a.credit && /公积金/.test(a.name));
        if (isProvident) {
          if (a.joint) {
            const prev = providentSeen.get(a.name);
            if (!prev || entry.day >= prev.day) providentSeen.set(a.name, { name: a.name, balance: a.balance, day: entry.day, owner: '共同' });
          } else {
            personalProvident.push({ name: a.name, balance: a.balance, day: entry.day, owner: names[k] });
          }
        } else if (a.joint) {
          const prev = jointSeen.get(a.name);
          if (!prev || entry.day >= prev.day) jointSeen.set(a.name, { name: a.name, balance: a.balance, day: entry.day, owner: names[k] });
        } else {
          personal.push({ name: a.name, balance: cash(a.balance), cents: a.balance, credit: !!a.credit });
        }
      }
      if (personal.length) {
        const sub = personal.reduce((n, x) => n + x.cents, 0);
        liveTotal += sub;
        memberLive.push({ side: k, owner: names[k], day: entry.day, total: cash(sub), rows: personal });
      }
      for (const d of entry.debts || []) {
        if (d.joint) {
          const key = d.kind + '|' + d.name;
          const prev = debtSeen.get(key);
          if (!prev || entry.day >= prev.day) debtSeen.set(key, { ...d, day: entry.day, owner: '共同' });
        } else {
          personalDebts.push({ ...d, day: entry.day, owner: names[k] });
        }
      }
    }
    const jointRows = [...jointSeen.values()].map(x => {
      jointCents += x.balance;
      return { name: x.name, balance: cash(x.balance), cents: x.balance, day: x.day, owner: x.owner };
    });
    const providentRows = [...providentSeen.values(), ...personalProvident].map(x => {
      providentCents += x.balance;
      return { name: x.name, balance: cash(x.balance), cents: x.balance, day: x.day, owner: x.owner };
    });
    let lentCents = 0, owedCents = 0;
    const debtRows = [...debtSeen.values(), ...personalDebts].map(d => {
      const signed = d.kind === 'lent' ? d.balance : -d.balance;
      if (d.kind === 'lent') lentCents += d.balance;
      else owedCents += d.balance;
      debtNet += signed;
      return { name: d.name, kind: d.kind, owner: d.owner,
        tag: (d.kind === 'lent' ? '借出' : '借入') + ' · ' + d.owner,
        balance: (d.kind === 'owed' ? '−' : '') + cash(d.balance) };
    });
    liveTotal += jointCents + providentCents + debtNet;
    const hasLive = jointRows.length > 0 || providentRows.length > 0 || memberLive.length > 0 || debtRows.length > 0;
    const liveParts = [];
    if (jointRows.length) liveParts.push('共同 ' + cash(jointCents));
    if (providentRows.length) liveParts.push('公积金 ' + cash(providentCents));
    for (const g of memberLive) liveParts.push(g.owner + ' ' + g.total);
    if (debtRows.length) liveParts.push('外债 ' + cash(debtNet));
    const pieItems = [
      { name: '共同储蓄', cents: jointRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'blue' },
      { name: '公积金', cents: providentRows.reduce((n, x) => n + Math.max(0, x.cents), 0), tone: 'apricot' },
      ...memberLive.map((g, i) => ({
        name: g.owner + '个人',
        cents: g.rows.reduce((n, x) => n + Math.max(0, x.cents), 0),
        tone: i === 0 ? 'mint' : 'rose',
      })),
      { name: '借出待收', cents: lentCents, tone: 'violet' },
    ];
    const negAccounts = [...jointRows, ...providentRows, ...memberLive.flatMap(g => g.rows)]
      .reduce((n, x) => n - Math.min(0, x.cents), 0);
    const totalDebt = negAccounts + owedCents;
    const familyPie = assetPie.buildSlices(pieItems);
    const pieNote = familyPie.slices.length && totalDebt ? '按正资产 ' + familyPie.totalText + ' 计算占比，另含负债 ' + cash(totalDebt) : '';
    this.familyPieSlices = familyPie.slices;
    const pieVersion = this.familyPieVersion = (this.familyPieVersion || 0) + 1;
    this.setData({
      liveFunds: hasLive ? { total: cash(liveTotal), summary: liveParts.join(' · '),
        jointTotal: cash(jointCents), jointRows,
        providentTotal: cash(providentCents), providentRows,
        members: memberLive,
        debtTotal: cash(debtNet), debtRows,
        pie: familyPie.slices.length ? familyPie : null, pieNote } : null,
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
    });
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
