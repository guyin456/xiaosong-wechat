const { cloudEnv } = require('./config');
const store = require('./lib/store');
const { migration } = store;
App({
  onShow() { migration.auto(); },
  onLaunch() {
    wx.onNetworkStatusChange?.(state => { if (state.isConnected) migration.auto(); });
    if (wx.cloud && cloudEnv) {
      try {
        wx.cloud.init({ env: cloudEnv, traceUser: false });
        // Share the same verification with the first page while it loads.
        if (store.status().cloud) store.ensureOnline().catch(() => {});
      } catch {
        /* The on-device ledger also runs offline. */
      }
    }
  },
});
