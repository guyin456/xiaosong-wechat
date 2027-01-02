const { cloudEnv } = require('../../config');
const store = require('../../lib/store');
const family = require('../../lib/family');
const { CashPlan } = require('../../lib/engine');
const { cash:currency } = require('../../lib/ledger-view');
const ui = require('../../lib/ui');
const disk = require('../../lib/family-storage');
const { local } = disk;
const unlinked=()=>store.status().personalOnly?{...family.empty(),self:'a'}:local();
const savings=require('../../lib/savings');
const art=require('../../lib/icons');
const calcHost=require('../../lib/calc-host');
const nav=require('../../lib/nav');
const prompts = {
  expense: ['共同开销','例如 超市','只记入家庭账本。'],
  fixed: ['固定开销','例如 房租','每月预留，付款后按实付计算。'],
  income: ['月收入','','用于估算家庭结余。'],
  receipt: ['实际收入','','仅计入本月实际到账。'],
  refund: ['退款','','冲减本月开销。'],
  deposit: ['历史存入','','只做记录，不发起转账。'],
  payment: ['本月实付','','实付金额替换当月预留。'],
};
function parse(amount, name, kind) {
  const match = /^(\d{1,10}(?:\.\d{1,2})?)\s*(万)?\s*(?:元|块)?$/.exec(amount.trim().replace(/(\d),(?=\d{3}\b)/g,'$1'));
  if (!match || !Number(match[1])) throw new Error('请输入大于零的金额，最多两位小数。');
  const fallback = { income:'到手收入', deposit:'目标存入', payment:'实付', expense:'共同开销' };
  return { name:name.trim() || fallback[kind] || '', cents:Math.round(Number(match[1]) * (match[2] ? 1000000 : 100)) };
}
Page({
  ...require('./insights'),
  ...calcHost,
  data: {
    enabled: !!cloudEnv, busy: false, ready: false, error: '', month: '', draft: '', kind: '',
    invite: '', incomingInvite: '', code: '', challenge: '', joining: false, manage: false, tab: 'expenses',
    viewTab: 'bills', detailWho: 'all',
    autoFunds: true, showLiveFunds: false, signedOut: false,
    collapsedAssetGroups: {}, expandedAssetMembers: {}, allAssetsExpanded: false,
    periodKey: 'month', rangeOpen: false, customRangeOpen: false, rangeStart: '', rangeEnd: '', rangeError: '',
    periodLabel: '', periodSpan: '', isMultiMonth: false, todayMonth: '',
    flowKind: 'expense', spendWho: 'all', spendPie: null, spendCategories: [], spendTotal: '', categoryDetail: null,
    categories: family.coupleExpenseGroups,
    incomeCategories: family.coupleIncomeGroups,
    itemName:'', shortcuts:['餐饮','购物','交通','住宿'],
    calcOpen: false, calcLabel: '', calcUnit: '¥', calcValue: '', calcAllowZero: false, backGuard: false,
  },
  syncBackGuard() {
    nav.syncBackGuard(this, !!(this.data.calcOpen || this.data.categoryDetail || this.data.rangeOpen || this.data.kind));
  },
  handleBack() {
    if (this.data.calcOpen) {
      this.setData({ calcOpen: false });
      nav.rearmBackGuard(this, !!(this.data.categoryDetail || this.data.rangeOpen || this.data.kind));
      return;
    }
    if (this.data.categoryDetail) {
      this.closeCategoryDetail();
      nav.rearmBackGuard(this, !!(this.data.rangeOpen || this.data.kind));
      return;
    }
    if (this.data.rangeOpen) {
      this.closeRange();
      nav.rearmBackGuard(this, !!this.data.kind);
      return;
    }
    if (this.data.kind) {
      this.clearDraft();
      nav.rearmBackGuard(this, false);
    }
  },
  onLoad(options={}) {
    this.scope = store.agentScope();
    this.fromJars = options.from==='jars' ? options.month : '';
    const rawInvite = options.invite ? decodeURIComponent(options.invite).replace(/\s/g, '').toUpperCase() : '';
    const incomingInvite = /^[0-9A-F]{16}$/.test(rawInvite) ? rawInvite : '';
    const todayMonth = CashPlan.today().slice(0, 7);
    const m = CashPlan.validDay(options.month+'-01') ? options.month : todayMonth;
    this.setData({ month: m, todayMonth, rangeStart: m, rangeEnd: m, incomingInvite });
    this.getOpenerEventChannel?.()?.on?.('expense', (entry) => {
      this.imported = entry;
      this.setData({ month: entry.month });
      if (this.data.ready) this.prepareImport();
    });
  },
  onShareAppMessage() {
    const code = this.data.invite;
    if (code && this.book?.id && !this.book.paired) {
      const who = this.data.role || '我';
      return {
        title: who + '邀请你加入「小松账本」家庭账本',
        path: '/pages/family/index?invite=' + encodeURIComponent(code),
      };
    }
    return { title: '小松账本 · 一起记，一起存', path: '/pages/home/index' };
  },
  onShow() {
    const owner = store.agentScope();
    if (this.scope !== owner) {
      this.setData({ ready: false });
      this._paintStamp = '';
    } else if (this.data.enabled && !store.status().signedOut) {
      const cached = (!this.book?.archived && this.book?.id ? this.book : null) || store.cachedFamily();
      if (cached && (!this.data.ready || this.book !== cached)) {
        this.paint(cached);
      }
    }
    return this.refresh();
  },
  onHide() {
    this.familyPieVersion = (this.familyPieVersion || 0) + 1;
    this.spendPieVersion = (this.spendPieVersion || 0) + 1;
  },
  async onPullDownRefresh() {
    try { await this.refresh(); } finally { wx.stopPullDownRefresh(); }
  },
  async run(operation) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try { await operation(); }
    catch (error) {
      if (['CONFLICT', 'MEMBERSHIP'].includes(error.code)) {
        this.setData({ ready: false });
        try { await this.read(); } catch {}
      }
      this.setData({ error: error.message || '请稍后重试。' });
    } finally { this.setData({ busy: false }); }
  },
  refresh() { return this.run(() => this.read()); },
  async read() {
    const owner = store.agentScope();
    if (owner !== this.scope) {
      this.setData({editingRole:false,roleDraft:'',ready:false,invite:'',code:'',challenge:'',joining:false,manage:false});
      this.clearDraft();
      this.book = this.imported = null;
      this._paintStamp = '';
    }
    this.closeFunds();
    this.scope = owner;
    let remote = null;
    if (this.data.enabled) {
      if (store.status().signedOut) {
        this.setData({ ready: true, signedOut: true, remote: false, paired: false });
        return;
      }
      try {
        await store.ensureOnline();
        const cached = store.cachedFamily();
        if (cached && !this.data.ready) this.paint(cached);
        const hadLink = !!store.familyLink()?.id;
        const seqBefore = store.familyLiveSeq();
        const syncPromise = hadLink ? store.syncFamilyFunds().catch(() => false) : Promise.resolve(false);
        const [fetched, syncedEarly] = await Promise.all([
          disk.receive(store.request, 'familyGet', {}, cached),
          syncPromise,
        ]);
        remote = fetched;
        if (owner !== store.agentScope()) throw new Error('账本已切换，请重新打开。');
        store.rememberFamily(remote?.sync,owner);
        let synced = syncedEarly;
        if (!hadLink && remote?.id && remote.sync?.autoFunds !== false &&
            (Object.keys(store.notebook().tools?.accounts || {}).length || Object.keys(store.notebook().tools?.debts || {}).length)) {
          synced = await store.syncFamilyFunds().catch(() => false);
        }
        if ((synced || store.familyLiveSeq() !== seqBefore) && remote?.id) {
          const freshLive = store.latestFamilyLive(remote.id) || store.cachedFamily()?.coop?.live;
          if (freshLive) remote = { ...remote, coop: { ...(remote.coop || {}), live: freshLive } };
          else remote = await disk.receive(store.request, 'familyGet', {}, remote);
        }
      }
      catch (e) {
        if (['MEMBERSHIP','CLOSED','CLOSING'].includes(e.code)) store.rememberFamily(null,owner);
        if (store.status().personalOnly||!['CLOSED','CLOSING'].includes(e.code)) throw e;
      }
    }
    if (this.data.signedOut) this.setData({ signedOut: false });
    if (this.book?.id !== remote?.id) {
      this.clearDraft();
      this.setData({ invite: '', code: '', challenge: '', joining: false });
    }
    if (remote?.paired && (this.data.invite || this.data.incomingInvite || this.data.challenge || this.data.joining || (!this.book?.paired && this.data.manage))) {
      this.setData({ invite: '', incomingInvite: '', challenge: '', joining: false, manage: !!this.book?.paired && !!this.data.manage });
    }
    if (remote?.id && this.data.incomingInvite) this.setData({ incomingInvite: '' });
    if (remote?.id && !remote.paired && !this.data.invite && !remote.pending && !remote.archived) {
      try {
        const inv = await disk.receive(store.request, 'familyInvite', { id: remote.id, revision: remote.revision }, remote);
        if (inv?.code) {
          remote = inv;
          this.setData({ invite: inv.code });
        }
      } catch {}
    }
    const target = remote || unlinked();
    const stamp = this.bookStamp(target);
    if (this.data.ready && this._paintStamp === stamp) {
      this.book = target;
      if (target.sync && !target.archived) {
        store.rememberFamily(target.sync, this.scope);
        store.cacheFamily(target, this.scope);
      }
    } else {
      this.paint(target);
    }
    if (this.imported) this.prepareImport();
  },
  bookStamp(book) {
    return (book.id || 'local') + '|' + (book.revision || 0) + '|' + (book.items?.length || 0) + '|' +
      store.notebook().revision + '|' +
      this.data.month + '|' + this.data.periodKey + '|' + this.data.rangeStart + '|' + this.data.rangeEnd + '|' +
      (book.paired ? 1 : 0) + '|' + (book.pending || '') + '|' + (book.archived ? 1 : 0) + '|' +
      JSON.stringify(book.coop || null) + '|' + JSON.stringify(book.sync || null) + '|' +
      JSON.stringify(book.goal || null) + '|' + JSON.stringify(book.jars || null) + '|' +
      (book.events?.length || 0);
  },
  prepareImport() {
    const entry = this.imported;
    this.imported = null;
    const existing = this.book.items.find((row) => row.source &&
      (row.source === entry.key || row.source === entry.alternate));
    if (existing) {
      this.setData({ error: existing.cents === entry.cents ? '这笔流水已经记入家庭账本。'
        : '家庭账本已记 ' + currency(existing.cents) + '，本次为 ' + currency(entry.cents) + '。请先核对原记录。' });
      return;
    }
    this.compose('expense', String(entry.cents / 100), null, entry.name);
    this.source = entry.key;
    this.setData({ fromBill: true,category:family.categoryOf(entry) });
  },
  linkFixed(event) {
    const entry = this.data.openFixed[Number(event.detail.value)];
    if (!entry) return;
    this.fixedId = entry.id;
    this.setData({ kind: 'payment', title: entry.name + ' · 记实付', hint: prompts.payment[2],
      draft:this.data.draft || entry.amount, itemName:'', placeholder:'' });
  },
  paint(book) {
    if (this.scope !== store.agentScope()) throw new Error('账本已切换，请重新打开。');
    if (this.book?.items !== book.items || this.listMonth !== this.data.month) this.offset = 0;
    this.listMonth = this.data.month;
    this.book = book;
    if (book.sync && !book.archived) {
      store.rememberFamily(book.sync,this.scope);
      store.cacheFamily(book,this.scope);
    }
    const self = book.self, partner = family.other(self);
    const labels = require('../../lib/family-plan').labels(book);
    const today = CashPlan.today().slice(0,7);
    const months = this.resolveMonths(book, this.data.month, this.data.periodKey, this.data.rangeStart, this.data.rangeEnd, today);
    const isMultiMonth = months.length > 1;
    const singleStats = family.report(book, this.data.month);
    const agg = {
      receipts: { a: 0, b: 0 }, paidBy: { a: 0, b: 0 }, deposits: { a: 0, b: 0 },
      groups: { joint: 0, a: 0, b: 0 }, incomes: singleStats.incomes,
      paid: 0, held: 0, saved: 0, total: 0, forecast: singleStats.forecast,
      expenses: [], records: [],
    };
    for (const m of months) {
      const s = m === this.data.month ? singleStats : family.report(book, m);
      agg.receipts.a += s.receipts.a; agg.receipts.b += s.receipts.b;
      agg.paidBy.a += s.paidBy.a; agg.paidBy.b += s.paidBy.b;
      agg.deposits.a += s.deposits.a; agg.deposits.b += s.deposits.b;
      agg.groups.joint += s.groups.joint; agg.groups.a += s.groups.a; agg.groups.b += s.groups.b;
      agg.paid += s.paid; agg.held += s.held; agg.saved += s.saved; agg.total += s.total;
      for (const e of s.expenses) agg.expenses.push({ ...e, _month: m });
      for (const r of s.records) agg.records.push({ ...r, _month: m });
    }
    const goal = book.goal;
    const allocation=require('../../lib/jars').household(book,this.data.month,singleStats);
    const {summary,routes,routeKeys}=allocation;
    const historic=!!book.archived && !goal?.reviews;
    const budget=(goal || book.archived)?require('../../lib/saving-budget').familyBudget(book,this.data.month,today,singleStats,allocation):null;
    const insight=this.insights(book,singleStats,agg.expenses,agg.records,isMultiMonth);
    const curve=this.curve=historic?savings.series(book,this.data.month,today)
      :goal?savings.progress(goal,this.data.month,today,{budget}):null;
    const received=agg.receipts.a+agg.receipts.b;
    const personalCatalog=store.notebook()?.catalog;
    const rows = agg.expenses.map((item) => {
      const cat=family.displayCategory(item);
      const grp=family.groupOf(item);
      const skip=new Set([cat,grp,'共同开销','日常开销']);
      const memo=item.name&&!skip.has(item.name)?item.name:'';
      const credit=item.kind==='refund';
      const actorSide = item.payment ? item.payment.payer : item.owner;
      const ownerSide = actorSide === self ? 'self' : actorSide === partner ? 'partner' : '';
      const ownerLabel = labels[actorSide] || '';
      const subBits = [
        memo,
        isMultiMonth ? item._month : '',
        !item.payment ? '待付预留' : credit ? '退款' : '',
        item.originalMonth ? '原单 ' + item.originalMonth : item.returned ? '已退 ' + currency(item.returned) : '',
      ].filter(Boolean);
      return {
        id:item.id, name:cat, icon:art.picture(cat,'expense',personalCatalog), route:routes.get(item.id)||'',jar:routeKeys.get(item.id)||'',
        value:credit?'+'+currency(Math.abs(item.amount)):currency(item.amount), credit, paid: !!item.payment,
        actorSide, ownerSide, ownerLabel, subText: subBits.join(' · '),
        note: [
          memo,
          isMultiMonth ? item._month : '',
          item.payment ? labels[item.payment.payer] + (credit ? '收到退款' : '支出') : labels[item.owner] + ' · 待付预留',
          item.originalMonth ? '原单 ' + item.originalMonth : item.returned ? '已退 ' + currency(item.returned) : '',
        ].filter(Boolean).join(' · '),
      };
    }).reverse();
    const allRecords = agg.records.map((item) => {
      const isInc = item.kind === 'receipt' || item.kind === 'income';
      const cat = isInc ? family.displayCategory(item) : (item.name || '历史存入');
      const grp = isInc ? family.groupOf(item) : '';
      const skip = new Set([cat, grp, '实际收入', '到手收入', '历史存入']);
      const memo = isInc && item.name && !skip.has(item.name) ? item.name : '';
      const ownerSide = item.owner === self ? 'self' : item.owner === partner ? 'partner' : '';
      const ownerLabel = labels[item.owner] || '';
      const subBits = [
        memo,
        isMultiMonth ? item._month : '',
        item.kind === 'income' ? '月收入计划' : item.kind === 'deposit' ? '历史存入' : '',
      ].filter(Boolean);
      return {
        id: item.id, name: cat, value: '+' + currency(item.cents), credit: true,
        actorSide: item.owner, ownerSide, ownerLabel, subText: subBits.join(' · '),
        icon: art.picture(cat, isInc ? 'income' : 'expense', personalCatalog),
        note: [memo, isMultiMonth ? item._month : '', labels[item.owner],
          item.kind === 'income' ? '月收入计划' : item.kind === 'receipt' ? '收入' : '历史存入'].filter(Boolean).join(' · '),
      };
    }).reverse();
    this.allRows = rows;
    this.allRecords = allRecords;
    this.aggExpenses = agg.expenses;
    this.aggRecords = agg.records;
    const detailWho = ['all', self, partner].includes(this.data.detailWho) ? this.data.detailWho : 'all';
    const filteredRows = detailWho === 'all' ? rows : rows.filter((r) => r.actorSide === detailWho);
    const filteredRecords = detailWho === 'all' ? allRecords : allRecords.filter((r) => r.actorSide === detailWho);
    const start = this.offset || 0;
    const periodLabel = this.formatPeriodLabel(this.data.periodKey, months);
    const periodSpan = months.length > 1 ? months[0] + ' ~ ' + months[months.length - 1] + ' · 共 ' + months.length + ' 个月' : periodLabel;
    this._paintStamp = this.bookStamp(book);
    this.setData({
      ...insight.data,
      events:(book.events||[]).map(e=>({who:labels[e.side],what:e.what,
        note:[new Date(e.at).toLocaleDateString(),e.month,e.cents!=null?currency(e.cents):''].filter(Boolean).join(' · ')})),
      monthLabel:this.data.month.slice(0,4)+' 年 '+Number(this.data.month.slice(5))+' 月',
      todayMonth:today, periodLabel, periodSpan, isMultiMonth, detailWho,
      first: start + 1, hasPrev: start > 0, hasExpenses: filteredRows.length > start + 50,
      hasRecords: filteredRecords.length > start + 50, rowCount: filteredRows.length, recordCount: filteredRecords.length,
      jarCount:summary.monthly.length+summary.members.length, commonCount:summary.monthly.length,
      memberCount:summary.members.length,historic,curve:curve?.caption||null,
      income:currency(received),net:currency(received-agg.paid),hasHeld:!!agg.held,
      personalCloud:store.status().connected, autoSync:!!book.sync?.enabled, autoFunds:book.sync?.autoFunds !== false,
      hasLegacy:!!wx.getStorageSync('squirrel-family-device-v1'),
      showJoinCard:this.data.enabled && !book.id && !book.items.length && !book.goal && !book.jars?.length,
      ready: true, remote: !!book.id, paired: !!book.paired, pending: book.pending || '',
      archive: !!book.archived, self, partner, members: (() => {
        const totalPaid = Math.max(0, agg.paidBy[self]) + Math.max(0, agg.paidBy[partner]);
        return [self, partner].map((side) => {
          const paidCents = Math.max(0, agg.paidBy[side]);
          const pct = totalPaid > 0 ? Math.round(paidCents * 100 / totalPaid) : 0;
          return {
            side, name: labels[side], saved: currency(agg.deposits[side]), paid: currency(agg.paidBy[side]),
            pct, hasPct: totalPaid > 0,
            received:currency(agg.receipts[side]),net:currency(agg.receipts[side]-agg.paidBy[side]),
            income: agg.incomes[side] === null ? '未填写' : currency(agg.incomes[side]),
          };
        });
      })(),
      hasMemberSplit: (Math.max(0, agg.paidBy[self]) + Math.max(0, agg.paidBy[partner])) > 0,
      goal: goal?.name || '一起攒钱', target: goal ? currency(goal.cents) : '',
      saved: currency(agg.saved), total: currency(agg.total),
      held: currency(agg.held), paid: currency(agg.paid),
      forecast: agg.forecast == null ? '' : currency(agg.forecast),
      groups: ['joint', self, partner].map((side) => ({
        side, title: side === 'joint' ? '共同开销' : side === self ? '我的固定开销' : '对方固定开销', value: currency(agg.groups[side]),
      })),
      openFixed: singleStats.expenses.filter(item => !item.payment).reverse().map(item => ({
        id:item.id, name:item.name, amount:String(item.amount / 100),
      })),
      rows: filteredRows.slice(start, start + 50),
      records: filteredRecords.slice(start, start + 50),
    }, insight.afterPaint);
    this.drawCurve();
  },
  updateListSlice(extra = {}) {
    const detailWho = extra.detailWho ?? this.data.detailWho;
    const rows = this.allRows || [];
    const allRecords = this.allRecords || [];
    const filteredRows = detailWho === 'all' ? rows : rows.filter((r) => r.actorSide === detailWho);
    const filteredRecords = detailWho === 'all' ? allRecords : allRecords.filter((r) => r.actorSide === detailWho);
    const start = this.offset || 0;
    this.setData({
      ...extra,
      detailWho,
      first: start + 1,
      hasPrev: start > 0,
      hasExpenses: filteredRows.length > start + 50,
      hasRecords: filteredRecords.length > start + 50,
      rowCount: filteredRows.length,
      recordCount: filteredRecords.length,
      rows: filteredRows.slice(start, start + 50),
      records: filteredRecords.slice(start, start + 50),
    });
  },
  drawCurve() {
    wx.nextTick?.(()=>{});
  },
  async remote(action, data = {}) {
    const result = await disk.receive(store.request, action,
      { id: this.book.id, revision: this.book.revision, ...data }, this.book);
    if (action === 'familyLeave') store.rememberFamily(null,this.scope);
    this.paint(result || unlinked());
    return result;
  },
  preference() {
    return this.run(async () => {
      const next = await store.request('familyPreference',{id:this.book.id,enabled:!this.data.autoSync});
      this.book.sync = next;
      store.rememberFamily(next,this.scope);
      this.setData({autoSync:next.enabled});
    });
  },
  toggleAutoFunds() {
    return this.run(async () => {
      const enabled = !this.data.autoFunds;
      const next = await store.request('familyPreference',{id:this.book.id,autoFunds:enabled});
      this.book.sync = next;
      store.rememberFamily(next,this.scope);
      this.setData({autoFunds:next.autoFunds});
      if (enabled) await store.syncFamilyFunds(true).catch(() => {});
      await this.read();
      ui.toast(enabled ? '已开启自动汇总资金' : '已关闭并撤回个人资金汇总');
    });
  },
  openJars(e) {
    if (this.data.busy || this.data.archive) return;
    const jar=e?.currentTarget.dataset.jar;
    if (this.fromJars===this.data.month && !jar) return wx.navigateBack();
    const query=jar ? '&jar='+encodeURIComponent(jar)+'&book='+this.book.id : '';
    const url='/pages/overview/index?scope=family&from=family&month='+this.data.month+query;
    if (!jar) return nav.goOrBack(url);
    wx.navigateTo({url});
  },
  switchViewTab(e) {
    const viewTab = e.currentTarget.dataset.view;
    if (!['bills', 'report', 'assets'].includes(viewTab) || viewTab === this.data.viewTab) return;
    const spendVersion = viewTab === 'report' ? (this.spendPieVersion = (this.spendPieVersion || 0) + 1) : 0;
    const pieVersion = viewTab === 'assets' && this.data.showLiveFunds ? (this.familyPieVersion = (this.familyPieVersion || 0) + 1) : 0;
    this.setData({ viewTab, rangeOpen: false, categoryDetail: null }, () => {
      if (spendVersion && this.spendPieSlices?.length) this.paintSpendPie(spendVersion);
      if (pieVersion && this.familyPieSlices?.length) this.paintFamilyPie(pieVersion);
    });
  },
  pickDetailWho(e) {
    const detailWho = e.currentTarget.dataset.who;
    if (!detailWho || detailWho === this.data.detailWho || !this.book) return;
    this.offset = 0;
    this.updateListSlice({ detailWho });
  },
  chooseName(e) {
    const name=e.currentTarget.dataset.name;
    this.setData({itemName:name,category:family.displayCategory({kind:this.data.kind||'expense',name})});
  },
  pickCategory(e) {
    const list=['receipt','income'].includes(this.data.kind)?this.data.incomeCategories:this.data.categories;
    this.setData({category:list[Number(e.detail.value)]});
  },
  connectPersonal() { wx.navigateTo({url:'/pages/account/index'}); },
  month(event) {
    if (!this.data.ready || this.data.busy || this.data.kind) return;
    const m = event.detail.value;
    this.offset = 0;
    this.setData({ month: m, periodKey: 'month', rangeStart: m, rangeEnd: m, rangeOpen: false, customRangeOpen: false, rangeError: '' });
    this.paint(this.book);
  },
  toggleRange() {
    if (!this.data.ready || this.data.busy || this.data.kind) return;
    this.setData({ rangeOpen: !this.data.rangeOpen, customRangeOpen: this.data.periodKey === 'custom', rangeError: '' });
    this.syncBackGuard();
  },
  closeRange() { this.setData({ rangeOpen: false, rangeError: '' }); this.syncBackGuard(); },
  pickPeriod(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || !this.book) return;
    if (key === 'custom') {
      const m = this.data.month || this.data.todayMonth;
      return this.setData({ customRangeOpen: true, rangeStart: this.data.rangeStart || m, rangeEnd: this.data.rangeEnd || m, rangeError: '' });
    }
    this.offset = 0;
    const today = this.data.todayMonth || CashPlan.today().slice(0, 7);
    const nextMonth = key === 'month' ? today : this.data.month;
    this.setData({ periodKey: key, month: nextMonth, rangeOpen: false, customRangeOpen: false, rangeError: '' });
    this.paint(this.book);
  },
  editRangeMonth(e) {
    const field = e.currentTarget.dataset.field;
    if (['rangeStart', 'rangeEnd'].includes(field)) this.setData({ [field]: e.detail.value, rangeError: '' });
  },
  applyCustomRange() {
    const { rangeStart, rangeEnd } = this.data;
    if (!rangeStart || !rangeEnd) return this.setData({ rangeError: '请选择开始和结束月份。' });
    if (rangeStart > rangeEnd) return this.setData({ rangeError: '开始月份不能晚于结束月份。' });
    const list = this.resolveMonths(this.book, this.data.month, 'custom', rangeStart, rangeEnd, this.data.todayMonth);
    if (!list.length || list.length > 60) return this.setData({ rangeError: '时间范围请控制在 5 年以内。' });
    this.offset = 0;
    this.setData({ periodKey: 'custom', month: rangeEnd, rangeOpen: false, customRangeOpen: false, rangeError: '' });
    this.paint(this.book);
  },
  switchTab(event) {
    this.offset = 0;
    this.updateListSlice({ tab: event.currentTarget.dataset.tab });
  },
  flip(event) {
    this.offset = Math.max(0, (this.offset || 0) + Number(event.currentTarget.dataset.step));
    this.updateListSlice();
    wx.pageScrollTo?.({ selector: '#details', duration: 120 });
  },
  events(){this.setData({showEvents:!this.data.showEvents})},
  openManage(){wx.navigateTo({url:'/pages/family/manage'})},
  toggle() { this.setData({ manage: !this.data.manage }); },
  clearDraft() {
    this.source = '';
    this.fixedId = '';
    this.editing = null;
    this.refundParent=null;
    this.setData({ refundMonth:'',editing:false,kind: '', draft: '', itemName:'', fromBill: false, error: '' });
    this.syncBackGuard();
    this.drawCurve();
  },
  start(event) {
    const kind = event.currentTarget.dataset.kind;
    this.compose(kind, '', null);
  },
  compose(kind, draft, fixed, name = '') {
    this.clearDraft();
    this.fixedId = fixed?.id || '';
    const [title, placeholder, hint] = prompts[kind];
    const input = !name && placeholder && /^(.*?)\s+([\d,.]+万?)$/.exec(draft);
    const itemName = input ? input[1] : name;
    if (input) draft = input[2];
    const owner = ['fixed', 'expense'].includes(kind) ? 'joint' : this.book.self;
    this.setData({ kind, category:'', title: fixed ? fixed.name + ' · ' + title : title, placeholder, hint, draft, itemName, owner,
      payer: fixed?.payer || this.book.self, manage: false });
    this.syncBackGuard();
    wx.pageScrollTo?.({ scrollTop:0, duration:120 });
  },
  type(event) { this.setData({ [event.currentTarget.dataset.field]:event.detail.value, error:'' }); },
  select(event) {
    const { key, side } = event.currentTarget.dataset;
    this.setData({ [key]: side });
    if (key === 'owner' && side !== 'joint') this.setData({ payer: side });
  },
  async commit(change) {
    if (this.book.archived) return;
    if(!this.book.id&&store.status().personalOnly)throw Error('请先创建或加入家庭账本。');
    if (this.book.id) await this.remote('familyChange', { change });
    else {
      const updated = family.change(this.book, change, 'a', false);
      disk.save(updated);
      this.paint({ ...updated, self: 'a' });
    }
    this.clearDraft();
    ui.toast('已更新家庭账本');
  },
  recordRefund(item) {
    const returned=family.refunded(this.book.items,item.id);
    const remaining=item.cents-returned;
    const today=CashPlan.today().slice(0,7);
    this.compose('refund',remaining>0?String(remaining/100):'',null,item.name);
    this.refundParent=item;
    this.setData({category:family.displayCategory(item),payer:item.payer,refundStart:item.month,refundMonth:today,
      today,title:'退款 · '+family.displayCategory(item),
      hint:item.month+' 原单 '+currency(item.cents)+(returned>0?'，已退 '+currency(returned):'')+'（支持超过原金额）'});
  },
  changeEntry(item) {
    this.compose(item.kind,String(item.cents/100),null,item.name);
    this.editing = {item,revision:this.book.revision};
    if (item.refundOf) this.refundParent=this.book.items.find(r=>r.id===item.refundOf);
    this.setData({title:item.kind === 'payment' ? '修改本月实付' : '修改记录',
      editing:true,owner:item.owner,payer:item.payer,category:family.displayCategory(item),
      hint:family.recurring(item) ? '修改整项计划，从 ' + item.month + ' 起生效，已记实付不变。' : '仅更新家庭账本，个人账单不变。'});
  },
  save() {
    if (!this.data.kind) return;
    return this.run(async () => {
      const { kind, owner, payer, draft, month } = this.data;
      const values = parse(draft, this.data.itemName, kind);
      if (['expense','refund','receipt','income'].includes(kind)) {
        values.category=this.data.category || family.displayCategory({kind,name:values.name});
        if (!this.data.itemName.trim() && this.data.category) values.name=values.category;
      }
      if (this.editing) {
        const {item,revision} = this.editing;
        if (revision !== this.book.revision) throw new Error('账本已更新，请取消后重新选择记录。');
        if (family.recurring(item) && !await ui.confirm('修改整项计划？','从 ' + item.month + ' 起生效，已记实付不变。','保存')) return;
        await this.commit({type:'edit',month,id:item.id,...values,payer});
        return;
      }
      if (kind==='refund' && this.refundParent) {
        values.refundOf=this.refundParent.id;
        values.month=this.data.refundMonth;
      }
      const change = {
        type: 'add', id: ui.id(), kind, month, ...values,
        owner, payer, fixedId: this.fixedId, source: this.source,
      };
      await this.commit(change);
      if (values.refundOf) {
        this.setData({month:values.month});
        this.paint(this.book);
      }
      this.setData({ tab: ['income', 'deposit'].includes(kind) ? 'deposits' : 'expenses' });
    });
  },
  inspect(event) {
    if (this.data.busy || this.data.archive || this.data.kind) return;
    const item = this.book.items.find((row) => row.id === event.currentTarget.dataset.id);
    if (!item) return;
    const fixed = item.kind === 'fixed';
    const payment = fixed && this.book.items.find((row) => row.fixedId === item.id && row.month === this.data.month);
    const linked = payment || item;
    if (this.book.id && linked.id.startsWith('auto_') && this.book.sync?.linked.includes(linked.id.slice(5))) {
      if (!store.status().connected) return ui.toast('请连接个人账本后修改。');
      return wx.navigateTo({url:'/pages/entry/index?id='+encodeURIComponent(linked.id.slice(5))});
    }
    const repeat = family.recurring(item);
    const choices = [];
    if (payment && (payment.author === this.book.self || !this.book.paired))
      choices.push(['修改本月实付', () => this.changeEntry(payment)]);
    if (!this.book.paired || item.author === this.book.self || (repeat && item.owner === this.book.self))
      choices.push([repeat ? '修改整项计划' : '修改记录', () => this.changeEntry(item)]);
    if (fixed && !payment) choices.push(['记本月实付', () => this.compose('payment', String(item.cents / 100), item)]);
    if (payment && (payment.author === this.book.self || !this.book.paired))
      choices.push(['撤销本月实付', () => this.remove(payment)]);
    if (!payment && (!this.book.paired || item.author === this.book.self || (repeat && item.owner === this.book.self)))
      choices.push([repeat ? '从本月起停用' : '删除记录', () => this.remove(item)]);
    if (['payment','expense'].includes(linked.kind) && linked.month<=CashPlan.today().slice(0,7)
      && (!this.book.paired || linked.author===this.book.self))
      choices.push(['记退款',()=>this.recordRefund(linked)]);
    if (!choices.length) return ui.toast('请由记录人修改这笔账。');
    wx.showActionSheet({ itemList: choices.map((option) => option[0]), success: (result) => choices[result.tapIndex][1]() });
  },
  remove(item) {
    return this.run(async () => {
      const action = family.recurring(item) ? '从 ' + this.data.month + ' 起停用' : '撤销';
      if (await ui.confirm('确认修改家庭账本', action + '「' + item.name + '」' + currency(item.cents) + '？', '确认'))
        await this.commit({ type: 'remove', month: this.data.month, id: item.id });
    });
  },
  create() {
    return this.run(async () => {
      const { goal, items, jars } = unlinked();
      const initial = { goal, items,...(this.book.coop&&{coop:this.book.coop}), ...(jars && {jars}) };
      if (!(await ui.confirm('创建双人账本', '用当前微信创建家庭账本。新记的账和资金余额默认自动汇总，私人备注不共享。', '创建'))) return;
      await this.remote('familyCreate', { initial });
      await store.syncFamilyFunds(true).catch(() => {});
      this.setData({ joining: false, challenge: '', manage:true });
    });
  },
  invite() {
    return this.run(async () => {
      const result = await this.remote('familyInvite');
      this.setData({ invite: result.code });
    });
  },
  copy() { wx.setClipboardData({ data: this.data.invite }); },
  enterCode(event) { this.setData({ code: event.detail.value }); },
  showJoin() { this.setData({ joining: !this.data.joining,manage:true }); },
  dismissInvite() { this.setData({ incomingInvite: '' }); },
  loginAndJoin() {
    return this.run(async () => {
      await store.connect(true);
      await this.read();
      if (this.data.incomingInvite && !this.book?.id) await this.performDirectJoin(this.data.incomingInvite);
    });
  },
  acceptInvite() {
    return this.run(() => this.performDirectJoin(this.data.incomingInvite));
  },
  async performDirectJoin(rawCode) {
    const code = String(rawCode || '').replace(/\s/g, '').toUpperCase();
    if (!/^[0-9A-F]{16}$/.test(code)) throw new Error('邀请链接或邀请码无效，请让对方重新分享。');
    const result = await store.request('familyJoin', { code, direct: true });
    if (result?.joined) {
      store.rememberFamily(result.sync, this.scope);
      this.setData({ code: '', incomingInvite: '', joining: false, challenge: '', manage: false });
      await store.syncFamilyFunds(true).catch(() => {});
      await this.read();
      ui.toast('已加入家庭账本');
      return;
    }
    this.setData({ code: '', incomingInvite: '', joining: false, challenge: result.check });
  },
  join() {
    return this.run(async () => {
      if (!await ui.confirm('加入双人账本', '加入后自动汇总两人收支与资金余额，个人备注和私密明细不共享。', '加入')) return;
      await this.performDirectJoin(this.data.code);
    });
  },
  approve() {
    return this.run(async () => {
      if (!(await ui.confirm('核对安全码 ' + this.data.pending, '请向另一半核对安全码。确认后，对方可以查看所有家庭记录，并添加新记录。', '确认加入'))) return;
      await this.remote('familyApprove', { check: this.data.pending });
      this.setData({ invite: '', manage:false });
    });
  },
  cancel() {
    return this.run(async () => { await this.remote('familyCancel'); this.setData({ invite: '' }); });
  },
  leave() {
    return this.run(async () => {
      if (!(await ui.confirm('停止共享', '双方都会退出当前家庭账本，最近一份历史账本可在家庭设置中只读查看。个人账本不受影响。', '停止共享'))) return;
      await this.remote('familyLeave');
      this.setData({ invite: '', challenge: '', manage: false });
    });
  },
  forget() {
    return this.run(async () => {
      if (!this.book.archived || !await ui.confirm('删除我的归档',
        '你将无法再查看这份归档。若另一半仍保留归档，对方可继续查看。请先备份需要的记录。', '删除归档')) return;
      await store.request('familyForget', { id: this.book.id });
      await this.read();
      ui.toast('已移除我的归档');
    });
  },
  backup() {
    return this.run(async () => {
      if (!await ui.confirm('导出家庭明细', '备份为明文，包含双方合并去重后的流水、共同预留及家庭资产盘点（含名称和金额）。个人主动分享的渠道月报、净资产快照与操作日志不导出。请仅发送给可信的接收人。', '导出')) return;
      const {goal,items,self,jars,coop}=this.book;
      const excluded=require('../../lib/family-plan').omitted(this.book);
      await ui.shareBackup('小松家庭账本',{format:'squirrel-family-v1',self,goal,
        items:items.filter(row=>!excluded.has(row.id)),...((coop?.rules?.length||coop?.sheets)&&{coop:{rules:coop.rules||[],...(coop.sheets&&{sheets:coop.sheets})}}),...(jars&&{jars})});
    });
  },
  restoreFamily(e) {
    return this.run(async () => {
      if(this.book.id||this.book.archived)return;
      let initial;
      if(e.currentTarget.dataset.legacy)initial=local();
      else{
        const files=await ui.files(['json']);
        if(!files.length)return;
        if(files[0].size>12*1024*1024)throw Error('备份超过 12 MB。');
        initial=disk.restore(JSON.parse(await ui.read(files[0].path,'utf8')));
      }
      if(!await ui.confirm('创建家庭账本并导入？','将 '+initial.items.length+' 条旧记录及目标、钱罐和 '+Object.keys(initial.coop?.sheets||{}).length+' 期家庭资产同步到当前微信的家庭账本，邀请成员后双方可见。旧版数据保留。','创建并导入'))return;
      if(this.scope!==store.agentScope()||this.book.id)throw Error('请重新打开家庭账本。');
      await this.remote('familyCreate',{initial});
      this.setData({manage:true,joining:false,challenge:''});
    });
  },
  archive() {
    return this.run(async () => {
      const book = await disk.receive(store.request, 'familyArchive');
      if (book) this.paint(book);
      else ui.toast('没有归档的家庭账本。');
    });
  },
});
