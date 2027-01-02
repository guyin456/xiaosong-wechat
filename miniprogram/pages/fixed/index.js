const store = require('../../lib/store');
const fixed = require('../../lib/fixed');
const { CashPlan, CashSchedule } = require('../../lib/engine');
const { cash } = require('../../lib/ledger-view');
const ui = require('../../lib/ui');
const calcHost = require('../../lib/calc-host');
const nav = require('../../lib/nav');
const periods = [1,3,6,12];
const label = n => ({1:'每月',3:'每季度',6:'每半年',12:'每年'})[n] || '每 ' + n + ' 个月';

Page({
  ...calcHost,
  data:{ editing:false, rows:[], busy:false, error:'', name:'', amount:'', anchor:'', key:'',
    calcOpen:false, calcLabel:'', calcUnit:'¥', calcValue:'', calcAllowZero:false, backGuard:false },
  syncBackGuard() { nav.syncBackGuard(this, !!(this.data.calcOpen || this.data.editing)); },
  handleBack() {
    if (this.data.calcOpen) {
      this.setData({ calcOpen: false });
      nav.rearmBackGuard(this, !!this.data.editing);
      return;
    }
    if (this.data.editing) {
      this.render();
      nav.rearmBackGuard(this, false);
    }
  },
  onLoad() { this.scope = store.agentScope(); },
  onShow() {
    if (this.scope !== store.agentScope()) return wx.navigateBack();
    if (!this.data.editing) this.render();
  },
  render() {
    const state = store.status();
    this.revision = state.revision;
    const today = CashPlan.today();
    const rows = fixed.list(state).map(row => {
      const due = row.anchor ? CashSchedule.next(row,today,true) : '';
      return { ...row, value:cash(row.cents), cadence:label(row.interval), average:cash(row.monthly), due };
    });
    const total = rows.reduce((sum,row) => sum + row.monthly,0);
    this.setData({ rows, total:cash(total), editing:false, key:'', error:'' });
    this.syncBackGuard();
  },
  edit(event) {
    if (this.data.busy) return;
    const key = event.currentTarget.dataset.key || '';
    const row = this.data.rows.find(r=>r.key === key);
    const interval = row?.interval || 1;
    this.periods = periods.includes(interval) ? periods : [...periods,interval];
    this.setData({ editing:true, key, name:row?.name || '', amount:row ? String(row.cents/100) : '',
      anchor:row?.anchor || '', intervals:this.periods.map(label), index:this.periods.indexOf(interval), error:'' });
    this.syncBackGuard();
  },
  input(event) { this.setData({[event.currentTarget.dataset.field]:event.detail.value,error:''}); },
  interval(event) { this.setData({index:Number(event.detail.value),error:''}); },
  async pay(event) {
    const row = this.data.rows.find(r=>r.key === event.currentTarget.dataset.key);
    if (!row || this.scope !== store.agentScope()) return;
    const month = CashPlan.today().slice(0,7);
    const seen = store.checkedLedger().rows.some(r=>r.date.startsWith(month) && r.reportKind === 'expense' &&
      ([r.manualNote, r.note, r.merchant, r.reportCategory].includes(row.name) || r.cents === row.cents));
    if (seen && !await ui.confirm('本月有相似支出','已记过或导入过的付款无需再记。确定再记一笔吗？','继续')) return;
    if (this.scope !== store.agentScope()) return;
    wx.navigateTo({url:'/pages/entry/index?fixed=1',
      success:res=>res.eventChannel.emit('charge',{name:row.name, amount:String(row.cents/100)})});
  },
  save() { return this.commit(false); },
  remove() { return this.commit(true); },
  async commit(removing) {
    if (this.data.busy) return;
    this.setData({busy:true,error:''});
    try {
      if (removing && !await ui.confirm('移除固定开销？','后续规划不再预留，已经记过的流水会保留。','移除')) return;
      const state = store.status();
      if (this.scope !== store.agentScope() || this.revision !== state.revision) throw new Error('账本已更新，请返回后重试。');
      const { name,amount,index,anchor,key } = this.data;
      const next = fixed.change(state,key,removing ? null : {name,amount,interval:this.periods[index],anchor},ui.id());
      const s = next.profile?.settings || next.starter?.facts;
      const jars = require('../../lib/jars');
      const assigned = store.notebook().catalog?.jars;
      const extra = assigned?.reduce((n,item)=>n+(item.cents || 0),0) || 0;
      const increase = next.profile ? Math.max(fixed.budgetIncrease(next.profile),
        -jars.freeBudget(jars.settingsFor(next,assigned))/100) :
        s?.spend == null ? 0 : Math.max(0,fixed.list(next).reduce((n,r)=>n+r.monthly,extra)/100-s.spend);
      if (increase) {
        const updated = Math.round((s.spend+increase)*100)/100;
        if (!await ui.confirm('明细超出生活费预算','将每月生活费从 ' + cash(s.spend*100) + ' 调整至 ' +
          cash(updated*100) + '，再保存这项开销？','调整并保存')) return;
        s.spend = updated;
      }
      const agent = fixed.refreshAgent(store.agentState(), state, next);
      if (increase) agent.draft.facts.spend = s.spend;
      await store.saveAgent(next.profile,agent,this.revision,this.scope,undefined,store.chatVersion(),next.starter);
      this.render();
      ui.toast(removing ? '已移除' : '已保存');
    } catch (error) { this.setData({error:error.message}); }
    finally { this.setData({busy:false}); }
  },
});
