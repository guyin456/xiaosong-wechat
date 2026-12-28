const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { CashPlan } = require('../../lib/engine');
const { dashboard } = require('../../lib/ledger-view');

Page({
  data: { locked:true, lockError:'', busy:false, recent:[] },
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
    this.render();
  },
  thisMonth() { this.chosen = ''; this.render(); },
  render() {
    if (this.owner !== store.agentScope()) {
      this.owner = store.agentScope();
      this.chosen = '';
    }
    const state = store.status();
    if (state.cloud && !state.connected) {
      this.setData({ locked:true, lockError:state.syncMessage || this.data.lockError, recent:[], net:'', income:'', hasBills:false, pending:0 });
      return;
    }
    this.setData({ locked:false, lockError:'', cloud:state.cloud,
      syncing:state.syncing, syncMessage:state.syncMessage,
      ...dashboard(store.checkedLedger(), CashPlan.today(), this.chosen || undefined) });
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
  navigate(e) {
    const { to, day, id, bill } = e.currentTarget.dataset;
    const month = this.data.month;
    const path = { entry:'/pages/entry/index' + (this.chosen && !this.data.isCurrent ? '?date=' + month + '-01' : ''), account:'/pages/account/index', family:'/pages/family/index?month=' + month,
      assistant:'/pages/assistant/index', migrate:'/statements/migrate', bills:'/statements/index?month=' + month,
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
