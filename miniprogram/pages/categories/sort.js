const order=require('../../lib/category-order');
const art=require('../../lib/icons');
const ui=require('../../lib/ui');

function move(items,from,to) {
  const list=items.slice();
  list.splice(to,0,...list.splice(from,1));
  return list;
}
// A stable slot keeps the gesture on the original touch target while its
// contents move. Only refresh when the finger crosses a row midpoint.
const slots=items=>items.map((item,slot)=>({...item,slot}));
const yOf=e=>e.touches?.[0]?.clientY;
module.exports=store=>({
  openSort(e) {
    const {kind,edit,busy,adding,query,sorting}=this.data;
    if (!edit || busy || adding || sorting || query.trim() || this.scope!==store.agentScope()) return;
    const parent=e.currentTarget.dataset.level==='sub'?this.data.main:'';
    const group=this.groups.find(g=>g.path===parent);
    const list=(parent?group?.children:this.groups)?.filter(x=>!x.hidden);
    if (!list?.length) return;
    const manual=!!this.catalog.order?.[order.key(kind,parent)]?.length;
    const decorate=({name,path,count})=>({name,path,count,src:art.picture(path,kind,this.catalog)});
    this.sortBase={kind,parent,main:this.data.main,revision:this.revision,
      auto:order.arrange(list).map(decorate),original:list.map(decorate)};
    this.step=(wx.getWindowInfo?.().windowWidth || 375)*112/750;
    this.setData({error:'',dragIndex:-1,sorting:{parent,manual,items:slots(this.sortBase.original),
      local:store.orderLocalOnly(),period:this.period}},()=>{
      wx.createSelectorQuery?.().in(this).select('.order-row').boundingClientRect(rect=>{
        if (rect?.height) this.step=rect.height;
      }).exec();
    });
    wx.pageScrollTo?.({scrollTop:0,duration:0});
  },
  setOrderDraft(items,manual=true,dragIndex=-1) {
    this.setData({sorting:{...this.data.sorting,items:slots(items),manual},dragIndex,error:''});
  },
  moveCategory(e) {
    if (!this.data.sorting || this.data.busy || this.drag) return;
    const {index,op}=e.currentTarget.dataset;
    const from=Number(index);
    const items=this.data.sorting.items;
    const to=op==='top'?0:from+(op==='up'?-1:1);
    if (!items[from] || !items[to] || from===to) return;
    this.setOrderDraft(move(items,from,to));
    if (op==='top') wx.pageScrollTo?.({scrollTop:0,duration:140});
  },
  dragStart(e) {
    const start=yOf(e);
    const index=Number(e.currentTarget.dataset.index);
    if (!this.data.sorting?.items[index] || this.data.busy || this.drag || !Number.isFinite(start)) return;
    this.drag={start,from:index,before:this.data.sorting};
    this.setData({dragIndex:index});
  },
  dragMove(e) {
    if (!this.drag || !Number.isFinite(yOf(e))) return;
    const {before,from,start}=this.drag;
    const to=Math.min(before.items.length-1,Math.max(0,from+Math.round((yOf(e)-start)/this.step)));
    if (to===this.data.dragIndex) return;
    this.setOrderDraft(move(before.items,from,to),from!==to || before.manual,to);
  },
  dragEnd() {
    if (!this.drag) return;
    this.drag=null;
    this.setData({dragIndex:-1});
  },
  dragCancel() {
    if (!this.drag) return;
    this.setData({sorting:this.drag.before,dragIndex:-1});
    this.drag=null;
  },
  autoSort() {
    if (!this.sortBase || this.data.busy || this.drag) return;
    this.setOrderDraft(this.sortBase.auto,false);
    wx.pageScrollTo?.({scrollTop:0,duration:120});
  },
  cancelSort() {
    if (this.data.busy) return;
    const {parent,main}=this.sortBase || {};
    this.drag=null;
    this.sortBase=null;
    this.setData({sorting:null,error:'',dragIndex:-1});
    if (this.scope!==store.agentScope() || this.revision!==store.notebook().revision) this.render(main);
    if (parent) wx.pageScrollTo?.({selector:'.child',duration:0});
    else wx.pageScrollTo?.({scrollTop:0,duration:0});
  },
  async saveSort() {
    const draft=this.data.sorting, base=this.sortBase;
    if (!draft || !base || this.data.busy || this.drag) return;
    const {parent,kind,revision}=base;
    if (revision!==this.revision || this.scope!==store.agentScope() || kind!==this.data.kind ||
        revision!==store.notebook().revision)
      return this.setData({error:'分类已更新，请取消后重新打开。'});
    const names=draft.manual?draft.items.map(x=>x.name):null;
    const saved=this.catalog.order?.[order.key(kind,parent)];
    if ((!saved && !names) || (saved && names && names.every((name,i)=>base.original[i]?.name===name)))
      return this.cancelSort();
    if (await this.commit(parent,catalog=>order.save(catalog,kind,parent,names))) {
      this.cancelSort();
      ui.toast(draft.local?'已在本机保存':names?'顺序已保存':'已恢复按常用排序');
    }
  },
});
