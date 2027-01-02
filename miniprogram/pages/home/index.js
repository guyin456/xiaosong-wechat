const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { CashPlan } = require('../../lib/engine');
const { dashboard, cash, periods, recentRange, recentPage } = require('../../lib/ledger-view');

Page({
  closeSwipe:require('../../lib/swipe').closeSwipe,
  data: { locked:true, warming:false, preview:null, lockError:'', busy:false, recent:[], periods, rangeOpen:false, customOpen:false, rangeError:'' },
  onShow() {
    this.visible = true;
    this.offSync?.();
    this.offSync = store.watchSync(()=>this.render(),totals=>{
      if (this.data.locked && this.owner===store.agentScope()) this.setData({preview:totals});
    });
    this.offJob?.();
    let first = true;
    this.offJob = store.migration.watch(job => {
      this.setData({job});
      if (!first && (job?.state === 'done' || job?.state === 'paused')) this.render();
    });
    first = false;
    this.render();
    if ((this.data.locked || this.data.warming) && !this.data.signedOut) return this.reconnect();
  },
  onHide() { this.visible=false; this.offJob?.(); this.offSync?.(); },
  onUnload() { this.visible=false; this.offJob?.(); this.offSync?.(); },
  dismiss() { if (store.migration.status()?.state === 'done') store.migration.discard(); },
  pickMonth(e) {
    if (this.data.locked || this.data.warming) return;
    const value = e.detail?.value;
    if (!CashPlan.validDay(value + '-01') || value > CashPlan.today().slice(0,7)) return;
    this.chosen = value;
    this.resetRecent();
    this.render();
  },
  thisMonth() { if (this.data.locked || this.data.warming) return; this.chosen = ''; this.resetRecent(); this.render(); },
  closeRange() {
    this.setData({rangeOpen:false,customOpen:false,rangeError:'',draftStart:'',draftEnd:''});
  },
  resetRecent() {
    this.filter=undefined;
    this.recentIndex=0;
    this.closeRange();
  },
  toggleRange() {
    if (this.data.locked || this.data.warming) return;
    if (this.data.rangeOpen) return this.closeRange();
    this.setData({rangeOpen:true});
    wx.nextTick?.(()=>wx.pageScrollTo?.({selector:'#recent',duration:150}));
  },
  chooseRange(e) {
    const key=e.currentTarget.dataset.key;
    if (this.data.locked || this.data.warming || !periods.some(p=>p.key===key)) return;
    if (key==='custom') return this.setData({customOpen:true,rangeError:'',
      draftStart:this.data.period.start,draftEnd:this.data.period.end});
    this.applyRange({key});
  },
  editDate(e) {
    const field=e.currentTarget.dataset.field;
    if (['draftStart','draftEnd'].includes(field)) this.setData({[field]:e.detail.value,rangeError:''});
  },
  customRange() {
    this.applyRange({key:'custom',start:this.data.draftStart,end:this.data.draftEnd});
  },
  applyRange(filter) {
    if (this.data.locked || this.data.warming || this.owner!==store.agentScope()) return;
    const {today,month}=this.data;
    try { recentRange(today,month,filter); }
    catch (e) { return this.setData({rangeError:e.message}); }
    this.filter=filter;
    this.recentIndex=0;
    this.closeRange();
    this.render();
  },
  changePage(e) {
    if (this.data.locked || this.data.warming || this.owner!==store.agentScope()) return;
    const index=this.data.recentPage+Number(e.currentTarget.dataset.step);
    if (!Number.isInteger(index) || index<0 || index>=this.data.recentPages) return;
    const list=recentPage(store.checkedLedger().rows,this.data.today,this.data.period,index,store.notebook().tools);
    this.recentIndex=list.recentPage;
    this.setData(list);
    wx.pageScrollTo?.({selector:'#recent',duration:130});
  },
  removeRecent(e) {
    if (this.data.warming) return ui.toast('正在同步账本，请稍候');
    return require('../../lib/remove-record').removeFromList(store,this,this.data.recent,e.currentTarget.dataset.key);
  },
  render() {
    this.closeSwipe();
    if (this.owner !== store.agentScope()) {
      if (this.data.lockError) this.setData({lockError:''});
      this.owner = store.agentScope();
      this.resetRecent();
      this.chosen = '';
    }
    const state = store.status();
    const today = CashPlan.today();
    if (state.cloud && !state.connected) {
      this._lastView = null;
      this.chosen = '';
      this.resetRecent();
      const cached = !state.signedOut && !this.data.lockError ? store.localHomePreview(today) : null;
      if (cached) {
        this.setData({
          ...cached,
          locked: false,
          warming: true,
          signedOut: false,
          preview: null,
          lockError: '',
          cloud: true,
          syncing: true,
          syncMessage: state.syncMessage || '',
        });
        return;
      }
      this.setData({
        today, month:today.slice(0,7), isCurrent:true,
        monthName:today.slice(0,4) + ' 年 ' + Number(today.slice(5,7)) + ' 月',
        locked:true, warming:false, signedOut:state.signedOut, preview:null, lockError:state.signedOut?'':state.syncMessage || this.data.lockError, syncing:false, syncMessage:'',
        period:null, saving:null, funds:'',unassigned:0,recent:[], recentCount:0, recentPages:0, recentPage:0, recentNet:'',
        rangeText:'', net:'', netValue:'', balance:'', income:'', hasBills:false, hasMonth:false,
        pending:0, pendingMonth:'', job:null,
      });
      return;
    }
    const build=()=>{
      const tools=store.notebook().tools;
      const view=dashboard(store.checkedLedger(),today,this.chosen || undefined,this.filter,this.recentIndex,tools);
      const funds=(Object.keys(tools?.accounts||{}).length||Object.keys(tools?.debts||{}).length)?require('../../lib/finance-tools').snapshot(
        tools,store.checkedLedger().rows,view.month,today):null;
      return {...view,funds:funds&&(funds.list.length||funds.debts.length)?cash(funds.total):'',unassigned:funds?.unassigned||0};
    };
    const view=!this.chosen && !this.filter && !this.recentIndex ? store.homeView(today,build) : build();
    this.revision=store.notebook().revision;
    this.listToken=store.importToken(this.revision);
    this.recentIndex=view.recentPage;
    if (!this.data.locked && !this.data.warming && this._lastView === view &&
        this.data.cloud === state.cloud && this.data.syncing === state.syncing &&
        this.data.syncMessage === state.syncMessage && !this.data.lockError) return;
    this._lastView = view;
    this.setData({locked:false,warming:false,signedOut:false,preview:null,lockError:'',cloud:state.cloud,syncing:state.syncing,syncMessage:state.syncMessage,...view});
  },
  async reconnect(refresh = false) {
    if (this.connecting) return;
    this.connecting = true;
    if (this.data.lockError) this.setData({ lockError:'' });
    try {
      if (refresh === true && store.status().connected) await store.connect();
      else await store.ensureOnline();
    } catch (error) {
      if (!this.visible) return;
      if (store.status().connected) ui.toast(error.message);
      else this.setData({ lockError:error.message });
    } finally { this.connecting = false; if (this.visible) this.render(); }
  },
  async onPullDownRefresh() {
    try {
      if (store.status().cloud && !this.data.busy) await this.reconnect(true);
      else this.render();
    } finally { wx.stopPullDownRefresh(); }
  },
  async login(){
    if(this.connecting||this.data.busy)return;
    if(!await ui.confirm('连接个人账本','使用当前微信身份创建或打开个人账本，云端保存收支、资金渠道、分类和规划。每个微信只有一个个人账本。','连接'))return;
    this.setData({busy:true});
    try{await store.connect(true)}
    catch(e){ui.toast(e.message)}
    finally{this.setData({busy:false});this.render()}
  },
  async importBills() {
    if (this.data.locked || this.data.warming || this.data.busy) return;
    const job = store.migration.status();
    if (job && job.state !== 'done') return ui.toast('请先在「我的」完成历史账单导入');
    const owner = store.agentScope();
    const month = this.data.month;
    this.setData({busy:true});
    try {
      const files = await ui.statementFiles();
      if (!files.length) return;
      if (owner !== store.agentScope()) throw new Error('账本已切换，请重新选文件');
      wx.navigateTo({
        url:'/statements/index?check=1&month=' + month,
        success:res=>res.eventChannel.emit('statements',files),
        fail:()=>ui.toast('无法打开对账，请重试'),
      });
    } catch (e) { ui.toast(e.message); }
    finally { this.setData({busy:false}); }
  },
  navigate(e) {
    const { to, day, id, bill, move } = e.currentTarget.dataset;
    const month = this.data.month;
    const path = { assets:'/statements/assets?month='+month,entry:'/pages/entry/index' + (this.chosen && !this.data.isCurrent ? '?date=' + month + '-01' : ''), account:'/pages/account/index', family:'/pages/family/index?month=' + month,
      assistant:'/pages/assistant/index?month=' + month, jars:'/pages/overview/index?month=' + month, imported:'/statements/index?month=' + (this.data.job?.month || month), bills:'/statements/index?month=' + month + require('../../lib/bill-dates').rangeQuery(this.data.period),
      summary:'/statements/index?stats=1&month=' + month,
      check:'/statements/index?check=1&month=' + this.data.pendingMonth }[to];
    if (this.data.locked && to !== 'account' && (to !== 'entry'||this.data.signedOut)) return;
    const go = (url) => {
      if (!url) return;
      if (this.data.warming && !['account', 'entry', 'family', 'jars', 'assets'].includes(to)) {
        return store.ensureOnline().then(() => wx.navigateTo({ url })).catch((err) => ui.toast(err.message));
      }
      wx.navigateTo({ url });
    };
    if (to === 'day' && move) return go('/pages/entry/index?move=' + encodeURIComponent(move));
    if (to === 'day' && id) return go('/pages/entry/index?id=' + encodeURIComponent(id));
    if (to === 'day' && bill) return go('/pages/entry/index?bill=' + encodeURIComponent(bill));
    if (to === 'day' && CashPlan.validDay(day))
      return go('/statements/index?kind=day&key=' + day + '&month=' + day.slice(0,7));
    if (path) go(path);
  },
});
