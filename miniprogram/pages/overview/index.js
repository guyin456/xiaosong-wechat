const store = require('../../lib/store');
const { overview, money, expenseRows } = require('../../lib/plan');
const { CashBills: bills, CashPlan: finance } = require('../../lib/engine');
const jars = require('../../lib/jars');
const ui = require('../../lib/ui');
Page({
  data: { plan: null, tab: 'jars', detail: false, error: '', showAll: false },
  switchTab(event) {
    this.setData({ tab: event.currentTarget.dataset.tab });
  },
  togglePlans() {
    this.setData({ showAll: !this.data.showAll });
  },
  onShow() {
    this.leaving = false;
    this.render();
    const status = store.status();
    if (status.cloud && !status.connected && !this.checking) {
      this.checking = true;
      store
        .ensureOnline()
        .then(() => this.render())
        .catch((e) => this.setData({ error: e.message }))
        .finally(() => {
          this.checking = false;
        });
    }
  },
  render() {
    try {
      const state = store.status();
      if (!state.profile) {
        this.setData({ plan:null, tab:'jars', error:'' });
        return;
      }
      const plan = overview(state.profile, this.forecastMonth);
      const items = expenseRows(state.profile.settings);
      const all = store.checkedLedger().rows;
      const billMonths = [...new Set(all.map((row) => finance.asMonth(row.date)))].sort();
      const today = finance.asMonth(finance.today());
      const months = [...new Set([...billMonths, ...plan.months, today])].sort();
      const month = months.includes(this.month) ? this.month : today;
      const report = bills.summarize(all.filter((row) => finance.asMonth(row.date) === month));
      const amounts = jars.display(state.profile.settings, month, all, store.jarChoices());
      const allJars = [...amounts.monthly, ...amounts.cycles];
      this.setData({
        plan,
        jars: {
          ...amounts,
          over: allJars.filter((item) => item.over).length,
          hasBills: billMonths.includes(month),
          spent: money((report.spend - report.refund) / 100),
          review: report.review,
          future: month > today,
        },
        savings: plan.flow.slice(1, 4),
        monthLabel: month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月',
        month,
        months,
        monthIndex: months.indexOf(month),
        items,
        error: '',
      });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  monthChange(e) {
    this.month = this.data.months[Number(e.detail.value)];
    this.render();
  },
  forecastChange(event) {
    this.forecastMonth = this.data.plan.months[Number(event.detail.value)];
    this.render();
  },
  openJar(e) {
    const { key, count } = e.currentTarget.dataset;
    if (this.leaving) return;
    if (!count) {
      ui.toast('这个钱罐本月还没有流水。');
      return;
    }
    const month = this.data.month;
    this.leaving = true;
    wx.navigateTo({
      url: '/statements/index?kind=jar&month=' + month + '&key=' + encodeURIComponent(key),
      fail: () => {
        this.leaving = false;
      },
    });
  },
  toggleDetail() {
    this.setData({ detail: !this.data.detail });
  },
  go(e) {
    const target = e.currentTarget.dataset.to;
    const prompts = {
      setup: '',
      target: '我想调整存钱目标',
      living: '我想调整生活费',
      rules: '我想调整固定收支',
      expense: '我想添加一笔用钱计划',
    };
    if (Object.prototype.hasOwnProperty.call(prompts, target)) {
      let text = prompts[target];
      const ref = e.currentTarget.dataset.ref;
      if (ref) {
        const item = expenseRows(store.status().profile.settings).find((x) => x.ref === ref);
        if (item) text = '我想调整「' + item.name + '」';
      }
      const ch = this.getOpenerEventChannel();
      if (ch && ch.emit) ch.emit('compose', text);
      wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) });
      return;
    }
    const ledger = '/statements/index?month=' + this.data.month;
    const urls = { bills: ledger, review: ledger + '&check=1' };
    if (!urls[target] || this.leaving) return;
    this.leaving = true;
    wx.navigateTo({
      url: urls[target],
      fail: () => {
        this.leaving = false;
      },
    });
  },
});
