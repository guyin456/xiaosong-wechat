const store = require('../lib/store');
const ui = require('../lib/ui');
const { CashPlan } = require('../lib/engine');
const {confirmed,csv} = require('./csv');
const {recentRange,fromQuery}=require('../lib/bill-dates');
const {initialDates}=require('./dates');
Page({
  data:{ranges:['按月','按年','全部','自定义'],index:2,busy:false,ready:false,count:0},
  onLoad(options={}) {
    this.scope = store.agentScope();
    const month = CashPlan.validDay(options.month+'-01') ? options.month : CashPlan.today().slice(0,7);
    const today=CashPlan.today();
    let range=null;
    try { range=fromQuery(options,today); }
    catch(e){ this.setData({error:e.message});return; }
    this.editedDates=!!range?.start;
    this.setData({month,index:range?.start?3:2,...initialDates(month,range,today)});
    return this.refresh();
  },
  async refresh() {
    this.setData({busy:true,error:''});
    try {
      await store.ensureOnline();
      await store.waitForBills();
      this.check();
      this.setData({ready:true});
      this.filter();
    } catch(e) { this.setData({error:e.message}); }
    finally { this.setData({busy:false}); }
  },
  check() {
    if (this.scope !== store.agentScope() || (store.status().cloud && !store.status().connected))
      throw new Error('请返回账本重新打开。');
    const job = store.migration.status();
    if (job && job.state !== 'done') throw new Error('请等账单导入完成后再导出。');
  },
  filter() {
    const {index,month} = this.data;
    let period = index === 2 ? '' : index === 1 ? month.slice(0,4) : month;
    this.token = store.importToken();
    if(index===3){
      const {draftStart:start,draftEnd:end}=this.data;
      try{period=recentRange(CashPlan.today(),month,{key:'custom',start,end})}
      catch(e){
        this.rows=[];
        this.setData({period:'',rangeError:e.message,count:0});
        return;
      }
    }
    this.rows = confirmed(store.checkedLedger().rows,period);
    const name=index===3?period.start+'至'+period.end:period;
    this.setData({period:name,count:this.rows.length,rangeError:''});
  },
  range(e) {
    const index=Number(e.currentTarget.dataset.index);
    if(index===3&&this.data.index!==3&&!this.editedDates)
      this.setData(initialDates(this.data.month,null,CashPlan.today()));
    this.setData({index,error:''}); this.filter();
  },
  editDate(e){
    const {field}=e.currentTarget.dataset;
    if(!['draftStart','draftEnd'].includes(field)||this.data.busy)return;
    this.editedDates=true;
    this.setData({[field]:e.detail.value,error:''});
    this.filter();
  },
  date(e) {
    const value = e.detail.value;
    this.setData({month:this.data.index === 1 ? value.slice(0,4)+this.data.month.slice(4) : value});
    this.filter();
  },
  async send(e) {
    if (this.data.busy || !this.data.ready) return;
    const full = !!e.currentTarget.dataset.full;
    if(!full&&!this.data.count)return;
    this.setData({busy:true,error:''});
    try {
      const label = full ? '完整备份含个人规划、账户、分类规则、钱罐指定、手记和原始流水（含回收站）。' : '导出'+(this.data.period||'全部日期')+'的 ' + this.data.count + ' 笔已确认收支，含备注和资金渠道名称。';
      if (!await ui.confirm(full ? '导出完整备份' : '导出账单',label+'文件未加密，请妥善保管。','导出')) return;
      this.check();
      if (this.token !== store.importToken()) { this.filter(); throw new Error('账本有更新，请重新确认。'); }
      if (!full) return await ui.shareFile('小松账单-'+(this.data.period || '全部'),'csv',csv(this.rows));
      const account = store.status(),
        profile = account.profile,
        entries = store.ledger();
      const data = {
        version: 1,
        settings: profile?.settings || null,
        ...(account.starter && { starter:account.starter }),
        tax: profile?.tax || null,
        records: profile?.last ? [profile.last] : [],
        bills: { files: [], entries },
        journal: store.notebook(),
      };
      await ui.shareBackup('小松账本备份', data);
    } catch(e) { this.setData({error:e.message}); }
    finally { this.setData({busy:false}); }
  },
});
