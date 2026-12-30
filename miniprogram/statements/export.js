const store = require('../lib/store');
const ui = require('../lib/ui');
const { CashPlan } = require('../lib/engine');
const {confirmed,csv} = require('./csv');
Page({
  data:{ranges:['按月','按年','全部'],index:2,busy:false,ready:false,count:0},
  onLoad(options={}) {
    this.scope = store.agentScope();
    const month = CashPlan.validDay(options.month+'-01') ? options.month : CashPlan.today().slice(0,7);
    this.setData({month});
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
    const period = index === 2 ? '' : index === 1 ? month.slice(0,4) : month;
    this.rows = confirmed(store.checkedLedger().rows,period);
    this.token = store.importToken();
    this.setData({period,count:this.rows.length});
  },
  range(e) { this.setData({index:Number(e.currentTarget.dataset.index)}); this.filter(); },
  date(e) {
    const value = e.detail.value;
    this.setData({month:this.data.index === 1 ? value.slice(0,4)+this.data.month.slice(4) : value});
    this.filter();
  },
  async send(e) {
    if (this.data.busy || !this.data.ready) return;
    const full = !!e.currentTarget.dataset.full;
    this.setData({busy:true,error:''});
    try {
      const label = full ? '完整备份含个人规划、账户、分类规则、钱罐指定、手记和原始流水（含回收站）。' : '导出 ' + this.data.count + ' 笔已确认收支，含备注。';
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
