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
    this.key=options.key?decodeURIComponent(options.key):'';
    if(this.key)wx.setNavigationBarTitle({title:'流水分配'});
    try{
      await store.ensureOnline();await store.waitForBills();
      if(this.scope!==store.agentScope())throw new Error('账本已切换，请重新打开。');
      this.render();
    }catch(e){this.setData({error:e.message})}
  },
  render(){
    const book=store.notebook();
    this.revision=book.revision;
    const tools=book.tools||{},today=CashPlan.today();
    const rows=store.checkedLedger().rows;
    const {list,total,unassigned}=finance.balances(tools,rows,today);
    this.accounts=list;
    const names=list.map(x=>x.name);
    const accounts=list.map(a=>({id:a.id,name:a.name,value:cash(a.balance),credit:a.credit,
      channel:this.data.channelNames[channels.indexOf(a.channel)],day:a.day,
      check:a.check==null?'':a.asOf+' · '+(a.check===a.atCheck?'已对平':'差额 '+cash(a.check-a.atCheck))}));
    const moves=Object.entries(tools.moves||{}).map(([id,x])=>({id,day:x.day,value:cash(x.cents),
      label:tools.accounts[x.from].name+' → '+tools.accounts[x.to].name})).sort((a,b)=>b.day.localeCompare(a.day));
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
    const x=finance.expense(tools,row),v=x?.reimbursed??-1;
    const selected=list.findIndex(a=>a.id===(tools.bindings?.[finance.ref(row)]||tools.bindings?.[row.key]))+1;
    this.setData({mode:'assign',isExpense:row.reportKind==='expense',label:row.manualNote||row.merchant||row.note||row.categoryPath,
      value:cash(row.cents),selected,parts:(x?.parts||[]).map(p=>({name:p.name,amount:String(p.cents/100)})),
      expenseMode:v<0?0:v===0?1:v===x.total?3:2,received:v>0?String(v/100):''});
    this.remaining();
  },
  field(e){
    const k=e.currentTarget.dataset.field;
    this.setData({[k]:e.detail.value,error:''});
    if(k.startsWith('parts['))this.remaining();
  },
  select(e){this.setData({[e.currentTarget.dataset.field]:Number(e.detail.value),error:''})},
  add(e){
    const a=this.accounts.find(x=>x.id===e.currentTarget.dataset.id);
    this.setData({mode:'account',id:a?.id||'',name:a?.name||'',day:a?.day||this.data.today.slice(0,7)+'-01',
      opening:a?String(Math.abs(a.opening)/100):'',type:a?.credit?1:0,channel:a?channels.indexOf(a.channel):0,
      asOf:a?.asOf||this.data.today,statement:a?.check!=null?String(Math.abs(a.check)/100):'',error:''});
  },
  transfer(){this.setData({mode:'move',from:0,to:1,amount:'',day:this.data.today,error:''})},
  close(){this.setData({mode:'',error:''})},
  async commit(change){
    if(this.data.busy)return;
    this.setData({busy:true,error:''});
    try{
      await store.updateJournal(change,this.revision,this.scope);
      if(this.key)return wx.navigateBack();
      this.close();this.render();
    }catch(e){this.setData({error:e.message})}
    finally{this.setData({busy:false})}
  },
  saveAccount(){
    const {day,opening,channel,type,statement,asOf,today}=this.data;
    const name=this.data.name.trim(),id=this.data.id||ui.id();
    return this.commit(book=>{
      if(!name||name.length>20||day>today||this.accounts.some(a=>a.id!==id&&a.name===name))
        throw new Error('请核对账户名和期初日期，同名账户只能建立一次。');
      if(statement!==''&&(asOf>today||asOf<day))throw new Error('请检查对账日期。');
      const sign=type?-1:1;
      finance.set(book,'accounts',id,{name,opening:sign*cents(opening,true),channel:channels[channel],credit:!!type,day,
        ...(statement!==''&&{check:sign*cents(statement,true),asOf})});
    });
  },
  async remove(e){
    const {field,id}=e.currentTarget.dataset;
    if(!['moves','rules','accounts'].includes(field))return;
    if(!await ui.confirm('确认移除？','将重新计算统计，原始流水保留。','移除'))return;
    return this.commit(book=>{
      if(field==='accounts'&&(Object.values(book.tools.bindings||{}).includes(id)||
        Object.values(book.tools.moves||{}).some(x=>[x.from,x.to].includes(id))))
        throw new Error('该账户仍有关联的转账或流水，请先解除关联。');
      finance.set(book,field,id,null);
    });
  },
  saveMove(){
    const {day,amount,from,to}=this.data;
    return this.commit(book=>{
      if(from===to||day>this.data.today||[from,to].some(i=>this.accounts[i].day>day))throw new Error('请选择不同账户，日期须在期初至今天之间。');
      finance.set(book,'moves',ui.id(),{day,cents:cents(amount),from:this.accounts[from].id,to:this.accounts[to].id});
    });
  },
  choosePart(e){
    const index=e.currentTarget.dataset.i;
    require('../lib/classification').open('expense',this.data.parts[index]?.name||'',name=>{
      if(!name)return;
      const parts=this.data.parts.slice();
      if(index==null)parts.push({name,amount:''});else parts[index]={...parts[index],name};
      this.setData({parts});this.remaining();
    },({before,revision})=>{if(before===this.revision)this.revision=revision});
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
