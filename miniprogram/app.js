const { cloudEnv } = require('./config');
App({
  onLaunch() {
    if (wx.cloud && cloudEnv) {
      try {
        wx.cloud.init({ env: cloudEnv, traceUser: false });
      } catch {
        /* The on-device ledger also runs offline. */
      }
    }
  },
});
