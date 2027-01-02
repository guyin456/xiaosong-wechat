const store = require('../../lib/store');
const { money } = require('../../lib/plan');
const { CashPlan: finance } = require('../../lib/engine');
const { totals } = require('../../lib/ledger-view');
const jars = require('../../lib/jars');
const jarRules = require('../../lib/jar-rules');
const calcHost = require('../../lib/calc-host');
const nav = require('../../lib/nav');
Page({
  ...require('./buckets'),
  ...calcHost,
  data: {
    tab: 'jars', error: '',
    calcOpen: false, calcLabel: '', calcUnit: '¥', calcValue: '', calcAllowZero: false, backGuard: false,
  },
  syncBackGuard() {
    nav.syncBackGuard(this, !!(this.data.calcOpen || this.data.jarEdit || this.data.breakdown));
  },
  handleBack() {
    if (this.data.calcOpen) {
      this.setData({ calcOpen: false });
      nav.rearmBackGuard(this, !!(this.data.jarEdit || this.data.breakdown));
      return;
    }
    if (this.data.jarEdit) {
      this.cancelJar();
      nav.rearmBackGuard(this, !!this.data.breakdown);
      return;
    }
    if (this.data.breakdown) {
      this.closeDetails();
      nav.rearmBackGuard(this, false);
    }
  },
  onLoad(options={}) {
    this.from = options.from;
    this.requestedJar=options.jar;
    this.requestedBook=options.book;
    this.entryMonth = options.month;
    if (options.scope === 'family') this.setData({tab:'family'});
    if (finance.validDay(options.month+'-01')) this.month = options.month;
  },
  onHide() { this.offSync?.(); },
  onUnload() { this.readId=(this.readId || 0)+1; this.offSync?.(); },
  switchTab(event) {
    if (this.data.saving) return;
    const tab=event.currentTarget.dataset.tab;
    this.setData({tab,error:'',breakdown:null});
    if (tab==='family' && !this.familyChecked) return this.readFamily();
  },
  onShow() {
    this.leaving = false;
    this.offSync?.();
    this.offSync = store.watchSync(()=>this.render());
    this.render();
    const status = store.status();
    if (this.data.ready && (store.familyLink() || this.data.tab==='family')) return this.readFamily();
    if (status.cloud && !status.connected && !this.checking) {
      this.checking = true;
      store
        .ensureOnline()
        .then(() => { this.render(); return this.readFamily(); })
        .catch((e) => this.setData({ error: e.message }))
        .finally(() => {
          this.checking = false;
        });
    }
  },
  render() {
    try {
      const state = store.status();
      if (state.cloud && !state.connected) return this.setData({ready:false});
      if (this.scope !== store.agentScope()) {
        this.familyBook=null;
        this.setData({jarEdit:null,house:null,breakdown:null});
      }
      this.scope = store.agentScope();
      const {catalog} = store.notebook();
      const all = store.checkedLedger().rows;
      const today = finance.asMonth(finance.today());
      const month = this.month || today;
      const settings = jars.customSettings(catalog?.jars, month);
      const months = [...new Set([...all.map(r=>finance.asMonth(r.date)), today, month])].sort();
      const rows = all.filter(r=>r.date.startsWith(month));
      const {report,income,net} = totals(rows);
      const amounts = jars.display(settings, month, all, store.jarChoices(), catalog);
      const groups = new Map();
      if (!settings) for (const row of rows) {
        if (!['expense','refund'].includes(row.reportKind)) continue;
        const key = row.categoryGroup || row.reportCategory;
        groups.set(key,(groups.get(key)||0)+(row.reportKind==='expense'?1:-1)*row.cents);
      }
      const monthly = amounts.monthly.map(j => ({ ...j, published: store.familyLink()?.jarKeys?.includes(j.key) || false }));
      const customList = (catalog?.jars || []).filter(r => r.key.startsWith('custom-'));
      const jarQuota = customList.reduce((n, r) => n + jarRules.monthlyEquivalent(jarRules.amountAt(r, month) || 0, r.cadence), 0);
      const hasCycleJars = customList.some(r => r.cadence === 'quarter' || r.cadence === 'year');
      this.setData({
        ready:true, activeFamily:!!store.familyLink(),
        groups:[...groups].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([key,n])=>({
          key,amount:money(n/100),icon:require('../../lib/icons').picture(key,'expense',catalog),
        })),
        jars: {
          ...amounts,
          monthly,
          visibleMonthly: monthly,
          jarQuota: jarQuota ? money(jarQuota / 100) : amounts.allocation,
          hasCycleJars,
          over: monthly.filter((item) => item.over).length,
          hasBills: !!rows.length, hasSettings:!!settings, income,
          spent: net,
          review: report.review,
          future: month > today,
        },
        monthLabel: month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月',
        month,
        months,
        monthIndex: months.indexOf(month),
        error: '',
      });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  monthChange(e) {
    const value = e.detail.value;
    this.month = finance.validDay(value+'-01') ? value : this.data.months[Number(value)];
    this.render();
    this.paintFamily();
  },
  group(e) {
    wx.navigateTo({url:'/statements/index?kind=category&month='+this.data.month+'&key='+encodeURIComponent(e.currentTarget.dataset.key)});
  },
  openJar(e) {
    const { key, owner } = e.currentTarget.dataset;
    if (this.leaving) return;
    if (this.data.tab === 'family') {
      if (key === 'other' || key === 'scheduled' || owner || key?.startsWith('member-')) {
        return this.familyDetailsFor(key);
      }
      return this.editJar(e);
    }
    return this.editJar(e);
  },
  viewJarBills(e) {
    const { key, count } = e.currentTarget.dataset;
    if (this.leaving || !key) return;
    if (this.data.tab === 'family') return this.familyDetailsFor(key);
    if (!count) return;
    const month = this.data.month;
    const jar = this.data.jars.monthly.find(r => r.key === key);
    if (!jar) return;
    this.leaving = true;
    let extra = '';
    if (jar.cycleStart && jar.cycleStart < month) {
      const today = finance.today();
      const endDay = month === today.slice(0, 7) ? today : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
      extra = '&start=' + jar.cycleStart + '-01&end=' + endDay;
    }
    wx.navigateTo({
      url: '/statements/index?kind=jar&month=' + month + '&key=' + encodeURIComponent(key) + extra,
      fail: () => {
        this.leaving = false;
      },
    });
  },
  go(e) {
    const target = e.currentTarget.dataset.to;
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
