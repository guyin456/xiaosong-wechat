const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { CashPlan } = require('../../lib/engine');
const { DEDUCTION_PRESETS, estimate } = require('../../lib/income-tax');

const monthNames = Array.from({ length: 12 }, (_, i) => (i + 1) + ' 月');
function parseYuan(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
const showYuan = cents => (cents ? String(cents / 100) : '');

Page({
  data: {
    ready: false, busy: false, error: '', saved: false,
    year: Number(CashPlan.today().slice(0, 4)),
    base: '', housing: '', social: '', provident: '', companyProvident: '',
    additional: '', bonus: '', bonusMonthIndex: 0, mode: 'separate', extra: '',
    monthNames, hasBonus: false, showSchedule: false,
    presets: DEDUCTION_PRESETS.map(p => ({ ...p, active: false })),
    preview: null,
  },
  async onLoad() {
    this.scope = store.agentScope();
    this.companyTouched = false;
    try {
      await store.ensureOnline();
      if (this.scope !== store.agentScope()) throw new Error('账本已切换，请重新打开。');
      const book = store.notebook();
      this.revision = book.revision;
      const saved = book.tools?.income || null;
      const year = Number(CashPlan.today().slice(0, 4));
      if (saved) {
        this.companyTouched = saved.companyProvident !== saved.provident;
        this.setData({
          ready: true, saved: true, year,
          base: showYuan(saved.base),
          housing: showYuan(saved.housing),
          social: showYuan(saved.social),
          provident: showYuan(saved.provident),
          companyProvident: showYuan(saved.companyProvident),
          additional: showYuan(saved.additional),
          bonus: showYuan(saved.bonus),
          bonusMonthIndex: Math.max(0, Math.min(11, (saved.bonusMonth || 1) - 1)),
          mode: saved.mode === 'combined' ? 'combined' : 'separate',
          extra: showYuan(saved.extra),
        });
      } else {
        this.setData({ ready: true, saved: false, year });
      }
      this.recompute();
    } catch (e) {
      this.setData({ ready: true, error: e.message || '读取失败，请重试。' });
    }
  },
  buildDraft(strict = false) {
    const fields = [
      ['base', '税前月薪'], ['housing', '每月补贴'], ['social', '个人社保'],
      ['provident', '个人公积金'], ['companyProvident', '公司公积金'],
      ['additional', '专项附加扣除'], ['bonus', '税前年终奖'], ['extra', '其他税后月收入'],
    ];
    const out = {
      year: this.data.year,
      bonusMonth: this.data.bonusMonthIndex + 1,
      mode: this.data.mode,
    };
    for (const [k, label] of fields) {
      const val = parseYuan(this.data[k]);
      if (val === null) {
        if (strict) throw new Error('请核对' + label + '，最多两位小数。');
        return null;
      }
      out[k] = val;
    }
    return out;
  },
  recompute() {
    const draft = this.buildDraft(false);
    const hasBonus = !!(draft && draft.bonus > 0);
    if (!draft) return this.setData({ hasBonus: false, preview: null });
    const est = estimate(draft, this.data.year);
    const preview = est ? { ...est, monthsPreview: est.months.slice(0, 4) } : null;
    this.setData({ hasBonus, preview });
  },
  input(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const patch = { [field]: value, error: '' };
    if (field === 'companyProvident') this.companyTouched = true;
    if (field === 'provident' && !this.companyTouched) patch.companyProvident = value;
    if (field === 'additional') patch.presets = this.data.presets.map(p => ({ ...p, active: false }));
    this.setData(patch);
    this.recompute();
  },
  togglePreset(e) {
    const key = e.currentTarget.dataset.key;
    const presets = this.data.presets.map(p => p.key === key ? { ...p, active: !p.active } : p);
    const total = presets.filter(p => p.active).reduce((n, p) => n + p.amount, 0);
    this.setData({ presets, additional: total ? String(total) : '', error: '' });
    this.recompute();
  },
  pickBonusMonth(e) {
    this.setData({ bonusMonthIndex: Number(e.detail.value), error: '' });
    this.recompute();
  },
  pickMode(e) {
    this.setData({ mode: e.currentTarget.dataset.mode, error: '' });
    this.recompute();
  },
  toggleSchedule() {
    this.setData({ showSchedule: !this.data.showSchedule });
  },
  async save() {
    if (this.data.busy) return;
    let draft;
    try {
      draft = this.buildDraft(true);
      if (!draft.base && !draft.housing && !draft.bonus && !draft.extra) {
        throw new Error('请至少填写税前月薪或其他收入金额。');
      }
    } catch (e) {
      return this.setData({ error: e.message });
    }
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal(book => {
        const tools = book.tools || (book.tools = {});
        tools.income = draft;
      }, this.revision, this.scope);
      this.revision = store.notebook().revision;
      this.setData({ saved: true });
      ui.toast('已保存收入设置');
    } catch (e) {
      this.setData({ error: e.message || '保存失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },
  async clear() {
    if (this.data.busy || !this.data.saved) return;
    if (!await ui.confirm('清空收入设置？', '仅清除预估用的税前工资与个税参数，不影响任何已记账流水和资金余额。', '清空')) return;
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal(book => {
        if (book.tools) delete book.tools.income;
      }, this.revision, this.scope);
      this.revision = store.notebook().revision;
      this.companyTouched = false;
      this.setData({
        saved: false, base: '', housing: '', social: '', provident: '', companyProvident: '',
        additional: '', bonus: '', bonusMonthIndex: 0, mode: 'separate', extra: '',
        hasBonus: false, preview: null,
        presets: DEDUCTION_PRESETS.map(p => ({ ...p, active: false })),
      });
      ui.toast('已清空');
    } catch (e) {
      this.setData({ error: e.message || '操作失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
