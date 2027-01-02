module.exports = {
  openCalc(e) {
    if (this.data.busy || this.data.disabled) return;
    const d = e.currentTarget.dataset;
    const field = d.field || '';
    const handler = d.handler || 'input';
    const label = d.label || '输入金额';
    const unit = d.unit !== undefined ? d.unit : '¥';
    const allowZero = d.allowZero !== '0' && d.allowZero !== false;
    let value = d.value;
    if (value === undefined && field) {
      value = field
        .replace(/\[(\d+)\]/g, '.$1')
        .split('.')
        .reduce((o, k) => (o == null ? '' : o[k]), this.data);
    }
    this._calcTarget = { field, handler, dataset: d };
    this.setData({
      calcOpen: true,
      calcLabel: label,
      calcUnit: unit,
      calcValue: String(value ?? ''),
      calcAllowZero: allowZero,
    });
    this.syncBackGuard?.();
  },
  closeCalc() {
    if (!this.data.calcOpen) return;
    this.setData({ calcOpen: false });
    this.syncBackGuard?.();
  },
  confirmCalc(e) {
    const value = String(e.detail?.value ?? '');
    const target = this._calcTarget;
    this.setData({ calcOpen: false });
    this.syncBackGuard?.();
    if (!target) return;
    const fn = this[target.handler];
    if (typeof fn === 'function') {
      fn.call(this, { currentTarget: { dataset: target.dataset }, detail: { value } });
    }
  },
};
