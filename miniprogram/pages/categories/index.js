const store = require('../../lib/store');
const categories = require('../../lib/classification');
const library = require('../../lib/category-library');
const { emptyCatalog, validPath } = require('../../lib/journal');
const art = require('../../lib/icons');
const ui = require('../../lib/ui');

Page({
  ...require('./sort')(store),
  data:{ kind:'expense',pick:false,current:'',main:'',edit:false,adding:'',value:'',error:'',busy:false,
    query:'',archive:false,removed:[],undoName:'',palette:art.palette,sorting:null,quick:[],dragFrom:-1,dragIndex:-1,orderTop:0,searching:false },
  onLoad(options = {}) {
    this.scope = store.agentScope();
    const pick = options.pick === '1';
    let current = options.current || '';
    try { current = decodeURIComponent(current); } catch { /* literal percent in name */ }
    this.setData({pick,edit:!pick,current,localOnly:store.catalogLocalOnly(),orderLocal:store.orderLocalOnly(),
      kind:options.kind==='income'?'income':'expense'});
    if (pick) wx.setNavigationBarTitle({title:'选择分类'});
    this.render(categories.parent(current));
  },
  onHide() { this.dragCancel(); },
  render(prefer = '') {
    if (store.agentScope() !== this.scope) return this.setData({ error:'账本已切换，请返回。',busy:true });
    const book = store.notebook();
    const {kind,pick,query}=this.data;
    this.revision=book.revision;
    const rows=store.checkedLedger().rows;
    if (this.groupRows!==rows || this.groupKind!==kind || this.groupRevision!==book.revision) {
      this.catalog=book.catalog || emptyCatalog();
      let catalog=this.catalog;
      if (pick && kind==='expense') {
        const shared=(store.familyLink()?.rules || []).flatMap(j=>j.published||[]);
        if (shared.length) catalog={...catalog,added:[...catalog.added,...shared.map(p=>'e:'+p)]};
      }
      const view=categories.catalogView(kind,rows,catalog);
      this.groupRows=rows;
      this.groups=view.groups;
      this.findByUsage=view.search;
      this.quick=view.quick;
      this.period=view.period;
      this.groupKind=kind;
      this.groupRevision=book.revision;
    }
    const decorate=node=>({...node,caption:require('../../lib/catalog').captions[node.name]||node.name,src:art.picture(node.path,kind,this.catalog)});
    const match=query.trim().toLowerCase();
    const visible=this.groups.filter(g=>!g.hidden);
    const filter=matches=>visible.map(g=>({...g,children:g.children.filter(sub=>
      !sub.hidden && matches(sub.path))})).filter(g=>matches(g.path)||g.children.length);
    let groups=filter(path=>path.toLowerCase().includes(match));
    const suggested=!!match && !groups.length;
    if (suggested) {
      const hits=this.findByUsage(match);
      groups=filter(path=>hits.has(path));
    }
    const group=groups.find(g=>g.name===prefer)||groups[0];
    const code=categories.prefix(kind);
    const removed=this.catalog.hidden.filter(p=>p.startsWith(code)).map(p=>p.slice(2))
      .filter(path=>!path.includes(' / ') || !this.catalog.hidden.includes(code+categories.parent(path)))
      .map(path=>decorate({path}));
    this.setData({groups:groups.map(({name,path})=>decorate({name,path})),mainIcon:group?decorate(group).src:'',
      main:group?.name||'',subs:group?.children.map(decorate)||[],removed,
      archive:this.data.archive && removed.length>0,adding:'',value:'',path:'',
      quick:this.quick.map(decorate),suggested:suggested && !!groups.length,period:this.period});
  },
  toggleSearch() {
    if (this.data.busy || this.data.sorting) return;
    this.setData({searching:!this.data.searching});
    if (this.data.query) this.resetQuery();
  },
  tileTap(e) {
    if (this.data.sorting) return this.placeTile(e);
    if (e.currentTarget.dataset.level==='main') return this.select(e);
    return this.sub(e);
  },
  revealChildren() {
    if (!wx.createSelectorQuery) return;
    const q=wx.createSelectorQuery().in(this);
    q.select('.catalog-scroll').boundingClientRect();
    q.select('.child').boundingClientRect();
    q.exec(([view,child])=>{
      if (!child || !view || this.data.sorting || child.bottom<=view.bottom) return;
      const delta=Math.min(child.top-view.top,child.bottom-view.bottom+12);
      if (delta>0) this.setData({orderTop:Math.ceil((this.scrollY||0)+delta)});
    });
  },
  resetQuery() { this.search({detail:{value:''}}); },
  search(event) {
    if (this.data.busy || this.data.sorting) return;
    this.setData({query:event.detail.value,error:''});
    this.render(this.data.main);
  },
  kind(event) {
    if (this.data.busy || this.data.sorting || this.data.kind===event.currentTarget.dataset.kind) return;
    this.undoChange=null;
    if (this.scrollY) this.setData({orderTop:this.scrollY});
    this.scrollY=0;
    this.setData({kind:event.currentTarget.dataset.kind,query:'',error:'',archive:false,undoName:'',orderTop:0});
    this.render();
  },
  manage() {
    if (this.data.busy || this.data.sorting) return;
    this.setData({edit:!this.data.edit,archive:false,error:''});
    this.render(this.data.main);
  },
  archive() {
    if (!this.data.busy && !this.data.sorting) this.setData({archive:!this.data.archive,error:''});
  },
  select(event) {
    if (this.data.busy || this.data.adding || this.data.sorting) return;
    this.setData({error:''});
    this.render(event.currentTarget.dataset.name);
    wx.nextTick?.(()=>this.revealChildren());
  },
  sub(event) {
    if (this.data.adding) return;
    if (this.data.edit) return this.configure(event);
    return this.pick(event);
  },
  pick(event) {
    if (this.data.edit || this.data.busy || this.data.adding || this.data.sorting || store.agentScope()!==this.scope) return;
    const path=event.currentTarget.dataset.path||'';
    if (library.unavailable(store.notebook().catalog,this.data.kind,path)) return this.setData({error:'分类已移除，请重新选择。'});
    this.getOpenerEventChannel()?.emit('pick',path);
    wx.navigateBack();
  },
  start(event) {
    if (this.data.busy || this.data.sorting) return;
    const adding=event.currentTarget.dataset.type;
    if (!adding) {
      this.setData({adding:'',error:'',value:'',path:''});
      return;
    }
    const value=this.data.query.trim().slice(0,32);
    this.setData({adding,icon:'auto',error:'',value});
    this.preview();
    wx.pageScrollTo?.({scrollTop:0,duration:0});
  },
  configure(event) {
    if (this.data.busy || this.data.adding || this.data.sorting) return;
    const path=event.currentTarget.dataset.path;
    const code=categories.prefix(this.data.kind)+path;
    const id=this.catalog.icons?.[code];
    const icon=id==='text'||art.palette.some(item=>item.id===id)?id:'auto';
    this.setData({adding:'icon',path,icon,error:'',value:''});
    this.preview();
    wx.pageScrollTo?.({scrollTop:0,duration:0});
  },
  chooseIcon(event) {
    if (this.data.busy) return;
    this.setData({icon:event.currentTarget.dataset.icon});
    this.preview();
  },
  input(event) {
    this.setData({value:event.detail.value,error:''});
    this.preview();
  },
  preview() {
    const {adding,value,kind,main,icon}=this.data;
    const path=adding==='icon'?this.data.path:(adding==='sub'?main+' / ':'')+value.trim();
    const code=categories.prefix(kind)+path;
    const icons={...this.catalog.icons};
    delete icons[code];
    const clean={icons};
    const auto=art.picture(path,kind,clean);
    const letters=art.letters(path,kind,clean);
    const preview=icon==='auto'?auto:icon==='text'?letters:art.url(icon);
    this.setData({preview,letters});
  },
  async commit(path,change,removed='') {
    if (this.data.busy || this.scope!==store.agentScope()) return false;
    this.setData({busy:true,error:''});
    try {
      const saved=await store.updateJournal(book=>{
        const catalog=book.catalog || (book.catalog=emptyCatalog());
        change(catalog,categories.prefix(this.data.kind)+path);
      },this.revision,this.scope);
      this.getOpenerEventChannel?.()?.emit?.('changed',{before:this.revision,revision:saved.revision,removed});
      this.undoChange=null;
      const selection=this.data.current;
      const current=(removed && (selection===removed || selection.startsWith(removed+' / '))) ||
        library.unavailable(saved.catalog,this.data.kind,selection)?'':selection;
      this.setData({query:'',current,undoName:''});
      this.render(this.sortBase?.main || categories.parent(path));
      return true;
    } catch (error) { this.setData({error:error.message}); return false; }
    finally { this.setData({busy:false}); }
  },
  async add() {
    const {adding,main,value,kind,edit,icon,busy}=this.data;
    if (!adding || busy) return;
    const choose=(catalog,code)=>{
      if (icon!=='auto') catalog.icons={...catalog.icons,[code]:icon};
      else if (catalog.icons) delete catalog.icons[code];
    };
    if (adding==='icon') return this.commit(this.data.path,choose);
    const name=value.trim();
    const path=adding==='sub'?main+' / '+name:name;
    if (!name || /[/／]/.test(name) || !validPath(categories.prefix(kind)+path))
      return this.setData({error:'请填写 1 至 32 个字，不能包含斜杠。'});
    if (library.unavailable(this.catalog,kind,path))
      return this.setData({error:'这个分类已移除，可以在管理页的「已移除」里恢复。'});
    if (this.groups.some(g=>g.path===path || g.children.some(s=>s.path===path)))
      return this.setData({error:'已有这个分类，换个名字试试。'});
    if (await this.commit(path,(catalog,code)=>{catalog.added.push(code);choose(catalog,code);})) {
      if (!edit && adding==='sub') this.pick({currentTarget:{dataset:{path}}});
      else wx.nextTick?.(()=>this.revealChildren());
    }
  },
  async remove() {
    const {kind,path,adding,busy}=this.data;
    if (!path || adding!=='icon' || busy || this.confirming || store.agentScope()!==this.scope) return;
    const book=store.notebook();
    if (this.revision!==book.revision) return this.setData({error:'分类已更新，请返回后重新打开。'});
    this.confirming=true;
    try {
      const plan=library.removal({kind,path,groups:this.groups,book,rows:store.checkedLedger().rows,
        shared:store.familyLink()?.rules});
      const title=path.includes(' / ')?'删除二级分类？':'删除一级分类？';
      if (!await ui.confirm(title,'「'+path+'」\n'+plan.details,'删除')) return;
      if (path!==this.data.path || kind!==this.data.kind || this.revision!==book.revision || this.scope!==store.agentScope()) return;
      if (await this.commit(path,plan.apply,path)) {
        this.undoChange={catalog:book.catalog || emptyCatalog(),revision:this.revision,path};
        this.setData({undoName:path});
        wx.pageScrollTo?.({scrollTop:0,duration:0});
      }
    } catch (error) { this.setData({error:error.message}); }
    finally { this.confirming=false; }
  },
  async undo() {
    const change=this.undoChange;
    if (!change || change.revision!==this.revision || this.data.busy || this.data.sorting) return;
    if (await this.commit(change.path,catalog=>{
      // Send an explicit empty icon map when removing the last override.
      Object.assign(catalog,change.catalog,{icons:change.catalog.icons||{}});
      if (!change.catalog.order) delete catalog.order;
    })) ui.toast('已撤销删除');
  },
  restore(event) {
    const path=event.currentTarget.dataset.path;
    if (!this.catalog.hidden.includes(categories.prefix(this.data.kind)+path)) return;
    return this.toggle(event);
  },
  toggle(event) {
    const {path}=event.currentTarget.dataset;
    return this.commit(path,(catalog,code)=>{
      if (catalog.hidden.includes(code)) library.restore(catalog,code);
      else catalog.hidden.push(code);
    });
  },
});
