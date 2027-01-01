const store=require('../lib/store'),ui=require('../lib/ui'),finance=require('../lib/finance-tools');
const {cash}=require('../lib/ledger-view'),{CashPlan}=require('../lib/engine');
const channels=['','wechat','alipay','bank','cash'];
function cents(raw,optional=false){
  const value=String(raw??'').trim();
  if(!value&&optional)return 0;
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(value)||(!optional&&!Number(value)))throw new Error('请输入有效金额，最多两位小数。');
  return Math.round(Number(value)*100);
}
Page({
  data:{channelNames:['逐笔指定','微信','支付宝','银行卡','现金'],busy:false,error:'',mode:'',parts:[],selected:0,
    types:['普通账户','信用卡'],expenseModes:['不报销','待报销','部分到账','全部到账']},
  async onLoad(options={}){
    this.scope=store.agentScope();
    const today=CashPlan.today();
    this.month=CashPlan.validDay(options.month+'-01')&&options.month<=today.slice(0,7)?options.month:today.slice(0,7);
    this.requestedDay=CashPlan.validDay(options.day||'')&&options.day.startsWith(this.month)?options.day:'';
    this.key=options.key?decodeURIComponent(options.key):'';
    if(this.key)wx.setNavigationBarTitle({title:'流水分配'});
    try{
      await store.ensureOnline();await store.waitForBills();
      if(this.scope!==store.agentScope())throw new Error('账本已切换，请重新打开。');
      this.render();
      if(options.move==='1'&&!this.key)this.transfer();
    }catch(e){this.setData({error:e.message})}
  },
  render(){
    const book=store.notebook();
    this.revision=book.revision;
    const tools=book.tools||{},today=CashPlan.today();
    const rows=store.checkedLedger().rows;
    const month=this.month;
    const report=finance.snapshot(tools,rows,month,today);
    const {list,total,unassigned,day,missing,earlier,prior}=report;
    this.accounts=list;
    this.token=store.importToken();
    this.missing=missing.slice().sort((a,b)=>b.date.localeCompare(a.date));
    const names=list.map(x=>x.name);
    const accounts=list.map(a=>({id:a.id,name:a.name,value:cash(a.balance),credit:a.credit,
      start:cash(a.start),since:a.day>month+'-01'?a.day.slice(5)+' 起':'期初',
      income:cash(a.income),expense:cash(a.expense),refund:cash(a.refund),incoming:cash(a.incoming),outgoing:cash(a.outgoing),
      channel:this.data.channelNames[channels.indexOf(a.channel)],day:a.day,
      check:a.check==null||a.asOf>day?'':a.asOf+' · '+(a.check===a.atCheck?'已对平':'差额 '+cash(a.check-a.atCheck))}));
    const moves=Object.entries(tools.moves||{}).filter(([,x])=>x.day.startsWith(month)).map(([id,x])=>({
      id,day:x.day,value:cash(x.cents),fee:x.fee?cash(x.fee):'',
      label:tools.accounts[x.from].name+' → '+tools.accounts[x.to].name})).sort((a,b)=>b.day.localeCompare(a.day));
    const {deposit,debt}=report;
    this.setData({month,dayEnd:day,deposit:cash(deposit),debt:debt?cash(debt):'',prior,
      earlier,earlierMonth:earlier?report.pending.filter(r=>!r.date.startsWith(month)).map(r=>r.date.slice(0,7)).sort().pop():'',
      missingCount:missing.length,needsTwo:!!this.needsTwo&&list.length<2});
    this.showMissing();
    const pending=[];
    let due=0;
    for(const r of rows){
      const x=finance.expense(tools,r);
      if(r.reportKind!=='expense'||!x||x.reimbursed<0)continue;
      const amount=Math.max(0,r.cents-(r.returnedCents||0)-x.reimbursed);
      if(amount){due+=amount;pending.push({key:r.key,name:r.manualNote||r.merchant||r.note||r.categoryPath,day:r.date,value:cash(amount)})}
    }
    this.setData({today,ready:true,accounts,names,moves,pending,due:cash(due),total:cash(total),unassigned,
      accountNames:['按支付方式',...names],rules:Object.entries(tools.rules||{}).map(([id,x])=>({id,name:x.merchant,path:x.tag.slice(2)}))});
    if(!this.key)return;
    const row=this.row=rows.find(r=>r.key===this.key);
    if(!row)throw new Error('流水已变更，请返回重新打开。');
    if(row.manualId&&Object.values(tools.moves||{}).some(m=>m.feeId===row.manualId))
      throw Error('手续费与周转绑定，请从对应月份撤销周转。');
    const x=finance.expense(tools,row),v=x?.reimbursed??-1;
    const selected=list.findIndex(a=>a.id===(tools.bindings?.[finance.ref(row)]||tools.bindings?.[row.key]))+1;
    this.setData({mode:'assign',isExpense:row.reportKind==='expense',label:row.manualNote||row.merchant||row.note||row.categoryPath,
      value:cash(row.cents),selected,parts:(x?.parts||[]).map(p=>({name:p.name,amount:String(p.cents/100)})),
      expenseMode:v<0?0:v===0?1:v===x.total?3:2,received:v>0?String(v/100):''});
    this.remaining();
  },
  showMissing(e){
    const limit=e?(this.data.limit||0)+30:30;
    const missing=this.missing.slice(0,limit).map(r=>({key:r.key,day:r.date,
      label:r.overrideNote||r.manualNote||r.merchant||r.note||r.categoryPath,source:require('../lib/reconcile').sourceName(r),
      value:require('../lib/journal').kinds[r.reportKind]+' '+cash(r.cents)}));
    this.setData({missing,limit});
  },
  changeMonth(e){
    this.month=e.detail?.value||this.data.earlierMonth;
    this.requestedDay='';
    this.needsTwo=false;
    this.setData({error:''});
    this.render();
  },
  assign(e){
    const row=this.missing[e.currentTarget.dataset.index],a=this.accounts[Number(e.detail.value)];
    return this.commit(book=>{
      if(!row||!a||a.day>row.date)throw Error('该渠道的起算日晚于这笔流水，请调整日期。');
      finance.set(book,'bindings',finance.ref(row),a.id);
    });
  },
  field(e){
    const k=e.currentTarget.dataset.field;
    this.setData({[k]:e.detail.value,error:''});
    if(k.startsWith('parts['))this.remaining();
  },
  select(e){this.setData({[e.currentTarget.dataset.field]:Number(e.detail.value),error:''})},
  add(e){
    const a=this.accounts.find(x=>x.id===e.currentTarget.dataset.id);
    this.setData({mode:'account',holding:!!a?.holding,detach:false,id:a?.id||'',name:a?.name||'',day:a?.day||this.month+'-01',
      currentMode:false,opposite:!!a&&a.opening*(a.credit?-1:1)<0,opening:a?String(Math.abs(a.opening)/100):'',type:a?.credit?1:0,channel:a?channels.indexOf(a.channel):0,
      asOf:a?.asOf||this.data.today,statement:a?.check!=null?String(Math.abs(a.check)/100):'',error:''});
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
  transfer(){
    this.needsTwo=this.accounts.length<2;
    if(this.needsTwo)return this.setData({needsTwo:true});
    const link=store.familyLink();
    this.shareFamily=link?.id;
    this.feeOptIn=false;
    this.setData({mode:'move',from:0,to:1,amount:'',fee:'',shareFee:!!link?.enabled,canShare:!!link,
      day:this.requestedDay||this.data.dayEnd,error:''});
  },
  toggleFee(){this.feeOptIn=!this.data.shareFee;this.setData({shareFee:this.feeOptIn})},
  close(){this.setData({mode:'',error:''})},
  async commit(change,family,after){
    if(this.data.busy)return;
    this.setData({busy:true,error:''});
    try{
      if(this.token!==store.importToken())throw Error('资金记录已变化，请重新打开。');
      await store.updateJournal(change,this.revision,this.scope,family);
      after?.();
      if(this.key)return wx.navigateBack();
      this.getOpenerEventChannel?.()?.emit?.('fundsChanged',{before:this.revision,revision:store.notebook().revision});
      this.close();this.render();
    }catch(e){this.setData({error:e.message})}
    finally{this.setData({busy:false})}
  },
  saveAccount(){
    const {day,opening,channel,type,statement,asOf,today}=this.data;
    const name=this.data.name.trim(),id=this.data.id||ui.id();
    return this.commit(book=>{
      if(!name||name.length>20||day>today||Object.entries(book.tools?.accounts||{}).some(([k,a])=>k!==id&&a.name===name))
        throw new Error('请核对账户名和期初日期，同名账户只能建立一次。');
      if(statement!==''&&(asOf>today||asOf<day))throw new Error('请检查对账日期。');
      if(this.data.id&&day>book.tools.accounts[id].day){
        const affected=store.checkedLedger().rows.some(r=>finance.explicit(book.tools,r)===id&&r.date<day);
        if(affected)throw Error('起算日之后才能关联流水，请先核对较早的记录。');
      }
      const sign=type?-1:1;
      if(this.data.currentMode&&!String(opening).trim())throw Error('请填写当前金额，余额为零时填 0。');
      const amount=sign*(this.data.opposite?-1:1)*cents(opening,true);
      const holding=!this.data.detach&&book.tools?.accounts?.[id]?.holding;
      if(holding&&!!type!==!!book.tools.accounts[id].credit)throw Error('更换账户类型前请先解除家庭资产关联。');
      const account={...(holding&&{holding}),name,opening:amount,channel:channels[channel],credit:!!type,day,
        ...(statement!==''&&{check:sign*cents(statement,true),asOf})};
      finance.set(book,'accounts',id,account);
      // Back out only posted activity for this channel, including transfers and fees.
      if(this.data.currentMode){
        const report=finance.balances(book.tools,store.checkedLedger().rows,today);
        account.opening+=amount-report.list.find(x=>x.id===id).balance;
      }
    });
  },
  async remove(e){
    const {field,id}=e.currentTarget.dataset;
    if(!['moves','rules','accounts'].includes(field))return;
    const move=field==='moves'&&store.notebook().tools?.moves?.[id];
    const link=store.familyLink(),shared=move?.feeId&&link?.linked.includes(move.feeId);
    const paired=move?.feeId&&store.checkedLedger().rows.some(r=>r.manualId===move.feeId&&r.source!=='manual');
    const message=move?'周转本金将原路冲回。'+(move.fee?'同时撤销'+(shared?'个人和家庭的':'')+cash(move.fee)+' 手续费手记。':'')+(paired?'已匹配的原始账单仍计入收支。':''):'将重新计算统计，原始流水保留。';
    if(!await ui.confirm('确认移除？',message,'移除'))return;
    return this.commit(book=>{
      if(field==='accounts'&&(Object.values(book.tools.bindings||{}).includes(id)||
        Object.values(book.tools.moves||{}).some(x=>[x.from,x.to].includes(id))))
        throw new Error('该渠道仍有关联的周转或流水，请先解除关联。');
      if(field==='moves'){
        const fee=move?.feeId&&store.checkedLedger().rows.find(r=>r.manualId===move.feeId);
        if(fee?.returnedCents)throw Error('请先解除手续费的关联退款。');
        finance.removeMove(book,id);
      }
      else finance.set(book,field,id,null);
    },shared?{id:link.id,note:move.feeId,share:false}:undefined);
  },
  saveMove(){
    const {day,amount,from,to,shareFee}=this.data;
    const id=ui.id(),feeId='m'+id,link=store.familyLink();
    const shared=Number(this.data.fee)>0&&shareFee;
    if(shared&&(!link||this.shareFamily!==link.id))return this.setData({error:'家庭账本已变动，请重新打开资金周转。'});
    return this.commit(book=>{
      if(from===to||day>this.data.today||[from,to].some(i=>!this.accounts[i]||this.accounts[i].day>day))
        throw new Error('请选择不同渠道，日期须在起算日至今天之间。');
      const fee=cents(this.data.fee,true);
      finance.addMove(book,id,{day,cents:cents(amount),from:this.accounts[from].id,to:this.accounts[to].id,
        ...(fee&&{fee,feeId})});
    },shared?{id:link.id,note:feeId,share:true,defaultOn:!this.feeOptIn}:undefined,()=>{
      this.month=day.slice(0,7);this.requestedDay='';
    });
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
      if(binding&&binding.day>row.date)throw new Error('请选择期初日期早于或等于流水日期的账户。');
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
