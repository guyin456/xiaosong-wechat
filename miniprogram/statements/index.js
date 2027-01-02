const theme = require('../lib/theme');
const store = require('../lib/store'),
  { CashBills: bills } = require('../lib/engine'),
  ui = require('../lib/ui'),
  reader = require('./reader');
const pie = require('./pie');
const classification = require('../lib/classification');
const { calendar, breakdown, selectRows, periodSummary } = require('./report');
const jars = require('../lib/jars');
const check = require('./check');
const { isQing, qingDetails } = require('../lib/history');
const { includesDay, rangeLabel, rangeQuery, fromQuery } = require('../lib/bill-dates');
const { totals, line, moveLine, dayHeaders, cash:asMoney } = require('../lib/ledger-view');
const nav = require('../lib/nav');
const kindNames = {
  expense: '支出',
  refund: '退款',
  income: '收入',
  transfer: '划转',
  review: '待核对',
  duplicate: '重复',
};
Page({
  closeSwipe:require('../lib/swipe').closeSwipe,
  ...check.actions,
  ...require('./organize'),
  ...require('./dates').actions,
  funds(){nav.goOrBack('/statements/assets?month='+this.data.month)},
  toggleGross(){this.setData({gross:!this.data.gross});this.render()},
  data: {
    busy: false,
    mode: '流水', annual:false, incomeStats:false,
    modes: ['流水', '统计'],
    weekdays: ['一', '二', '三', '四', '五', '六', '日'],
    scope: null,
    keyword: '', refundsOnly:false,
    months: [], dateRange:null, datePickerOpen:false,
    month: '',
    status: '',
    error: '',
    limit: 60,
    passwordDialog: false,
    password: '',
    backGuard: false,
  },
  syncBackGuard() {
    nav.syncBackGuard(this, !!(this.data.datePickerOpen || this.data.choices || this.data.passwordDialog || this.data.batch));
  },
  handleBack() {
    if (this.data.datePickerOpen) {
      this.closeDates();
      nav.rearmBackGuard(this, !!(this.data.choices || this.data.passwordDialog || this.data.batch));
      return;
    }
    if (this.data.choices || this.data.passwordDialog) {
      this.closeEdit();
      nav.rearmBackGuard(this, !!this.data.batch);
      return;
    }
    if (this.data.batch) {
      this.batch();
      nav.rearmBackGuard(this, false);
    }
  },
  onLoad(options = {}) {
    this.setData({gross:options.gross==='1'});
    this.fromAssistant = options.from === 'assistant' ? options.month : '';
    if (options.check === '1') this.setData({ mode: '对账' });
    if (options.stats === '1') this.setData({mode:'统计',annual:options.annual === '1'});
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(options.month)) this.setData({ month: options.month });
    if (
      ['day', 'category', 'income', 'review', 'jar', 'fund'].includes(options.kind) &&
      options.key &&
      /^\d{4}-(0[1-9]|1[0-2])$/.test(options.month)
    ) {
      let key = options.key;
      try { key = decodeURIComponent(key); } catch { /* already decoded by the client */ }
      this.setData({
        month: options.month,
        mode: '流水',
        annual:options.annual === '1' && ['category','income'].includes(options.kind),
        scope: { kind: options.kind, key },
        scopeTitle: options.kind === 'review' ? '待核对' : options.kind === 'jar' ? '钱罐流水' : options.kind === 'fund' ? '资金流水' : key,
      });
      wx.setNavigationBarTitle({ title: '账单明细' });
    }
    if(!this.data.scope||['category','income','review','jar'].includes(this.data.scope.kind)){
      try {
        const dateRange=fromQuery(options,require('../lib/engine').CashPlan.today());
        if(dateRange)this.setData({dateRange,annual:false});
      } catch(e) { this.setData({error:e.message}); }
    }
    const channel = this.getOpenerEventChannel();
    if (channel && channel.on) channel.on('statements', (files) => this.pick(files));
  },
  onShow() {
    this.drilling = false;
    this.render();
    this.stopWatching?.();
    this.offSync?.();
    this.offSync = store.watchSync(() => { if (!this.data.busy) this.render(); });
    let initial = true;
    this.stopWatching = store.migration.watch(job => {
      if (!initial && !this.data.busy && (job?.state === 'done' || job?.state === 'paused')) this.render();
    });
    initial = false;
  },
  async onPullDownRefresh() {
    try {
      if (!this.data.busy && store.status().cloud) {
        this.setData({ busy: true });
        try { await store.connect(); this.closeMatch(); this.render(); }
        finally { this.setData({ busy: false }); }
      }
    } catch (err) { this.setData({ error: err.message }); }
    finally { wx.stopPullDownRefresh(); }
  },
  onHide() { this.chartVersion = (this.chartVersion || 0)+1; this.stopWatching?.(); this.offSync?.(); },
  onUnload() {
    this.stopWatching?.(); this.offSync?.();
    if (this.resolvePass) this.resolvePass(null);
  },
  render() {
    this.closeSwipe();
    this.result = store.checkedLedger();
    const book=store.notebook();
    if(this.owner&&this.owner!==store.agentScope()){this.chosen=null;this.undoTags=null;this.setData({batch:false,dateRange:null,datePickerOpen:false,keyword:""})}
    this.setData({undoReady:!!this.undoTags&&this.undoTags.revision===book.revision});
    this.revision = book.revision;
    this.listToken = store.importToken(this.revision);
    this.owner = store.agentScope();
    const split=this.data.mode==='统计'||['category','jar'].includes(this.data.scope?.kind);
    const all=split?require('../lib/allocation').expand(this.result.rows):this.result.rows;
    const moveMonths = Object.values(book.tools?.moves || {}).map(m => m.day.slice(0, 7));
    const months = [...new Set([...all.map((e) => e.date.slice(0, 7)), ...moveMonths])].sort().reverse();
    const scope = this.data.scope;
    const stats = this.data.mode === '统计';
    const month = this.data.month || months[0] || (stats ? require('../lib/engine').CashPlan.today().slice(0,7) : '');
    if (month && !months.includes(month)) months.push(month);
    months.sort().reverse();
    const dateRange=this.data.dateRange;
    const annual = !dateRange && this.data.annual && (stats || !!scope);
    const period = dateRange || (annual ? month.slice(0,4) : month);
    const rows = all
        .filter((e) => includesDay(e.date,period))
        .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)),
      { report, income, net, spent, refunded } = totals(rows);
    const breakdownRows=this.data.gross&&!this.data.incomeStats?rows.filter(r=>r.reportKind!=='refund'):rows;
    this.monthRows = scope?.kind==='category'?breakdownRows:rows;
    const credits = rows.filter(r=>r.reportKind==='refund');
    if (scope?.kind === 'jar') {
      const defs = jars.definitions(jars.customSettings(store.notebook().catalog?.jars, month));
      const assigned = jars.assignments(defs, all, store.jarChoices());
      this.monthRows = rows.filter((row) => assigned.get(row.key) === scope.key);
      this.setData({ scopeTitle: defs.find((item) => item.key === scope.key)?.name || '钱罐流水' });
    }
    const chart = stats ? pie.distribution(rows,this.data.incomeStats,book.catalog,!this.data.gross) : null;
    const slices = chart?.slices || [];
    const byCategory = new Map(slices.map(s=>[s.key,s]));
    const categories = stats ? breakdown(breakdownRows,null,this.data.incomeStats).map(item=>({...item,
      color:byCategory.get(item.key)?.color || theme.edge,
      share:byCategory.get(item.key)?.share || (item.refund?'退款超出支出':item.width?'支出':'金额为零'),
      icon:require('../lib/icons').picture(item.key,this.data.incomeStats ? 'income':'expense',book.catalog)})) : [];
    const today=require('../lib/engine').CashPlan.today();
    const balances=(stats||scope?.kind==='fund')&&!annual&&!dateRange&&month<=today.slice(0,7)?
      require('../lib/finance-tools').snapshot(book.tools,this.result.rows,month,today):null;
    if(scope?.kind==='fund'){
      const a=balances?.list.find(x=>x.id===scope.key);
      this.monthRows=a?rows.filter(r=>r.date<=balances.day):[];
      this.setData({scopeTitle:a?.name||'该月未启用此渠道',fundReport:a?{
        start:asMoney(a.start),since:a.day>month+'-01'?a.day.slice(5)+' 起':'期初',balance:asMoney(a.balance),
        income:asMoney(a.income),expense:asMoney(a.expense),refund:asMoney(a.refund),
        incoming:asMoney(a.incoming),outgoing:asMoney(a.outgoing),day:balances.day}:null});
    }
    const chartVersion = this.chartVersion = (this.chartVersion || 0)+1;
    this.slices = slices;
    this.setData({
      months,
      month,
      funds:stats&&balances?{total:asMoney(balances.total),day:balances.day,unassigned:balances.unassigned,
        list:balances.list.map(a=>({id:a.id,name:a.name,balance:asMoney(a.balance),income:asMoney(a.income),
          net:asMoney(a.expense-a.refund)}))}:null,
      period, summary: stats ? periodSummary(this.result.rows,period) : null,
      monthLabel: dateRange ? rangeLabel(dateRange) : annual ? period + ' 年' : month ? month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月' : '',
      monthIndex: months.indexOf(month),
      net, income, spent, refunded, hasRefund:report.refund > 0,
      refundsOnly:!!credits.length && !scope && this.data.refundsOnly,
      creditCount:credits.length, linkedCount:credits.filter(r=>r.refundOf).length,
      smartCount:credits.filter(r=>r.smartRefund).length,
      review:report.review,
      duplicates: report.duplicates,
      calendar:stats && !annual && !dateRange ? calendar(month, report.days, rows) : [],
      categories, signedChart:!!chart?.signed, chartTotal:chart ? asMoney(chart.total) : '',
      legend:slices.slice(0,5).map(({key,color,share})=>({key,color,share})),
      subgroups:['category','income'].includes(scope?.kind) ? breakdown(breakdownRows,scope,scope.kind === 'income')
        .map(item=>({...item,icon:require('../lib/icons').picture(item.key,scope.kind,book.catalog)})) : [],
    },()=>{ if (slices.length) this.paintPie(chartVersion); });
    if (!stats) this.refreshDetails();
    if (this.data.mode === '对账') this.showCheck();
  },
  paintPie(version) {
    if (!wx.createSelectorQuery || version !== this.chartVersion) return;
    wx.createSelectorQuery().in(this).select('#categoryPie').fields({node:true,size:true},box=>{
      if (!box?.node || !box.width || version !== this.chartVersion) return;
      pie.draw(box.node,box.width,wx.getWindowInfo?.().pixelRatio || 2,this.slices,this.data.incomeStats ? '收入':'支出');
    }).exec();
  },
  slice(e) {
    const point = e.changedTouches?.[0];
    const version = this.chartVersion;
    wx.createSelectorQuery().in(this).select('#categoryPie').boundingClientRect(rect=>{
      if (!rect?.width || version !== this.chartVersion) return;
      // CanvasTouch uses local x/y. A regular Touch uses viewport coordinates.
      const left = point?.clientX != null ? point.clientX-rect.left : point?.x ?? (e.detail.x-rect.left);
      const top = point?.clientY != null ? point.clientY-rect.top : point?.y ?? (e.detail.y-rect.top);
      const x = left*2/rect.width-1;
      const y = top*2/rect.height-1;
      const item = pie.hit(this.slices,x,y);
      if (item) this.drill({currentTarget:{dataset:{key:item.key,kind:this.data.incomeStats?'income':'category'}}});
    }).exec();
  },
  toggleRefunds() {
    this.setData({refundsOnly:!this.data.refundsOnly,limit:60,keyword:''});
    this.refreshDetails();
  },
  refreshDetails() {
    const rows = this.monthRows||[];
    const selected = selectRows(this.data.refundsOnly ? rows.filter(r=>r.reportKind==='refund') : rows,
      this.data.scope, this.data.keyword);
    if(!this.data.scope){
      const refunds=rows.filter(r=>r.reportKind==='refund');
      this.setData({creditCount:refunds.length,linkedCount:refunds.filter(r=>r.refundOf).length,
        smartCount:refunds.filter(r=>r.smartRefund).length,hasRefund:!!refunds.length});
    }
    this.visibleRows=selected;
    const summary = bills.summarize(selected);
    const items = selected.map(e => ({
      ...line(e), sortKey: e.date + (e.time || '24'), shortDate:this.data.dateRange?e.date:e.date.slice(5), picked:!!this.chosen?.has(e.key),
      allocation:e.splitConflict?'金额已变，请重新拆分':e.parts?'已拆 '+e.parts.length+' 项':e.originalKey?'拆分明细':'',
      origin:isQing(e) ? [qingDetails(e).book, e.reason].filter(Boolean).join(' · ') : '',
    }));
    const scope = this.data.scope;
    const showMoves = !this.data.refundsOnly && !this.data.batch && (!scope || ['day', 'fund'].includes(scope.kind));
    if (showMoves) {
      const tools = store.notebook().tools;
      const kw = this.data.keyword.trim().toLowerCase();
      for (const [id, move] of Object.entries(tools?.moves || {})) {
        if (!includesDay(move.day, this.data.period)) continue;
        if (scope?.kind === 'day' && move.day !== scope.key) continue;
        if (scope?.kind === 'fund' && move.from !== scope.key && move.to !== scope.key) continue;
        const item = moveLine(id, move, tools?.accounts, '', !!this.data.dateRange);
        if (kw && ![item.label, item.source, item.date, move.cents / 100].some(v => String(v || '').toLowerCase().includes(kw))) continue;
        items.push({ ...item, sortKey: move.day + '24' });
      }
      items.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
    }
    this.setData({
      scopeAmount: this.data.scope?.kind === 'income' ? totals(selected).income : asMoney(summary.spend - summary.refund),
      count: items.length,
      more: items.length > this.data.limit,
      details: dayHeaders(items.slice(0, this.data.limit), selected, require('../lib/engine').CashPlan.today()),
    });
  },
  periodType(e) {
    this.setData({dateRange:null,annual:e.currentTarget.dataset.type === 'year',status:''});
    this.render();
  },
  periodChange(e) {
    const value = e.detail.value;
    const month = this.data.annual ? value.slice(0,4) + this.data.month.slice(4) : value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    this.setData({month,dateRange:null,keyword:'',limit:60,status:''});
    this.render();
  },
  monthReport(e) {
    this.setData({month:e.currentTarget.dataset.key,dateRange:null,annual:false});
    this.render();
    wx.pageScrollTo?.({scrollTop:0,duration:140});
  },
  statsKind(e) {
    this.setData({ incomeStats:e.currentTarget.dataset.kind === 'income' });
    this.render();
  },
  reviewRows(e) {
    if (!this.result) return this.drill(e);
    if (this.data.annual) return;
    this.tab = 'check';
    this.checkLimit = 24;
    this.setData({ mode: '对账' });
    this.render();
  },
  drill(e) {
    const { kind, key } = e.currentTarget.dataset;
    if (!key || this.drilling) return;
    this.drilling = true;
    wx.navigateTo({
      url:
        '/statements/index?month=' +
        encodeURIComponent(this.data.month) + rangeQuery(this.data.dateRange) +
        (this.data.annual ? '&annual=1' : '') +
        (this.data.gross?'&gross=1':'') +
        '&kind=' +
        kind +
        '&key=' +
        encodeURIComponent(key),
      fail: () => {
        this.drilling = false;
      },
    });
  },
  search(e) {
    this.setData({ keyword: e.detail.value, limit: 60 });
    this.refreshDetails();
  },
  month(e) {
    this.tab = '';this.chosen=null;
    this.setData({batch:false,dateRange:null,
      status: '',
      month: this.data.months[Number(e.detail.value)],
      keyword: '', refundsOnly:false,
      limit: 60,
    });
    this.render();
  },
  mode(e) {
    if (this.data.busy) return;
    this.chosen=null;
    this.setData({batch:false,mode:e.currentTarget.dataset.mode, annual:false, status:'', keyword:'',refundsOnly:false,limit:60 });
    this.tab = '';
    this.render();
  },
  more() {
    this.setData({ limit: this.data.limit + 60 });
    this.refreshDetails();
  },
  classificationProgress(current, total) {
    this.setData({ status: '流水已保存，正在分类 ' + current + ' / ' + total });
  },
  async pick(selected) {
    if (this.data.busy) return;
    const owner = store.agentScope();
    const ready = () => {
      if (owner !== store.agentScope()) throw new Error('账本已切换，请重新选择文件。');
      const job = store.migration.status();
      if (job && job.state !== 'done') throw new Error('请先在「我的 → 账单导入」完成历史账单导入。');
    };
    this.setData({ busy: true, status: '', error: '' });
    const messages = [];
    const months = new Set();
    let completed = false;
    try {
      ready();
      const files = Array.isArray(selected) ? selected : await ui.statementFiles();
      if (!files.length) return;
      this.setData({status:store.status().syncing ? '正在同步已有流水…' : '正在读取支付账单…'});
      await store.waitForBills();
      for (const f of files) {
        ready();
        try {
          if (f.size > 12 * 1024 * 1024) throw new Error('单份文件请控制在 12 MB 以内。');
          if (/\.json$/i.test(f.name)) throw new Error('请到「我的 → 账单导入」恢复备份。');
          let parsed, r;
          try {
            parsed = await reader.parse(f, ui.read);
          } catch (parseError) {
            if (parseError.code === 'QING') throw parseError;
            if (!/\.(pdf|zip)$/i.test(f.name) || !store.status().connected) throw parseError;
            if (
              !(await ui.confirm(
                '使用云端解析',
                parseError.message + ' 是否把此附件交给自己的微信云账本临时解析？',
                '解析',
              ))
            )
              continue;
            ready();
            const before = new Set(store.ledger().map((item) => item.key));
            r = await this.cloudFile(f);
            await store.connect();
            for (const item of store.ledger()) if (!before.has(item.key)) months.add(item.date.slice(0,7));
          }
          if (parsed) {
            if (!parsed.entries.length)
              throw new Error('未找到可导入的交易，请检查账单日期、金额和文件格式。');
            if (parsed.entries.some(row=>row.source === 'other') &&
                !await ui.confirm('请确认账单来源',f.name + ' 中有来源不明的记录。仅用支付账单对账，历史明细请到「我的 → 账单导入」。','用于对账')) continue;
            ready();
            r = await store.importEntries(parsed.entries, this.classificationProgress.bind(this));
            for (const item of parsed.entries) months.add(item.date.slice(0,7));
            r.skipped = parsed.skipped;
          }
          completed = true;
          messages.push((files.length > 1 ? f.name + ' · ' : '') + '新增 ' + r.added + ' 笔，重复 ' + r.duplicates + ' 笔' +
            (r.skipped ? '，跳过 ' + r.skipped + ' 行' : '') +
            (r.modelCount ? '，DeepSeek 已分类 ' + r.modelCount + ' 笔' : '') +
            (r.modelUnavailable || r.cloudFallback ? '，部分流水请手动分类' : ''));
        } catch (e) {
          messages.push(f.name + '：' + e.message);
        }
      }
    } catch (e) {
      this.setData({ error: e.message });
    } finally {
      if (completed) {
        this.tab = '';
        this.checkLimit = 24;
        const dates = [...months].sort().reverse();
        const manual = new Set(store.notebook().rows.map((item) => item.date.slice(0,7)));
        const month = months.has(this.data.month) ? this.data.month : dates.find((key) => manual.has(key)) || dates[0] || this.data.month;
        this.setData({ mode: '对账', month, dateRange:null, annual:false, batch:false, keyword: '', limit: 60 });
        if (months.size > 1) messages.push('共 ' + months.size + ' 个月，点顶部月份切换。');
      }
      this.setData({ busy: false, status: messages.join('\n') });
      this.render();
    }
  },
  async cloudFile(f) {
    const bytes = new Uint8Array(await ui.read(f.path));
    const ticket = await store.request('fileStart', { size: bytes.byteLength });
    try {
      for (let offset = 0, i = 0; offset < bytes.length; offset += ticket.chunkSize, i++) {
        const block = bytes.slice(offset, offset + ticket.chunkSize);
        await store.request('filePart', {
          ticket: ticket.token,
          index: i,
          bytes: wx.arrayBufferToBase64(block.buffer),
        });
      }
      let password = '';
      for (let tries = 0; tries < 5; tries++) {
        const res = await store.request('fileFinish', {
          ticket: ticket.token,
          name: f.name,
          password,
        });
        if (!res.passwordRequired) {
          const scope = store.agentScope(), pending = [];
          const report = {
            added: 0,
            duplicates: 0,
            modelCount: 0,
            skipped: res.skipped,
            modelUnavailable: false,
          };
          for (let index = 0; index < res.batches; index++) {
            this.setData({
              status: '正在整理流水 ' + (index + 1) + ' / ' + res.batches,
            });
            const part = await store.request('fileBatch', {
              ticket: ticket.token,
              index,
            });
            pending.push(...(part.pendingKeys || []));
            for (const field of ['added', 'duplicates', 'modelCount']) report[field] += part[field];
            report.modelUnavailable ||= part.modelUnavailable;
          }
          if (pending.length) {
            const ai = await store.classifyNew(pending, scope, this.classificationProgress.bind(this));
            report.modelCount += ai.entries.length;
            report.modelUnavailable ||= ai.unavailable;
          }
          return report;
        }
        password = await this.askPassword();
        if (password === null) throw new Error('已取消解锁。');
      }
      throw new Error('请检查附件密码后重试。');
    } finally {
      await store.request('fileDelete', { ticket: ticket.token }).catch(() => {});
    }
  },
  askPassword() {
    this.setData({ passwordDialog: true, password: '' });
    return new Promise((resolve) => {
      this.resolvePass = resolve;
    });
  },
  setPass(e) {
    this.setData({ password: e.detail.value });
  },
  completePass(e) {
    if (this.resolvePass) this.resolvePass(e.currentTarget.dataset.cancel ? null : this.data.password);
    this.resolvePass = null;
    this.setData({ passwordDialog: false, password: '' });
  },
  edit(e) {
    if (this.data.busy) return;
    const key=e.currentTarget.dataset.key;
    if (key.startsWith('move:')) {
      if (this.data.batch) return;
      return wx.navigateTo({ url: '/pages/entry/index?move=' + encodeURIComponent(key.slice(5)) });
    }
    if(this.data.batch)return this.selectOne(key);
    const row=this.result.rows.find(entry=>entry.key===key.split('~')[0]);
    if (!row) return;
    if (row.source === 'manual'||row.transferFee) return this.openEntry({currentTarget:{dataset:{id:row.manualId}}});
    wx.navigateTo({url:'/pages/entry/index?bill=' + encodeURIComponent(row.key),
      events:{saved:month => { if (!this.data.scope && !this.data.dateRange) this.setData({month}); }}});
  },
  removeDetail(e) {
    return require('../lib/remove-record').removeFromList(store,this,this.data.details,e.currentTarget.dataset.key);
  },
  moreActions(e) {
    if (this.data.busy) return;
    const key=e.currentTarget.dataset.key.split('~')[0];
    if (key.startsWith('move:')) return wx.navigateTo({ url: '/pages/entry/index?move=' + encodeURIComponent(key.slice(5)) });
    const row=this.result.rows.find(entry=>entry.key===key);
    if(row?.transferFee) {
      const move = Object.entries(store.notebook().tools?.moves || {}).find(([, m]) => m.feeId === row.manualId);
      return wx.navigateTo({ url: move ? '/pages/entry/index?move=' + encodeURIComponent(move[0]) : '/statements/assets?month=' + row.date.slice(0, 7) });
    }
    const allocate=()=>wx.navigateTo({url:'/statements/assets?key='+encodeURIComponent(key)});
    if (row?.source === 'manual') {
      const defs = row.reportKind === 'expense'
        ? jars.definitions(jars.customSettings(store.notebook().catalog?.jars))
        : [];
      const options = ['修改手记', '账户、拆分与报销'];
      if(row.reportKind==='expense'){
        if(defs.length)options.push('调整钱罐');
        options.push('修改分类');
      }
      return wx.showActionSheet({ itemList: options, success: ({ tapIndex }) => {
        const picked=options[tapIndex];
        if(picked==='账户、拆分与报销')return allocate();
        if(picked==='调整钱罐')return this.chooseCorrection(key,'jar',defs);
        if(picked==='修改分类')return this.category(row);
        if (picked === '修改手记') this.openEntry({ currentTarget: { dataset: { id: row.manualId } } });
      } });
    }
    if (!row) return;
    const defs = ['expense', 'refund'].includes(row?.reportKind)
      ? jars.definitions(jars.customSettings(store.notebook().catalog?.jars))
      : [];
    const itemList = ['修改收支用途', '修改分类'];
    if (defs.length) itemList.push('调整钱罐');
    if (row.reportKind === 'expense' && !row.manualId && store.familyLink()) itemList.push('分享至家庭账本');
    if (row.manualId) itemList.push('修改手记');
    if (isQing(row) && row.reason === '记账明细与支付流水同日同额') {
      itemList.push('是同一笔，不重复计入', '是两笔，分别计入');
    }
    if (row.reason === '银行卡扣款疑似重复') itemList.push('确认重复，不计收支');
    if(['income','expense','refund'].includes(row.reportKind)&&itemList.length<6)itemList.push('账户、拆分与报销');
    wx.showActionSheet({
      itemList,
      success: (r) => {
        const selected = itemList[r.tapIndex];
        if(selected==='账户、拆分与报销')return allocate();
        if (selected === '修改分类') return this.category(row);
        if (selected === '分享至家庭账本') return check.share(row);
        if (selected === '修改手记') return this.openEntry({ currentTarget: { dataset: { id: row.manualId } } });
        if (selected === '是同一笔，不重复计入' || selected === '是两笔，分别计入') {
          return store.correct(key, 'chosenKind', selected === '是两笔，分别计入' ? row.kind : 'transfer')
            .then(() => this.render()).catch((error) => this.setData({ error:error.message }));
        }
        if (selected === '确认重复，不计收支') {
          return store.correct(key, 'chosenKind', 'transfer').then(() => this.render())
            .catch((error) => this.setData({ error: error.message }));
        }
        const field = selected === '调整钱罐' ? 'jar' : 'chosenKind';
        this.chooseCorrection(key, field, defs);
      },
    });
  },
  category(row) {
    const kind = row.reportKind === 'review' ? row.kind : row.reportKind;
    const scope = this.owner;
    let revision = this.revision;
    classification.open(kind, row.categoryPath, async path => {
      if (scope !== store.agentScope()) return;
      try {
        const remember=await this.offerRule(row,kind,path);
        if (!path && row.chosenCategory) await store.correct(row.key,'chosenCategory','');
        await store.updateJournal(draft => {
          classification.tag(draft,row.key,kind,path);
          if(remember)this.learn(draft,row,path);
        },revision,scope);
        this.render();
      } catch (err) { this.setData({ error:err.message }); }
    }, ({before,revision:next}) => { if (revision === before) revision = next; });
  },
  chooseCorrection(key, field, defs) {
    const values = field === 'jar' ? ['', ...defs.map((item) => item.key)]
      : field === 'chosenKind' ? ['', ...bills.kinds] : ['', ...bills.categories];
    this.editKey = key;
    this.editField = field;
    this.editValues = values;
    const entry=this.result.rows.find(row=>row.key===key);
    const selected = field === 'jar' ? (store.jarChoices()[key]||store.jarChoices()['manual:'+entry?.manualId]) : entry?.[field];
    this.setData({
      choiceTitle: { chosenKind: '收支用途', chosenCategory: '交易分类', jar: '调整钱罐' }[field],
      choices: values.map((value, index) => ({
        value,
        selected: value === (selected || ''),
        label: !value ? '恢复自动判断' : field === 'jar' ? defs[index - 1].name
          : field === 'chosenKind' ? kindNames[value] : value,
      })),
    });
  },
  async apply(e) {
    const value = this.editValues[Number(e.currentTarget.dataset.index)];
    try {
      if (this.editField === 'jar') await store.setJar(this.editKey,value,this.revision,this.owner);
      else await store.correct(this.editKey, this.editField, value);
      this.setData({ choices: null });
      this.render();
    } catch (err) {
      this.setData({ error: err.message });
    }
  },
  closeEdit() {
    this.setData({ choices: null });
  },
});
