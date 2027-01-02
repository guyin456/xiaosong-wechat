const links = require('../../lib/refunds');
const { calculate } = require('../../lib/amount');
const { cash,line } = require('../../lib/ledger-view');
const { channelOf } = require('../../lib/reconcile');
const { channels } = require('../../lib/journal');
const { rankOrders } = require('../../lib/order-search');

function describe(row,editing,matchTag='') {
  const {key,label,memo,icon,source,category} = line(row);
  const avail = links.available(row, editing);
  const returned = (row.returnedCents || 0) - (editing?.refundOf === row.key ? editing.cents : 0);
  const statusText = returned <= 0 ? '未退款'
    : avail > 0 ? '已退 ' + cash(returned)
    : avail === 0 ? '已全退'
    : '已超退 ' + cash(-avail);
  return {key,label,memo,icon,source,category,date:row.date,amount:cash(row.cents),
    balance:cash(Math.max(0,avail)),returned:returned > 0 ? cash(returned) : '',statusText,matchTag};
}
const manual = key=>key?.startsWith('manual:');

module.exports = store => ({
  initOrder(options) {
    if (!this.bill && !this.old && !options.refundOf) return;
    const rows = store.checkedLedger().rows;
    this.current = this.bill || links.find(rows,'manual:'+this.id);
    if (options.refundOf && !this.data.editing) {
      const paid = links.find(rows,decodeURIComponent(options.refundOf));
      if (!links.isPurchase(paid))
        return this.setData({disabled:true,error:'原订单已变动，请返回刷新。'});
      const avail = links.available(paid);
      this.setData({kind:'refund',amount:avail > 0 ? String(avail/100) : ''});
      this.setOrder(paid,true);
      wx.setNavigationBarTitle({title:'记退款'});
    } else if (this.data.kind==='refund') {
      const paid = links.find(rows,this.current?.refundOf);
      if (paid) this.setOrder(paid,false);
      else if (this.current?.refundSuggestions) {
        const suggestions = this.current.refundSuggestions.map(({key,reason})=>({
          ...describe(links.find(rows,key)),reason
        }));
        this.setData({suggestions});
      }
      else if (this.current?.refundIssue) this.setData({error:'原订单有变化，请重新选择。'});
    } else if (links.isPurchase(this.current)) {
      const paid = this.current;
      const avail = links.available(paid);
      const returns = rows.filter(r=>r.refundOf===paid.key).map(r=>describe(r));
      this.setData({purchase:{key:paid.key,balance:cash(Math.max(0,avail)),full:avail<=0,
        over:avail<0?cash(-avail):'',returned:cash(paid.returnedCents || 0),returns}});
    }
  },
  pickSuggested(event) {
    if (this.data.busy || store.agentScope()!==this.scope) return;
    const {key}=event.currentTarget.dataset;
    const paid=links.find(store.checkedLedger().rows,key);
    const {error}=calculate(this.data.amount);
    if (error) return this.setData({error});
    if (!links.isPurchase(paid) || paid.date>this.data.date)
      return this.setData({error:'请核对原订单和退款日期。'});
    this.setOrder(paid,true);
  },
  setOrder(paid,changed) {
    this.order = paid;
    this.orderChanged = changed;
    const fields = {choosingOrder:false,original:paid ? describe(paid,this.current) : null,error:'',
      smartReason:!changed && this.current?.smartRefund || '',suggestions:[]};
    if (paid) {
      fields.category = paid.categoryPath;
      fields.icon = paid.icon;
      if (!this.data.editing) {
        const channel = channelOf(paid);
        if (channels[channel]) Object.assign(fields,{channel,channelName:channels[channel],
          channelIndex:this.data.channels.findIndex(c=>c.key===channel)});
        if (!this.data.amount) {
          const avail = links.available(paid,this.current);
          if (avail > 0) {
            fields.amount = String(avail/100);
            this.amountEdited=false;
          }
        }
        if (this.family && !this.override)
          fields.sharing = this.family.enabled && !!paid.manualId && this.family.linked.includes(paid.manualId);
      }
    } else if (changed) {
      fields.category = '';
      this.picked = true;
    }
    this.setData(fields);
    this.syncBackGuard?.();
    this.updateWallet();
    this.previewJar();
  },
  chooseOrder() {
    if (this.data.busy || this.data.waiting || store.agentScope() !== this.scope) return;
    wx.hideKeyboard?.();
    const {date}=this.data;
    this.candidates = store.checkedLedger().rows.filter(row=>links.isPurchase(row) &&
      row.date <= date && row.key !== this.current?.key)
      .reverse().sort((a,b)=>b.date.localeCompare(a.date));
    this.setData({choosingOrder:true,query:''});
    this.syncBackGuard?.();
    this.searchOrders();
  },
  searchOrders(event) {
    const query = event?.detail.value || '';
    const parsed = calculate(this.data.amount);
    const ctx = {
      amountCents: !parsed.error && parsed.cents > 0 ? parsed.cents : 0,
      note: this.data.note || '',
      date: this.data.date || '',
      walletId: this.walletId || '',
      channel: this.data.channel || '',
    };
    const ranked = rankOrders(this.candidates, query, ctx, this.current);
    this.filtered = ranked.map(x => x.row);
    this.filteredTags = new Map(ranked.map(x => [x.row.key, x.matchTag]));
    this.setData({query,orders:[]});
    this.moreOrders();
  },
  moreOrders() {
    const shown = this.data.orders;
    const orders = shown.concat(this.filtered.slice(shown.length,shown.length+30).map(r=>describe(r,this.current,this.filteredTags?.get(r.key)||'')));
    this.setData({orders,hasMoreOrders:orders.length<this.filtered.length});
  },
  closeOrders() { this.setData({choosingOrder:false}); this.syncBackGuard?.(); },
  pickOrder(event) {
    const paid = this.filtered.find(r=>r.key===event.currentTarget.dataset.key);
    if (paid) this.setOrder(paid,true);
  },
  clearOrder() { this.setOrder(null,true); },
  visitRecord(event) {
    const {key,refund}=event.currentTarget.dataset;
    const query = refund ? 'refundOf='+encodeURIComponent(key) :
      manual(key) ? 'id='+key.slice(7) : 'bill='+encodeURIComponent(key);
    wx.navigateTo({url:'/pages/entry/index?'+query,events:{saved:()=>{
      if (this.data.editing) this.orderUpdated = true;
      else if (this.order) {
        const updated = links.find(store.checkedLedger().rows,this.order.key);
        if (links.isPurchase(updated)) {
          this.revision=store.notebook().revision;
          this.setOrder(updated,true);
        } else this.setData({error:'原订单已变动，请重新选择。'});
      }
    }}});
  },
  checkOrder(kind,cents,date) {
    if (!this.order && !this.current?.returnedCents) return '';
    const rows = store.checkedLedger().rows;
    if (this.current?.returnedCents) {
      if (kind!=='expense') return '请先在退款记录中解除关联，再修改或删除原订单。';
      if (rows.some(r=>r.refundOf===this.current.key && r.date<date)) return '原订单日期不能晚于退款日期。';
    }
    if (!this.order || kind!=='refund') return '';
    const paid = links.find(rows,this.order.key);
    if (!links.isPurchase(paid)) return '原订单已变动，请重新选择。';
    if (date<paid.date) return '退款日期不能早于原订单。';
    return '';
  },
  saveOrder(book,kind) {
    const key = this.bill?.key || 'manual:'+this.id;
    const aliases = [...new Set([key,this.current?.key,links.manualKey(this.current)].filter(Boolean))];
    if (kind!=='refund' || !this.order) {
      if (book.refunds && (this.orderChanged || kind!=='refund'))
        for (const alias of aliases) delete book.refunds[alias];
      if (kind==='refund' && this.orderChanged) (book.refunds || (book.refunds={}))[key]='';
      return;
    }
    if (!this.orderChanged && this.current?.refundOf) return;
    const map = book.refunds || (book.refunds={});
    for (const alias of aliases) delete map[alias];
    map[key] = this.order.key;
    // Resolve the category from the purchase at read time, including later edits.
    for (const alias of aliases) if (book.catalog) delete book.catalog.tags[alias];
  },
});
