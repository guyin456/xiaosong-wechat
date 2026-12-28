const store = require('../../lib/store');
const ui = require('../../lib/ui');
const categories = require('../../lib/classification');
const { CashPlan } = require('../../lib/engine');
const { channels, kinds } = require('../../lib/journal');
const { familyKey } = require('../../lib/reconcile');
const options = (map) => Object.keys(map).map((key) => ({ key, label: map[key] }));
const preference = (scope) => 'squirrel-channel-' + scope;
Page({
  data: {
    amount: '', note: '', date: '', kind: 'expense', channel: 'wechat', category: '',
    kinds: options(kinds), channels: options(channels), sharing: false, error: '', busy: false,
  },
  onLoad(options = {}) {
    this.scope = store.agentScope();
    const ledger = store.notebook();
    this.revision = ledger.revision;
    this.old = ledger.rows.find((item) => item.id === options.id);
    if (options.id && !this.old) {
      this.setData({ error: '该手记已变动，请返回刷新。', disabled: true });
      return;
    }
    const today = CashPlan.today();
    const last = wx.getStorageSync(preference(this.scope));
    const channel = this.data.channels.some((item) => item.key === last) ? last : 'wechat';
    const date = CashPlan.validDay(options.date || '') ? options.date : today;
    this.id = this.old?.id || 'm' + ui.id();
    const fields = { today, date, channel, cloud: store.status().cloud };
    if (this.old) {
      const { note, cents, kind, channel, category, date } = this.old;
      Object.assign(fields, { editing: true, note, amount: String(cents / 100), kind, channel, category, date });
      const tag = ledger.catalog?.tags['manual:' + this.old.id];
      fields.category = tag ? tag.slice(2) : kind === 'income' || category === '待分类' ? '' : categories.standardPath(category);
      wx.setNavigationBarTitle({ title: '修改记录' });
    }
    if (!this.old && options.fixed === '1') {
      this.getOpenerEventChannel?.()?.on?.('charge', ({name,amount}) => {
        this.setData({ note:name, amount, category:categories.fixedPath(name) });
      });
    }
    fields.channelIndex = this.data.channels.findIndex(c => c.key === fields.channel);
    fields.channelName = channels[fields.channel];
    this.setData(fields);
  },
  input(event) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value, error: '' });
  },
  select(event) {
    const { key, value } = event.currentTarget.dataset;
    if (key === 'kind' && categories.prefix(value) !== categories.prefix(this.data.kind))
      this.setData({ category:'' });
    this.setData({ [key]: value, error: '' });
  },
  channel(event) {
    const channelIndex = Number(event.detail.value);
    const { key, label } = this.data.channels[channelIndex];
    this.setData({ channelIndex, channel:key, channelName:label });
  },
  category() {
    if (this.data.busy) return;
    categories.open(this.data.kind,this.data.category, category => {
      this.setData({ category,error:'' });
      this.picked = true;
    }, ({before,revision}) => {
      if (before === this.revision) this.revision = revision;
    });
  },
  toggle() { this.setData({ sharing: !this.data.sharing }); },
  async remove() {
    if (this.data.busy || !this.old) return;
    if (!(await ui.confirm('删除这笔手记？', '保留导入的原始流水和已经记入家庭的记录。', '删除'))) return;
    this.setData({ busy: true });
    try {
      await store.updateJournal((draft) => {
        draft.rows = draft.rows.filter((row) => row.id !== this.id);
      }, this.revision, this.scope);
      wx.navigateBack();
    } catch (error) { this.setData({ busy: false, error: error.message }); }
  },
  async save() {
    if (this.data.busy || this.data.disabled) return;
    const { kind, date, amount, note, channel, sharing } = this.data;
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(amount) || !(Number(amount) > 0))
      return this.setData({ error: '金额需要大于 0，最多填两位小数。' });
    if (date > this.data.today) return this.setData({ error: '请选择今天或之前的日期。' });
    const cents = Math.round(Number(amount) * 100);
    const category = kind === 'income' ? '其他' : categories.base(this.data.category,note);
    const row = { id: this.id, date, cents, note: note.trim(), kind, channel, category };
    const old = this.old;
    if (old && old.cents === cents && old.kind === kind && old.date === date && old.channel === channel) {
      if (old.link) row.link = old.link;
      if (old.separate) row.separate = true;
    }
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal((draft) => {
        if (old) draft.rows = draft.rows.map((entry) => entry.id === row.id ? row : entry);
        else draft.rows.push(row);
        if (!old || this.picked || categories.prefix(old.kind) !== categories.prefix(kind))
          categories.tag(draft, 'manual:' + row.id, kind, this.data.category);
      }, this.revision, this.scope);
    } catch (error) {
      this.setData({ busy: false, error: error.message });
      return;
    }
    try { wx.setStorageSync(preference(this.scope), channel); } catch {}
    const event = this.getOpenerEventChannel?.();
    event?.emit?.('saved', date.slice(0,7));
    if (sharing && kind === 'expense') {
      const match = store.checkedLedger().cases.find((item) => item.row.id === row.id);
      const entry = { key: familyKey('manual:' + row.id), month: date.slice(0,7),
        alternate: match?.bill ? familyKey(match.bill.key) : '',
        name: category === '待分类' ? '共同开销' : category, cents: match?.bill?.cents || cents };
      this.setData({ saved: true });
      wx.navigateTo({ url:'/pages/family/index',
        success:result => result.eventChannel.emit('expense',entry),
        fail:() => this.setData({ saved:false, disabled:true, busy:false, error:'个人记录已保存，可在全部账单中再次共享。' }) });
    } else {
      wx.navigateBack({ success: () => ui.toast('已保存') });
    }
  },
  onShow() { if (this.data.saved) wx.navigateBack(); },
});
