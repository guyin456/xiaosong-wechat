const { cloudEnv } = require('./config');
const { migration } = require('./lib/store');
App({
  onShow() { migration.auto(); },
  onLaunch() {
    wx.onNetworkStatusChange?.(state => { if (state.isConnected) migration.auto(); });
    if (wx.cloud && cloudEnv) {
      try {
        wx.cloud.init({ env: cloudEnv, traceUser: false });
      } catch {
        /* The on-device ledger also runs offline. */
      }
    }
  },
});
