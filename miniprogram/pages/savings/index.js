const theme = require('../../lib/theme');
const store=require('../../lib/store');
const {CashPlan}=require('../../lib/engine');
const {factsFrom}=require('../../lib/plan');
const {cash}=require('../../lib/ledger-view');
const jars=require('../../lib/jars');
const family=require('../../lib/family');
const disk=require('../../lib/family-storage');
const goalRules=require('../../lib/saving-goal');
const savings=require('../../lib/savings');
const budget=require('../../lib/saving-budget');
const ui=require('../../lib/ui');
const calcHost=require('../../lib/calc-host');
const nav=require('../../lib/nav');
const current=()=>CashPlan.today().slice(0,7);
const yuan=n=>String(n/100);
function amount(text,zero) {
  const value=String(text||'').trim();
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value) || (!zero&&!Number(value)) || Number(value)>1e9)
    throw new Error('请填写有效金额，最多两位小数。');
  return Math.round(Number(value)*100);
}
Page({
  ...calcHost,
  data:{sliderActive:theme.primary,sliderTrack:theme.edge,shared:false,ready:false,busy:false,mode:'',error:'',info:null,trial:false,extra:0,details:false,
    calcOpen:false,calcLabel:'',calcUnit:'¥',calcValue:'',calcAllowZero:true,backGuard:false},
  syncBackGuard(){nav.syncBackGuard(this,!!this.data.calcOpen);},
  handleBack(){
    if(this.data.calcOpen){
      this.setData({calcOpen:false});
      nav.rearmBackGuard(this,false);
    }
  },
  onLoad(options={}) {
    this.local=!store.status().personalOnly&&options.local==='1';
    this.owner=store.agentScope();
    this.familyId=this.local?'':store.familyLink()?.id;
    const today=current();
    const month=goalRules.validMonth(options.month) && options.month<=today?options.month:today;
    this.setData({shared:options.scope==='family',local:this.local,month,today});
  },
  onUnload() { this.closed=true; this.requestId=(this.requestId||0)+1; },
  onShow() {
    if (!this.data.busy && !this.data.mode) return this.read();
    if (this.owner!==store.agentScope()) this.invalidate();
  },
  async onPullDownRefresh() {
    try { if (!this.data.mode && !this.data.busy) await this.read(true); }
    finally { wx.stopPullDownRefresh?.(); }
  },
  invalidate() {
    this.goal=this.book=this.ctx=this.chart=null;
    this.setData({ready:false,info:null,form:null,mode:'',error:'账本已切换，请返回后重新打开。'});
  },
  async read(force=false) {
    const id=this.requestId=(this.requestId||0)+1;
    const shared=this.data.shared;
    this.setData({ready:false,error:'',details:false,why:false,trial:false,extra:0,mode:'',form:null,info:null});
    this.goal=this.book=this.ctx=this.chart=null;
    try {
      if (this.owner!==store.agentScope()) return this.invalidate();
      if (force && !shared && store.status().connected) await store.connect();
      else await store.ensureOnline();
      let book;
      if (shared) {
        if (this.local) book=disk.local();
        else {
          book=await disk.receive(store.request,'familyGet',{},store.cachedFamily());
          if (id!==this.requestId) return;
          if (!book?.id || book.archived || (this.familyId && book.id!==this.familyId))
            throw new Error('家庭账本已变更，请从家庭首页重新打开。');
          this.familyId=book.id;
          store.rememberFamily(book.sync,this.owner);
          store.cacheFamily(book,this.owner);
        }
      } else await store.waitForBills();
      if (id!==this.requestId) return;
      if (this.owner!==store.agentScope()) return this.invalidate();
      this.book=book;
      this.prepare();
    } catch(e) {
      if (id===this.requestId) this.setData({error:e.message || '读取失败，请下拉刷新。'});
    }
  },
  prepare() {
    const shared=this.data.shared;
    const notes=shared?null:store.notebook();
    this.version=shared?this.book.revision:notes.revision;
    this.goal=shared?this.book.goal:notes.saving;
    const today=current();
    let month=this.data.month>today?today:this.data.month;
    if (this.goal?.start) month=savings.limit(this.goal,month);
    const canSwitch=!!(this.local || this.familyId || store.familyLink());
    this.setData({ready:true,today,month,canSwitch,mode:'',form:null,
      firstMonth:this.goal?.start||month,lastMonth:this.goal?.end<today?this.goal.end:today,trial:false,extra:0,info:null,error:''});
    if (this.goal?.start) this.calculate(notes);
    else this.edit();
  },
  async switchScope(e) {
    const shared=e.currentTarget.dataset.scope==='family';
    if (this.data.busy || shared===this.data.shared) return;
    if (this.data.mode && this.changed && !await ui.confirm('放弃当前修改？','切换账本后，未保存的内容会丢失。','切换')) return;
    this.setData({shared});
    return this.read();
  },
  pickMonth(e) {
    const month=e.detail.value;
    if (this.data.busy || this.data.mode || !goalRules.validMonth(month) || month>this.data.lastMonth || month<this.goal.start) return;
    this.setData({month,trial:false,extra:0,error:''});
    this.calculate();
  },
  calculate(notes) {
    const {shared,month,today}=this.data;
    const source=shared?{book:this.book}:{state:store.status(),rows:store.checkedLedger().rows,overrides:store.jarChoices()};
    if (!shared) source.settings=jars.settingsFor(source.state,(notes||store.notebook()).catalog?.jars,month);
    this.ctx=budget.context({...source,month,today});
    this.paint(0);
  },
  paint(extra) {
    if (!this.ctx || this.closed) return;
    const {month,today}=this.data;
    const {chart,info}=savings.view(this.goal,month,today,this.ctx,extra*100);
    this.chart=chart;
    const max=Math.max(1000,Math.min(10000000,Math.ceil(Math.max(chart.free+extra*100,chart.need)/50000)*1000));
    const b=this.ctx.budget;
    const breakdown='到账 '+cash(b.income)+' − 支出 '+cash(b.net)+' − 待付 '+cash(b.held)+' − 周期预留 '+cash(b.reserve)+' + 抵回 '+cash(b.release)+' − 剩余预算 '+cash(b.daily);
    const before=this.goal?.snapshots?.[month];
    this.setData({recheck:before!=null&&before!==budget.available(b),breakdown,info,extra,sliderMax:max,sliderStep:max>10000?100:max>2000?50:10});
    this.draw();
  },
  draw() {
    if (!wx.nextTick || !wx.createSelectorQuery) return;
    const chart=this.chart;
    wx.nextTick(()=>{
      if (this.closed || !chart || this.chart!==chart || this.data.mode) return;
      wx.createSelectorQuery().in(this).select('#savingsCurve').fields({node:true,size:true},box=>{
        if (box && this.chart===chart && !this.closed) savings.draw(box,wx.getWindowInfo?.()?.pixelRatio||2,chart);
      }).exec();
    });
  },
  toggleTrial() {
    this.setData({trial:!this.data.trial});
    this.paint(0);
    if (this.data.trial) wx.nextTick?.(()=>wx.pageScrollTo?.({selector:'#trial',duration:180}));
  },
  slide(e) {
    if (!this.data.trial) return;
    const value=Number(e.detail.value);
    if (Number.isInteger(value) && value>=0 && value<=this.data.sliderMax) this.paint(value);
  },
  explain() {this.setData({details:!this.data.details});},
  whyReview() {this.setData({why:!this.data.why});},
  advanced() { wx.navigateTo({url:'/pages/overview/index?scope=saving&month='+this.data.month}); },
  edit() {
    const {shared,month}=this.data;
    const goal=this.goal;
    const existing=!!goal?.start;
    const profile=!shared && store.status().profile;
    const facts=profile && factsFrom(profile);
    const start=goal?.start||month;
    const prior=shared?this.priorDeposits(start):0;
    const prefill=existing?goal.opening:prior;
    this.changed=false;
    this.openingEdited=false;
    this.offerOpening(start);
    this.setData({mode:'goal',existing,error:'',trial:false,extra:0,
      hasDeposit:!existing&&!!prior,
      form:{name:goal?.name||'',target:goal?yuan(goal.cents):facts?.savingsTarget?String(facts.savingsTarget):'',
        opening:prefill?yuan(prefill):'',start,end:goal?.end||savings.offset(start,11)}});
    wx.pageScrollTo?.({scrollTop:0,duration:100});
  },
  priorDeposits(start) {
    return this.book.items.reduce((n,r)=>n+(r.kind==='deposit'&&r.month<start?r.cents:0),0);
  },
  offerOpening(start){
    if(this.data.shared||this.goal?.start||!goalRules.validMonth(start)||start>current())return this.setData({priorCash:''});
    const tools=store.notebook().tools;
    const hasChannels=!!Object.keys(tools?.accounts||{}).length;
    const report=hasChannels?require('../../lib/finance-tools').snapshot(tools,store.checkedLedger().rows,start):null;
    const facts=factsFrom(store.status().profile);
    // No in-month additions or payments may inflate the goal's opening.
    const atStart=report?.list.filter(a=>a.day<=start+'-01')||[];
    this.offered=hasChannels?(report.earlier?0:atStart.reduce((n,a)=>n+a.start,0)):Math.round(facts.cash*100);
    this.setData({priorDate:hasChannels?start+' 月初':facts.start,priorCash:this.offered>0?cash(this.offered):''});
  },
  useBalance() {
    if(this.data.shared||!this.data.priorCash)return;
    this.update('opening',yuan(this.offered));
  },
  review() {
    if (!this.chart?.selected || this.data.busy) return;
    const {month,today}=this.data;
    const {chart}=savings.view(this.goal,month,today,this.ctx);
    const value=chart.done?this.goal.reviews[month]:Math.max(0,Math.min(chart.free,chart.need));
    this.changed=false;
    this.setData({mode:'review',error:'',trial:false,extra:0,actualFree:cash(Math.max(0,chart.free)),form:{value:yuan(value)}});
    wx.pageScrollTo?.({scrollTop:0,duration:100});
  },
  update(key,value) {
    this.changed=true;
    const form={...this.data.form,[key]:value};
    if (key==='opening') this.openingEdited=true;
    if(key==='start')this.offerOpening(value);
    if (key==='start' && this.data.shared && !this.data.existing && !this.openingEdited) {
      const prior=this.priorDeposits(value);
      form.opening=prior?yuan(prior):'';
      this.setData({hasDeposit:!!prior});
    }
    this.setData({form,error:''});
  },
  input(e) {this.update(e.currentTarget.dataset.field,e.detail.value);},
  cancel() {
    if (this.data.busy) return;
    if (!this.goal?.start) return wx.navigateBack();
    this.setData({mode:'',error:'',form:null});
    this.paint(0);
  },
  undo() { return this.commit(true); },
  save() { return this.commit(false); },
  async commit(undo) {
    if (this.data.busy || !this.data.mode || !this.data.ready) return;
    const {shared,form,mode,month}=this.data;
    this.setData({busy:true,error:''});
    try {
      const action=mode==='goal'?{type:'goal',name:form.name,cents:amount(form.target,false),start:form.start,end:form.end,
        opening:amount(form.opening || '0',true),reviews:{}}:{type:'reviewGoal',month,snapshot:budget.available(this.ctx.budget),cents:undo?null:amount(form.value,true)};
      if (mode==='goal' && action.start>current()) throw new Error('开始月份不能晚于本月。');
      const updated=goalRules.change(this.goal,action);
      if (undo && !await ui.confirm('撤回 '+month+' 的核对？','只移除本月的确认金额，账单和其他月份不变。','撤回')) return;
      if (this.owner!==store.agentScope()) return this.invalidate();
      if (shared) {
        if (this.local) {
          const now=disk.local();
          if (JSON.stringify(now)!==JSON.stringify(this.book))
            throw Object.assign(new Error('家庭账本有更新，已重新读取。'),{code:'CONFLICT'});
          this.book={...family.change(now,action,'a',false),self:'a'};
          disk.save(this.book);
        } else {
          if (store.status().connected && store.familyLink()?.id!==this.familyId) throw new Error('家庭账本已切换，请重新打开。');
          const next=await disk.receive(store.request,'familyChange',{id:this.familyId,revision:this.version,change:action},this.book);
          if (this.owner!==store.agentScope() || next?.id!==this.familyId) return this.invalidate();
          this.book=next;
          store.rememberFamily(next.sync,this.owner);
          store.cacheFamily(next,this.owner);
        }
      } else {
        await store.updateJournal(draft=>{draft.saving=updated;},this.version,this.owner);
      }
      if (this.closed) return;
      this.prepare();
      ui.toast(undo?'已撤回核对':mode==='goal'?'已保存计划':'已更新当月进度');
    } catch(e) {
      if (['CONFLICT','MEMBERSHIP'].includes(e.code) || (!shared && this.version!==store.notebook().revision)) await this.read();
      if (!this.closed) this.setData({error:e.message || '保存失败，请刷新后重试。'});
    } finally { if (!this.closed) this.setData({busy:false}); }
  },
});
