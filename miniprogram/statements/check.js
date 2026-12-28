const store = require('../lib/store');
const ui = require('../lib/ui');
const { byMonth, sourceName, familyKey } = require('../lib/reconcile');
const { kinds, channels } = require('../lib/journal');
const { cash:value } = require('../lib/ledger-view');
const hints = {
  check: '疑似重复的手记暂不计入，确认是两笔后再分开。',
  missing: '已计入，还没匹配到支付流水。',
  only: '已计入，无需补记。',
  done: '配对后按实际账单统计。',
};
const billName = (bill) => bill.overrideNote || bill.merchant || bill.description || bill.reportCategory;
function billView(bill) {
  return { key: bill.key, label: billName(bill), amount: value(bill.cents),
    info: [bill.date.slice(5), bill.time?.slice(0,5), sourceName(bill), kinds[bill.reportKind] || bill.reason].filter(Boolean).join(' · ') };
}
function card(item) {
  const { row, state, choices = [], bill, explicit } = item;
  const tag = state === 'separate' ? row.channel === 'cash' ? '现金' : '单独计入'
    : state === 'matched' ? explicit ? '已确认' : '自动匹配' : state === 'missing' ? '仅手记'
    : choices.length > 1 ? choices.length + ' 笔相似' : choices[0]?.reason || '请重新核对';
  const amount = choices[0]?.bill.cents ?? bill?.cents;
  return { id: row.id, state, tag, name: row.note || row.category, amount: value(row.cents),
    info: row.date.slice(5) + ' · ' + channels[row.channel] + ' · ' + kinds[row.kind],
    bill: bill ? billView(bill) : choices.length === 1 ? billView(choices[0].bill) : null,
    gap: amount && amount !== row.cents && choices.length <= 1 ? '相差 ' + value(Math.abs(amount - row.cents)) : '',
    cash: row.channel === 'cash', choices: choices.length };
}
function monthView(result, month, selected, limit) {
  const part = byMonth(result, month);
  const counts = {
    check: part.check.length + part.reviews.length,
    missing: part.missing.length,
    only: part.only.length,
    done: part.matched.length + part.separate.length + part.confirmed.length,
  };
  const labels = { check: '待核对', missing: '仅手记', only: '仅账单', done: '已处理' };
  const tab = selected && counts[selected] ? selected : Object.keys(counts).find((key) => counts[key]) || 'done';
  const cards = (tab === 'done' ? part.matched.concat(part.separate) : tab === 'only' ? [] : part[tab])
    .slice().sort((a,b) => b.row.date.localeCompare(a.row.date)).slice(0,limit).map(card);
  const list = tab === 'check' ? part.reviews : tab === 'only' ? part.only : tab === 'done' ? part.confirmed : [];
  const extra = list.slice().sort((a,b) => b.date.localeCompare(a.date)).slice(0, limit - cards.length).map(billView);
  return { tab, cards, extra, more: counts[tab] > limit, hint: hints[tab],
    matched: part.matched.length, pending: counts.check, duplicates: part.duplicates.length,
    tabs: Object.keys(counts).filter(key => counts[key]).map((key) => ({ key, label: labels[key], count: counts[key] })) };
}
function share(row) {
  const key = familyKey(row.manualId ? 'manual:' + row.manualId : row.key);
  const entry = { key, alternate: familyKey(row.key), month: row.date.slice(0, 7),
    cents: row.cents, name: row.reportCategory === '待分类' ? '共同开销' : row.reportCategory };
  wx.navigateTo({ url: '/pages/family/index', success: (result) => result.eventChannel.emit('expense', entry) });
}
const actions = {
  openEntry(event) {
    const { id, day } = event.currentTarget.dataset;
    const query = id ? '?id=' + encodeURIComponent(id) : day ? '?date=' + day : '';
    wx.navigateTo({ url:'/pages/entry/index' + query,
      events: { saved: (month) => { this.tab = ''; this.setData({ month:this.data.scope ? this.data.month : month, keyword:'', status:'' }); } } });
  },
  showCheck() {
    if (!this.result || this.data.scope) return;
    const check = monthView(this.result, this.data.month, this.tab, this.checkLimit || 24);
    this.tab = check.tab;
    this.setData({ check });
  },
  section(event) {
    this.tab = event.currentTarget.dataset.tab;
    this.checkLimit = 24;
    this.showCheck();
  },
  nextChecks() {
    this.checkLimit = (this.checkLimit || 24) + 24;
    this.showCheck();
  },
  async recordDecision(change) {
    if (this.data.busy || !this.result) return;
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal(change, this.revision, this.owner);
      this.closeMatch();
      this.tab = '';
      ui.toast('对账已更新');
    } catch (error) {
      this.closeMatch();
      this.setData({ error: error.message });
      ui.toast(error.message);
    } finally {
      this.setData({ busy: false });
      this.render();
    }
  },
  findMatch(event) {
    const id = event.currentTarget.dataset.id;
    const item = this.result.cases.find((entry) => entry.row.id === id);
    if (!item) return;
    this.current = item;
    this.setData({ looking: card(item), lookup: '' });
    this.filterBills();
  },
  filterBills(event) {
    const lookup = event?.detail.value || '';
    const text = lookup.trim().toLowerCase();
    const { row, choices } = this.current;
    const ranked = new Map(choices.map((choice, i) => [choice.bill.key, i]));
    const possible = this.result.free.filter((bill) => bill.reportKind === row.kind &&
      (!text || [bill.date, bill.merchant, bill.description, bill.cents / 100, sourceName(bill)]
        .some((v) => String(v).toLowerCase().includes(text))));
    const distance = (bill) => ranked.get(bill.key) ?? (choices.length + Math.abs(Date.parse(bill.date) - Date.parse(row.date)) / 86400000);
    possible.sort((a,b) => distance(a) - distance(b));
    this.setData({ lookup, found: possible.slice(0,60).map(billView), truncated: possible.length > 60 });
  },
  closeMatch() { this.current = null; this.setData({ looking: null, found: [] }); },
  async pair(event) {
    const { id, key } = event.currentTarget.dataset;
    const item = this.current || this.result.cases.find((entry) => entry.row.id === id);
    const bill = this.result.free.find((entry) => entry.key === key);
    if (!item || !bill || bill.reportKind !== item.row.kind) return;
    const row = item.row;
    const body = '手记 ' + row.date + ' ' + value(row.cents) + '\n' +
      sourceName(bill) + ' ' + bill.date + ' ' + billName(bill) + ' ' + value(bill.cents) +
      '\n合并后只按账单统计，保留手记原文。已共享的家庭金额需单独核对。';
    if (!await ui.confirm('确认是同一笔？', body, '按账单记')) return;
    return this.recordDecision((draft) => {
      const record = draft.rows.find((entry) => entry.id === row.id);
      delete record.separate;
      record.link = key;
    });
  },
  async separate(event) {
    const { id, action } = event.currentTarget.dataset;
    if (action === 'split' && !await ui.confirm('单独计入这笔手记？', '手记和账单将分别计入总额。可以在「已处理」中恢复自动匹配。', '单独计入')) return;
    return this.recordDecision((draft) => {
      const record = draft.rows.find((entry) => entry.id === id);
      delete record.link;
      if (action === 'split') record.separate = true;
      else delete record.separate;
    });
  },
  async accept(event) {
    const { key, undo } = event.currentTarget.dataset;
    const keys = key ? [key] : this.result.only.filter((bill) => bill.date.startsWith(this.data.month)).map((bill) => bill.key);
    if (!key && !await ui.confirm('确认本月 ' + keys.length + ' 笔账单？',
      '这些交易已计入收支。确认后不再参与自动匹配，可在「已处理」逐笔撤销。', '全部确认')) return;
    return this.recordDecision((draft) => {
      if (undo) draft.accepted = draft.accepted.filter((item) => item !== key);
      else draft.accepted.push(...keys);
    });
  },
};
module.exports = { actions, monthView, share };
