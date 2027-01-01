const theme = require('../lib/theme');
const qing = require('./qing');
const store = require('../lib/store');
const ui = require('../lib/ui');
const { kinds } = require('../lib/journal');
const { cash, recordText } = require('../lib/ledger-view');
const { original } = require('../lib/classification');
const distinct = list => [...new Set(list)];
const pageSize = 24;

Page({
  data: { switchColor:theme.primary, busy:false, ready:false, error:'', progress:'', saved:null, edit:false, skip:false },
  onLoad() {
    this.alive = true;
    this.scope = store.agentScope();
    this.unwatch = store.migration.watch(job => {
      if (this.scope !== store.agentScope()) return this.setData({job:null, ready:false, error:'账本已切换，请返回。'});
      this.setData({job});
      if (job?.state === 'done' && this.lines) {
        this.token = store.importToken();
        this.existing = this.known();
        this.setData({saved:{month:job.month},detail:[]});
      }
    });
    this.setData({ target:'个人账本' });
  },
  onUnload() {
    this.alive = false;
    this.unwatch?.();
    this.tab = this.tabs = this.lines = this.selected = this.existing = this.preview = null;
  },
  onShow() {
    if (this.data.job) return;
    if (this.token && this.token !== store.importToken() && !this.data.busy) this.reset('账本有更新，请重新选择文件。');
  },
  known() {
    const changes = store.notebook().changes || {};
    return [...store.checkedLedger().rows, ...store.ledger().filter(row => changes[row.key]?.deleted).map(row=>({...row,deleted:true}))];
  },
  reset(message) {
    this.tab = this.tabs = this.lines = this.selected = this.preview = this.existing = this.token = null;
    this.setData({ ready:false, saved:null, filename:'', detail:[], summary:null, error:message || '',
      target:'个人账本' });
  },
  async restore() {
    if (this.data.busy || this.data.job) return;
    this.setData({busy:true,error:''});
    try {
      await store.ensureOnline();
      await store.waitForBills();
      const selected = await ui.files(['json']);
      if (!selected.length) return;
      if (selected[0].size > 12 * 1024 * 1024) throw new Error('备份超过 12 MB。');
      let raw;
      try {
        raw = JSON.parse(await ui.read(selected[0].path, 'utf8'));
      } catch {
        throw new Error('请选择小松账本导出的 JSON 备份。');
      }
      const next = require('../lib/plan').backup(raw);
      const previous=store.notebook(),before=store.ledger(),all=new Map(next.entries.map(x=>[x.key,x]));
      for(const entry of before)all.set(entry.key,entry);
      const merged=next.journal?require('../lib/journal').merge(previous,next.journal):previous;
      const after=require('../lib/reconcile').reconcile([...all.values()],merged).rows;
      const dates=after.map(x=>x.date).sort();
      const preview=dates.length?'合并后 '+dates[0]+' 至 '+dates[dates.length-1]+'，支出 '+require('../lib/ledger-view').totals(after).net+'。':'';
      if (next.starter && store.status().profile) throw new Error('当前已有完整规划，无法用基础收支资料覆盖。');
      if (!next.profile && !next.starter && !next.entries.length && !next.journal?.rows.length && !next.journal?.tools && !next.journal?.catalog && !next.journal?.saving) throw new Error('备份中没有规划或流水。');
      if (
        !(await ui.confirm(
          '导入账本备份',
          (next.profile || next.starter ? '将使用备份中的个人规划资料。' : '') +
            (next.journal?.saving ? (store.notebook().saving?'保留当前攒钱计划。':'恢复备份中的攒钱计划。') : '') +
            preview+'家庭授权需重新确认。合并 ' +
            next.entries.length +
            ' 笔流水和 ' + (next.journal?.rows.length || 0) + ' 笔手记，重复交易自动跳过。',
          '导入',
        ))
      )
        return;
      if (this.scope !== store.agentScope() || !this.alive) return;
      if (next.entries.length) await store.importEntries(next.entries);
      await store.mergeJournal(next.journal);
      if (next.profile || next.starter) await store.saveProfile(next.profile, store.status().revision, next.starter);
      wx.navigateBack({success:()=>ui.toast('备份已导入')});
    } catch(e) { this.setData({error:e.message}); }
    finally { this.setData({busy:false}); }
  },
  pause() { store.migration.pause(); },
  resume() { store.migration.resume(); },
  leave() { wx.navigateBack(); },
  async stop() {
    if (!await ui.confirm('结束导入？','已同步的记录会保留。剩余记录需要重新选文件才能继续。','结束导入')) return;
    store.migration.discard();
    this.reset();
  },
  rest() { store.migration.discard(); this.all(); },
  choose() {
    if (this.data.job?.state === 'done') { store.migration.discard(); return this.reset(); }
    return this.open();
  },
  async open(file) {
    if (this.data.busy || this.data.job) return;
    const scope = store.agentScope();
    this.setData({ busy:true, error:'' });
    try {
      if (!file) [file] = await ui.files(['xlsx','xls','csv','tsv']);
      if (!file || !this.alive) return;
      this.reset();
      this.setData({ progress:'正在本机读取明细…' });
      const tabs = await qing.read(file, ui.read);
      await store.ensureOnline();
      await store.waitForBills();
      if (!this.alive) return;
      if (scope !== store.agentScope()) throw new Error('账本已切换，请重新选择文件。');
      this.tabs = tabs;
      this.token = store.importToken();
      this.existing = this.known();
      this.setData({ ready:true, filename:file.name, sheets:tabs.map(t => t.name) });
      this.useSheet(0);
    } catch (error) {
      if (this.alive) this.reset(error.message);
    } finally {
      if (this.alive) this.setData({ busy:false, progress:'' });
    }
  },
  sheet(event) { this.useSheet(Number(event.detail.value)); },
  useSheet(index) {
    this.tab = this.tabs[index];
    const headers = this.tab.rows.slice(0,70).map((_,i) => '第 ' + (i+1+this.tab.offset) + ' 行 · ' +
      (i === this.tab.head.i ? '建议表头' : '选择为表头'));
    this.setData({ sheet:index, headers, edit:false, saved:null });
    this.chooseHeader(this.tab.head.i);
  },
  header(event) { this.chooseHeader(Number(event.detail.value)); },
  chooseHeader(i) {
    const row = this.tab.rows[i];
    this.tab = { ...this.tab, head:{ i } };
    this.map = qing.columns(row);
    const columns = row.map((v,j) => (j+1) + ' · ' + String(v || '空列').slice(0,32));
    this.setData({ headerIndex:i, columns:['不使用', ...columns], signed:false });
    this.calculate();
  },
  toggleEdit() { this.setData({ edit:!this.data.edit }); },
  toggleSign(event) {
    this.setData({ signed:!!event.detail.value });
    this.calculate();
  },
  mapField(event) {
    const key = event.currentTarget.dataset.key;
    const index = Number(event.detail.value) - 1;
    if (index >= 0) {
      for (const other of Object.keys(this.map)) if (this.map[other] === index) delete this.map[other];
      this.map[key] = index;
    } else delete this.map[key];
    this.calculate();
  },
  calculate() {
    this.preview = null;
    const fields = Object.keys(qing.labels).map(key => ({ key, label:qing.labels[key], index:(this.map[key] ?? -1) + 1 }));
    const canSign = this.map.kind == null && this.map.amount != null;
    const dateColumn = String(this.tab.rows[this.tab.head.i][this.map.date] || '').trim().slice(0,24);
    this.setData({ fields, canSign, dateColumn, signed:canSign && this.data.signed, summary:null, error:'', detail:[], saved:null });
    try {
      this.lines = qing.parse(this.tab, this.map, this.data.signed);
      if (!this.lines.length) throw new Error('这张表没有明细，请切换工作表。');
      this.books = distinct(this.lines.filter(line => line.date).map(line => line.book));
      const book = this.books.length > 1 ? 1 : 0;
      this.setData({ books:['全部账本', ...this.books.map(s => s || '未标明账本')], book });
      this.chooseBook(book);
    } catch (e) {
      this.setData({ error:e.message, edit:true });
    }
  },
  book(event) { this.chooseBook(Number(event.detail.value)); },
  chooseBook(book) {
    this.selected = this.lines.filter(line => !book || line.book === this.books[book-1]);
    const months = distinct(this.selected.filter(line => line.date).map(line => line.date.slice(0,7))).sort().reverse();
    this.setData({ book, months:['全部月份', ...months] });
    this.filter(months.length > 1 ? 1 : 0);
  },
  month(event) { this.filter(Number(event.detail.value)); },
  all() { if (!this.data.busy) this.filter(0); },
  separate(event) {
    if (this.data.busy) return;
    const key = event.currentTarget.dataset.key;
    if (this.forced.has(key)) this.forced.delete(key);
    else this.forced.add(key);
    this.filter(this.data.month, true);
  },
  filter(month, keep = false) {
    if (!keep) this.forced = new Set();
    const period = this.data.months[month];
    const selected = this.selected.filter(line => !month || line.date.startsWith(period));
    const result = qing.preview(selected, this.existing, this.forced);
    this.preview = result;
    const { entries, skipped, totals, conflict, repeat, clipped } = result;
    const dates = selected.filter(line => line.date).map(line => line.date).sort();
    const start = dates[0], end = dates[dates.length-1];
    this.setData({ month, skip:keep ? this.data.skip : !entries.length, error:'', saved:null,
      excluded:this.lines.length - selected.length,
      summary:{ count:entries.length, skipped:skipped.length, repeat, conflict, clipped,
        expense:cash(totals.expense), refund:cash(totals.refund), income:cash(totals.income),
        net:cash(totals.expense - totals.refund), range:start ? start + ' 至 ' + end : '未识别到日期' } });
    this.showRows(keep ? Math.max(0, Math.min(this.data.page, Math.ceil((this.data.skip ? skipped : entries).length / pageSize) - 1)) : 0);
  },
  changeList(event) {
    this.setData({ skip:event.currentTarget.dataset.list === 'skip' });
    this.showRows(0);
  },
  changePage(event) { this.showRows(this.data.page + Number(event.currentTarget.dataset.step)); },
  showRows(page) {
    const { skip } = this.data;
    const list = skip ? this.preview.skipped : this.preview.entries;
    const start = page * pageSize;
    const detail = list.slice(start, start + pageSize).map((v,i) => {
      const e = skip ? v.entry : v;
      const {label,memo} = e ? recordText({...e,categoryPath:original(e)}) : {label:v.date || '无有效日期'};
      const info = skip ? [memo,v.date, '第 ' + v.number + ' 行', v.reason].filter(Boolean).join(' · ') :
        [memo,e.date, kinds[e.kind], e.description].filter(Boolean).join(' · ');
      const option = skip && v.similar ? '是另一笔，加入预览' : (!skip && e.chosenKind ? '撤销单独导入' : '');
      return { id:start + i, label, info, option, key:e?.key || '', amount:e ? cash(e.cents) : '' };
    });
    this.setData({ page, pages:Math.ceil(list.length / pageSize), detail });
  },
  async save() {
    if (this.data.busy || !this.preview?.entries.length) return;
    const { entries } = this.preview, { target, summary } = this.data;
    let started = false;
    this.setData({ busy:true, error:'' });
    try {
      const message = [summary.range, '新增 ' + entries.length + ' 笔，跳过 ' + summary.skipped + ' 行。',
        '收入 ' + summary.income + '，支出 ' + summary.net + '。',
        '不改变期初余额、规划或家庭账本。已绑定渠道的账户会更新余额。'].join('\n');
      if (!await ui.confirm('导入' + target + '？', message, '确认导入') || !this.alive) return;
      if (this.token !== store.importToken()) return this.reset('账本有更新，请重新选择文件。');
      if (store.status().cloud) {
        const month = summary.range.slice(-10,-3);
        store.migration.begin(entries,{range:summary.range,month,skipped:summary.skipped,
          breakdown:{repeat:summary.repeat,conflict:summary.conflict,unsupported:summary.skipped-summary.repeat-summary.conflict}});
        return;
      }
      started = true;
      const result = await store.importEntries(entries,null,{token:this.token});
      if (!this.alive) return;
      this.token = store.importToken();
      this.existing = this.known();
      const latest = entries.reduce((max,e) => e.date > max ? e.date : max, '').slice(0,7);
      this.setData({ saved:{ count:result.added, month:latest, skipped:summary.skipped + result.duplicates },
        detail:[], edit:false });
    } catch (e) {
      if (!this.alive) return;
      if (started) this.reset(e.message);
      else this.setData({ error:e.message });
    } finally {
      if (this.alive) this.setData({ busy:false, progress:'' });
    }
  },
  view() {
    wx.navigateTo({ url:'/statements/index?month=' + (this.data.job || this.data.saved).month });
  },
});
