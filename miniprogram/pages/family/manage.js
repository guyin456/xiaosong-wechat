const store = require('../../lib/store');
const ui = require('../../lib/ui');
const disk = require('../../lib/family-storage');
const plan = require('../../lib/family-plan');
const { cash } = require('../../lib/ledger-view');

Page({
  data: {
    ready: false, busy: false, error: '', remote: false, paired: false, isAdmin: false,
    personalCloud: false, autoSync: true, autoFunds: true,
    invite: '', pending: '', memberCards: [],
    editingSide: '', editingTitle: '', nickDraft: '',
    presets: ['老公', '老婆', '爸爸', '妈妈'],
    events: [], showEvents: false,
  },
  onLoad() {
    this.scope = store.agentScope();
  },
  onShow() {
    return this.refresh();
  },
  async onPullDownRefresh() {
    try { await this.refresh(); } finally { wx.stopPullDownRefresh(); }
  },
  onShareAppMessage() {
    const code = this.data.invite;
    if (code && this.book?.id && !this.book.paired) {
      const roles = this.book.coop?.roles || {};
      const who = roles[this.book.self] || '我';
      return {
        title: who + '邀请你加入「小松账本」家庭账本',
        path: '/pages/family/index?invite=' + encodeURIComponent(code),
      };
    }
    return { title: '小松账本 · 家庭共享账本', path: '/pages/home/index' };
  },
  async run(op) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try { await op(); }
    catch (e) { this.setData({ error: e.message || '请稍后重试。' }); }
    finally { this.setData({ busy: false }); }
  },
  refresh() {
    return this.run(() => this.read());
  },
  async read() {
    const owner = store.agentScope();
    this.scope = owner;
    await store.ensureOnline();
    let remote = await disk.receive(store.request, 'familyGet', {}, store.cachedFamily());
    if (owner !== store.agentScope()) throw new Error('账本已切换，请重新打开。');
    store.rememberFamily(remote?.sync, owner);
    if (remote?.id && !remote.paired && !this.data.invite && !remote.pending && !remote.archived) {
      try {
        const inv = await disk.receive(store.request, 'familyInvite', { id: remote.id, revision: remote.revision }, remote);
        if (inv?.code) {
          remote = inv;
          this.setData({ invite: inv.code });
        }
      } catch {}
    }
    this.paint(remote);
  },
  paint(book) {
    this.book = book;
    if (!book?.id || book.archived) {
      this.setData({ ready: true, remote: false, paired: false, memberCards: [], invite: '', pending: '' });
      return;
    }
    store.cacheFamily(book, this.scope);
    const self = book.self || 'a';
    const isAdmin = self === 'a';
    const roles = book.coop?.roles || {};
    const labels = plan.labels(book);
    const creatorName = roles.a || (self === 'a' ? '我' : '另一半');
    const partnerName = roles.b || (self === 'b' ? '我' : '另一半');
    const memberCards = [
      {
        side: 'a',
        name: creatorName,
        initial: creatorName.slice(0, 1),
        tone: 'pine',
        isSelf: self === 'a',
        isAdmin: true,
        joined: true,
        canEdit: self === 'a',
        subtitle: '账本创建者 · 可管理成员与邀请',
      },
      book.paired
        ? {
            side: 'b',
            name: partnerName,
            initial: partnerName.slice(0, 1),
            tone: 'rose',
            isSelf: self === 'b',
            isAdmin: false,
            joined: true,
            canEdit: self === 'b' || isAdmin,
            subtitle: '已加入共享账本',
          }
        : {
            side: 'b',
            name: '等待另一半加入',
            initial: '?',
            tone: 'muted',
            isSelf: false,
            isAdmin: false,
            joined: false,
            canEdit: false,
            subtitle: '发微信邀请卡片即可一键加入',
          },
    ];
    const events = (book.events || []).map(e => ({
      who: labels[e.side] || '成员',
      what: e.what,
      note: [new Date(e.at).toLocaleDateString(), e.month, e.cents != null ? cash(e.cents) : ''].filter(Boolean).join(' · '),
    }));
    this.setData({
      ready: true,
      remote: true,
      paired: !!book.paired,
      isAdmin,
      pending: book.pending || '',
      personalCloud: store.status().connected,
      autoSync: !!book.sync?.enabled,
      autoFunds: book.sync?.autoFunds !== false,
      memberCards,
      events,
    });
  },
  startEdit(e) {
    const side = e.currentTarget.dataset.side;
    const card = this.data.memberCards.find(c => c.side === side);
    if (!card?.canEdit) return;
    const current = this.book?.coop?.roles?.[side] || '';
    this.setData({
      editingSide: side,
      editingTitle: card.isSelf ? '自己' : card.name,
      nickDraft: current,
      error: '',
    });
  },
  cancelEdit() { this.setData({ editingSide: '', nickDraft: '', error: '' }); },
  pickPreset(e) { this.setData({ nickDraft: e.currentTarget.dataset.role, error: '' }); },
  nickInput(e) { this.setData({ nickDraft: e.detail.value, error: '' }); },
  clearNick() { return this.commitNick(''); },
  saveNick() { return this.commitNick(this.data.nickDraft); },
  commitNick(role) {
    if (!this.book?.id || !this.data.editingSide) return;
    const side = this.data.editingSide;
    return this.run(async () => {
      const next = await disk.receive(store.request, 'familyChange', {
        id: this.book.id, revision: this.book.revision,
        change: { type: 'coop', op: 'role', role: String(role || '').trim(), side },
      }, this.book);
      this.setData({ editingSide: '', nickDraft: '' });
      this.paint(next);
      ui.toast('已更新家庭昵称');
    });
  },
  generateInvite() {
    if (!this.book?.id) return;
    return this.run(async () => {
      const res = await disk.receive(store.request, 'familyInvite', { id: this.book.id, revision: this.book.revision }, this.book);
      this.setData({ invite: res.code });
      this.paint(res);
    });
  },
  copyInvite() { wx.setClipboardData({ data: this.data.invite }); },
  cancelInvite() {
    if (!this.book?.id) return;
    return this.run(async () => {
      const res = await disk.receive(store.request, 'familyCancel', { id: this.book.id, revision: this.book.revision }, this.book);
      this.setData({ invite: '' });
      this.paint(res);
    });
  },
  approve() {
    if (!this.book?.id || !this.data.pending) return;
    return this.run(async () => {
      if (!(await ui.confirm('核对安全码 ' + this.data.pending, '确认后对方即可加入家庭账本并共同记账。', '确认加入'))) return;
      const res = await disk.receive(store.request, 'familyApprove', { id: this.book.id, revision: this.book.revision, check: this.data.pending }, this.book);
      this.setData({ invite: '' });
      this.paint(res);
    });
  },
  toggleAutoSync() {
    if (!this.book?.id) return;
    return this.run(async () => {
      const next = await store.request('familyPreference', { id: this.book.id, enabled: !this.data.autoSync });
      this.book.sync = next;
      store.rememberFamily(next, this.scope);
      this.setData({ autoSync: next.enabled });
    });
  },
  toggleAutoFunds() {
    if (!this.book?.id) return;
    return this.run(async () => {
      const enabled = !this.data.autoFunds;
      const next = await store.request('familyPreference', { id: this.book.id, autoFunds: enabled });
      this.book.sync = next;
      store.rememberFamily(next, this.scope);
      this.setData({ autoFunds: next.autoFunds });
      if (enabled) await store.syncFamilyFunds(true).catch(() => {});
      await this.read();
      ui.toast(enabled ? '已开启自动汇总资金' : '已关闭资金汇总');
    });
  },
  toggleEvents() { this.setData({ showEvents: !this.data.showEvents }); },
  connectPersonal() { wx.navigateTo({ url: '/pages/account/index' }); },
  backup() {
    if (!this.book?.id) return;
    return this.run(async () => {
      if (!await ui.confirm('导出家庭备份', '备份包含双方合并去重后的家庭流水与钱罐设置，请仅发送给可信接收人。', '导出')) return;
      const { goal, items, self, jars, coop } = this.book;
      const excluded = plan.omitted(this.book);
      await ui.shareBackup('小松家庭账本', {
        format: 'squirrel-family-v1', self, goal,
        items: items.filter(row => !excluded.has(row.id)),
        ...(coop?.rules?.length && { coop: { rules: coop.rules } }),
        ...(jars && { jars }),
      });
    });
  },
  leave() {
    if (!this.book?.id) return;
    return this.run(async () => {
      if (!(await ui.confirm('停止共享并退出？', '双方都会退出当前家庭账本，个人账本和历史数据不受影响。', '确认退出'))) return;
      await disk.receive(store.request, 'familyLeave', { id: this.book.id, revision: this.book.revision }, this.book);
      store.rememberFamily(null, this.scope);
      ui.toast('已退出家庭账本');
      wx.navigateBack();
    });
  },
  goBack() { wx.navigateBack(); },
});
