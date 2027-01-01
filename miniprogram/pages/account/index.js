const store = require('../../lib/store'),
  ui = require('../../lib/ui');
const {cash,recordText} = require('../../lib/ledger-view');
const {original} = require('../../lib/classification');
const { cloudEnv } = require('../../config');
Page({
  data: { ai: {}, aiStatus: '正在检查配置…', aiBusy: false, aiReady: false, busy: false, error: '', cloudAvailable: Boolean(cloudEnv) },
  onLoad(query = {}) {
    const assistant = query.assistant === '1';
    this.setData({ assistant });
    if (assistant) wx.setNavigationBarTitle?.({ title:'小松助手' });
  },
  onShow() {
    this.refresh();
    this.offJob?.();
    if (!this.data.assistant) this.offJob = store.migration.watch(job => {
      const label = job && job.state !== 'done' ? job.title + ' · ' + job.percent + '%' : '';
      if (label !== this.data.importStatus) this.setData({importStatus:label});
    });
    if (cloudEnv && this.data.assistant) return this.checkAI();
  },
  onHide() { this.offJob?.(); },
  onUnload() { this.offJob?.(); },
  assistantSettings() { wx.navigateTo({ url:'/pages/account/index?assistant=1' }); },
  assets(){wx.navigateTo({url:'/statements/assets'})},
  income(){wx.navigateTo({url:'/pages/account/income'})},
  trash() { this.setData({showTrash:!this.data.showTrash}); },
  undoImport(){
    const stamp=store.importToken();
    return this.run(async()=>{
      const ids=store.reversible();
      if(!ids.length)throw new Error('没有可撤回的记录。');
      if(!await ui.confirm('撤回最近一次导入？','将本机最近一批新增且未修改、未配对的 '+ids.length+' 笔移入回收站，关联退款和家庭独立副本保留。','撤回'))return;
      if(stamp!==store.importToken())throw new Error('账本已更新，请重新核对。');
      await store.updateJournal(book=>{
        book.changes=book.changes||{};
        for(const key of ids)book.changes[key]={deleted:true};
      },this.trashRevision,this.trashScope);
    });
  },
  async bringBack(e) {
    const key = e.currentTarget.dataset.key;
    if (this.data.busy || this.data.locked) return;
    await this.run(async () => {
      await store.updateJournal(book => {
        const saved=book.tools?.trash?.[key];
        if(saved){
          const row={...saved.row};
          if(book.rows.some(x=>x.id===row.id)) throw new Error('手记已存在。');
          if(row.link&&(book.accepted.includes(row.link)||book.rows.some(x=>x.link===row.link)))delete row.link;
          book.rows.push(row);
          if(saved.tag)require('../../lib/classification').tag(book,key,row.kind,saved.tag.slice(2));
          if(saved.pin)require('../../lib/finance-tools').set(book,'pins',key,saved.pin);
          if(saved.refund)book.refunds={...book.refunds,[key]:saved.refund};
          delete book.tools.trash[key];
          return;
        }
        const patch = book.changes?.[key];
        if (!patch?.deleted) throw new Error('记录已更新，请刷新。');
        if (patch.date) { const {deleted,...value} = patch; book.changes[key]=value; }
        else delete book.changes[key];
      },this.trashRevision,this.trashScope);
      this.refresh();
      ui.toast('已恢复流水');
    });
  },
  async checkAI(event) {
    if (this.data.aiBusy) return;
    const verify = !!event && this.data.aiReady;
    this.setData({ aiBusy: true });
    try {
      const info = await store.request('aiStatus', { verify });
      const aiReady = info.state === 'ready';
      const aiStatus = info.verified ? '密钥验证通过 · 可访问 Flash'
        : aiReady ? '已连接' : '智能助手暂不可用';
      this.setData({ aiStatus, aiReady });
    } catch (e) {
      const aiStatus = e.message === '不支持此操作。' ? '云端助手待更新' : e.message || '暂时无法验证，请重试。';
      this.setData({ aiStatus, aiReady: false });
    } finally { this.setData({ aiBusy: false }); }
  },
  async enableBundle() {
    if (this.data.aiBusy || this.data.locked || this.data.busy) return;
    if (!this.data.aiReady) await this.checkAI();
    if (!this.data.aiReady) return ui.toast('智能助手暂不可用');
    return this.run(async () => {
      if (await require('../../lib/agent-client').chooseAssistant()) {
        this.setData({ expandedPlan:true });
        ui.toast('已开启专属助手');
      }
    });
  },
  async toggleAI(event) {
    const key = event.currentTarget.dataset.key;
    if (this.data.busy || this.data.aiBusy) return;
    const enabled = !this.data.ai[key];
    const scope = store.agentScope();
    if (this.data.cloud && !this.data.connected) return ui.toast('请先连接微信账本');
    if (enabled) {
      if (!this.data.aiReady) return ui.toast('智能助手暂不可用');
      const detail = key === 'planning' ? '每次智能对话会附上本账本已保存的工资、固定开支分类与金额、月预算和预留测算。不附家庭账本、原始流水或自定义项目名。新对话保留已保存资料，可随时关闭引用。'
        : key === 'memory' ? '只引用开启后本账本最近 4 轮问答，每条最多 280 字，供 DeepSeek 理解追问。聊天记录保存在此设备。关闭后再开启会重新开始。'
        : key === 'chat' ? '发送当次文字、必要测算、房租周期。询问消费时附最近账单月及上月分类汇总。不会自动附带历史对话或家庭流水。'
        : '导入个人账本时，发送新交易中待分类的商户和摘要。隐藏常见号码，不发送原文件。';
      const notice = ' 按调用量计费。按开放平台政策，除另有书面约定，输入与输出经加密及去标识化后可能用于模型训练。';
      if (!await ui.confirm('允许使用 DeepSeek？', detail + notice, '允许')) return;
    }
    if (scope !== store.agentScope()) return;
    try {
      store.setAI(key, enabled);
      this.refresh();
      if (key === 'planning') this.setData({ expandedPlan: enabled });
    } catch { ui.toast('保存失败，请重试'); }
  },
  policy() {
    wx.setClipboardData({ data:'https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-privacy-policy.html',
      success: () => ui.toast('已复制政策链接，可在浏览器查看') });
  },
  purgePre2027() {
    return this.run(async () => {
      const counts = store.countBefore('2027-01-01');
      if (!counts.total) return ui.toast('已没有 2027 年以前的记录');
      const detail = '将永久删除本账号 2027-01-01 之前的 ' + counts.total + ' 笔历史记录（含已同步到家庭账本的本人旧记录），同时保留 2027 年起的全部记录和当前各账户余额，并清理旧版预算残留。';
      if (!await ui.confirm('清理 2027 年前记录？', detail, '确认清理')) return;
      const res = await store.purgeBefore('2027-01-01', (text) => this.setData({ purgeProgress: text }));
      this.setData({ purgeProgress: '' });
      const total = res.removedBills + res.removedManual;
      await ui.message('清理完成', '已清理 ' + total + ' 笔个人历史记录' + (res.removedFamily ? '及 ' + res.removedFamily + ' 笔家庭旧记录' : '') + '，当前账户余额与 2027 年起的记录均已保留。');
    });
  },
  refresh() {
    const s = store.status();
    const book = store.notebook(), changes = book.changes || {};
    this.trashRevision = book.revision;
    this.trashScope = store.agentScope();
    const bills = store.ledger();
    const removed = bills.filter(row => changes[row.key]?.deleted).map(row => {
      const patch = changes[row.key];
      const categoryPath=book.catalog?.tags[row.key]?.slice(2)||original(row);
      return {key:row.key,date:patch.date || row.date,...recordText({...row,categoryPath,overrideNote:patch.note}),
        amount:cash(patch.cents || row.cents)};
    });
    for(const [key,{row,tag}] of Object.entries(book.tools?.trash||{}))removed.push({
      key,date:row.date,...recordText({...row,categoryPath:tag?.slice(2)}),manual:true,amount:cash(row.cents)});
    const stamp=store.lastSync();
    const used=Math.round(JSON.stringify(book).length/58000);
    const incEst=book.tools?.income?require('../../lib/income-tax').estimate(book.tools.income):null;
    const pre2027 = (s.cloud && !s.connected) ? 0 : store.countBefore('2027-01-01').total;
    this.setData({
      sync:stamp?new Date(stamp).toTimeString().slice(0,5):'',
      used,failed:!!store.failedDraft(),removed,undoable:store.reversible().length,
      pre2027, purgeProgress: '',
      incomeSummary:incEst?'月均税后 '+incEst.avgMonthlyNet:'',
      ai: store.aiPreferences(), locked:s.cloud && !s.connected,
      signedOut:s.signedOut,cloud: s.cloud,
      connected: s.connected,
    });
  },
  async run(work) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await work();
      this.refresh();
    } catch (e) {
      this.setData({ error: e.message || '操作未完成。' });
    } finally {
      this.setData({ busy: false });
    }
  },
  privacy() { wx.navigateTo({ url: '/pages/privacy/index' }); },
  login() {
    return this.run(async () => {
      if (!await ui.confirm('连接个人账本', '使用微信身份创建或打开个人账号，同步规划、流水、手记和对账结果。记录连接时间和必要操作，用于账号管理。每个微信仅有一个个人账本。', '连接')) return;
      await store.connect(true);
      ui.toast('已连接个人账本');
    });
  },
  preferences(event) {
    if (this.data.locked || this.data.busy) return;
    const page = event.currentTarget.dataset.page;
    if (['categories','overview'].includes(page))
      wx.navigateTo({url:'/pages/'+page+'/index'});
  },
  migrate() { wx.navigateTo({ url:'/statements/migrate' }); },
  exportBills() { wx.navigateTo({url:'/statements/export'}); },
});
