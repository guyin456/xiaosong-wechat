const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { CashPlan } = require('../../lib/engine');
const { CITY_PRESETS, fromRates, estimate } = require('../../lib/income-tax');
const calcHost = require('../../lib/calc-host');
const nav = require('../../lib/nav');

const monthNames = Array.from({ length: 12 }, (_, i) => (i + 1) + '月');
function parseYuan(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
function parsePercent(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s) || Number(s) > 50) return null;
  return Math.round(Number(s) * 100);
}
function parseMonths(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  if (!/^\d{1,2}(\.\d)?$/.test(s) || Number(s) > 36) return null;
  return Math.round(Number(s) * 10);
}
const showYuan = cents => (cents ? String(cents / 100) : '');
const showRate = bp => String(Number((bp / 100).toFixed(2)));
const showMonths = tenths => (tenths ? String(Number((tenths / 10).toFixed(1))) : '');
function matchCity(sr, pr) {
  return CITY_PRESETS.find(c => c.socialRate === sr && c.providentRate === pr)?.key || '';
}

Page({
  ...calcHost,
  data: {
    ready: false, busy: false, error: '', saved: false,
    year: Number(CashPlan.today().slice(0, 4)),
    base: '', housing: '', bonusMonths: '', bonusMonthIndex: 0, stock: '',
    socialRate: '10.5', providentRate: '7', capBase: '',
    cityKey: 'sh', cities: CITY_PRESETS, monthNames,
    hasBonus: false, hasStock: false, showSchedule: false, preview: null,
    calcOpen: false, calcLabel: '', calcUnit: '¥', calcValue: '', calcAllowZero: true, backGuard: false,
  },
  syncBackGuard() { nav.syncBackGuard(this, !!this.data.calcOpen); },
  handleBack() {
    if (this.data.calcOpen) {
      this.setData({ calcOpen: false });
      nav.rearmBackGuard(this, false);
    }
  },
  async onLoad() {
    this.scope = store.agentScope();
    try {
      await store.ensureOnline();
      if (this.scope !== store.agentScope()) throw new Error('账本已切换，请重新打开。');
      const book = store.notebook();
      this.revision = book.revision;
      const saved = book.tools?.income || null;
      const year = Number(CashPlan.today().slice(0, 4));
      if (saved) {
        const sr = saved.socialRate ?? (saved.base > 0 ? Math.round((saved.social || 0) * 10000 / saved.base) : 1050);
        const pr = saved.providentRate ?? (saved.base > 0 ? Math.round((saved.provident || 0) * 10000 / saved.base) : 700);
        const bm = saved.bonusMonths ?? (saved.base > 0 && saved.bonus > 0 ? Math.round(saved.bonus * 10 / saved.base) : 0);
        this.setData({
          ready: true, saved: true, year,
          base: showYuan(saved.base),
          housing: showYuan(saved.housing),
          bonusMonths: showMonths(bm),
          bonusMonthIndex: Math.max(0, Math.min(11, (saved.bonusMonth || 1) - 1)),
          stock: showYuan(saved.stock || 0),
          socialRate: showRate(sr),
          providentRate: showRate(pr),
          capBase: showYuan(saved.capBase || 0),
          cityKey: matchCity(sr, pr),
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
    const base = parseYuan(this.data.base);
    if (base === null) { if (strict) throw new Error('请核对税前月薪，最多两位小数。'); return null; }
    const housing = parseYuan(this.data.housing);
    if (housing === null) { if (strict) throw new Error('请核对每月补贴。'); return null; }
    const capBase = parseYuan(this.data.capBase);
    if (capBase === null) { if (strict) throw new Error('请核对缴费基数上限。'); return null; }
    const socialRate = parsePercent(this.data.socialRate);
    if (socialRate === null) { if (strict) throw new Error('社保比例请填 0~50 之间的数字。'); return null; }
    const providentRate = parsePercent(this.data.providentRate);
    if (providentRate === null) { if (strict) throw new Error('公积金比例请填 0~50 之间的数字。'); return null; }
    const bonusMonths = parseMonths(this.data.bonusMonths);
    if (bonusMonths === null) { if (strict) throw new Error('年终奖月数请填 0~36 之间的数字（如 3 或 2.5）。'); return null; }
    const stock = parseYuan(this.data.stock);
    if (stock === null) { if (strict) throw new Error('请核对全年税前股票金额。'); return null; }
    return fromRates({
      base, housing, socialRate, providentRate, capBase, bonusMonths, stock,
      bonusMonth: this.data.bonusMonthIndex + 1,
      year: this.data.year,
    });
  },
  recompute() {
    const draft = this.buildDraft(false);
    if (!draft || (!draft.base && !draft.housing && !draft.stock)) {
      return this.setData({ hasBonus: false, hasStock: false, preview: null });
    }
    const preview = estimate(draft, this.data.year);
    if (preview) {
      const annualInsCents = ((draft.social || 0) + (draft.provident || 0)) * 12;
      const totalGross = preview.annualNetCents + annualInsCents + preview.annualTaxCents;
      if (totalGross > 0) {
        const pct = v => Math.max(v > 0 ? 2 : 0, Math.round(v * 100 / totalGross));
        preview.split = {
          netPct: pct(preview.annualNetCents),
          insPct: pct(annualInsCents),
          taxPct: pct(preview.annualTaxCents),
          netLabel: Math.round(preview.annualNetCents * 100 / totalGross) + '%',
          insLabel: Math.round(annualInsCents * 100 / totalGross) + '%',
          taxLabel: Math.round(preview.annualTaxCents * 100 / totalGross) + '%',
        };
      }
      const maxMonth = Math.max(1, ...preview.months.map(m => m.netCents || 0));
      preview.months = preview.months.map(m => ({ ...m, barPct: Math.max(8, Math.round((m.netCents || 0) * 100 / maxMonth)) }));
    }
    this.setData({ hasBonus: draft.bonus > 0, hasStock: draft.stock > 0, preview });
  },
  input(e) {
    const field = e.currentTarget.dataset.field;
    const value = e.detail.value;
    const patch = { [field]: value, error: '' };
    if (field === 'socialRate' || field === 'providentRate') {
      const sr = parsePercent(field === 'socialRate' ? value : this.data.socialRate);
      const pr = parsePercent(field === 'providentRate' ? value : this.data.providentRate);
      patch.cityKey = sr != null && pr != null ? matchCity(sr, pr) : '';
    }
    this.setData(patch);
    this.recompute();
  },
  pickCity(e) {
    const city = CITY_PRESETS.find(c => c.key === e.currentTarget.dataset.key);
    if (!city) return;
    this.setData({
      cityKey: city.key,
      socialRate: showRate(city.socialRate),
      providentRate: showRate(city.providentRate),
      error: '',
    });
    this.recompute();
  },
  pickBonusMonth(e) {
    this.setData({ bonusMonthIndex: Number(e.detail.value), error: '' });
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
      if (!draft.base && !draft.housing && !draft.stock) throw new Error('请填写税前月薪（Base）或股票金额。');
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
    if (!await ui.confirm('清空收入设置？', '仅清除预估用的税前工资与比例，不影响任何已记账流水和资金余额。', '清空')) return;
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal(book => {
        if (book.tools) delete book.tools.income;
      }, this.revision, this.scope);
      this.revision = store.notebook().revision;
      this.setData({
        saved: false, base: '', housing: '', bonusMonths: '', bonusMonthIndex: 0, stock: '',
        socialRate: '10.5', providentRate: '7', capBase: '', cityKey: 'sh',
        hasBonus: false, hasStock: false, showSchedule: false, preview: null,
      });
      ui.toast('已清空');
    } catch (e) {
      this.setData({ error: e.message || '操作失败，请重试。' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
