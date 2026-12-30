const theme = require('../../lib/theme');
const store = require('../../lib/store'),
  agent = require('../../lib/agent-client'),
  dialog = require('../../lib/dialog-plan'),
  ui = require('../../lib/ui');
const { CashBills: bills, CashPlan } = require('../../lib/engine');
const { assessment, money } = require('../../lib/plan');
const personal = require('../../lib/personal');
const budgetView = require('../../lib/personal-view');
const { sharedHold, removeClip } = require('../../lib/hold-to-talk');
const voiceLabels = {
  idle: ['按住说话', ''],
  starting: ['准备录音…', '请保持按住'],
  recording: ['松开转文字', '正在听 · 上滑取消'],
  cancel: ['松开取消', '松开会丢弃这段录音，滑回可继续'],
  full: ['松开转文字', '已录满 45 秒'],
  finishing: ['结束录音…', ''],
  converting: ['正在转文字…', ''],
  pending: ['', ''],
};
function reviewPrompt(month) { return '请复盘'+month+'的账单，和前一个月相比，哪些支出最值得调整？'; }
function billMonth(text,selected) {
  const today = CashPlan.today();
  const date = /(?:^|[^0-9])(20\d\d)[-年](1[0-2]|0?[1-9])(?:月|\b)/.exec(text);
  if (date) return date[1]+'-'+date[2].padStart(2,'0');
  const month = /(?:^|[^\d])(1[0-2]|0?[1-9])月/.exec(text);
  if (month) return selected.slice(0,4)+'-'+month[1].padStart(2,'0');
  if (/上个月|上月/.test(text) && !/本月|这个月|这月|当月/.test(text))
    return new Date(Date.UTC(+today.slice(0,4),+today.slice(5,7)-2,1)).toISOString().slice(0,7);
  if (/本月|这个月|当月|这月/.test(text)) return today.slice(0,7);
  return selected;
}
function ledgerSummary(compare,month) {
  const entries = store.checkedLedger().rows;
  if (!entries.some(row=>row.date.startsWith(month))) return null;
  const report = bills.summarize(entries.filter((r) => r.date.startsWith(month)));
  const totals = (summary) => ({
    net: money((summary.spend - summary.refund) / 100),
    categories: summary.categories.slice(0, 6).map((x) => [x.key, (x.spend - x.refund) / 100]),
  });
  let previous;
  if (compare) {
    const before = new Date(month + '-01T00:00:00Z');
    before.setUTCMonth(before.getUTCMonth() - 1);
    const last = before.toISOString().slice(0, 7);
    const earlier = entries.filter((r) => r.date.startsWith(last));
    if (earlier.length) previous = { month: last, ...totals(bills.summarize(earlier)) };
  }
  return {
    month,
    ...totals(report),
    ...(previous && { previous }),
  };
}
function session(state) {
  const old = store.agentState();
  return old && old.baseRevision === state.revision
    ? old
    : { messages: [], draft: personal.withStarter(dialog.draftFrom(state.profile), state.starter), missing: [], undo: null };
}
Page({
  ...require('./record')(store,session),
  data: {
    text: '',
    inputValue: '',
    hasText: false,
    messages: [],
    missing: [],
    voiceAvailable: false,
    busy: false,
    dictationHint: false,
    voicePhase: 'idle',
    voiceLabel: '按住说话',
    voiceNote: '',
    micDenied: false,
    keyboardFallback: false,
    stage: '',
    error: '',
    summary: null,
    undoable: false,
    focus: false,
    keyboardHeight: 0,
    landmark: '',
  },
  onLoad(options={}) {
    const month = CashPlan.validDay(options.month+'-01') ? options.month : CashPlan.today().slice(0,7);
    this.entryMonth = month;
    this.setData({month, today:CashPlan.today(), reviewPrompt:reviewPrompt(month)});
    this.from = options.from || '';
    this.visible = true;
    this.alive = true;
    this.hold = sharedHold();
    this.onHeight = e=>{
      if (this.visible && (this.typing || this.data.keyboardHeight)) this.keyboard({detail:e});
    };
    wx.onKeyboardHeightChange?.(this.onHeight);
    this.voiceOwner = {
      state: (phase, note, denied) => this.voiceState(phase, note, denied),
      ready: (path) => this.clipReady(path),
    };
    this.restore();
    if (!this.data.locked && this.from==='entry' && !this.data.text) this.openComposer('记一笔 ');
    if (!this.data.locked && this.from === 'stats') this.openComposer(this.data.reviewPrompt);
    this.getOpenerEventChannel?.()?.on?.('compose',text=>this.openComposer(text));
  },
  chooseMonth(e) {
    const month=e.detail.value;
    if (this.sending || !CashPlan.validDay(month+'-01') || month > this.data.today.slice(0,7)) return;
    const update = this.data.text === this.data.reviewPrompt;
    this.setData({month, monthTitle:month.replace('-',' 年 ')+' 月',reviewPrompt:reviewPrompt(month)});
    if (update) {
      this.setData({text:this.data.reviewPrompt,inputValue:this.data.reviewPrompt});
      this.draftDirty = true;
      this.flushDraft();
    }
  },
  onShow() {
    this.visible = true;
    this.alive = true;
    this.restore();
    if (this.data.locked) return this.reconnect();
  },
  async reconnect() {
    if (this.connecting) return;
    this.connecting = true;
    this.setData({ lockError: '' });
    try { await store.ensureOnline(); }
    catch (error) { this.setData({ lockError: error.message }); }
    finally { this.connecting = false; this.restore(); }
  },
  async useDevice() {
    if (!await ui.confirm('打开本机账本', '未连接的微信账本会保持隐藏，可在隐私中心清除其缓存。本机记录不会自动上传。', '打开')) return;
    store.device();
    this.restore();
  },
  async clearChat() {
    if (this.sending || !await ui.confirm('开始新对话', '清除本账本的对话、未完成的规划草稿和撤销记录。已确认的收支资料、资金规划和账单保留。', '清除')) return;
    try { store.clearChat(); this.restore(); }
    catch (error) { ui.toast(error.message || '清空失败，请重试'); }
  },
  onHide() {
    this.resetSendTouch();
    this.visible = false;
    this.hold.cancel(this.voiceOwner);
    this.flushDraft();
    this.setData({ inputValue: this.sending ? '' : this.data.text, keyboardHeight: 0, focus: false, dictationHint: false });
  },
  onUnload() {
    wx.offKeyboardHeightChange?.(this.onHeight);
    this.resetSendTouch();
    this.alive = false;
    this.hold.cancel(this.voiceOwner);
    this.discardVoice();
    this.flushDraft();
  },
  restore() {
    const state = store.status(),
      s = session(state),
      scope = store.agentScope();
    this.setData({ locked: state.cloud && !state.connected });
    const version = store.chatVersion();
    if (this.composerScope !== scope || this.chatVersion !== version) {
      this.chatVersion = version;
      clearTimeout(this.draftTimer);
      this.draftDirty = false;
      if (this.composerScope) {
        this.hold.cancel(this.voiceOwner);
        this.discardVoice();
      }
      this.setData({ error: '', stage: '' });
      this.composerScope = scope;
      const value = store.composerText(scope);
      this.setData({ text: value, inputValue: value, hasText: !!value.trim(), dictationHint: false });
    }
    const summary = dialog.summary(state.profile);
    this.setData({
      messages: s.messages,
      monthTitle: this.data.month.replace('-',' 年 ') + ' 月',
      missing: s.missing || [],
      summary,
      voiceAvailable: agent.voiceAvailable(),
      deepseek: store.aiPreferences().chat,
      memory: store.aiPreferences().memory,
      planning: store.aiPreferences().planning,
      known: !!(state.profile || state.starter),
      undoable: !!s.undo,
    });
    this.bottom();
  },
  bottom() {
    if (!this.alive) return;
    this.setData({ landmark: '' }, () => this.setData({ landmark: 'latest' }));
  },
  edit(e) {
    const value = e?.detail?.value;
    if (!this.sending && value) this.fallbackSubmitted=false;
    if (this.sending || typeof value !== 'string' || value === this.data.text) return;
    // Let the native keyboard own its marked text and cursor throughout dictation.
    this.setData({ text: value, hasText: !!value.trim(), error: '' });
    this.draftDirty = true;
    clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.flushDraft(), 300);
  },
  flushDraft() {
    clearTimeout(this.draftTimer);
    if (!this.draftDirty || !this.composerScope) return;
    try {
      store.saveComposerText(this.composerScope, this.data.text);
      this.draftDirty = false;
    } catch {
      if (this.alive) this.setData({ error: '手机存储未能保存草稿，请保留输入框里的文字。' });
    }
  },
  dictation() {
    if (this.sending) return;
    if (this.clip) this.discardVoice();
    this.setData({ focus: true, dictationHint: true, error: '' });
  },
  voiceState(phase, note, denied = false) {
    if (!this.alive) return;
    const [voiceLabel, hint] = voiceLabels[phase];
    this.setData({
      voicePhase: phase, voiceLabel, voiceNote: note ?? hint,
      micDenied: denied === true, keyboardFallback: !!denied,
    });
  },
  holdStart(e) {
    if (this.sending || this.clip || this.data.voicePhase !== 'idle') return;
    if (!store.speechAllowed()) {
      const scope = store.agentScope();
      ui.confirm('允许云端转写录音', '松开后将录音发送至微信云函数转写，不写入账本数据库。转写完成后可编辑，发送文字才会交给助手。可在隐私中心撤回。', '允许').then(yes => {
        if (yes && scope === store.agentScope()) { store.allowSpeech(true); ui.toast('请重新按住说话'); }
      });
      return;
    }
    if (this.data.keyboardHeight) wx.hideKeyboard();
    this.setData({ dictationHint: false, error: '' });
    return this.hold.start(this.voiceOwner, e);
  },
  holdMove(e) { this.hold.move(this.voiceOwner, e); },
  holdEnd(e) { this.hold.end(this.voiceOwner, e); },
  holdCancel() { this.hold.cancel(this.voiceOwner); },
  clipReady(path) {
    if (!this.alive) {
      removeClip(path);
      return;
    }
    this.clip = { path, scope: this.composerScope };
    return this.transcribeVoice();
  },
  discardVoice() {
    if (this.clip) removeClip(this.clip.path);
    this.clip = null;
    this.voiceState('idle');
  },
  async transcribeVoice() {
    const clip = this.clip;
    if (!clip || clip.working || this.sending) return;
    clip.working = true;
    this.voiceState('converting');
    try {
      if (clip !== this.clip || clip.scope !== store.agentScope()) return;
      this.setData({ error: '' });
      if (!clip.transcript) {
        const audio = await ui.read(clip.path, 'base64');
        if (clip !== this.clip) return;
        const result = await agent.dictate({ format: 'mp3', audio });
        clip.transcript = String(result.text || '').trim();
      }
      if (!this.alive || clip !== this.clip || clip.scope !== store.agentScope()) return;
      if (!clip.transcript) throw new Error('没有听清，请重新录音。');
      const text = [this.data.text.trimEnd(), clip.transcript].filter(Boolean).join('\n');
      if (text.length > 1800) throw new Error('合并后超过 1800 字，请先缩短输入框里的文字，再点重试。');
      this.discardVoice();
      this.setData({ text, inputValue: text, hasText: true, voiceNote: '已转成文字，核对后发送。' });
      this.draftDirty = true;
      this.flushDraft();
    } catch (e) {
      if (this.alive && this.clip === clip) this.voiceState('pending', e.message || '转文字失败，可以重试。', 'keyboard');
    } finally {
      clip.working = false;
    }
  },
  keyboardHelp() {
    const ios = wx.getDeviceInfo?.().platform === 'ios';
    wx.showModal({
      title: '找到键盘的麦克风',
      content: ios
        ? '苹果键盘的话筒通常在右下方。若看不到，请在 iPhone 的「设置 → 通用 → 键盘」打开「启用听写」。使用第三方输入法时，请查看该输入法的语音设置。'
        : '点开手机输入法的工具栏，找到麦克风或「语音输入」。如果没有，请在输入法设置里启用语音输入，并允许该输入法访问麦克风。',
      showCancel: false,
      confirmText: '知道了',
      confirmColor: theme.primary,
    });
  },
  resetSendTouch() {
    clearTimeout(this.hideTimer);
    clearTimeout(this.tapTimer);
    this.typing = this.pressingSend = false;
  },
  inputFocus(e) {
    this.typing = true;
    clearTimeout(this.hideTimer);
    if (e.detail.height > 0) this.keyboard(e);
  },
  // A native textarea can blur before a button tap is delivered. Keep the button
  // under the finger until the tap is complete, even on a zero-height event.
  closeKeyboardLater() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(()=>{
      if (this.pressingSend) return;
      this.setData({keyboardHeight:0,focus:false,dictationHint:false});
    },180);
  },
  keyboard(e) {
    const height = Math.max(0,Number(e.detail.height)||0);
    if (!height) return this.closeKeyboardLater();
    if (this.sending || !this.visible) return;
    clearTimeout(this.hideTimer);
    if (height !== this.data.keyboardHeight) this.setData({keyboardHeight:height},()=>this.bottom());
  },
  blur(e) {
    this.typing = false;
    if (this.sending) return;
    this.edit(e);
    this.flushDraft();
    this.setData({ inputValue:this.data.text });
    this.closeKeyboardLater();
  },
  startSendTouch() { this.pressingSend = true; this.fallbackSubmitted=false; },
  endSendTouch() {
    this.pressingSend = false;
    if (!this.typing) this.closeKeyboardLater();
  },
  tapSend() {
    // Prefer the native form value, including the last IME correction. Some
    // keyboards deliver tap without submit. Only fall back on a completed tap.
    if (this.sending || !this.data.hasText) return;
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(()=>{
      this.fallbackSubmitted=true;
      this.submit(this.data.text);
    },80);
  },
  prompt(e) {
    const suggestion = e.currentTarget.dataset.text;
    if (this.data.hasText && suggestion !== this.data.text) {
      ui.toast('已保留你的草稿，清空后可换个话题。');
    }
    this.openComposer(suggestion);
  },
  openComposer(suggestion) {
    if (this.sending) return;
    const value = this.data.text || suggestion || '';
    if (wx.showToast && suggestion && this.data.text && suggestion !== this.data.text) ui.toast('已保留未发送的草稿');
    this.setData({ text: value, inputValue: value, hasText: !!value.trim(), focus: true, error: '' });
    this.draftDirty = true;
    this.flushDraft();
    this.bottom();
  },
  navigate(e) {
    const target = e.currentTarget.dataset.to;
    if (target === 'stats') {
      const month = e.currentTarget.dataset.month || this.data.month;
      if (this.from === 'stats' && month === this.entryMonth) return wx.navigateBack();
      return wx.navigateTo({url:'/statements/index?stats=1&from=assistant&month='+month});
    }
    if (target === 'summary') {
      if (this.from === 'jars' && this.data.month === this.entryMonth) return wx.navigateBack();
      wx.navigateTo({ url:'/pages/overview/index?from=assistant&month='+this.data.month, events:{ compose:text => this.openComposer(text) } });
      return;
    }
    if (target === 'assistant') wx.navigateTo({ url:'/pages/account/index?assistant=1' });
    if (target === 'account') wx.navigateTo({ url:'/pages/account/index' });
  },
  confirmSend(e) { return this.submit(e.detail.value); },
  send(e) {
    if (this.fallbackSubmitted) { this.fallbackSubmitted=false; return; }
    const nativeText = e?.detail?.value?.message;
    return this.submit(typeof nativeText === 'string' && nativeText.trim() ? nativeText : this.data.text);
  },
  openReceipts(){
    if(!this.sending)wx.navigateTo({url:'/statements/receipts'});
  },
  async submit(raw) {
    const text = String(raw || '').trim();
    clearTimeout(this.tapTimer);
    if (!text || this.sending || this.undoing || this.data.locked || this.data.voicePhase !== 'idle') return;
    if (text.length > 1800) return ui.toast('请将这次内容精简到 1800 字以内');
    if(/^批量记账/.test(text)||/^记一笔[^。；;\n]*[；;\n]/.test(text)){
      wx.navigateTo({url:'/statements/receipts',success:r=>r.eventChannel.emit('entries',text.replace(/^批量记账[，,:：\s]*/,''))});
      return;
    }
    const scope = store.agentScope();
    this.resetSendTouch();
    this.sending = true;
    try {
      this.setData({
        text,
        inputValue: '',
        hasText: false,
        busy: true,
        dictationHint: false,
        voiceNote: '',
        focus: false,
        keyboardHeight: 0,
        stage: '小松正在梳理这句话…',
        error: '',
      });
      this.draftDirty = true;
      this.flushDraft();
      wx.hideKeyboard();
      this.bottom();
      const version = store.chatVersion();
      const payment=require('../../lib/bookkeeping').parse(text,CashPlan.today(),store.notebook().catalog);
      if (payment) {
        await this.recordExpense(payment,text,scope,version);
        return;
      }
      if (store.needsAssistantChoice()) {
        this.setData({ stage: '正在检查助手是否可用…' });
        await agent.chooseAssistant({ firstSend:true, current:() => this.alive && this.visible && this.sending });
      }
      if (!this.alive || version !== store.chatVersion() || store.agentScope() !== scope)
        throw new Error('账本已切换，请重新发送。');
      const prefs = store.aiPreferences();
      const state = store.status(),
        current = session(state);
      this.setData({ deepseek:prefs.chat, memory:prefs.memory, planning:prefs.planning,
        stage:prefs.chat ? '小松正在用 DeepSeek 分析…' : '小松正在梳理这句话…' }, () => this.bottom());
      let scenario = null;
      if (state.profile && /[?？]|能不能|合不合理|合适|假如|如果|多久/.test(text)) {
        try {
          const a = assessment(state.profile, text, null, []);
          scenario = a.result?.kind === 'spending' ? null : a.answer;
        } catch {}
      }
      const epoch = prefs.memory ? prefs.epoch : '';
      const preview = (prefs.planning || !prefs.chat) && personal.planningQuestion(text) && personal.readOnly(text);
      const asksBills = /账单|实际花费|消费|多花|少花|花了|月报|复盘/.test(text) ||
        (!personal.planningQuestion(text) && /花费|开销|支出/.test(text));
      const period = billMonth(text,this.data.month);
      if (asksBills && (state.syncing || state.syncMessage)) {
        this.setData({stage:'正在核对最新流水…'});
        await store.waitForBills();
        const now = store.aiPreferences();
        if (prefs.chat !== now.chat || prefs.planning !== now.planning || prefs.epoch !== now.epoch)
          throw new Error('助手授权有变，请重新发送。');
        if (!this.alive || version !== store.chatVersion() || scope !== store.agentScope())
          throw new Error('账本已切换，请重新发送。');
      }
      const billData = asksBills ? ledgerSummary(prefs.chat, period) : null;
      const reviewOnly = asksBills && personal.readOnly(text);
      if (reviewOnly && billData) {
        const earlier = billData.previous;
        this.setData({billPreview:{month:period,net:billData.net,previous:earlier?.net || ''},
          stage:prefs.chat ? '正在分析分类变化…' : '正在整理消费明细…'},()=>this.bottom());
      }
      let reply = reviewOnly && !billData && !personal.planningQuestion(text)
        ? {intent:'ask',changes:[],reply:period+' 还没有账单。可以先记一笔，或在首页导入对账。'}
        : await agent.turn({
        history: epoch ? current.messages : [],
        message: text,
        draft: current.draft,
        summary: dialog.summary(state.profile),
        scenario,
        bills: billData,
      });
      if (version !== store.chatVersion() || scope !== store.agentScope()) throw new Error('账本或会话已变更，请重新发送。');
      const activePrefs = store.aiPreferences();
      if (prefs.planning !== activePrefs.planning || prefs.chat !== activePrefs.chat || prefs.epoch !== activePrefs.epoch)
        throw new Error('助手授权有变，请重新发送。');
      if (reviewOnly || ((prefs.planning || preview) && personal.readOnly(text))) {
        reply = { ...reply, intent: 'ask', changes: [] };
        if (preview && !reply.model && !billData) reply.reply = budgetView.localReply(budgetView.describe(state, text));
        if (reviewOnly && billData && !reply.model) {
          const top = billData.categories.filter(([,v])=>v>0).slice(0,3);
          reply.reply = period+' 净支出 '+billData.net+'。'+(top.length ? '\n'+top.map(([label,n])=>label+' '+money(n)).join(' · ') : '') +
            (billData.previous ? '\n前一个月净支出 '+billData.previous.net+'。' : '');
        }
      }
      const parsed = dialog.applyTurn(current.draft, reply, { newId: ui.id });
      let profile = state.profile, starter = state.starter,
        missing = current.missing || [],
        caption = '',
        notes = [],
        undo = current.undo;
      if (reply.intent === 'update' && parsed.lines.length) {
        let built;
        try {
          built = dialog.materialize(parsed.draft, state.profile);
        } catch (e) {
          built = { profile: null, missing: [e.message] };
        }
        missing = built.missing || [];
        if (built.profile) {
          profile = built.profile;
          starter = null;
          caption = '已更新规划';
        } else {
          caption = '已记入草稿';
          if (prefs.planning && !profile) {
            starter = personal.starterFrom(parsed.draft);
            if (JSON.stringify(starter) !== JSON.stringify(state.starter))
              caption = starter ? '已保存收支资料' : '已清空收支资料';
          }
        }
        if (prefs.planning && caption !== '已记入草稿') {
          const detail = parsed.lines.join('\n') + '\n\n' +
            (profile ? '保存到当前个人资金规划。' : '只保存工资、固定收支和生活费，其他未完成内容仍是本机草稿。') +
            (state.connected ? '同步至个人账本。' : '仅保存在本机。');
          if (!await ui.confirm('确认更新个人规划', detail, '确认保存')) return;
          if (scope !== store.agentScope() || version !== store.chatVersion() || !store.aiPreferences().planning)
            throw new Error('账本或授权已变更，请重新发送。');
        }
        undo = { draft: current.draft, profile: state.profile, starter: state.starter, missing: current.missing || [] };
        notes = parsed.lines;
      }
      const card = preview || (prefs.planning && caption && caption !== '已记入草稿')
        ? budgetView.describe({ profile, starter }, preview ? text : '') : null;
      const messages = current.messages
        .concat([
          { id: ui.id(), role: 'user', text, epoch },
          {
            id: ui.id(),
            role: 'assistant', epoch,
            text: reply.reply,
            source: reply.model === 'deepseek-flash' ? 'DeepSeek Flash' : reply.fallback ? '基础规划 · ' + reply.fallback : '',
            lines: notes, card, ...(billData && {billMonth:billData.month}),
            caption,
            missing: caption && missing.length ? missing.filter(label => !(starter && label === '当前存款')) : [],
          },
        ])
        .slice(-40);
      await store.saveAgent(
        profile, { draft: parsed.draft, messages, missing, undo }, state.revision, scope, text, version, starter,
      );
      if (this.alive) {
        const remaining = store.composerText(scope);
        this.setData({ text: remaining, inputValue: remaining, hasText: !!remaining.trim() });
        this.draftDirty = false;
        this.restore();
      }
    } catch (e) {
      if (this.alive && scope === this.composerScope)
        this.setData({ error: e.message || '这句话未处理成功，请重试。' });
    } finally {
      this.sending = false;
      if (this.alive) {
        const draft = this.data.text;
        this.setData({ busy:false, stage:'', billPreview:null, inputValue:draft, hasText:!!draft.trim() });
        this.bottom();
      }
    }
  },
  async undo() {
    if (this.sending) return;
    const state = store.status(),
      scope = store.agentScope(),
      current = session(state),
      prev = current.undo;
    if (!prev) return;
    try {
      const messages = current.messages
        .concat([{ id: ui.id(), role: 'assistant', text: '已撤销最近一次规划修改。', lines: [] }])
        .slice(-40);
      await store.saveAgent(
        prev.profile,
        { draft: prev.draft, missing: prev.missing, messages, undo: null },
        state.revision,
        scope, undefined, store.chatVersion(), prev.starter || null,
      );
      this.restore();
    } catch (e) {
      this.setData({ error: e.message });
    }
  },
});
