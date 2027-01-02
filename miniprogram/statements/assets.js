const store=require('../lib/store'),ui=require('../lib/ui'),finance=require('../lib/finance-tools');
const assetPie=require('../lib/asset-pie');
const calcHost=require('../lib/calc-host');
const nav=require('../lib/nav');
const {cash,recordText}=require('../lib/ledger-view'),{CashPlan}=require('../lib/engine');
const channels=['','wechat','alipay','bank','cash'];
const accountKinds=[
  {label:'微信',channel:'wechat',credit:false,preset:'微信',hint:'微信',joint:false},
  {label:'支付宝',channel:'alipay',credit:false,preset:'支付宝',hint:'支付宝',joint:false},
  {label:'储蓄卡',channel:'bank',credit:false,preset:'',hint:'如招商银行、工资卡',joint:false},
  {label:'信用卡',channel:'bank',credit:true,preset:'',hint:'如招行信用卡',joint:false},
  {label:'余额宝',channel:'',credit:false,preset:'余额宝',hint:'余额宝',joint:false},
  {label:'小荷包',channel:'',credit:false,preset:'小荷包',hint:'如小荷包、共同存款',joint:false},
  {label:'现金',channel:'cash',credit:false,preset:'现金',hint:'现金',joint:false},
  {label:'公积金',channel:'',credit:false,preset:'公积金',hint:'如上海公积金、北京公积金',joint:false,group:'provident'},
  {label:'其他账户',channel:'',credit:false,preset:'',hint:'如券商、定期存款',joint:false},
];
function inferKind(a){
  if(!a)return 0;
  if(a.credit)return 3;
  if(a.channel==='wechat')return 0;
  if(a.channel==='alipay')return 1;
  if(a.channel==='bank')return 2;
  if(a.channel==='cash')return 6;
  if(a.group==='provident'||/公积金/.test(a.name))return 7;
  if(/余额宝/.test(a.name))return 4;
  if(/小荷包/.test(a.name))return 5;
  return 8;
}
function cents(raw,optional=false){
  const value=String(raw??'').trim();
  if(!value&&optional)return 0;
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(value)||(!optional&&!Number(value)))throw new Error('请输入有效金额，最多两位小数。');
  return Math.round(Number(value)*100);
}
Page({
  closeSwipe:require('../lib/swipe').closeSwipe,
  ...calcHost,
  data:{channelNames:['不自动匹配','微信','支付宝','银行卡','现金'],kindNames:accountKinds.map(k=>k.label),kindIndex:0,nameHint:accountKinds[0].hint,
    busy:false,error:'',mode:'',parts:[],selected:0,joint:false,exclude:false,hasFamily:false,
    switchColor:require('../lib/theme').primary,showChart:false,collapsedGroups:{},
    calcOpen:false,calcLabel:'',calcUnit:'¥',calcValue:'',calcAllowZero:true,backGuard:false,
    assetPie:null,assetPieNote:'',balanceHint:'',
    dailyAccounts:[],savingsAccounts:[],providentAccounts:[],dailyTotal:'',savingsTotal:'',providentTotal:'',
    activeDebts:[],settledDebts:[],showSettledDebts:false,lentTotal:'',owedTotal:'',hasDebts:false,
    debtId:'',debtKind:'lent',debtName:'',debtAmount:'',debtNote:'',debtJoint:true,debtExclude:false,debtDay:'',
    debtDetail:null,debtEvents:[],debtEventKind:'repay',debtEventAmount:'',debtEventDay:'',debtEventAccount:0,debtEventNote:'',
    calibrateActual:'',calibrateMode:'silent',calibrateDiff:'',calibrateNow:'',
    types:['普通账户','信用卡'],expenseModes:['不报销','待报销','部分到账','全部到账'],showMissingList:false,showMore:false},
  async onLoad(options={}){
    this.scope=store.agentScope();
    const today=CashPlan.today();
    this.month=CashPlan.validDay(options.month+'-01')&&options.month<=today.slice(0,7)?options.month:today.slice(0,7);
    this.key=options.key?decodeURIComponent(options.key):'';
    if(this.key)wx.setNavigationBarTitle({title:'流水分配'});
    try{
      await store.ensureOnline();await store.waitForBills();
      if(this.scope!==store.agentScope())throw new Error('账本已切换，请重新打开。');
      this.render();
    }catch(e){this.setData({error:e.message})}
  },
  onShow(){
    if(this.data.ready&&!this.data.mode&&!this.data.busy&&this.scope===store.agentScope())this.render();
  },
  onHide(){this.chartVersion=(this.chartVersion||0)+1;},
  syncBackGuard(){
    const inSub = !!this.data.calcOpen || (!!this.data.mode && !this.key);
    nav.syncBackGuard(this, inSub);
  },
  handleBack(){
    if(this.data.calcOpen){
      this.setData({calcOpen:false});
      nav.rearmBackGuard(this, !!this.data.mode && !this.key);
      return;
    }
    if(this.data.mode==='debtEvent'){
      this.backToDebt();
      nav.rearmBackGuard(this, true);
      return;
    }
    if(this.data.mode==='debt' && this.data.debtId && this.data.debtDetail){
      this.setData({mode:'debtDetail',error:''});
      nav.rearmBackGuard(this, true);
      return;
    }
    if(this.data.mode && !this.key){
      this.close();
      nav.rearmBackGuard(this, false);
    }
  },
  toggleGroup(e){
    this.closeSwipe();
    const key=e.currentTarget.dataset.group;
    if(!key)return;
    const next={...(this.data.collapsedGroups||{}),[key]:!this.data.collapsedGroups?.[key]};
    this.setData({collapsedGroups:next});
  },
  paintAssetPie(version){
    const slices=this.pieSlices;
    if(!this.data.showChart||!wx.createSelectorQuery||!slices?.length||version!==this.chartVersion)return;
    wx.createSelectorQuery().in(this).select('#assetPie').fields({node:true,size:true},box=>{
      if(!box?.node||!box.width||version!==this.chartVersion)return;
      assetPie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio||2,slices,'资产占比',slices.length+' 项');
    }).exec();
  },
  render(){
    this.closeSwipe();
    const book=store.notebook();
    this.revision=book.revision;
    const tools=book.tools||{},today=CashPlan.today();
    const rows=store.checkedLedger().rows;
    const month=this.month;
    const report=finance.snapshot(tools,rows,month,today);
    const {list,debts,lent,owed,total,unassigned,day,missing,earlier,prior,deposit,debt,excludedCount}=report;
    this.accounts=list;
    this.debts=debts;
    this.token=store.importToken();
    this.missing=missing.slice().sort((a,b)=>b.date.localeCompare(a.date));
    const names=list.map(x=>x.name);
    const accounts=list.map(a=>{
      const kind=accountKinds[inferKind(a)].label;
      const parts=kind===a.name?[]:[kind];
      const netOut=a.expense-a.refund;
      if(a.income)parts.push('收 '+cash(a.income));
      if(netOut>0)parts.push('支 '+cash(netOut));
      else if(netOut<0)parts.push('退 '+cash(-netOut));
      if(a.incoming||a.outgoing)parts.push('周转 '+cash(a.incoming-a.outgoing));
      const check=a.check==null||a.asOf>day?'':a.asOf+' · '+(a.check===a.atCheck?'已对平':'差额 '+cash(a.check-a.atCheck));
      const daily=finance.isDailyAccount(a),provident=finance.isProvidentAccount(a);
      return {id:a.id,name:a.name,value:cash(a.balance),cents:a.balance,credit:a.credit,joint:!!a.joint,exclude:!!a.exclude,day:a.day,
        daily,provident,meta:parts.join(' · '),check,initial:Array.from(a.name)[0],
        tone:provident?'apricot':a.channel==='wechat'?'mint':a.channel==='alipay'?'blue':daily?'indigo':'teal'};
    });
    const dailyAccounts=accounts.filter(a=>a.daily);
    const providentAccounts=accounts.filter(a=>!a.daily&&a.provident);
    const savingsAccounts=accounts.filter(a=>!a.daily&&!a.provident);
    const sumIncluded=arr=>arr.reduce((n,a)=>a.exclude?n:n+a.cents,0);
    const dailySum=sumIncluded(dailyAccounts);
    const savingsSum=sumIncluded(savingsAccounts);
    const providentSum=sumIncluded(providentAccounts);
    const formatDebt=d=>{
      const tags=[d.kind==='lent'?'借出待收':'借入待还'];
      if(d.note)tags.push(d.note);
      return {id:d.id,name:d.name,kind:d.kind,joint:false,exclude:!!d.exclude,note:d.note||'',
        balance:d.balance,value:(d.kind==='owed'&&d.balance>0?'−':'')+cash(d.balance),
        meta:tags.join(' · '),settled:d.balance===0,initial:d.kind==='lent'?'出':'入',tone:d.kind==='lent'?'violet':'rose'};
    };
    const activeDebts=debts.filter(d=>d.balance>0).map(formatDebt);
    const settledDebts=debts.filter(d=>d.balance===0).map(formatDebt);
    const summaryParts=[];
    if(dailyAccounts.some(a=>!a.exclude))summaryParts.push('流动 '+cash(dailySum));
    if(savingsAccounts.some(a=>!a.exclude))summaryParts.push('储蓄 '+cash(savingsSum));
    if(providentAccounts.some(a=>!a.exclude))summaryParts.push('公积金 '+cash(providentSum));
    if(lent)summaryParts.push('借出 '+cash(lent));
    if(debt)summaryParts.push('负债 '+cash(debt));
    if(excludedCount)summaryParts.push('另有 '+excludedCount+' 项不计入');
    const chartRaw=[
      {name:'储蓄',cents:savingsAccounts.reduce((n,a)=>a.exclude?n:n+Math.max(0,a.cents),0),tone:'blue'},
      {name:'公积金',cents:providentAccounts.reduce((n,a)=>a.exclude?n:n+Math.max(0,a.cents),0),tone:'apricot'},
      {name:'日常流动',cents:dailyAccounts.reduce((n,a)=>a.exclude?n:n+Math.max(0,a.cents),0),tone:'mint'},
      {name:'借出',cents:lent,tone:'violet'},
    ];
    const pie=assetPie.buildSlices(chartRaw);
    const {tones}=require('../lib/accents');
    const posGross=chartRaw.reduce((n,x)=>n+Math.max(0,x.cents),0);
    const assetSegments=posGross>0?chartRaw.filter(x=>x.cents>0).map(x=>{
      const rawPct=x.cents*100/posGross;
      return {
        name:x.name,color:tones[x.tone].mark,
        pct:Math.max(4,Math.round(rawPct)),
        share:(rawPct<1?'<1':Math.round(rawPct))+'%',
      };
    }):[];
    this.pieSlices=pie.slices;
    const chartVersion=this.chartVersion=(this.chartVersion||0)+1;
    const assetPieNote=pie.slices.length&&debt?'按正资产 '+pie.totalText+' 计算占比，另含负债 '+cash(debt):'';
    this.setData({month,dayEnd:day,deposit:cash(deposit),debt:cash(debt),grossAssets:cash(total+debt),excludedCount,prior,
      heroSummary:summaryParts.join(' · ')||('存款 '+cash(deposit)),
      assetPie:pie.slices.length?pie:null,assetPieNote,assetSegments,
      dailyAccounts,savingsAccounts,providentAccounts,
      dailyTotal:cash(dailySum),savingsTotal:cash(savingsSum),providentTotal:cash(providentSum),
      activeDebts,settledDebts,hasDebts:debts.length>0,
      lentTotal:lent?cash(lent):'',owedTotal:owed?cash(owed):'',
      earlier,earlierMonth:earlier?report.pending.filter(r=>!r.date.startsWith(month)).map(r=>r.date.slice(0,7)).sort().pop():'',
      missingCount:missing.length,showMissingList:this.data.showMissingList&&missing.length>0},()=>{
        if(!this.data.mode&&pie.slices.length)this.paintAssetPie(chartVersion);
      });
    this.showMissing();
    const pending=[];
    let due=0;
    for(const r of rows){
      const x=finance.expense(tools,r);
      if(r.reportKind!=='expense'||!x||x.reimbursed<0)continue;
      const amount=Math.max(0,r.cents-(r.returnedCents||0)-x.reimbursed);
      if(amount){due+=amount;pending.push({key:r.key,...recordText(r),day:r.date,value:cash(amount)})}
    }
    this.setData({today,ready:true,accounts,names,pending,due:cash(due),total:cash(total),unassigned,
      hasFamily:!!store.familyLink(),
      debtAccountNames:['不关联账户',...names],
      accountNames:['按支付方式',...names],rules:Object.entries(tools.rules||{}).map(([id,x])=>({id,name:x.merchant,path:x.tag.slice(2)}))});
    if(this.data.mode==='debtDetail'&&this.data.debtId){
      const current=debts.find(d=>d.id===this.data.debtId);
      if(current)this.paintDebtDetail(current);
      else this.setData({mode:'',debtDetail:null});
    }
    if(!this.key)return;
    const row=this.row=rows.find(r=>r.key===this.key);
    if(!row)throw new Error('流水已变更，请返回重新打开。');
    if(row.manualId&&Object.values(tools.moves||{}).some(m=>m.feeId===row.manualId))
      throw Error('手续费与周转绑定，请在记账流水中点开对应周转修改或撤销。');
    const x=finance.expense(tools,row),v=x?.reimbursed??-1;
    const selected=list.findIndex(a=>a.id===(tools.bindings?.[finance.ref(row)]||tools.bindings?.[row.key]))+1;
    this.setData({mode:'assign',isExpense:row.reportKind==='expense',...recordText(row),
      value:cash(row.cents),selected,parts:(x?.parts||[]).map(p=>({name:p.name,amount:String(p.cents/100)})),
      expenseMode:v<0?0:v===0?1:v===x.total?3:2,received:v>0?String(v/100):''});
    this.remaining();
  },
  toggleMissing(){this.setData({showMissingList:!this.data.showMissingList})},
  toggleMore(){this.setData({showMore:!this.data.showMore})},
  toggleSettledDebts(){this.setData({showSettledDebts:!this.data.showSettledDebts})},
  toggleChart(){
    const version=++this.chartVersion;
    this.setData({showChart:!this.data.showChart},()=>this.paintAssetPie(version));
  },
  openFund(e){
    if(this.data.busy)return;
    return e.currentTarget.dataset.field==='debts'?this.openDebt(e):this.add(e);
  },
  toggleFund(e){
    const {field,id}=e.currentTarget.dataset;
    if(this.data.busy||this.data.mode||!['accounts','debts'].includes(field))return;
    const item=(field==='debts'?this.debts:this.accounts).find(r=>r.id===id);
    if(!item)return;
    return this.commit(book=>{
      const record=book.tools?.[field]?.[id];
      if(!record)throw Error('该项已变更，请刷新。');
      // Only change inclusion. The selected month may show a historical balance.
      if(item.exclude)delete record.exclude;
      else record.exclude=true;
    },undefined,()=>ui.toast(item.exclude?'已计入净资产':'已从净资产中排除'),true);
  },
  openAddMenu(){
    wx.showActionSheet({itemList:['添加日常/储蓄账户','添加公积金账户','记一笔外债（借出/借入）'],success:({tapIndex})=>{
      if(tapIndex===0)this.add({currentTarget:{dataset:{}}});
      else if(tapIndex===1)this.add({currentTarget:{dataset:{tier:'provident'}}});
      else this.addDebt();
    }});
  },
  showMissing(e){
    const limit=e?(this.data.limit||0)+30:30;
    const missing=this.missing.slice(0,limit).map(r=>({key:r.key,day:r.date,
      ...recordText(r),source:require('../lib/reconcile').sourceName(r),
      value:require('../lib/journal').kinds[r.reportKind]+' '+cash(r.cents)}));
    this.setData({missing,limit});
  },
  changeMonth(e){
    this.month=e.detail?.value||this.data.earlierMonth;
    this.setData({error:''});
    this.render();
  },
  assign(e){
    const row=this.missing[e.currentTarget.dataset.index],a=this.accounts[Number(e.detail.value)];
    return this.commit(book=>{
      if(!row||!a||a.day>row.date)throw Error('该账户的起算日晚于这笔流水，请调整日期。');
      finance.set(book,'bindings',finance.ref(row),a.id);
    });
  },
  field(e){
    const k=e.currentTarget.dataset.field;
    this.setData({[k]:e.detail.value,error:''});
    if(k.startsWith('parts['))this.remaining();
  },
  select(e){this.setData({[e.currentTarget.dataset.field]:Number(e.detail.value),error:''})},
  selectKind(e){
    const idx=Number(e.detail.value);
    const kind=accountKinds[idx];
    if(!kind)return;
    const prev=accountKinds[this.data.kindIndex];
    const current=this.data.name.trim();
    const shouldReplace=!this.data.id&&(!current||current===prev?.preset);
    this.setData({
      kindIndex:idx,
      nameHint:kind.hint,
      type:kind.credit?1:0,
      channel:channels.indexOf(kind.channel),
      ...(!this.data.id&&{joint:!!kind.joint}),
      ...(shouldReplace&&{name:kind.preset}),
      error:'',
    });
  },
  toggleJoint(){this.setData({joint:!this.data.joint})},
  toggleExclude(e){
    const included=e?.detail?.value!=null?!!e.detail.value:this.data.exclude;
    this.setData({exclude:!included});
  },
  add(e){
    const ds=e?.currentTarget?.dataset||{};
    const a=this.accounts.find(x=>x.id===ds.id);
    const hasCheck=a?.check!=null;
    let kindIndex;
    if(a){
      kindIndex=inferKind(a);
    }else if(ds.tier==='provident'){
      kindIndex=7;
    }else if(ds.tier==='savings'){
      const used=new Set(this.accounts.map(x=>x.name));
      kindIndex=[4,5,8].find(i=>!accountKinds[i].preset||!used.has(accountKinds[i].preset))??4;
    }else{
      const used=new Set(this.accounts.map(x=>x.name));
      kindIndex=accountKinds.findIndex(k=>k.preset&&!used.has(k.preset));
      if(kindIndex<0)kindIndex=2;
    }
    const kind=accountKinds[kindIndex];
    const current=a?finance.balances(store.notebook().tools,store.checkedLedger().rows,this.data.today)
      .list.find(x=>x.id===a.id)?.balance:null;
    const isCredit=a?!!a.credit:!!kind.credit;
    const opposite=a?current*(isCredit?-1:1)<0:false;
    this.editBaseBalance=current;
    this.setData({mode:'account',holding:!!a?.holding,detach:false,id:a?.id||'',
      kindIndex,nameHint:kind.hint,joint:a?!!a.joint:!!kind.joint,exclude:!!a?.exclude,
      currentValue:current==null?'':cash(current),balanceHint:'',
      name:a?a.name:kind.preset,day:a?.day||'2000-01-01',
      currentMode:true,opposite,opening:a?String(Math.abs(current)/100):'',
      type:isCredit?1:0,
      channel:a?channels.indexOf(a.channel):channels.indexOf(kind.channel),
      asOf:a?.asOf||this.data.today,statement:hasCheck?String(Math.abs(a.check)/100):'',
      showMore:false,error:''});
    this.syncBackGuard();
  },
  balanceInput(e){
    const raw=e.detail.value;
    let balanceHint='';
    if(this.data.id&&this.editBaseBalance!=null){
      try{
        const sign=this.data.type?-1:1;
        const target=sign*cents(raw,true);
        const delta=target-this.editBaseBalance;
        if(delta!==0){
          balanceHint=(delta>0?'比账本计算多出 ':'比账本计算少了 ')+cash(Math.abs(delta))+'，保存后将直接对齐为 '+cash(target)+'（不计入收支）';
        }
      }catch{balanceHint='请输入有效金额，最多两位小数';}
    }
    this.setData({opening:raw,opposite:false,balanceHint,error:''});
  },
  // ---- Debt (外债 / 借还) ----
  addDebt(e){
    const id=e?.currentTarget?.dataset?.id||'';
    const d=id?this.debts.find(x=>x.id===id):null;
    this.setData({
      mode:'debt',debtId:d?.id||'',debtKind:d?.kind||'lent',
      debtName:d?.name||'',debtAmount:d?String(d.opening/100):'',
      debtNote:d?.note||'',debtJoint:false,debtExclude:!!d?.exclude,
      debtDay:d?.day||this.data.today,
      error:'',
    });
    this.syncBackGuard();
  },
  setDebtKind(e){this.setData({debtKind:e.currentTarget.dataset.kind,error:''})},
  toggleDebtJoint(){this.setData({debtJoint:!this.data.debtJoint})},
  toggleDebtExclude(e){
    const included=e?.detail?.value!=null?!!e.detail.value:this.data.debtExclude;
    this.setData({debtExclude:!included});
  },
  openDebt(e){
    const d=this.debts.find(x=>x.id===e.currentTarget.dataset.id);
    if(!d)return;
    this.paintDebtDetail(d);
    this.setData({mode:'debtDetail',debtId:d.id,error:''});
    this.syncBackGuard();
  },
  paintDebtDetail(d){
    const byId=new Map(this.accounts.map(a=>[a.id,a.name]));
    const events=(d.events||[]).slice().reverse().map(ev=>({
      id:ev.id,day:ev.day,kind:ev.kind,
      label:(ev.kind==='repay'?'还款':'追加'+(d.kind==='lent'?'借出':'借入'))+(ev.account?' · '+(byId.get(ev.account)||'账户'):''),
      note:ev.note||'',
      amount:(ev.kind==='repay'?'−':'+')+cash(ev.cents),
    }));
    this.setData({
      debtDetail:{id:d.id,name:d.name,kind:d.kind,joint:!!d.joint,exclude:!!d.exclude,note:d.note||'',day:d.day,
        opening:d.opening?cash(d.opening):'',balance:d.balance,value:cash(d.balance),settled:d.balance===0},
      debtEvents:events,
    });
  },
  editDebt(){
    if(!this.data.debtId)return;
    this.addDebt({currentTarget:{dataset:{id:this.data.debtId}}});
  },
  saveDebt(){
    const {debtId,debtKind,debtAmount,debtNote,debtExclude,debtDay,today}=this.data;
    const name=this.data.debtName.trim();
    if(!name||name.length>32)return this.setData({error:'请填写对方姓名或简称，最多 32 个字。'});
    if(debtDay>today)return this.setData({error:'日期不能晚于今天。'});
    let amountCents;
    try{amountCents=cents(debtAmount,!!debtId)}catch(e){return this.setData({error:e.message})}
    const id=debtId||ui.id();
    return this.commit(book=>{
      const existing=debtId?book.tools?.debts?.[id]:null;
      if(debtId&&!existing)throw Error('这笔外债已变更，请刷新。');
      let record;
      if(existing){
        const net=(existing.events||[]).reduce((n,ev)=>n+(ev.kind==='more'?ev.cents:-ev.cents),0);
        if(amountCents+net<0)throw Error('初始金额不能小于已还款差额。');
        record={...existing,name,kind:existing.events?.length?existing.kind:debtKind,opening:amountCents,
          note:debtNote.trim()};
        delete record.joint;
        if(debtExclude)record.exclude=true;else delete record.exclude;
      }else{
        record={name,kind:debtKind,opening:amountCents,day:debtDay,note:debtNote.trim(),...(debtExclude&&{exclude:true})};
      }
      finance.set(book,'debts',id,record);
    },undefined,()=>ui.toast(debtId?'已保存修改':'已记录外债'));
  },
  openDebtEvent(e){
    const kind=e.currentTarget.dataset.kind;
    const d=this.debts.find(x=>x.id===this.data.debtId);
    if(!d)return;
    this.setData({
      mode:'debtEvent',
      debtEventKind:kind,
      debtEventAmount:kind==='repay'&&d.balance>0?String(d.balance/100):'',
      debtEventDay:this.data.today,
      debtEventAccount:0,
      debtEventNote:'',
      error:'',
    });
    this.syncBackGuard();
  },
  backToDebt(){this.setData({mode:'debtDetail',error:''});this.syncBackGuard();},
  saveDebtEvent(){
    const {debtId,debtEventKind,debtEventAmount,debtEventDay,debtEventAccount,debtEventNote,today}=this.data;
    const d=this.debts.find(x=>x.id===debtId);
    if(!d)return;
    if(debtEventDay>today||debtEventDay<d.day)return this.setData({error:'日期须在外债起算日至今天之间。'});
    let value;
    try{value=cents(debtEventAmount,false)}catch(e){return this.setData({error:e.message})}
    if(debtEventKind==='repay'&&value>d.balance)return this.setData({error:'还款金额不能超过剩余金额 '+cash(d.balance)+'。'});
    const acc=debtEventAccount>0?this.accounts[debtEventAccount-1]:null;
    if(acc&&acc.day>debtEventDay)return this.setData({error:'所选账户的起算日晚于该日期，请调整日期或选「不关联账户」。'});
    return this.commit(book=>{
      const current=book.tools?.debts?.[debtId];
      if(!current)throw Error('这笔外债已变更，请刷新。');
      const events=[...(current.events||[]),{id:ui.id(),day:debtEventDay,kind:debtEventKind,cents:value,
        ...(acc&&{account:acc.id}),...(debtEventNote.trim()&&{note:debtEventNote.trim()})}];
      finance.set(book,'debts',debtId,{...current,events});
    },undefined,()=>{
      this.setData({mode:'debtDetail'});
      ui.toast(debtEventKind==='repay'?'已记还款':'已记追加');
    },true);
  },
  async undoDebtEvent(e){
    const evId=e.currentTarget.dataset.id,debtId=this.data.debtId;
    if(!await ui.confirm('撤销这条记录？','外债剩余金额和关联账户余额将同步恢复。','撤销'))return;
    return this.commit(book=>{
      const current=book.tools?.debts?.[debtId];
      if(!current)throw Error('这笔外债已变更，请刷新。');
      const events=(current.events||[]).filter(ev=>ev.id!==evId);
      const remain=events.reduce((n,ev)=>n+(ev.kind==='more'?ev.cents:-ev.cents),current.opening);
      if(remain<0)throw Error('撤销后剩余金额为负，请先撤销后续还款记录。');
      const next={...current,events};
      if(!events.length)delete next.events;
      finance.set(book,'debts',debtId,next);
    },undefined,()=>ui.toast('已撤销'),true);
  },
  async removeDebt(debtId=this.data.debtId){
    if(this.data.busy)return;
    const d=this.debts.find(x=>x.id===debtId);
    if(!d)return;
    if(!await ui.confirm('删除这笔外债？','「'+d.name+'」'+(d.kind==='lent'?'借出':'借入')+'，登记于 '+d.day+'。将一并删除关联的借还记录，重新计算净资产与账户余额，无法撤销。','删除'))return;
    return this.commit(book=>{
      finance.set(book,'debts',debtId,null);
    },undefined,()=>ui.toast('已删除外债'));
  },
  // ---- Account & Calibrate ----
  viewActivity(){
    if(!this.data.id)return;
    wx.navigateTo({url:'/statements/index?kind=fund&month='+this.month+'&key='+encodeURIComponent(this.data.id)});
  },
  startCalibrate(){
    const a=this.accounts.find(x=>x.id===this.data.id);
    if(!a)return;
    const live=finance.balances(store.notebook().tools,store.checkedLedger().rows,this.data.today)
      .list.find(x=>x.id===a.id);
    const current=live?live.balance:a.balance;
    this.calibrateBase=current;
    this.calibrateAccount=a;
    this.setData({
      mode:'calibrate',
      calibrateNow:cash(current),
      calibrateActual:String(Math.abs(current)/100),
      calibrateMode:'silent',
      calibrateDiff:'金额一致，无需校准',
      error:'',
    });
    this.syncBackGuard();
  },
  calibrateInput(e){
    const raw=e.detail.value;
    let diff='';
    try{
      if(raw.trim()!==''){
        const sign=this.calibrateAccount?.credit?-1:1;
        const target=sign*cents(raw,true);
        const delta=target-this.calibrateBase;
        diff=delta===0?'金额一致，无需校准':(delta>0?'多出 +':'少了 ')+cash(delta);
      }
    }catch{diff='请输入有效金额'}
    this.setData({calibrateActual:raw,calibrateDiff:diff,error:''});
  },
  setCalibrateMode(e){
    this.setData({calibrateMode:e.currentTarget.dataset.mode,error:''});
  },
  saveCalibrate(){
    const a=this.calibrateAccount;
    if(!a)return;
    const today=this.data.today;
    const raw=String(this.data.calibrateActual??'').trim();
    if(!raw)return this.setData({error:'请输入当前实际余额，为零请填 0。'});
    let target;
    try{target=(a.credit?-1:1)*cents(raw,true)}catch(e){return this.setData({error:e.message})}
    const delta=target-this.calibrateBase;
    if(delta===0){
      ui.toast('余额已一致');
      return this.close();
    }
    const mode=this.data.calibrateMode;
    return this.commit(book=>{
      if(mode==='record'){
        const rowId='m'+ui.id();
        const kind=delta<0?'expense':'income';
        book.rows.push({id:rowId,date:today,kind,cents:Math.abs(delta),note:'余额校准差额',
          category:'其他',channel:a.channel||'any'});
        finance.set(book,'bindings','manual:'+rowId,a.id);
        const catalog=book.catalog||(book.catalog=require('../lib/journal').emptyCatalog());
        catalog.tags['manual:'+rowId]=kind==='expense'?'e:日常':'i:其他收入';
      }else{
        if(a.day>today)throw Error('该账户起算日晚于今天，请先调整起算日。');
        finance.set(book,'adjusts',ui.id(),{day:today,account:a.id,delta});
      }
    },undefined,()=>ui.toast(mode==='record'?'已记差额并校准':'已校准余额'));
  },
  toggleBasis(){
    const currentMode=!this.data.currentMode;
    const a=this.accounts.find(x=>x.id===this.data.id);
    const value=a&&(currentMode?finance.balances(store.notebook().tools,store.checkedLedger().rows,this.data.today)
      .list.find(x=>x.id===a.id)?.balance:a.opening);
    this.setData({currentMode,opening:value==null?'':String(Math.abs(value)/100),opposite:value*(this.data.type?-1:1)<0});
  },
  detach(){this.setData({detach:!this.data.detach})},
  toggleSign(){this.setData({opposite:!this.data.opposite})},
  close(){
    const chartVersion=this.chartVersion=(this.chartVersion||0)+1;
    this.setData({mode:'',error:''},()=>{
      if(this.pieSlices?.length)this.paintAssetPie(chartVersion);
    });
    this.syncBackGuard();
  },
  async commit(change,family,after,stay=false){
    if(this.data.busy)return;
    this.setData({busy:true,error:''});
    try{
      if(this.token!==store.importToken())throw Error('资金记录已变化，请重新打开。');
      await store.updateJournal(change,this.revision,this.scope,family);
      after?.();
      if(this.key)return wx.navigateBack();
      this.getOpenerEventChannel?.()?.emit?.('fundsChanged',{before:this.revision,revision:store.notebook().revision});
      if(!stay)this.close();
      this.render();
    }catch(e){this.setData({error:e.message})}
    finally{this.setData({busy:false})}
  },
  saveAccount(){
    const {day,opening,channel,type,statement,asOf,today}=this.data;
    const name=this.data.name.trim(),id=this.data.id||ui.id();
    return this.commit(book=>{
      if(!name||name.length>20||day>today||Object.entries(book.tools?.accounts||{}).some(([k,a])=>k!==id&&a.name===name))
        throw new Error('请核对账户名和起算日期，同名账户只能建立一次。');
      if(statement!==''&&(asOf>today||asOf<day))throw new Error('请检查对账日期。');
      if(this.data.id&&day>book.tools.accounts[id].day){
        const affected=store.checkedLedger().rows.some(r=>finance.explicit(book.tools,r)===id&&r.date<day)
          ||Object.values(book.tools?.adjusts||{}).some(x=>x.account===id&&x.day<day)
          ||Object.values(book.tools?.debts||{}).some(d=>(d.events||[]).some(ev=>ev.account===id&&ev.day<day));
        if(affected)throw Error('起算日之后才能关联流水或记录，请先核对较早的记录。');
      }
      const sign=type?-1:1;
      const amount=sign*(this.data.opposite?-1:1)*cents(opening,true);
      const holding=!this.data.detach&&book.tools?.accounts?.[id]?.holding;
      if(holding&&!!type!==!!book.tools.accounts[id].credit)throw Error('更换账户类型前请先解除家庭资产关联。');
      const group=accountKinds[this.data.kindIndex]?.group||'';
      const account={...(holding&&{holding}),name,opening:amount,channel:channels[channel],credit:!!type,
        ...(group&&{group}),...(this.data.exclude&&{exclude:true}),day,
        ...(statement!==''&&{check:sign*cents(statement,true),asOf})};
      finance.set(book,'accounts',id,account);
      // Back out all posted activity so today's balance equals the entered real balance,
      // and any future new or edited bills calculate automatically on top of it.
      if(this.data.currentMode){
        const report=finance.balances(book.tools,store.checkedLedger().rows,today);
        account.opening+=amount-report.list.find(x=>x.id===id).balance;
      }
    });
  },
  async remove(e){
    if(this.data.busy)return;
    const {field,id}=e.currentTarget.dataset;
    if(field==='debts')return this.removeDebt(id);
    if(!['rules','accounts'].includes(field))return;
    const account=field==='accounts'&&this.accounts.find(a=>a.id===id);
    if(field==='accounts'&&!account)return;
    if(account){
      if(!await ui.confirm('删除账户？','将删除「'+account.name+'」及其余额校准记录，重新计算净资产。原始流水保留。','删除'))return;
    }else if(!await ui.confirm('确认移除？','将重新计算统计，原始流水保留。','移除'))return;
    return this.commit(book=>{
      if(field==='accounts'){
        if(Object.values(book.tools.bindings||{}).includes(id)||
          Object.values(book.tools.moves||{}).some(x=>[x.from,x.to].includes(id))||
          Object.values(book.tools.debts||{}).some(d=>(d.events||[]).some(ev=>ev.account===id)))
          throw new Error('该账户仍有关联的周转、外债或流水，请先解除关联。');
        for(const [k,adj] of Object.entries(book.tools.adjusts||{}))if(adj.account===id)delete book.tools.adjusts[k];
      }
      finance.set(book,field,id,null);
    },undefined,()=>ui.toast(account?'已删除账户':'已移除规则'));
  },
  choosePart(e){
    const index=e.currentTarget.dataset.i;
    require('../lib/classification').open('expense',this.data.parts[index]?.name||'',name=>{
      if(!name)return;
      const parts=this.data.parts.slice();
      if(index==null)parts.push({name,amount:''});else parts[index]={...parts[index],name};
      this.setData({parts});this.remaining();
    },({before,revision})=>{if(before===this.revision){this.revision=revision;this.token=store.importToken()}});
  },
  dropPart(e){
    const parts=this.data.parts.slice();parts.splice(e.currentTarget.dataset.i,1);
    this.setData({parts});this.remaining();
  },
  remaining(){
    const sum=this.data.parts.reduce((n,p)=>n+Math.round((Number(p.amount)||0)*100),0);
    this.setData({left:cash(this.row.cents-sum)});
  },
  saveAllocation(){
    return this.commit(book=>{
      const row=this.row,key=finance.ref(row);
      const {selected,parts,expenseMode,received}=this.data;
      const binding=this.accounts[selected-1];
      if(binding&&binding.day>row.date)throw new Error('请选择起算日期早于或等于流水日期的账户。');
      if(key!==row.key){
        finance.set(book,'bindings',row.key,null);
        finance.set(book,'expenses',row.key,null);
      }
      finance.set(book,'bindings',key,binding?.id);
      if(row.reportKind!=='expense')return;
      const values=parts.map(p=>({name:p.name,cents:cents(p.amount)}));
      if(values.length&&(values.length<2||values.reduce((n,x)=>n+x.cents,0)!==row.cents))
        throw new Error('请至少拆成两项，合计须等于原金额。');
      const amount=expenseMode===2?cents(received):[-1,0,0,row.cents][expenseMode];
      if(amount>row.cents)throw new Error('报销不能超过原金额。');
      finance.set(book,'expenses',key,values.length||amount>=0?{parts:values,reimbursed:amount,total:row.cents}:null);
    });
  },
  review(e){this.key=e.currentTarget.dataset.key;this.render()}
});
