const store=require('../../lib/store');
const ui=require('../../lib/ui');
const disk=require('../../lib/family-storage');
const {CashPlan}=require('../../lib/engine');
const {cash}=require('../../lib/ledger-view');
const finance=require('../../lib/finance-tools');
const holdings=require('../../lib/holdings');
const channels=require('./channels');
const input=require('./import');
const calcHost=require('../../lib/calc-host');
const nav=require('../../lib/nav');
const pretty=n=>n==null?'—':cash(n);
const signed=n=>n==null?'—':(n>0?'+':'')+cash(n);
const types={joint:'共同存款',housing:'公积金',lent:'应收款 · 借给别人',debt:'应还款 · 欠别人的钱'};
const resetScroll=()=>wx.pageScrollTo?.({scrollTop:0,duration:0});
const value=n=>n==null?'':String(n/100);
const has=(obj,k)=>Object.prototype.hasOwnProperty.call(obj,k);
function format(report,labels,owners){
  const {total,liquid,common,personal,parts}=report;
  const groups=holdings.groups.filter(k=>parts[k].rows.length).map(k=>{
    const group=parts[k];
    return {key:k,title:labels[k],balance:cash(group.cents),share:group.share,
      delta:signed(group.delta),prior:pretty(group.prior),rate:group.rate,
      rows:group.rows.map(r=>({id:r.id,name:r.name,balance:cash(r.cents),prior:pretty(r.prior),
        role:!holdings.personal(k)&&r.keeper?owners[r.keeper]+'管理':'',
        share:r.share,rate:r.rate,delta:signed(r.delta),earned:pretty(r.earned),
        hasEarned:r.earned!=null,base:r.delta==null,owed:k==='debt'}))};
  });
  return {total:cash(total.cents),common:cash(common.cents),commonShare:common.share,
    liquid:cash(liquid.cents),personal:cash(personal.cents),groups,
    delta:signed(total.delta),rate:total.rate,prior:pretty(total.prior),partial:total.prior==null,
    comparable:total.comparable,known:signed(total.known),count:total.rows.length};
}
Page({
  ...calcHost,
  data:{ready:false,busy:false,error:'',mode:'',summary:null,form:null,husband:'',paste:'',notice:'',
    calcOpen:false,calcLabel:'',calcUnit:'¥',calcValue:'',calcAllowZero:true,backGuard:false},
  syncBackGuard(){nav.syncBackGuard(this,!!this.data.calcOpen);},
  handleBack(){
    if(this.data.calcOpen){
      this.setData({calcOpen:false});
      nav.rearmBackGuard(this,false);
    }
  },
  onLoad(options={}){
    this.owner=store.agentScope();
    this.archive=options.archive==='1';
    const today=CashPlan.today();
    this.setData({month:CashPlan.validDay(options.month+'-01')&&options.month<=today.slice(0,7)?options.month:today.slice(0,7),
      archive:this.archive,today});
  },
  onShow(){
    if(this.owner!==store.agentScope())return this.invalidate();
    if(!this.data.mode&&!this.data.busy)return this.read();
  },
  onUnload(){this.closed=true},
  async onPullDownRefresh(){
    try{if(!this.data.mode)await this.read()}finally{wx.stopPullDownRefresh?.()}
  },
  invalidate(){
    this.book=this.draft=this.links=null;
    this.setData({ready:false,mode:'',summary:null,paste:'',form:null,linkRows:[],error:'账本已切换，请返回重新打开。'});
  },
  guard(){
    if(this.closed||this.owner!==store.agentScope()||!store.status().connected||
      (!this.archive&&this.book&&this.book.id!==store.familyLink()?.id))throw Error('账本已切换，请重新打开。');
  },
  async run(work){
    if(this.data.busy)return;
    this.setData({busy:true,error:''});
    try{await work()}
    catch(e){
      if(this.closed)return;
      if(this.owner!==store.agentScope())return this.invalidate();
      this.setData({error:e.message||'请下拉刷新后再试。'});
      if(['CONFLICT','MEMBERSHIP'].includes(e.code))this.setData({conflict:true});
    }finally{if(!this.closed)this.setData({busy:false})}
  },
  read(){
    return this.run(async()=>{
      await store.ensureOnline();
      this.guard();
      const book=await disk.receive(store.request,this.archive?'familyArchive':'familyGet',{},this.archive?null:store.cachedFamily());
      if(!book?.id||this.book&&book.id!==this.book.id)return this.invalidate();
      this.guard();
      this.install(book);
    });
  },
  install(book){
    this.book=book;
    if(!this.archive){
      store.rememberFamily(book.sync,this.owner);
      store.cacheFamily(book,this.owner);
    }
    this.sheets=book.coop?.sheets||{};
    this.owners=require('../../lib/family-plan').labels(book);
    this.labels={...types,a:this.owners.a+'的个人存款',b:this.owners.b+'的个人存款'};
    const roles=book.coop?.roles||{};
    const husband=roles.a==='老公'||roles.b==='老婆'?'a':roles.b==='老公'||roles.a==='老婆'?'b':'';
    this.setData({ready:true,husband,roleFixed:!!husband,titles:holdings.groups.map(k=>this.labels[k]),
      people:['手动盘点',this.owners.a,this.owners.b],mine:book.self,conflict:false});
    this.view();
  },
  view(){
    const {month}=this.data;
    this.draft=this.links=this.syncToken=null;
    const last=holdings.latest(this.sheets,month),sheet=this.sheets[last];
    this.setData({mode:'',form:null,notice:'',error:'',paste:'',linkRows:[],hasHistory:!!Object.keys(this.sheets).length,
      saved:month===last,stale:!!last&&month!==last,hasOpening:!!sheet?.opening&&month===last,
      last,opening:false,original:false,day:sheet?.day||'',summary:sheet?this.summary(sheet,last):null});
    resetScroll();
  },
  summary(sheet,month){
    const prev=this.sheets[holdings.previous(month)];
    return format(holdings.report(sheet,prev),this.labels,this.owners);
  },
  month(e){
    if(this.data.busy||this.data.mode)return;
    this.setData({month:e.detail.value});this.view();
  },
  original(){
    const sheet=this.sheets[this.data.month];
    if(!sheet?.opening||this.data.mode)return;
    const original=!this.data.original;
    const show=original?{...sheet.opening,opening:sheet.opening}:sheet;
    this.setData({original,day:show.day,summary:this.summary(show,this.data.month)});
  },
  start(){
    if(this.archive||this.data.busy)return;
    const {month,last,today}=this.data;
    const old=this.sheets[month];
    const day=finance.monthEnd(month,today);
    this.begin(old?{...old,day,rows:old.rows.slice()}:{day,rows:holdings.carry(this.sheets[last])},!this.data.hasHistory);
  },
  begin(draft,opening){
    this.draft=draft;
    this.syncToken=null;
    this.setData({month:draft.day.slice(0,7),mode:'edit',opening,original:false,form:null,paste:'',notice:'',error:''});
    this.paint();
    resetScroll();
  },
  paint(){
    const sheet=this.draft;
    const prev=this.sheets[holdings.previous(this.data.month)];
    this.setData({day:sheet.day,end:finance.monthEnd(this.data.month,this.data.today),canPrior:!prev,summary:sheet.rows.length?
      this.summary({...sheet,opening:sheet.opening||this.data.opening},this.data.month):null});
  },
  date(e){
    const day=e.detail.value;
    if(this.syncToken&&day!==this.draft.day)return this.setData({error:'余额已按盘点日带入。如需改日期，请取消后重新盘点。'});
    this.draft.day=day;
    this.setData({day,error:''});
  },
  cancel(){if(this.data.busy)return; if(this.data.mode==='row')return this.back();this.view()},
  importStart(){
    if(!this.archive&&!this.data.hasHistory&&!this.data.busy)this.setData({mode:'import',error:'',paste:''});
  },
  setOwner(e){if(!this.data.roleFixed)this.setData({husband:e.currentTarget.dataset.side,error:''})},
  paste(e){this.setData({paste:e.detail.value,error:''})},
  file(){
    return this.run(async()=>{
      const files=await ui.files(['txt','tsv']);
      if(!files.length)return;
      if(files[0].size>180000)throw Error('请选择单张资产表，文件不超过 180 KB。');
      const text=await ui.read(files[0].path,'utf8');
      this.guard();
      this.setData({paste:text});
    });
  },
  preview(){
    return this.run(async()=>{
      this.guard();
      const {paste,husband,month,today}=this.data;
      const sheet=input.parse(paste,husband,finance.monthEnd(month,today));
      this.begin(sheet,true);
      this.setData({notice:'已核对表内合计。外债按应收款计入，收益包含在渠道总数内。请确认双方归属及借款方向。'});
    });
  },
  row(e){
    if(!this.draft||this.data.busy)return;
    const item=this.draft.rows.find(r=>r.id===e.currentTarget.dataset.id);
    const group=item?.group||'joint';
    this.formId=item?.id;
    this.setData({mode:'row',error:'',form:{exists:!!item,group,index:holdings.groups.indexOf(group),
      name:item?.name||'',amount:value(item?.cents),previous:value(item?.prior),earned:value(item?.earned),
      person:holdings.personal(group),keeper:['','a','b'].indexOf(item?.keeper||'')}});
    resetScroll();
  },
  field(e){
    const key=e.currentTarget.dataset.field;
    if(!has(this.data.form,key))return;
    const v=e.detail.value;
    const form={...this.data.form,[key]:v};
    if(key==='index'){
      form.index=Number(v);form.group=holdings.groups[form.index];form.person=holdings.personal(form.group);
      form.keeper=0;
    }
    this.setData({form,error:''});
  },
  back(){this.setData({mode:'edit',form:null,error:''});resetScroll()},
  acceptRow(e){
    return this.run(async()=>{
      const form=this.data.form;
      const i=this.draft.rows.findIndex(r=>r.id===this.formId);
      const rows=this.draft.rows.slice();
      if(e.currentTarget.dataset.drop){
        if(i<0||!await ui.confirm('移除此项？','只从本期盘点移除，已保存的其他月份和个人流水保留。','移除'))return;
        rows.splice(i,1);
      }else{
        const r={id:this.formId||ui.id(),group:form.group,name:form.name,cents:input.cents(form.amount),
          keeper:['','a','b'][Number(form.keeper)],
          ...(this.data.canPrior&&form.previous!==''&&{prior:input.cents(form.previous)}),
          ...(form.group==='joint'&&form.earned!==''&&{earned:input.cents(form.earned)})};
        if(i<0)rows.push(r);else rows[i]=r;
      }
      this.draft.rows=rows.length?holdings.lines(rows):[];
      this.back();this.paint();
    });
  },
  async commit(action){
    this.guard();
    if(this.archive||this.book.archived||this.data.conflict)throw Error('请重新读取当前家庭账本。');
    const {id,revision}=this.book;
    const next=await disk.receive(store.request,'familyChange',{id,revision,change:{...action,type:'coop',op:'sheet'}},this.book);
    this.guard();
    this.install(next);
  },
  save(){
    return this.run(async()=>{
      const {month,opening,summary}=this.data;
      const {day,rows}=this.draft;
      const action={month,opening,day,rows};
      holdings.change(this.sheets,action);
      if(!await ui.confirm('保存到家庭资产？',day+' · '+summary.count+' 项，净资产 '+summary.total+
        '。双方均可查看项目名称、借款对象、归属及金额。此操作不会生成收支或修改个人渠道。','保存'))return;
      if(this.syncToken&&this.syncToken!==store.importToken())throw Error('个人流水已更新，请重新带入余额。');
      await this.commit(action);
    });
  },
  remove(){
    return this.run(async()=>{
      const {month}=this.data;
      if(!this.sheets[month])return;
      if(!await ui.confirm('撤销本期盘点？','双方将不再看到 '+month+' 的资产盘点，包括该月期初底稿。保留个人渠道和收支。','撤销'))return;
      await this.commit({month,rows:null});
    });
  },
  connect(){
    return this.run(async()=>{
      this.guard();await store.waitForBills();this.guard();
      const sheet=this.sheets[this.data.month],book=store.notebook();
      this.links=channels.options(this.book,sheet,book.tools);
      if(!this.links.length)throw Error('请先编辑一项个人存款，或在共同项目中指定由你管理。');
      this.version=book.revision;this.linkToken=store.importToken();
      this.setData({mode:'links',error:'',linkRows:this.links.map(({id,label,value,day,names,index})=>({id,label,value,day,names,index}))});
      resetScroll();
    });
  },
  pick(e){
    if(this.data.busy)return;
    this.links[e.currentTarget.dataset.i].index=Number(e.detail.value);
    this.setData({linkRows:this.data.linkRows.map((r,i)=>({...r,index:this.links[i].index}))});
  },
  saveLinks(){
    return this.run(async()=>{
      const fresh=this.links.filter(x=>x.choices[x.index]?.create);
      const details=fresh.map(x=>x.label+' '+cash(x.opening)+'（'+x.day+'）').join('、');
      if(!await ui.confirm('确认关联到个人账本？', (details?'新建 '+details+'。':'')+
        '已有渠道只关联，保留原余额。新渠道按起算日首笔交易前的金额建账，之后的流水另计。不会上传个人明细。','确认'))return;
      this.guard();
      if(this.linkToken!==store.importToken())throw Error('资金渠道已变化，请重新关联。');
      const current=await store.request('familyGet',{paged:true});
      this.guard();
      if(!current||current.id!==this.book.id||current.revision!==this.book.revision)throw Error('家庭资产已更新，请返回刷新后核对。');
      await store.updateJournal(draft=>channels.apply(draft,this.links),this.version,this.owner);
      this.view();
      this.setData({notice:'已保存个人关联。记账后点「更新盘点 → 带入我的余额」核对变动。'});
    });
  },
  pull(){
    return this.run(async()=>{
      this.guard();await store.waitForBills();this.guard();
      const result=channels.sync(this.book,this.draft,store.notebook().tools,store.checkedLedger().rows);
      this.draft.rows=result.rows;
      this.syncToken=store.importToken();
      this.setData({notice:'已替换 '+result.count+' 项，截至 '+this.draft.day+'。'+
        (result.missing?'还有 '+result.missing+' 笔未分配，未计入余额。':'')+'确认保存后对方才会看到更新。'});
      this.paint();
    });
  }
});
