const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { CashPlan } = require('../../lib/engine');
const { dashboard, cash, periods, recentRange, recentPage } = require('../../lib/ledger-view');

Page({
  data: { locked:true, lockError:'', busy:false, recent:[], periods, rangeOpen:false, customOpen:false, rangeError:'' },
  onShow() {
    this.offSync?.();
    this.offSync = store.watchSync(()=>this.render());
    this.offJob?.();
    let first = true;
    this.offJob = store.migration.watch(job => {
      this.setData({job});
      if (!first && (job?.state === 'done' || job?.state === 'paused')) this.render();
    });
    first = false;
    this.render();
    if (this.data.locked) return this.reconnect();
  },
  onHide() { this.offJob?.(); this.offSync?.(); },
  onUnload() { this.offJob?.(); this.offSync?.(); },
  dismiss() { if (store.migration.status()?.state === 'done') store.migration.discard(); },
  pickMonth(e) {
    const value = e.detail?.value;
    if (!CashPlan.validDay(value + '-01') || value > CashPlan.today().slice(0,7)) return;
    this.chosen = value;
    this.resetRecent();
    this.render();
  },
  thisMonth() { this.chosen = ''; this.resetRecent(); this.render(); },
  closeRange() {
    this.setData({rangeOpen:false,customOpen:false,rangeError:'',draftStart:'',draftEnd:''});
  },
  resetRecent() {
    this.filter=undefined;
    this.recentIndex=0;
    this.closeRange();
  },
  toggleRange() {
    if (this.data.locked) return;
    if (this.data.rangeOpen) return this.closeRange();
    this.setData({rangeOpen:true});
    wx.nextTick?.(()=>wx.pageScrollTo?.({selector:'#recent',duration:150}));
  },
  chooseRange(e) {
    const key=e.currentTarget.dataset.key;
    if (this.data.locked || !periods.some(p=>p.key===key)) return;
    if (key==='custom') return this.setData({customOpen:true,rangeError:'',
      draftStart:this.data.period.start,draftEnd:this.data.period.end});
    this.applyRange({key});
  },
  editDate(e) {
    const field=e.currentTarget.dataset.field;
    if (['draftStart','draftEnd'].includes(field)) this.setData({[field]:e.detail.value,rangeError:''});
  },
  customRange() {
    this.applyRange({key:'custom',start:this.data.draftStart,end:this.data.draftEnd});
  },
  applyRange(filter) {
    if (this.data.locked || this.owner!==store.agentScope()) return;
    const {today,month}=this.data;
    try { recentRange(today,month,filter); }
    catch (e) { return this.setData({rangeError:e.message}); }
    this.filter=filter;
    this.recentIndex=0;
    this.closeRange();
    this.render();
  },
  changePage(e) {
    if (this.data.locked || this.owner!==store.agentScope()) return;
    const index=this.data.recentPage+Number(e.currentTarget.dataset.step);
    if (!Number.isInteger(index) || index<0 || index>=this.data.recentPages) return;
    const list=recentPage(store.checkedLedger().rows,this.data.today,this.data.period,index);
    this.recentIndex=list.recentPage;
    this.setData(list);
    wx.pageScrollTo?.({selector:'#recent',duration:130});
  },
  render() {
    if (this.owner !== store.agentScope()) {
      this.owner = store.agentScope();
      this.resetRecent();
      this.chosen = '';
    }
    const state = store.status();
    if (state.cloud && !state.connected) {
      this.resetRecent();
      this.setData({period:null,saving:null,recentCount:0,recentNet:'',rangeText:'', locked:true, lockError:state.syncMessage || this.data.lockError, recent:[], net:'', netValue:'', balance:'', income:'', hasBills:false, pending:0 });
      return;
    }
    const dashboardData=dashboard(store.checkedLedger(),CashPlan.today(),this.chosen || undefined,this.filter,this.recentIndex);
    this.recentIndex=dashboardData.recentPage;
    const goal=store.savingGoal();
    const through=[CashPlan.today().slice(0,7),dashboardData.month].sort()[0];
    const saved=goal?require('../../lib/savings').savedThrough(goal,through):0;
    const saving=goal?{name:goal.name,percent:Math.min(100,Math.floor(saved*100/goal.cents)),
      left:cash(Math.max(0,goal.cents-saved))}:null;
    this.setData({ locked:false, lockError:'', cloud:state.cloud,saving,
      syncing:state.syncing, syncMessage:state.syncMessage,
      ...dashboardData });
  },
  async reconnect(refresh = false) {
    if (this.connecting) return;
    this.connecting = true;
    this.setData({ lockError:'' });
    try {
      if (refresh === true && store.status().connected) await store.connect();
      else await store.ensureOnline();
    } catch (error) {
      if (store.status().connected) ui.toast(error.message);
      else this.setData({ lockError:error.message });
    } finally { this.connecting = false; this.render(); }
  },
  async onPullDownRefresh() {
    try {
      if (store.status().cloud && !this.data.busy) await this.reconnect(true);
      else this.render();
    } finally { wx.stopPullDownRefresh(); }
  },
  async useDevice() {
    if (!await ui.confirm('打开本机账本', '微信账本仍会保留，本机记录不会自动上传。', '打开')) return;
    store.device();
    this.render();
  },
  async importBills() {
    if (this.data.locked || this.data.busy) return;
    const job = store.migration.status();
    if (job && job.state !== 'done') return ui.toast('请先在账本设置完成历史账单导入');
    const owner = store.agentScope();
    const month = this.data.month;
    this.setData({busy:true});
    try {
      const files = await ui.statementFiles();
      if (!files.length) return;
      if (owner !== store.agentScope()) throw new Error('账本已切换，请重新选文件');
      wx.navigateTo({
        url:'/statements/index?check=1&month=' + month,
        success:res=>res.eventChannel.emit('statements',files),
        fail:()=>ui.toast('无法打开对账，请重试'),
      });
    } catch (e) { ui.toast(e.message); }
    finally { this.setData({busy:false}); }
  },
  navigate(e) {
    const { to, day, id, bill } = e.currentTarget.dataset;
    const month = this.data.month;
    const path = { entry:'/pages/entry/index' + (this.chosen && !this.data.isCurrent ? '?date=' + month + '-01' : ''), account:'/pages/account/index', family:'/pages/family/index?month=' + month,
      savings:'/pages/savings/index?month='+month, assistant:'/pages/assistant/index?month=' + month, jars:'/pages/overview/index?month=' + month, imported:'/statements/index?month=' + (this.data.job?.month || month), bills:'/statements/index?month=' + month,
      summary:'/statements/index?stats=1&month=' + month,
      check:'/statements/index?check=1&month=' + this.data.pendingMonth }[to];
    if (this.data.locked && to !== 'account') return;
    if (to === 'day' && id) return wx.navigateTo({ url:'/pages/entry/index?id=' + encodeURIComponent(id) });
    if (to === 'day' && bill) return wx.navigateTo({url:'/pages/entry/index?bill=' + encodeURIComponent(bill)});
    if (to === 'day' && CashPlan.validDay(day))
      return wx.navigateTo({ url:'/statements/index?kind=day&key=' + day + '&month=' + day.slice(0,7) });
    if (path) wx.navigateTo({ url:path });
  },
});
