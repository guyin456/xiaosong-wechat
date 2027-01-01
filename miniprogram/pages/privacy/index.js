const store = require('../../lib/store');
const ui = require('../../lib/ui');
const { cloudEnv } = require('../../config');
const names = { session: '连接私有账本', familyCreate: '创建家庭申请', familyInvite: '发起邀请',
  familyJoin: '申请加入家庭', familyApprove: '确认家庭成员', familyLeave: '申请停止共享',
  familyForget: '请求删除归档', encryptHistory: '检查旧数据加密', dashboard: '查看汇总统计' };
function date(time) {
  return time ? new Date(time + 28800000).toISOString().slice(0, 16).replace('T', ' ') : '';
}
Page({
  data: { busy: false, online: false, error: '', info: null, log: [], expanded: false,
    progress: '', stats: [], enabled: !!cloudEnv },
  onShow() { if (!this.data.busy) return this.refresh(); },
  async refresh() {
    const status = store.status();
    const pre2027 = (status.cloud && !status.connected) ? 0 : store.countBefore('2027-01-01').total;
    this.setData({ online: status.connected, pre2027, speech: store.speechAllowed(), ai: store.aiPreferences(),
      locked: status.cloud && !status.connected, legacy:!!['profile','ledger','journal'].some(k=>wx.getStorageSync('squirrel-v1-device-'+k)),
      oldFamily:!!wx.getStorageSync('squirrel-family-device-v1'),scopeName:'个人账本', info: null, log: [], stats: [] });
    if (!cloudEnv || status.signedOut) return;
    try {
      const info = await store.request('privacyInfo');
      if (info.state === 'closed' && status.cloud) {
        store.clearCloud();
        this.setData({ locked: true, online: false, scopeName: '个人账本', ai: store.aiPreferences(), speech: store.speechAllowed() });
      }
      this.setData({ info, shortId: info.uid.slice(0, 8).toUpperCase(),
        created: date(info.created), last: date(info.last),
        log: info.log.map(row => ({ action: names[row.action] || '账户操作', date: date(row.time) })) });
    } catch (error) { this.setData({ error: error.message }); }
  },
  details() { this.setData({ details: !this.data.details }); },
  toggle() { this.setData({ expanded: !this.data.expanded }); },
  family() { wx.navigateTo({ url: '/pages/family/index' }); },
  async run(work) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try { await work(); }
    catch (error) { this.setData({ error: error.message || '请稍后重试。' }); }
    finally {
      await this.refresh();
      this.setData({ busy: false, progress: '' });
    }
  },
  revoke() {
    return this.run(async () => {
      if (!await ui.confirm('撤回助手授权', '关闭本账本的专属规划、连续对话、智能对话、账单智能分类和云端语音转写。已保存的规划与收支资料保留。', '关闭')) return;
      store.setAI('chat', false);
      store.setAI('classify', false);
      store.allowSpeech(false);
      ui.toast('授权已撤回');
    });
  },
  clearChat() {
    return this.run(async () => {
      if (!await ui.confirm('清空当前会话', '删除对话、输入内容、未完成的规划草稿及撤销记录，保留已保存的收支资料、规划和账单。', '清空')) return;
      store.clearChat();
      ui.toast('会话已清空');
    });
  },
  clearCloud() {
    return this.run(async () => {
      if (!await ui.confirm('清除微信账本缓存', '将退出微信账本，删除本设备上的微信账本缓存、对话、草稿和授权。云端个人记录和家庭账本保留。', '退出并清理')) return;
      store.clearCloud();
      ui.toast('已清除缓存');
    });
  },
  exportLegacy(){
    return this.run(async()=>{
      if(!await ui.confirm('导出旧版数据？','文件包含这台设备上旧版的个人数据，请确认是你本人的记录。文件未加密，之后可以在账单导入中选择这份备份。','导出'))return;
      const {profile,starter,entries,journal}=store.deviceDraft();
      await ui.shareBackup('小松旧版备份',{version:1,settings:profile?.settings||null,tax:profile?.tax||null,
        ...(starter&&{starter}),records:profile?.last?[profile.last]:[],bills:{files:[],entries},journal});
    });
  },
  clearFamily() {
    return this.run(async () => {
      if (!await ui.confirm('清空本机家庭草稿', '仅清理这台设备上独立的家庭账本，云端共享账本、归档、个人账本不变。请先导出需要的记录。', '继续')) return;
      if (!await ui.confirm('再次确认', '未备份的本机家庭草稿无法恢复。', '永久清空')) return;
      require('../../lib/family-storage').clear();
      ui.toast('已清空家庭草稿');
    });
  },
  purgePre2027() {
    return this.run(async () => {
      const counts = store.countBefore('2027-01-01');
      if (!counts.total) return ui.toast('已没有 2027 年以前的记录');
      const detail = '将永久删除本账号 2027-01-01 之前的 ' + counts.total + ' 笔历史记录（含已同步到家庭账本的本人旧记录），同时保留 2027 年起的全部记录和当前各账户余额，并清理旧版预算残留。';
      if (!await ui.confirm('清理 2027 年前记录？', detail, '确认清理')) return;
      const res = await store.purgeBefore('2027-01-01', (progress) => this.setData({ progress }));
      const total = res.removedBills + res.removedManual;
      await ui.message('清理完成', '已清理 ' + total + ' 笔个人历史记录' + (res.removedFamily ? '及 ' + res.removedFamily + ' 笔家庭旧记录' : '') + '，当前账户余额与 2027 年起的记录均已保留。');
    });
  },
  clearLocal() {
    return this.run(async () => {
      if (!await ui.confirm('清空旧版离线记录', '本机个人规划、流水、手记、对话与授权将被删除。请先导出备份。云端和家庭账本不变。', '继续')) return;
      if (!await ui.confirm('再次确认', '本机未备份的数据无法恢复。', '永久清空')) return;
      store.clearLocal();
      ui.toast('已清空旧版记录');
    });
  },
  encrypt() {
    return this.run(async () => {
      if (!await ui.confirm('加密过往个人数据', '逐批检查现有规划、手记和流水，为旧记录加密。请先导出备份。中断后可重新检查。', '开始检查')) return;
      let cursor = '', changed = 0, batch = 0;
      do {
        this.setData({ progress: '正在检查第 ' + (++batch) + ' 批，请保持页面打开' });
        const result = await store.request('encryptHistory', { cursor });
        if (result.next && result.next <= cursor) throw new Error('进度异常，请重试。');
        cursor = result.next;
        changed += result.count;
      } while (cursor);
      await ui.message('检查完成', '已加密 ' + changed + ' 份旧记录。已加密的内容保持原样。');
    });
  },
  close() {
    return this.run(async () => {
      const { info } = this.data;
      if (!info?.uid) return;
      if (info.family || info.archives) throw new Error('请先到家庭账本停止共享，并逐份删除自己的归档。');
      if (!await ui.confirm('注销微信账本', '将删除当前微信账号的个人规划、流水、手记、对账结果、临时附件和账号操作记录。请先备份。旧版离线数据和他人持有的家庭归档不受影响。', '继续')) return;
      const actor = info.uid;
      const { code } = await store.request('beginClose', { actor });
      if (!await ui.confirm('确认永久注销', '开始后不可撤销。保留防止旧设备误写的注销标记和不含账号的每日人数统计。', '确认注销')) return;
      let done = false, n = 0;
      while (!done) {
        this.setData({ progress: '正在清理第 ' + (++n) + ' 批，若中断可回到这里继续' });
        done = (await store.request('closeAccount', { code, actor })).done;
      }
      store.clearCloud();
      await ui.message('云账号已注销', '本机的微信账本缓存已清理。其他设备需另行清除缓存。');
    });
  },
  async stats() {
    try { this.setData({ stats: await store.request('dashboard') }); }
    catch (error) { this.setData({ error: error.message }); }
  },
  copyId() { wx.setClipboardData({ data: this.data.info.uid }); },
});
