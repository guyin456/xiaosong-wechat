const store = require('../../lib/store');
const ui = require('../../lib/ui');
const categories = require('../../lib/classification');
const { CashPlan } = require('../../lib/engine');
const { channels, kinds } = require('../../lib/journal');
const { familyKey } = require('../../lib/reconcile');
const toOptions = (map) => Object.keys(map).map((key) => ({ key, label: map[key] }));
const finance=require('../../lib/finance-tools');
const art=require('../../lib/icons');
const calculator=require('../../lib/amount');
const keys=['7','8','9','÷','4','5','6','×','1','2','3','−','.','0','⌫','+'];
const spoken={'÷':'除以','×':'乘以','−':'减','+':'加','⌫':'退格','.':'小数点'};
const optionsList = () => toOptions({...kinds,transfer:'划转',review:'待核对'});
const preference = (scope) => 'squirrel-channel-' + scope;
const walletPreference = (scope) => 'squirrel-wallet-' + scope;
function inferChannel(account) {
  if (!account) return 'any';
  if (account.channel) return account.channel;
  if (/支付宝|余额宝|小荷包|花呗/.test(account.name)) return 'alipay';
  if (/微信|零钱/.test(account.name)) return 'wechat';
  if (/现金/.test(account.name)) return 'cash';
  if (/银行|卡/.test(account.name)) return 'bank';
  return 'any';
}
Page({
  ...require('./refund')(store),
  data: {
    keys:keys.map(key=>({key,label:spoken[key] || key,op:calculator.operator.test(key)})),
    amount: '', total:'', expression:'', note: '', date: '', kind: 'expense', channel: 'wechat', category: '',
    kinds: [...toOptions(kinds), { key: 'move', label: '资金周转' }], channels: toOptions(channels),
    walletLabels: [], moveFrom: 0, moveTo: 1, moveFee: '', hasMoveFee: false, editingMove: false,
    sharing: false, error: '', busy: false,
  },
  onLoad(options = {}) {
    this.scope = store.agentScope();
    const state = store.status();
    if (state.cloud && !state.connected) {
      // A draft can be typed immediately, but no cached preferences, records
      // or family defaults are used until WeChat confirms the current book.
      this.pendingOptions=options;
      const today=CashPlan.today();
      this.setData({today,date:CashPlan.validDay(options.date || '') ? options.date : today,
        waiting:true,channelName:'请选择'});
      return this.resumeEntry();
    }
    this.openForm(options);
  },
  onUnload() { this.gone=true; },
  async resumeEntry() {
    if (!this.pendingOptions || this.connecting) return;
    this.connecting=true;
    this.setData({connectionError:''});
    try {
      await store.ensureOnline();
      if (this.gone) return;
      if (this.scope!==store.agentScope() || !store.status().connected)
        throw new Error('账本已切换，请返回重新记账。');
      this.openForm(this.pendingOptions);
      this.pendingOptions=null;
      this.setData({waiting:false});
    } catch (e) {
      if (!this.gone) this.setData({connectionError:e.code==='NETWORK' ? '暂时无法连接，输入已保留在本页。' : e.message});
    } finally { this.connecting=false; }
  },
  openForm(options) {
    const ledger = store.notebook();
    this.catalog=ledger.catalog;
    this.rules=ledger.tools;
    this.wallets=Object.entries(this.rules?.accounts||{}).map(([id,a])=>({...a,id}));
    const today = CashPlan.today();
    this.revision = ledger.revision;
    const feeEntry = options.id && Object.entries(this.rules?.moves||{}).find(([,m])=>m.feeId&&m.feeId===options.id);
    const moveId = options.move || (feeEntry ? feeEntry[0] : '');
    if (moveId) {
      const move = this.rules?.moves?.[moveId];
      if (!move) return this.setData({ disabled: true, error: '这笔周转已变动，请返回刷新。' });
      this.moveId = moveId;
      this.oldMove = move;
      this.editingMove = true;
      this.family = store.familyLink();
      this.linked = !!(move.feeId && this.family?.linked.includes(move.feeId));
      const walletLabels = this.wallets.map(a => a.name);
      const moveFrom = Math.max(0, this.wallets.findIndex(a => a.id === move.from));
      const moveTo = Math.max(0, this.wallets.findIndex(a => a.id === move.to));
      this.setData({
        editing: true, editingMove: true, cloud: store.status().cloud, today,
        kinds: [{ key: 'move', label: '资金周转' }], kind: 'move',
        date: move.day, amount: String(move.cents / 100),
        moveFee: move.fee ? String(move.fee / 100) : '', hasMoveFee: !!(move.fee > 0),
        walletLabels, moveFrom, moveTo,
        canSync: !!this.family, linked: this.linked,
        sharing: this.linked || (!move.feeId && !!this.family?.enabled),
      });
      wx.setNavigationBarTitle({ title: '修改周转' });
      return;
    }
    const jars=require('../../lib/jars');
    this.defs=jars.definitions(jars.settingsFor(store.status(),ledger.catalog?.jars));
    if (options.bill) {
      const key = decodeURIComponent(options.bill);
      const bill = store.checkedLedger().rows.find(row => row.key === key && row.source !== 'manual');
      if (!bill) return this.setData({disabled:true,error:'流水已变动，请返回刷新。'});
      if (bill.transferFee) {
        const linked = Object.entries(this.rules?.moves||{}).find(([,m])=>m.feeId===bill.manualId);
        if (linked) return this.openForm({ move: linked[0] });
        return this.setData({disabled:true,error:'已匹配周转手续费，请返回刷新。'});
      }
      this.bill = bill;
      const patch = ledger.changes?.[key];
      const kind = patch?.kind || bill.chosenKind || bill.kind;
      this.originalKind = kind;
      this.setData({editing:true, imported:true, cloud:store.status().cloud, today,
        kinds:optionsList(), kind, note:patch?.note || '', amount:String(bill.cents/100), date:bill.date,
        category:bill.categoryPath || '',icon:bill.icon, source:require('../../lib/reconcile').sourceName(bill),
        merchant:bill.merchant || bill.description, matched:!!bill.manualId, adjusted:!!patch});
      this.initOrder(options);
      this.initWallet(bill);
      wx.setNavigationBarTitle({title:'修改流水'});
      return;
    }
    const retry=!options.id&&!options.fixed&&!options.refundOf&&!this.data.amount&&store.failedDraft();
    if(retry&&ledger.rows.some(x=>x.id===retry.id))store.failedDraft(null);
    else if(retry)this.failed=retry;
    this.old = ledger.rows.find((item) => item.id === options.id);
    if (options.id && !this.old) {
      this.setData({ error: '该手记已变动，请返回刷新。', disabled: true });
      return;
    }
    const last = wx.getStorageSync(preference(this.scope));
    const preferred=this.data.channels.some(item=>item.key===last) ? last : 'wechat';
    const channel=this.editedChannel ? this.data.channel : preferred;
    const date = this.data.date || (CashPlan.validDay(options.date || '') ? options.date : today);
    this.id = this.old?.id || 'm' + ui.id();
    this.family = store.familyLink();
    this.linked = !!this.family?.linked.includes(this.id);
    this.override = !!this.family && !this.old && options.share === '1';
    if (this.override || options.fixed==='1') this.setData({formChanged:true});
    const walletLabels = this.wallets.map(a => a.name);
    const fields = { today, date, channel, cloud: store.status().cloud,
      kinds: (this.old || options.refundOf) ? toOptions(kinds) : [...toOptions(kinds), { key: 'move', label: '资金周转' }],
      ...(options.kind === 'move' && !this.old && !options.refundOf && { kind: 'move' }),
      walletLabels, moveFrom: 0, moveTo: walletLabels.length > 1 ? 1 : 0, moveFee: '', hasMoveFee: false,
      canSync:!!this.family, linked:this.linked,
      sharing:this.linked || this.override || (!this.old && !!this.family?.enabled) };
    if (this.old) {
      const { note, cents, kind, channel, category, date } = this.old;
      Object.assign(fields, { editing: true, note, amount: String(cents / 100), kind, channel, category, date });
      const tag = ledger.catalog?.tags['manual:' + this.old.id];
      fields.category = tag ? tag.slice(2) : kind === 'income' || category === '待分类' ? '' : categories.standardPath(category);
      wx.setNavigationBarTitle({ title: '修改记录' });
    }
    if (!this.old && options.fixed === '1') {
      this.getOpenerEventChannel?.()?.on?.('charge', ({name,amount,jar,path}) => {
        this.jar=jar;
        const proposal = path || categories.fixedPath(name,ledger.catalog);
        const category = require('../../lib/category-library').canSuggest(ledger.catalog,'expense',proposal)?proposal:'';
        this.setData({ note:name, amount, total:'', expression:'', category, icon:art.picture(category,'expense',ledger.catalog) });
        this.previewJar();
      });
    }
    fields.channelIndex = this.data.channels.findIndex(c => c.key === fields.channel);
    fields.channelName = channels[fields.channel];
    if (fields.category) fields.icon=art.picture(fields.category,fields.kind,ledger.catalog);
    if(this.old)this.jar=ledger.tools?.pins?.['manual:'+this.id];
    if(this.failed)fields.failed=true;
    this.setData(fields);
    this.initOrder(options);
    this.initWallet(this.current||{key:'manual:'+this.id});
    this.previewJar();
  },
  spendWallets(){
    if(!this.wallets?.length)return [];
    const rank={daily:0,savings:1,provident:2};
    const sorted=this.wallets.slice().sort((a,b)=>rank[finance.accountTier(a)]-rank[finance.accountTier(b)]);
    if(this.data.kind==='income')return sorted;
    return sorted.filter(a=>finance.isSpendAccount(a)||(this.old&&a.id===this.walletId));
  },
  initWallet(row){
    if(this.bill){
      this.walletId=finance.explicit(this.rules,row);
      return this.updateWallet();
    }
    if(this.old){
      this.walletId=finance.explicit(this.rules,row)||
        finance.resolveAccount(this.rules,{source:'manual',channel:this.old.channel,date:this.old.date},this.wallets)||'';
      return this.updateWallet();
    }
    const pool=this.spendWallets();
    if(!pool.length){
      this.walletId='';
      return this.updateWallet();
    }
    const date=this.data.date;
    const eligible=pool.filter(a=>a.day<=date);
    const savedId=wx.getStorageSync(walletPreference(this.scope));
    const picked=eligible.find(a=>a.id===savedId)||
      eligible.find(a=>a.channel===this.data.channel)||
      eligible[0];
    this.walletId=picked?.id||'';
    this.walletEdited=!!picked;
    if(picked){
      const channel=inferChannel(picked);
      this.setData({channel,channelIndex:this.data.channels.findIndex(c=>c.key===channel),channelName:channels[channel]});
    }
    this.updateWallet();
  },
  updateWallet(){
    if(!this.wallets?.length)return this.setData({walletNames:[],walletIndex:0});
    if(this.bill){
      const {date}=this.data;
      const linked=this.order&&finance.resolveAccount(this.rules,this.order,this.wallets);
      const automatic=linked||finance.resolveAccount({...this.rules,bindings:null},{...this.bill,date},this.wallets);
      const matched=this.wallets.find(a=>a.id===automatic);
      const pick=this.wallets.findIndex(x=>x.id===this.walletId)+1;
      const names=[matched?'自动 · '+matched.name:'待分配',...this.wallets.map(a=>a.name)];
      return this.setData({walletNames:names,walletIndex:pick});
    }
    const pool=this.spendWallets();
    if(!pool.length)return this.setData({walletNames:[],walletIndex:0});
    const names=[...pool.map(a=>a.name),'暂不关联账户'];
    const idx=pool.findIndex(x=>x.id===this.walletId);
    this.setData({walletNames:names,walletIndex:idx>=0?idx:pool.length});
  },
  wallet(e){
    const index=Number(e.detail.value);
    if(this.bill){
      this.walletId=this.wallets[index-1]?.id||'';
      this.walletEdited=true;
      this.setData({formChanged:true,error:''});
      return this.updateWallet();
    }
    const pool=this.spendWallets();
    const chosen=pool[index];
    this.walletId=chosen?.id||'';
    this.walletEdited=true;
    const channel=chosen?inferChannel(chosen):'any';
    this.setData({
      channel,
      channelIndex:this.data.channels.findIndex(c=>c.key===channel),
      channelName:channels[channel],
      formChanged:true,
      error:'',
    });
    this.updateWallet();
  },
  bindWallet(draft,row){
    const key=finance.ref(row);
    if(!this.walletEdited&&!this.walletId)return;
    if(this.walletId){
      const a=draft.tools?.accounts?.[this.walletId];
      if(!a||a.day>this.data.date)throw Error('该资金渠道还未启用，请调整起算日或更换渠道。');
    }
    if(!this.walletEdited)return;
    if(key!==row.key)finance.set(draft,'bindings',row.key,null);
    finance.set(draft,'bindings',key,this.walletId||null);
  },
  openFunds(){
    const month=this.data.date?.slice(0,7)||CashPlan.today().slice(0,7);
    wx.navigateTo({url:'/statements/assets?month='+month,
      events:{fundsChanged:({before,revision})=>{
        if(this.scope!==store.agentScope()||this.revision!==before)return;
        this.revision=revision;
        this.rules=store.notebook().tools;
        this.wallets=Object.entries(this.rules?.accounts||{}).map(([id,a])=>({...a,id}));
        const walletLabels=this.wallets.map(a=>a.name);
        const moveFrom=Math.min(this.data.moveFrom||0,Math.max(0,walletLabels.length-1));
        let moveTo=Math.min(this.data.moveTo??1,Math.max(0,walletLabels.length-1));
        if(walletLabels.length>1&&moveTo===moveFrom)moveTo=moveFrom===0?1:0;
        this.setData({walletLabels,moveFrom,moveTo});
        this.updateWallet();
      }}});
  },
  pickMoveAccount(e){
    const side=e.currentTarget.dataset.side;
    const idx=Number(e.detail.value);
    if(!Number.isInteger(idx)||!this.wallets[idx])return;
    let {moveFrom,moveTo}=this.data;
    if(side==='from'){
      if(idx===moveTo)moveTo=moveFrom;
      moveFrom=idx;
    }else{
      if(idx===moveFrom)moveFrom=moveTo;
      moveTo=idx;
    }
    this.setData({moveFrom,moveTo,error:'',formChanged:true});
  },
  swapMove(){
    if(this.wallets.length<2||this.data.busy)return;
    this.setData({moveFrom:this.data.moveTo,moveTo:this.data.moveFrom,error:'',formChanged:true});
  },
  inputMoveFee(e){
    const moveFee=e.detail.value;
    this.setData({moveFee,hasMoveFee:Number(moveFee)>0,error:''});
  },
  useFailed(e){
    if(this.scope!==store.agentScope()||!this.failed||this.data.busy)return;
    if(e.currentTarget.dataset.drop)store.failedDraft(null);
    else{
      const {id,kind,amount,date,note,channel,category,sharing,family}=this.failed;
      this.id=id;this.override=true;
      this.walletId=this.failed.walletId||'';
      this.walletEdited=true;
      this.setData({amount,date,note,kind,channel,category,sharing:!!sharing&&!!family&&family===this.family?.id,
        channelName:channels[channel],channelIndex:this.data.channels.findIndex(x=>x.key===channel),formChanged:true});
      this.updateWallet();this.previewJar();
    }
    this.setData({failed:false});
  },
  previewJar() {
    if (this.scope!==store.agentScope() || !this.defs) return;
    if (this.data.kind==='move' || (this.bill && !this.order)) return this.setData({personalJar:'',sharedJar:''});
    const {kind,note,sharing,date}=this.data;
    const learned=require('../../lib/finance-tools').rule(this.rules,note,kind);
    const automatic=!this.old && !this.order && !this.picked && !this.data.category && kind!=='refund' ?
      (learned&&require('../../lib/category-library').canSuggest(this.catalog,kind,learned)?learned:
      require('../../lib/bookkeeping').category(note,kind,this.catalog,date)) : '';
    const category=this.data.category || automatic;
    if (automatic!==this.data.autoCategory)
      this.setData({autoCategory:automatic,autoIcon:automatic ? art.picture(automatic,kind,this.catalog) : ''});
    let personalJar='',sharedJar='';
    if (kind!=='income' && (category || this.jar || note)) {
      const base=categories.base(category,note,this.catalog);
      const row={key:'preview',reportKind:kind,reportCategory:base,categoryPath:category,merchant:note,date};
      const jars = require('../../lib/jars');
      const key = this.order ? jars.assignments(this.defs,[this.order],store.jarChoices()).get(this.order.key)
        : jars.assignments(this.defs,[row],{preview:this.jar}).get(row.key);
      personalJar=this.defs.find(d=>d.key===key)?.name || '';
      const book=sharing && this.family && this.family.id===store.familyLink()?.id ? store.cachedFamily() : null;
      const rules=sharing && this.family ? this.family.rules || book?.jars || [] : [];
      if (rules.length) {
        const original=this.order?.manualId && book?.items.find(it=>it.id==='auto_'+this.order.manualId);
        const monthly=original?.kind==='payment' || kind==='expense' && book?.items.some(it=>it.kind==='fixed' && it.name===base &&
          (it.owner==='joint' || it.owner===book.self) && it.month<=date.slice(0,7) && (!it.until || it.until>date.slice(0,7)));
        sharedJar=monthly ? '固定开销' : require('../../lib/jar-rules').select(rules,category,base)?.name || '未分罐';
      }
    }
    this.setData({personalJar,sharedJar});
  },
  showAmount(amount) {
    const formula=calculator.operator.test(amount);
    const pending=calculator.operator.test(amount.slice(-1));
    const value=formula ? calculator.calculate(pending ? amount.slice(0,-1) : amount) : null;
    const expression=formula ? amount.replace(/([+−×÷])/g,' $1 ').trim() + (pending ? '' : ' =') : '';
    this.amountEdited=true;
    // A zero can still become a decimal divisor. Do not move the keypad
    // with a warning while the next digit is being entered.
    this.setData({amount,expression,total:value?.result || '',error:''});
  },
  sayEntry() {
    if (this.data.busy || this.data.waiting || this.scope!==store.agentScope() || this.data.editing ||
        this.data.amount || this.data.note || this.data.formChanged) return;
    const url='/pages/assistant/index?from=entry';
    if (wx.redirectTo) wx.redirectTo({url});
    else wx.navigateTo({url});
  },
  amountKey(event) {
    if (this.data.busy || this.data.disabled) return;
    const {key}=event.currentTarget.dataset;
    const {amount}=this.data;
    if (key==='=') {
      const value=calculator.calculate(amount);
      if (!value.result || value.cents<0) return this.setData({error:value.error});
      this.showAmount(value.result);
      this.amountEdited=false;
      return;
    }
    try {
      this.showAmount(calculator.press(amount,key,!this.amountEdited));
    } catch (e) { this.setData({error:e.message}); }
  },
  input(event) {
    const key=event.currentTarget.dataset.key;
    if (key==='amount') return this.showAmount(event.detail.value);
    this.setData({ [key]:event.detail.value, error:'' });
    if(key==='date')this.updateWallet();
    this.previewJar();
  },
  select(event) {
    const { key, value } = event.currentTarget.dataset;
    if (key==='kind' && value!==this.data.kind) this.picked=false;
    if (key === 'kind' && value !== this.data.kind && this.order) this.clearOrder();
    if (key === 'kind' && value !== 'move' && this.data.kind !== 'move' &&
        categories.prefix(value) !== categories.prefix(this.data.kind))
      this.setData({ category:'' });
    this.setData({ [key]: value, error: '' });
    if (key === 'kind' && value !== 'move') {
      if (value !== 'income' && !this.old && this.walletId) {
        const cur = this.wallets?.find(a => a.id === this.walletId);
        if (cur && !finance.isSpendAccount(cur)) {
          const fallback = this.spendWallets().find(a => a.day <= this.data.date) || this.spendWallets()[0];
          this.walletId = fallback?.id || '';
        }
      }
      this.updateWallet();
    }
    this.previewJar();
  },
  channel(event) {
    this.editedChannel=true;
    const channelIndex = Number(event.detail.value);
    const { key, label } = this.data.channels[channelIndex];
    this.setData({ channelIndex, channel:key, channelName:label,formChanged:true });
    this.updateWallet();
  },
  category() {
    if (this.data.busy || this.data.waiting || this.scope!==store.agentScope()) return;
    categories.open(this.data.kind,this.data.category || this.data.autoCategory, category => {
      if (this.scope!==store.agentScope()) return;
      this.catalog=store.notebook().catalog;
      this.setData({ category,icon:art.picture(category,this.data.kind,this.catalog),error:'' });
      this.picked = !!category;
      this.previewJar();
    }, ({before,revision,removed}) => {
      if (before!==this.revision || this.scope!==store.agentScope()) return;
      this.revision=revision;
      this.catalog=store.notebook().catalog;
      const {category,kind,editing}=this.data;
      const removedSelection=removed && (removed===category || category?.startsWith(removed+' / '));
      if ((!editing || this.picked) && (removedSelection || require('../../lib/category-library').unavailable(this.catalog,kind,category))) {
        this.picked=false;
        this.setData({category:'',icon:''});
      }
      // A label may stay the same while the selected artwork changed.
      this.setData({autoCategory:'',autoIcon:''});
      this.previewJar();
    });
  },
  toggle() { this.override = true; this.setData({ sharing: !this.data.sharing, formChanged:true }); this.previewJar(); },
  syncTarget(row) {
    if (!this.family || (!this.data.sharing && !this.linked)) return;
    const target = {id:this.family.id,note:this.id,share:!!row && this.data.sharing,
      defaultOn:!this.old && !this.override,optIn:!!this.old && !!this.override};
    if (this.jar) target.pin=this.jar;
    if (target.share && row.kind!=='income') {
      const match=require('../../lib/jar-rules').select(this.family.rules||[],this.data.category || this.data.autoCategory,row.category);
      const path=match?.published?.find(p=>p===(this.data.category || this.data.autoCategory) || p===categories.parent(this.data.category || this.data.autoCategory || ''));
      if (path && !this.family.allowed?.includes(path)) target.familyPath=path;
    }
    if (target.share && row.kind === 'refund' && this.order?.manualId &&
        this.family.linked.includes(this.order.manualId)) target.parentNote=this.order.manualId;
    if (target.share && !this.linked && row.kind === 'expense') {
      // A payment may have been shared before its matching hand entry existed.
      const book = store.notebook();
      const candidates = require('../../lib/reconcile').reconcile(store.ledger(),{...book,rows:[...book.rows.filter(r=>r.id!==row.id),row]});
      const match = candidates.cases.find(item=>item.row.id === row.id);
      if (match?.bill) target.alternate = familyKey(match.bill.key);
    }
    return target;
  },
  async changeBill(action, cents) {
    if (this.data.busy || !this.bill) return;
    const {key,manualId} = this.bill;
    const {kind,date,note,category} = this.data;
    const link=store.familyLink(),shared=!!manualId&&link?.linked.includes(manualId);
    const revised=shared&&action==='save'&&(this.bill.cents!==cents||this.bill.date!==date||kind!==this.originalKind);
    if(revised&&kind!==this.originalKind)return this.setData({error:'请先在个人手记中取消共享，再改收支类型。'});
    if(revised&&!await ui.confirm('更新已共享的交易？','个人手记和家庭账本将一起使用新金额和月份，私人备注保留。','一起更新'))return;
    if (action!=='save' && this.current?.returnedCents)
      return this.setData({error:'请先在退款记录中解除关联，再删除或恢复原订单。'});
    if (action === 'delete' && !await ui.confirm('移到回收站？',
      (manualId ? '配对的手记会保留。' : '') + '这笔流水将退出个人统计，可在「我的」恢复。已共享的家庭记录不变。','删除')) return;
    if (action === 'reset' && !await ui.confirm('恢复导入值？','取消对这笔流水的金额、日期、收支类型、备注和分类的修改。','恢复')) return;
    this.setData({busy:true,error:''});
    try {
      await store.updateJournal(book => {
        this.saveOrder(book,action==='save' ? kind : '');
        const changes = book.changes || (book.changes = {});
        if (action === 'delete') {
          changes[key] = {...changes[key],deleted:true};
          book.accepted = book.accepted.filter(k => k !== key);
          for (const row of book.rows) if (row.link === key) delete row.link;
        } else if (action === 'reset') {
          delete changes[key];
          categories.tag(book,key,kind,'');
        } else {
          changes[key] = {date,cents,kind,note};
          if(['expense','income','refund'].includes(kind))this.bindWallet(book,this.bill);
          if (!this.order && (this.picked || categories.prefix(kind) !== categories.prefix(this.originalKind)))
            categories.tag(book,key,kind,category);
          if (manualId && (this.bill.cents !== cents || this.bill.date !== date || kind !== this.originalKind)) {
            const row = book.rows.find(row => row.id === manualId);
            if(row&&revised)require('../../lib/matching').settle(book,row,{key,date,cents});
            else if (row) delete row.link;
          }
        }
      },this.revision,this.scope,revised?require('../../lib/matching').target(manualId,key,link):undefined);
      this.getOpenerEventChannel?.()?.emit?.('saved',date.slice(0,7));
      wx.navigateBack({success:()=>ui.toast(action === 'delete' ? '已移到回收站' : '已保存')});
    } catch (e) { this.setData({busy:false,error:e.message}); }
  },
  resetBill() { return this.changeBill('reset'); },
  async remove() {
    if (this.editingMove) {
      if (this.data.busy || !this.oldMove) return;
      const move = this.oldMove;
      const feeRow = move.feeId && store.checkedLedger().rows.find(r => r.manualId === move.feeId);
      if (feeRow?.returnedCents) return this.setData({ error: '请先解除手续费的关联退款。' });
      const paired = move.feeId && store.checkedLedger().rows.some(r => r.manualId === move.feeId && r.source !== 'manual');
      const { cash } = require('../../lib/ledger-view');
      const detail = '周转本金将原路冲回。' +
        (move.fee ? '同时撤销' + (this.linked ? '个人和家庭的 ' : ' ') + cash(move.fee) + ' 手续费。' : '') +
        (paired ? '已匹配的原始账单仍计入收支。' : '');
      if (!await ui.confirm('撤销这笔资金周转？', detail, '撤销')) return;
      this.setData({ busy: true, error: '' });
      try {
        await store.updateJournal(draft => {
          finance.removeMove(draft, this.moveId);
        }, this.revision, this.scope, this.linked ? { id: this.family.id, note: move.feeId, share: false } : undefined);
        this.getOpenerEventChannel?.()?.emit?.('saved', move.day.slice(0, 7));
        wx.navigateBack({ success: () => ui.toast('已撤销周转') });
      } catch (error) { this.setData({ busy: false, error: error.message }); }
      return;
    }
    if (this.bill) return this.changeBill('delete');
    if (this.data.busy || !this.old) return;
    if (this.current?.returnedCents) return this.setData({error:'请先在退款记录中解除关联，再删除原订单。'});
    if (!(await ui.confirm('移到回收站？', this.linked ? '对应的家庭记录会一起删除。恢复时默认仅自己可见。' : '可在「我的」恢复。原始支付流水保留。', '删除'))) return;
    this.setData({ busy: true });
    try {
      await store.updateJournal((draft) => {
        const key='manual:'+this.id;
        require('../../lib/finance-tools').set(draft,'trash',key,{row:this.old,refund:draft.refunds?.[key],tag:draft.catalog?.tags[key],pin:draft.tools?.pins?.[key]});
        if(draft.tools.pins)delete draft.tools.pins[key];
        this.saveOrder(draft,'');
        draft.rows = draft.rows.filter((row) => row.id !== this.id);
      }, this.revision, this.scope, this.syncTarget(null));
      this.getOpenerEventChannel?.()?.emit?.('saved',this.old.date.slice(0,7));
      wx.navigateBack();
    } catch (error) { this.setData({ busy: false, error: error.message }); }
  },
  async saveMove(cents) {
    const { date, moveFrom, moveTo, moveFee, sharing } = this.data;
    if (this.wallets.length < 2) return this.setData({ error: '请先在「我的资金」添加至少 2 个账户。' });
    const from = this.wallets[moveFrom], to = this.wallets[moveTo];
    if (!from || !to || from.id === to.id) return this.setData({ error: '请选择不同的转出和转入账户。' });
    if (from.day > date || to.day > date) return this.setData({ error: '所选账户的起算日晚于周转日期，请调整日期或账户。' });
    const rawFee = String(moveFee ?? '').trim();
    let fee = 0;
    if (rawFee !== '') {
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(rawFee)) return this.setData({ error: '请输入有效手续费，最多两位小数。' });
      fee = Math.round(Number(rawFee) * 100);
    }
    const old = this.oldMove;
    if (old?.feeId) {
      const feeRow = store.checkedLedger().rows.find(r => r.manualId === old.feeId);
      if (feeRow?.returnedCents && (fee !== old.fee || date !== old.day || from.id !== old.from))
        return this.setData({ error: '请先解除手续费的关联退款，再修改这笔周转。' });
    }
    const id = this.editingMove ? this.moveId : ui.id();
    const feeId = fee ? (old?.feeId || 'm' + ui.id()) : '';
    let target;
    if (this.family) {
      if (fee > 0 && sharing) {
        target = { id: this.family.id, note: feeId, share: true,
          defaultOn: !old?.feeId && !this.override, optIn: !!old?.feeId && !!this.override };
      } else if (this.linked) {
        if (fee > 0 && !sharing && !await ui.confirm('改为仅自己可见？', '这笔手续费会从家庭账本移除，个人账本保留。', '继续')) return;
        target = { id: this.family.id, note: old.feeId, share: false };
      }
    }
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal(draft => {
        const next = { day: date, cents, from: from.id, to: to.id, ...(fee && { fee, feeId }) };
        if (this.editingMove) finance.updateMove(draft, id, next);
        else finance.addMove(draft, id, next);
      }, this.revision, this.scope, target);
      this.getOpenerEventChannel?.()?.emit?.('saved', date.slice(0, 7));
      wx.navigateBack({ success: () => ui.toast(target?.share ? '已保存周转并同步手续费' : '已保存周转') });
    } catch (error) {
      this.setData({ busy: false, error: error.message });
    }
  },
  async save() {
    if (this.data.busy || this.data.disabled || this.data.waiting) return;
    const { kind, date, amount, note, channel, sharing } = this.data;
    const {cents,error}=calculator.calculate(amount);
    if (error) return this.setData({error});
    if (date > this.data.today) return this.setData({ error: '请选择今天或之前的日期。' });
    if (kind === 'move') return this.saveMove(cents);
    const orderError = this.checkOrder(kind,cents,date);
    if (orderError) return this.setData({error:orderError});
    if (this.bill) return this.changeBill('save',cents);
    const path=this.data.category || this.data.autoCategory || '';
    const category = kind === 'income' ? '其他' : categories.base(path,note,this.catalog);
    const row = { id: this.id, date, cents, note: note.trim(), kind, channel, category };
    const old = this.old;
    const target=this.syncTarget(row);
    if (target?.familyPath && !await ui.confirm('关联共同钱罐？','「'+target.familyPath+'」已用于共同钱罐。同意后，你已同步的同类消费也会归入该罐。其他流水保留在个人账本。','关联')) return;
    if (this.linked && !sharing && !await ui.confirm('改为仅自己可见？','这笔记录会从家庭账本移除，个人账本保留。','继续')) return;
    if (old && old.cents === cents && old.kind === kind && old.date === date && old.channel === channel) {
      if (old.link) row.link = old.link;
      if (old.separate) row.separate = true;
    }
    this.setData({ busy: true, error: '' });
    try {
      await store.updateJournal((draft) => {
        if (old) draft.rows = draft.rows.map((entry) => entry.id === row.id ? row : entry);
        else draft.rows.push(row);
        if(this.jar&&kind==='expense') require('../../lib/finance-tools').set(draft,'pins','manual:'+row.id,this.jar);
        this.bindWallet(draft,{key:'manual:'+row.id});
        this.saveOrder(draft,kind);
        if (!this.order && (!old || this.picked || categories.prefix(old.kind) !== categories.prefix(kind)))
          categories.tag(draft, 'manual:' + row.id, kind, path);
      }, this.revision, this.scope, target);
    } catch (error) {
      let hint='';
      if(!old&&kind!=='refund'&&this.scope===store.agentScope()){
        try{
          if(!store.notebook().rows.some(x=>x.id===row.id)&&(!store.failedDraft()||store.failedDraft().id===row.id)){
            store.failedDraft({id:row.id,kind,amount,date,note,channel,category:path,walletId:this.walletId||'',sharing,family:this.family?.id||''});
            hint=' 草稿已保存在本机，重新打开记账页可继续。';
          }
        }catch{}
      }
      this.setData({ busy: false, error: error.message+hint });
      return;
    }
    try{ if(store.failedDraft()?.id===row.id)store.failedDraft(null); }catch{}
    try {
      wx.setStorageSync(preference(this.scope), channel);
      if (this.walletId) wx.setStorageSync(walletPreference(this.scope), this.walletId);
    } catch {}
    const event = this.getOpenerEventChannel?.();
    event?.emit?.('saved', date.slice(0,7));
    if (!this.family && sharing && kind === 'expense') {
      const match = store.checkedLedger().cases.find((item) => item.row.id === row.id);
      const entry = { key: familyKey('manual:' + row.id), month: date.slice(0,7),
        alternate: match?.bill ? familyKey(match.bill.key) : '',
        name: category === '待分类' ? '共同开销' : category, cents: match?.bill?.cents || cents };
      this.setData({ saved: true });
      wx.navigateTo({ url:'/pages/family/index',
        success:result => result.eventChannel.emit('expense',entry),
        fail:() => this.setData({ saved:false, disabled:true, busy:false, error:'个人记录已保存，可在全部账单中再次共享。' }) });
    } else {
      wx.navigateBack({ success: () => ui.toast(this.family && sharing ? '已同步到家庭账本' : '已保存') });
    }
  },
  onShow() {
    if (this.data.saved) return wx.navigateBack();
    if (this.orderUpdated && this.scope===store.agentScope()) {
      this.orderUpdated=false;
      this.revision=store.notebook().revision;
      if (this.bill) {
        this.bill=store.checkedLedger().rows.find(row=>row.key===this.bill.key);
        if (!this.bill) return this.setData({disabled:true,error:'流水已变动，请返回刷新。'});
      }
      this.setData({original:null,purchase:null});
      this.order=null;
      this.initOrder({});
    }
    if (this.data.category) this.setData({icon:art.picture(this.data.category,this.data.kind,store.notebook().catalog)});
  },
});
