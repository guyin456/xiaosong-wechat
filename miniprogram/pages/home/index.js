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
  render() {
    const state = store.status();
    if (state.cloud && !state.connected) {
      this.setData({ locked:true, lockError:state.syncMessage || this.data.lockError, recent:[], net:'', income:'', hasBills:false, pending:0 });
      return;
    }
    this.setData({ locked:false, lockError:'', cloud:state.cloud,
      syncing:state.syncing, syncMessage:state.syncMessage,
      ...dashboard(store.checkedLedger(), CashPlan.today()) });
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
    const path = { entry:'/pages/entry/index', account:'/pages/account/index', family:'/pages/family/index',
      assistant:'/pages/assistant/index', migrate:'/statements/migrate', bills:'/statements/index',
      check:'/statements/index?check=1&month=' + this.data.pendingMonth }[to];
    if (this.data.locked && to !== 'account') return;
    if (to === 'day' && id) return wx.navigateTo({ url:'/pages/entry/index?id=' + encodeURIComponent(id) });
    if (to === 'day' && bill) return wx.navigateTo({url:'/pages/entry/index?bill=' + encodeURIComponent(bill)});
    if (to === 'day' && CashPlan.validDay(day))
      return wx.navigateTo({ url:'/statements/index?kind=day&key=' + day + '&month=' + day.slice(0,7) });
    if (path) wx.navigateTo({ url:path });
  },
  async importBills() {
    if (this.data.busy || this.data.locked) return;
    this.setData({ busy:true });
    const owner = store.agentScope();
    try {
      const files = await ui.statementFiles();
      if (store.agentScope() !== owner) throw new Error('账本已切换，请重新选择。');
      if (files.length) wx.navigateTo({ url:'/statements/index',
        success:res => res.eventChannel.emit('statements',files), fail:() => ui.toast('账单打开失败，请重试') });
    } catch (e) { ui.toast(e.message); }
    finally { this.setData({ busy:false }); }
  },
});
