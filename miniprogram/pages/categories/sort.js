const order=require('../../lib/category-order');
const art=require('../../lib/icons');
const ui=require('../../lib/ui');

const columns=5;
const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
const idle={dragFrom:-1,dragIndex:-1,dragStyle:'',slotStyle:''};
const field=level=>level==='sub'?'subs':'groups';

function move(items,from,to) {
  const list=items.slice();
  list.splice(to,0,...list.splice(from,1));
  return list;
}
function stop(page) {
  clearTimeout(page.drag?.timer);
  page.drag=null;
  page.press=null;
}
// Positions are relative to the grid that was touched, including any scroll
// since touchstart. A short final row still has a reachable last slot.
function follow(page) {
  const d=page.drag, {box,from}=d;
  const {width,height}=box;
  const dx=d.x-d.startX, dy=d.y-d.startY+page.scrollY-d.initialScroll;
  const first=Math.floor(from/columns);
  const center=box.gridTop+(first+.5)*height+d.initialScroll-page.scrollY;
  // The lifted tile is drawn a little above the finger. Keep its full face
  // visible when the finger reaches a screen edge, even on a short phone.
  const visibleY=box.edge?clamp(dy,box.top+.74*height-center,box.bottom-.39*height-center):dy;
  const visibleX=clamp(dx,-(from%columns)*width,(columns-1-from%columns)*width);
  const x=from%columns+dx/width, y=first+visibleY/height;
  const last=page.data.sorting.items.length-1;
  const col=clamp(Math.round(x),0,columns-1);
  const row=clamp(Math.round(y),0,Math.floor(last/columns));
  const outside=y<-.7 || y>Math.floor(last/columns)+.7 || x<-.8 || x>columns-.2;
  const to=outside?-1:Math.min(last,row*columns+col);
  const update={dragStyle:'transform:translate3d('+Math.round(visibleX)+'px,'+Math.round(visibleY)+'px,0)'};
  if (to!==page.data.dragIndex) {
    update.dragIndex=to;
    update.slotStyle=to<0?'':'left:'+to%columns*20+'%;top:'+Math.floor(to/columns)*height+'px';
  }
  page.setData(update);
}
// Scroll just the part of a long grid that is out of view. The other group
// never becomes a drop target, even if the finger moves across its icons.
function edgeScroll(page) {
  const d=page.drag, b=d.box;
  if (!d.moved || !b.edge) return;
  const speed=clamp((d.y-b.bottom+b.edge)/b.edge,0,1)-clamp((b.top+b.edge-d.y)/b.edge,0,1);
  if (!speed || (speed<0 ? page.scrollY<=b.min : page.scrollY>=b.max)) {
    clearTimeout(d.timer);
    d.timer=null;
    return;
  }
  d.speed=Math.sign(speed)*Math.ceil(Math.abs(speed)*b.height*.16);
  if (d.timer!=null) return;
  d.timer=setTimeout(()=>{
    if (page.drag!==d) return;
    d.timer=null;
    page.scrollY=clamp(page.scrollY+d.speed,b.min,b.max);
    page.setData({orderTop:page.scrollY});
    follow(page);
    edgeScroll(page);
  },24);
}

