const order=require('../../lib/category-order');
const art=require('../../lib/icons');
const ui=require('../../lib/ui');

const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
const idle={dragFrom:-1,dragIndex:-1,dragOffset:0};
function move(items,from,to) {
  const list=items.slice();
  list.splice(to,0,...list.splice(from,1));
  return list;
}
function stop(page) {
  if (page.drag) clearTimeout(page.drag.timer);
  page.drag=null;
}
// Move the held row visually, keeping the actual touch target mounted until
// release. A scroll by one row has the same effect as moving one row down.
function follow(page) {
  const {from,y,start,initialScroll}=page.drag;
  const step=page.step, last=page.data.sorting.items.length-1;
  let offset=clamp(y-start+page.scrollY-initialScroll,-from*step,(last-from)*step);
  const box=page.viewport;
  // Keep the card visible when the finger travels over the header or footer.
  if (box && box.height>=step && (y<=box.top || y>=box.bottom)) {
    const top=page.scrollY-from*step;
    offset=clamp(offset,top,top+box.height-step);
  }
  const dragIndex=clamp(Math.round(from+offset/step),0,last);
  const dragOffset=Math.round(offset);
  if (dragIndex!==page.data.dragIndex || dragOffset!==page.data.dragOffset)
    page.setData({dragIndex,dragOffset});
}
// Keep scrolling under a stationary finger. Only a deliberate pull near
// an edge starts the timer, so grabbing a partially visible row is safe.
function edgeScroll(page) {
  const d=page.drag, box=page.viewport;
  if (!box || !d || !d.moved) return;
  const edge=Math.min(page.step,box.height/4);
  const proximity=clamp((d.y-box.bottom+edge)/edge,0,1)-clamp((box.top+edge-d.y)/edge,0,1);
  if (!proximity || (proximity<0 ? page.scrollY<=0 : page.scrollY>=box.max)) {
    clearTimeout(d.timer);
    d.timer=null;
    return;
  }
  d.speed=Math.sign(proximity)*Math.ceil(Math.abs(proximity)*page.step*.22);
  if (d.timer!=null) return;
  d.timer=setTimeout(()=>{
    if (page.drag!==d) return;
    d.timer=null;
    page.scrollY=clamp(page.scrollY+d.speed,0,box.max);
    page.setData({orderTop:page.scrollY});
    follow(page);
    edgeScroll(page);
  },24);
}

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
    this.scrollY=0;
    this.viewport=null;
    this.setData({error:'',...idle,orderTop:0,sorting:{parent,manual,items:this.sortBase.original,
      positions:list.map((_,i)=>'第 '+(i+1)+' 位'),local:store.orderLocalOnly(),period:this.period}},
      ()=>this.measureSort());
    wx.pageScrollTo?.({scrollTop:0,duration:0});
  },
  measureSort() {
    const base=this.sortBase;
    if (!base || !wx.createSelectorQuery) return;
    const q=wx.createSelectorQuery().in(this);
    q.select('.order-scroll').boundingClientRect();
    q.select('.order-row').boundingClientRect();
    q.select('.order-list').boundingClientRect();
    q.exec(([box,row,list])=>{
      if (base!==this.sortBase || !box?.height || !row?.height || !list?.height) return;
      this.step=row.height;
      this.viewport={...box,max:Math.max(0,Math.ceil(list.height-box.height))};
      this.scrollY=clamp(this.scrollY,0,this.viewport.max);
    });
  },
  onResize() {
    this.dragCancel();
    this.measureSort();
  },
  onUnload() { stop(this); this.sortBase=null; },
  sortScroll(e) {
    if (!this.data.sorting || this.drag || !Number.isFinite(e.detail.scrollTop)) return;
    this.scrollY=clamp(e.detail.scrollTop,0,this.viewport?.max ?? Infinity);
  },
  setOrderDraft(items,manual=true) {
    this.setData({...idle,sorting:{...this.data.sorting,items,manual},error:''});
  },
  choosePosition(e) {
    if (!this.data.sorting || this.data.busy || this.drag) return;
    const from=Number(e.currentTarget.dataset.index), to=Number(e.detail.value);
    const items=this.data.sorting.items;
    if (!items[from] || !items[to] || from===to) return;
    this.setOrderDraft(move(items,from,to));
    this.scrollToRank(to);
  },
  scrollToRank(index) {
    const box=this.viewport;
    if (!box) return;
    const next=clamp(Math.round((index+.5)*this.step-box.height/2),0,box.max);
    // The bound scroll-top may still be 0 after a native swipe.
    if (this.data.orderTop===next && this.scrollY!==next) this.setData({orderTop:this.scrollY});
    this.scrollY=next;
    this.setData({orderTop:next});
  },
  dragStart(e) {
    const touch=e.touches?.[0];
    const from=Number(e.currentTarget.dataset.index);
    if (!this.data.sorting?.items[from] || this.data.busy || this.drag ||
        !Number.isFinite(touch?.clientY) || e.touches.length!==1) return;
    if (!this.viewport) this.measureSort();
    this.drag={from,id:touch.identifier,start:touch.clientY,y:touch.clientY,initialScroll:this.scrollY};
    this.setData({dragFrom:from,dragIndex:from,dragOffset:0,orderTop:this.scrollY});
  },
  dragMove(e) {
    const d=this.drag;
    if (!d) return;
    const touch=e.touches?.find(t=>t.identifier===d.id);
    if (!Number.isFinite(touch?.clientY)) return;
    d.y=touch.clientY;
    if (!d.moved && Math.abs(d.y-d.start)<4) return;
    d.moved=true;
    follow(this);
    edgeScroll(this);
  },
  dragEnd(e) {
    if (!this.drag) return;
    const {from,id}=this.drag;
    if (e?.touches?.some(t=>t.identifier===id)) return;
    const to=this.data.dragIndex;
    stop(this);
    if (from===to) return this.setData(idle);
    this.setOrderDraft(move(this.data.sorting.items,from,to));
  },
  dragCancel() {
    if (!this.drag) return;
    stop(this);
    this.setData(idle);
  },
  autoSort() {
    if (!this.sortBase || this.data.busy || this.drag) return;
    this.setOrderDraft(this.sortBase.auto,false);
    this.scrollToRank(0);
  },
  cancelSort() {
    if (this.data.busy) return;
    const {parent,main}=this.sortBase || {};
    stop(this);
    this.sortBase=null;
    this.setData({sorting:null,error:'',...idle});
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
