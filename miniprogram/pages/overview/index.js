const store = require('../../lib/store');
const { overview, money, expenseRows } = require('../../lib/plan');
const { CashPlan: finance } = require('../../lib/engine');
const { totals } = require('../../lib/ledger-view');
const jars = require('../../lib/jars');
const ui = require('../../lib/ui');
Page({
  ...require('./buckets'),
  data: { plan: null, tab: 'jars', detail: false, error: '', showAll: false },
  onLoad(options={}) {
    this.from = options.from;
    this.requestedJar=options.jar;
    this.requestedBook=options.book;
    this.entryMonth = options.month;
    if (['family','saving'].includes(options.scope)) this.setData({tab:options.scope});
    if (options.scope==='saving') wx.setNavigationBarTitle?.({title:'收入与长期测算'});
    if (finance.validDay(options.month+'-01')) this.month = this.forecastMonth = options.month;
  },
  onHide() { this.offSync?.(); },
  onUnload() { this.readId=(this.readId || 0)+1; this.offSync?.(); },
  switchTab(event) {
    if (this.data.saving) return;
    const tab=event.currentTarget.dataset.tab;
    this.setData({tab,editing:false,error:'',breakdown:null});
    if (tab==='family' && !this.familyChecked) return this.readFamily();
  },
  togglePlans() {
    this.setData({ showAll: !this.data.showAll });
  },
  onShow() {
    this.leaving = false;
    this.offSync?.();
    this.offSync = store.watchSync(()=>this.render());
    this.render();
    const status = store.status();
    if (this.data.ready && this.data.tab!=='saving' && (store.familyLink() || this.data.tab==='family')) return this.readFamily();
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
      if (state.cloud && !state.connected) return this.setData({ready:false,plan:null,editing:false});
      if (this.scope !== store.agentScope()) {
        this.familyBook=null;
        this.setData({editing:false,jarEdit:null,house:null,breakdown:null});
      }
      this.scope = store.agentScope();
      const {catalog,tools} = store.notebook();
      const settings = jars.settingsFor(state,catalog?.jars,this.month||finance.asMonth(finance.today()));
      const projection=this.data.tab==='saving'&&Object.keys(tools?.accounts||{}).length?
        require('../../lib/finance-tools').balances(tools,store.checkedLedger().rows,finance.today()):null;
      const live=!!(projection?.list.length&&!projection.unassigned&&projection.total>=0&&!state.syncing&&!state.syncMessage);
      const profile=live&&state.profile&&!this.data.useOriginal?
        {...state.profile,last:null,settings:{...state.profile.settings,cash:projection.total/100,cashEdited:true,start:finance.today()}}:state.profile;
      const plan = overview(profile, this.forecastMonth);
      const items = plan ? expenseRows(state.profile.settings) : [];
      const all = store.checkedLedger().rows;
      const today = finance.asMonth(finance.today());
      const month = this.month || today;
      const months = [...new Set([...all.map(r=>finance.asMonth(r.date)), ...(plan?.months || []), today, month])].sort();
      const rows = all.filter(r=>r.date.startsWith(month));
      const {report,income,net} = totals(rows);
      const amounts = jars.display(settings, month, all, store.jarChoices(), catalog);
      const groups = new Map();
      if (!settings) for (const row of rows) {
        if (!['expense','refund'].includes(row.reportKind)) continue;
        const key = row.categoryGroup || row.reportCategory;
        groups.set(key,(groups.get(key)||0)+(row.reportKind==='expense'?1:-1)*row.cents);
      }
      const available = jars.freeBudget(settings);
      const allJars = [...amounts.monthly, ...amounts.cycles];
      const monthly = amounts.monthly.map(j => ({ ...j, published: store.familyLink()?.jarKeys?.includes(j.key) || false }));
      const visibleMonthly = monthly.filter(j => j.key !== 'living-rest');
      const jarRules = require('../../lib/jar-rules');
      const jarQuota = (catalog?.jars || []).filter(r => r.key.startsWith('custom-'))
        .reduce((n, r) => n + jarRules.monthlyEquivalent(jarRules.amountAt(r, month) || 0, r.cadence), 0);
      const hasCycleJars = (catalog?.jars || []).some(r => r.key.startsWith('custom-') && (r.cadence === 'quarter' || r.cadence === 'year'));
      this.setData({
        hasLive:live,channelCash:projection?money(projection.total/100):'',unassigned:projection?.unassigned||0,
        plan, ready:true, activeFamily:!!store.familyLink(), hasBudget:!!(state.profile || state.starter?.facts.spend),
        groups:[...groups].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([key,n])=>({
          key,amount:money(n/100),icon:require('../../lib/icons').picture(key,'expense',catalog),
        })),
        jars: {
          ...amounts,
          monthly,
          visibleMonthly,
          jarQuota: jarQuota ? money(jarQuota / 100) : amounts.allocation,
          hasCycleJars,
          available:available>0 ? money(available/100) : '',
          excess:available<0 ? money(-available/100) : '',
          over: visibleMonthly.filter((item) => item.over).length,
          hasBills: !!rows.length, hasSettings:!!settings, income,
          spent: net,
          review: report.review,
          future: month > today,
        },
        savings: plan ? plan.flow.slice(1, 4) : [],
        monthLabel: month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月',
        month,
        months,
        monthIndex: months.indexOf(month),
        items,
        error: '',
      });
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
  monthChange(e) {
    const value = e.detail.value;
    this.month = this.forecastMonth = finance.validDay(value+'-01') ? value : this.data.months[Number(value)];
    this.render();
    this.paintFamily();
  },
  editBudget() {
    if (this.data.saving) return;
    const state = store.status();
    this.revision = state.revision;
    this.setData({editing:!this.data.editing, error:'', amount:String(state.profile?.settings.spend || state.starter?.facts.spend || '')});
  },
  input(e) { this.setData({amount:e.detail.value,error:''}); },
  async saveBudget() {
    if (this.data.saving || !this.data.editing) return;
    this.setData({saving:true,error:''});
    try {
      const state=store.status();
      if (this.scope !== store.agentScope() || this.revision !== state.revision)
        throw new Error('规划已更新，请取消后重新调整。');
      const next=jars.budgetChange(state,this.data.amount);
      const gap=jars.freeBudget(jars.settingsFor(next,store.notebook().catalog?.jars));
      if (gap<0) throw new Error('已分配的金额超出新预算 '+money(-gap/100)+'，请先调低钱罐预算。');
      const agent=require('../../lib/fixed').refreshAgent(store.agentState(),state,next);
      agent.draft.facts.spend=Number(this.data.amount);
      await store.saveAgent(next.profile,agent,this.revision,this.scope,undefined,store.chatVersion(),next.starter);
      this.setData({editing:false});
      this.render();
      ui.toast('每月预算已更新');
    } catch (error) { this.setData({error:error.message}); }
    finally { this.setData({saving:false}); }
  },
  group(e) {
    wx.navigateTo({url:'/statements/index?kind=category&month='+this.data.month+'&key='+encodeURIComponent(e.currentTarget.dataset.key)});
  },
  forecastChange(event) {
    this.forecastMonth = this.data.plan.months[Number(event.detail.value)];
    this.render();
  },
  openJar(e) {
    const { key, count } = e.currentTarget.dataset;
    if (this.leaving) return;
    if (this.data.tab==='family') return this.familyDetailsFor(key);
    const month = this.data.month;
    if (!count) {
      if (this.data.jars.future) return ui.toast('未来月份仅展示预计分配。');
      const jar = [...this.data.jars.monthly,...this.data.jars.cycles].find(r=>r.key===key);
      if (!jar) return;
      const today = finance.today();
      const date = today.startsWith(month) ? today : month+'-01';
      this.leaving = true;
      return wx.navigateTo({url:'/pages/entry/index?fixed=1&date='+date,
        success:r=>r.eventChannel.emit('charge',{name:jar.name,amount:'',jar:key,path:jar.paths.length===1 ? jar.paths[0] : ''}),
        fail:()=>{this.leaving=false;}});
    }
    this.leaving = true;
    const jar = [...this.data.jars.monthly, ...this.data.jars.cycles].find(r => r.key === key);
    let extra = '';
    if (jar?.cycleStart && jar.cycleStart < month) {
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
  openFunds(){wx.navigateTo({url:'/statements/assets'})},
  changeBasis(){
    this.setData({useOriginal:!this.data.useOriginal});
    this.render();
  },
  toggleDetail() {
    this.setData({ detail: !this.data.detail });
  },
  go(e) {
    const target = e.currentTarget.dataset.to;
    const prompts = {
      setup: this.data.plan ? '我想调整存钱计划' : '帮我制定一份存钱计划，还需要补充哪些信息？',
      living: '请结合我每月的生活费预算和固定开支，建议怎么分配日常开销？',
      expense: '我想添加一笔用钱计划',
    };
    if (Object.prototype.hasOwnProperty.call(prompts, target)) {
      let text = prompts[target];
      const ref = e.currentTarget.dataset.ref;
      if (ref) {
        const item = expenseRows(store.status().profile.settings).find((x) => x.ref === ref);
        if (item) text = '我想调整「' + item.name + '」';
      }
      if (this.from === 'assistant') {
        this.getOpenerEventChannel?.()?.emit?.('compose',text);
        return wx.navigateBack();
      }
      return wx.navigateTo({url:'/pages/assistant/index?from=jars&month='+this.data.month,
        success:r=>r.eventChannel.emit('compose',text)});
    }
    const ledger = '/statements/index?month=' + this.data.month;
    const urls = { rules:'/pages/fixed/index', bills: ledger, review: ledger + '&check=1' };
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