module.exports=store=>({
  orderMenu(e) {
    const {level}=e.currentTarget.dataset;
    if (this.data.busy || this.data.sorting || this.data.query) return;
    const parent=level==='sub'?this.data.main:'';
    const key=order.key(this.data.kind,parent);
    const itemList=['调整顺序'];
    if (this.catalog.order?.[key]?.length) itemList.push(this.catalog.preset==='couple'?'恢复默认顺序':'恢复常用顺序');
    wx.showActionSheet({itemList,success:({tapIndex})=>{
      if (this.openSort(e) && tapIndex===1) this.autoSort();
    }});
  },
  openSort(e) {
    const {kind,busy,adding,query,sorting,archive}=this.data;
    if (busy || adding || archive || sorting || query || this.scope!==store.agentScope()) return false;
    const {level}=e.currentTarget.dataset;
    const parent=level==='sub'?this.data.main:'';
    const group=this.groups.find(g=>g.path===parent);
    const list=(parent?group?.children:this.groups)?.filter(x=>!x.hidden);
    if (!list?.length) return false;
    const manual=!!this.catalog.order?.[order.key(kind,parent)]?.length;
    const fixedOrder=this.catalog.preset==='couple';
    const decorate=({name,path})=>({name,path,caption:require('../../lib/catalog').captions[name]||name,src:art.picture(path,kind,this.catalog)});
    this.sortBase={kind,parent,main:this.data.main,revision:this.revision,fixedOrder,
      auto:order.arrange(list,null,fixedOrder).map(decorate),original:list.map(decorate)};
    this.setData({error:'',...idle,sorting:{level,parent,manual,fixedOrder,items:this.sortBase.original,
      local:store.orderLocalOnly()}});
    return true;
  },
  sortScroll(e) {
    if (this.drag || !Number.isFinite(e.detail.scrollTop)) return;
    this.scrollY=Math.max(0,e.detail.scrollTop);
  },
  // Measure during the hold, before the finger moves. A normal tap or swipe
  // never starts a sort, and stale callbacks cannot affect a new gesture.
  prepareDrag(e) {
    const {level,index}=e.currentTarget.dataset;
    const {sorting,query,busy}=this.data, touch=e.touches?.[0];
    if (this.drag || busy || query || (sorting && level!==sorting.level) ||
        !Number.isFinite(touch?.clientX) || !Number.isFinite(touch.clientY) || e.touches.length!==1) return;
    const items=sorting?.items || this.data[field(level)];
    if (!items[index] || items.length<2) return;
    const w=wx.getWindowInfo?.().windowWidth || 375;
    const d=this.press={level,from:Number(index),id:touch.identifier,x:touch.clientX,y:touch.clientY,
      startX:touch.clientX,startY:touch.clientY,initialScroll:this.scrollY || 0,
      box:{width:w*130/750,height:w*144/750,gridTop:0}};
    if (!wx.createSelectorQuery) return;
    const q=wx.createSelectorQuery().in(this);
    q.select('.catalog-scroll').boundingClientRect();
    q.select('.grid-'+level).boundingClientRect();
    q.select('.catalog-content').boundingClientRect();
    q.exec(([view,grid,content])=>{
      if (this.press!==d || !view?.height || !grid?.width || !grid.height || !content?.height) return;
      const height=grid.height/Math.ceil(items.length/columns);
      const min=d.initialScroll+grid.top-view.top;
      const max=d.initialScroll+grid.bottom-view.bottom;
      d.box={width:grid.width/columns,height,gridTop:grid.top,top:view.top,bottom:view.bottom,
        edge:Math.min(height*.75,view.height/5),
        min:Math.max(0,Math.min(d.initialScroll,Math.floor(min))),
        max:Math.min(Math.ceil(content.height-view.height),Math.max(d.initialScroll,Math.ceil(max)))};
    });
  },
  dragStart(e) {
    const d=this.press;
    if (!d || this.drag || this.data.busy || this.scope!==store.agentScope() ||
        e.currentTarget.dataset.level!==d.level || Number(e.currentTarget.dataset.index)!==d.from) return;
    if (!this.data.sorting && !this.openSort(e)) return;
    if (this.data.sorting.level!==d.level) return;
    this.drag=d;
    this.scrollY=d.initialScroll;
    this.setData({dragFrom:d.from,orderTop:this.scrollY});
    follow(this);
    wx.vibrateShort?.({type:'light',fail(){}});
  },
  dragMove(e) {
    const d=this.press;
    if (!d) return;
    const touch=e.touches?.find(t=>t.identifier===d.id);
    if (!Number.isFinite(touch?.clientX) || !Number.isFinite(touch.clientY)) return;
    const distance=Math.max(Math.abs(touch.clientX-d.startX),Math.abs(touch.clientY-d.startY));
    if (!this.drag) {
      if (distance>8) this.press=null;
      return;
    }
    if (distance<4 && !d.moved) return;
    d.moved=true;
    d.x=touch.clientX;
    d.y=touch.clientY;
    follow(this);
    edgeScroll(this);
  },
  dragEnd(e) {
    if (!this.press || e?.touches?.some(t=>t.identifier===this.press.id)) return;
    const held=this.drag, to=this.data.dragIndex;
    stop(this);
    if (!held) return;
    if (to<0 || held.from===to) return this.setData(idle);
    this.setOrderDraft(move(this.data.sorting.items,held.from,to));
  },
  dragCancel() {
    const active=!!this.drag;
    stop(this);
    if (active) this.setData(idle);
  },
  onResize() { this.dragCancel(); },
  onUnload() { stop(this); this.sortBase=null; },
  setOrderDraft(items,manual=true) {
    this.setData({...idle,sorting:{...this.data.sorting,items,manual},error:''});
  },
  // The menu and tap actions provide an alternative to a sustained gesture.
  placeTile(e) {
    const {level,index}=e.currentTarget.dataset;
    const draft=this.data.sorting;
    if (this.drag || this.data.busy || draft?.level!==level) return;
    const from=Number(index), last=draft.items.length-1;
    const choices=[['移到最前',0],['向前移一位',from-1],['向后移一位',from+1],['移到最后',last]]
      .filter(([,to],i,list)=>to>=0 && to<=last && to!==from && list.findIndex(x=>x[1]===to)===i);
    if (!choices.length) return;
    wx.showActionSheet({itemList:choices.map(x=>x[0]),success:({tapIndex})=>{
      if (this.data.sorting!==draft || this.drag || this.data.busy || !choices[tapIndex]) return;
      this.setOrderDraft(move(draft.items,from,choices[tapIndex][1]));
    }});
  },
  autoSort() {
    if (!this.sortBase || this.data.busy || this.drag) return;
    this.setOrderDraft(this.sortBase.auto,false);
  },
  cancelSort() {
    if (this.data.busy) return;
    const {main}=this.sortBase || {};
    stop(this);
    this.sortBase=null;
    this.setData({sorting:null,error:'',...idle});
    if (this.scope!==store.agentScope() || this.revision!==store.notebook().revision) this.render(main);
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
    if ((!saved && !names) || (names && names.every((name,i)=>base.original[i]?.name===name)))
      return this.cancelSort();
    if (await this.commit(parent,catalog=>order.save(catalog,kind,parent,names))) {
      this.cancelSort();
      ui.toast(draft.local?'已在本机保存':names?'顺序已保存':base.fixedOrder?'已恢复默认顺序':'已恢复按常用排序');
    }
  },
});
