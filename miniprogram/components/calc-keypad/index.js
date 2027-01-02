const calc = require('../../lib/amount');

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    inline: { type: Boolean, value: false },
    visible: { type: Boolean, value: false },
    value: { type: String, value: '' },
    label: { type: String, value: '输入金额' },
    unit: { type: String, value: '¥' },
    confirmText: { type: String, value: '完成' },
    allowZero: { type: Boolean, value: true },
    disabled: { type: Boolean, value: false },
    confirmDisabled: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
    hasExpression: { type: Boolean, value: false },
  },
  data: {
    draft: '',
    preview: '',
    exprMode: false,
    err: '',
  },
  observers: {
    visible(show) {
      if (!this.properties.inline && show) {
        const initial = String(this.properties.value ?? '').trim();
        this._fresh = !!initial;
        this.syncPopup(initial);
      }
    },
  },
  methods: {
    syncPopup(raw) {
      const exprMode = calc.operator.test(raw);
      let preview = '';
      if (exprMode) {
        const res = calc.calculate(raw, { allowZero: this.properties.allowZero });
        if (!res.error) preview = res.clean;
      }
      this.setData({ draft: raw, exprMode, preview, err: '' });
    },
    tapKey(e) {
      const key = e.currentTarget.dataset.key;
      if (this.properties.disabled) return;
      if (this.properties.inline) {
        this.triggerEvent('key', { key });
        return;
      }
      if (key === '=') {
        return this.evaluatePopup();
      }
      try {
        const replace = !!this._fresh && /^[0-9.]$/.test(key);
        this._fresh = false;
        const next = calc.press(this.data.draft, key, replace);
        this.syncPopup(next);
      } catch (err) {
        this.setData({ err: err.message });
      }
    },
    evaluatePopup() {
      const raw = this.data.draft;
      if (!raw) return;
      const res = calc.calculate(raw, { allowZero: this.properties.allowZero });
      if (res.error) return this.setData({ err: res.error });
      this._fresh = false;
      this.setData({ draft: res.clean, exprMode: false, preview: '', err: '' });
    },
    tapPrimary() {
      if (this.properties.inline) {
        if (this.properties.hasExpression) {
          if (this.properties.disabled) return;
          return this.triggerEvent('key', { key: '=' });
        }
        if (this.properties.disabled || this.properties.confirmDisabled) return;
        return this.triggerEvent('confirm');
      }
      if (this.data.exprMode) {
        return this.evaluatePopup();
      }
      const raw = this.data.draft.trim();
      if (!raw) {
        if (this.properties.allowZero) {
          this.triggerEvent('confirm', { value: '' });
          this.triggerEvent('close');
          return;
        }
        return this.setData({ err: '请输入金额。' });
      }
      const res = calc.calculate(raw, { allowZero: this.properties.allowZero });
      if (res.error) return this.setData({ err: res.error });
      this.triggerEvent('confirm', { value: res.clean, cents: res.cents });
      this.triggerEvent('close');
    },
    closePopup() {
      this.triggerEvent('close');
    },
    noop() {},
  },
});
