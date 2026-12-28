const store = require('../../lib/store');
const jars = require('../../lib/jars');
const disk = require('../../lib/family-storage');
const family = require('../../lib/family');
const journal = require('../../lib/journal');
const rules = require('../../lib/jar-rules');
const categories = require('../../lib/classification');
const {cash} = require('../../lib/ledger-view');
const ui = require('../../lib/ui');
const {cloudEnv} = require('../../config');

function choices(shared, rows, catalog) {
  const main = [], paths = [];
  function add(path) {
    if (!path.includes(' / ')) main.push({path,icon:require('../../lib/icons').picture(path,'expense',catalog)});
    paths.push(path);
  }
  if (shared) rules.sharedCategories.forEach(add);
  else {
    for (const group of categories.groups('expense',rows,catalog)) {
      if (group.hidden) continue;
      add(group.path);
      for (const sub of group.children) if (!sub.hidden) add(sub.path);
    }
    // The imported path may predate a renamed built-in group.
    const known = new Set(paths);
    for (const row of rows) if (['expense','refund'].includes(row.reportKind) && row.categoryPath && !known.has(row.categoryPath)) {
      const name = row.categoryPath;
      if (!catalog?.hidden?.includes('e:'+name) && journal.validPath('e:'+name)) { add(name); known.add(name); }
    }
  }
  return {main,paths};
}

module.exports = {
  async readFamily() {
    if (!this.data.ready || this.data.saving) return;
    this.familyChecked=false;
    const scope = this.scope;
    const request = this.readId = (this.readId || 0) + 1;
    this.familyBook = null;
    this.setData({house:null,familyError:'',reading:true,breakdown:null});
    try {
      const cloud = !!cloudEnv && !!wx.cloud && (this.data.tab==='family' || !!store.familyLink());
      const remote = cloud ? await disk.receive(store.request,'familyGet',{},store.cachedFamily()) : null;
      if (scope !== store.agentScope() || request!==this.readId) return;
      if (cloud) store.rememberFamily(remote?.sync,scope);
      if (remote) store.cacheFamily(remote,scope);
      this.familyChecked = cloud || !cloudEnv || !wx.cloud;
      this.familyBook = remote || disk.local();
      this.paintFamily();
    } catch (error) {
      if (request===this.readId) this.setData({familyError:error.message || '家庭账本暂时不可用'});
    } finally { if (request===this.readId) this.setData({reading:false}); }
  },
  paintFamily() {
    if (!this.familyBook || this.scope !== store.agentScope()) return;
    const {summary,details} = jars.household(this.familyBook,this.data.month);
    this.familyDetails = details;
    this.setData({house:summary,breakdown:null});
  },
  familyDetailsFor(key) {
    const entries=this.familyDetails?.get(key);
    if (!entries?.length && key.startsWith('custom-')) return this.editJar({currentTarget:{dataset:{key}}});
    if (!entries?.length) return ui.toast('本月还没有这类支出');
    const label = key==='other' ? '未分罐' : key==='scheduled' ? '固定开销' :
      this.familyBook.jars.find(r=>r.key===key)?.name;
    this.setData({breakdown:{key,label,entries:entries.slice(0,50),more:entries.length>50}});
    wx.pageScrollTo?.({scrollTop:0,duration:100});
  },
  moreFamily() {
    const {key,entries}=this.data.breakdown;
    const all=this.familyDetails.get(key);
    const end=entries.length+50;
    this.setData({breakdown:{...this.data.breakdown,entries:all.slice(0,end),more:end<all.length}});
  },
  closeDetails() { this.setData({breakdown:null}); },
  toFamily() {
    if (this.from==='family' && this.entryMonth===this.data.month) return wx.navigateBack();
    wx.navigateTo({url:'/pages/family/index?month='+this.data.month+'&from=jars'});
  },
  editJar(e) {
    const shared = this.data.tab === 'family';
    if (this.data.saving || this.scope!==store.agentScope() || (shared && !this.familyBook)) return;
    const key=e.currentTarget.dataset.key || '';
    const catalog=shared ? null : store.notebook().catalog;
    const records=shared ? this.familyBook.jars || [] : catalog?.jars || [];
    const info=records.find(r=>r.key===key);
    const custom=!key || key.startsWith('custom-');
    const defs=shared ? records : jars.definitions(jars.settingsFor(store.status(),records));
    const def=defs.find(r=>r.key===key);
    if (key && !def) return;
    const {main,paths}=choices(shared,shared?[]:store.checkedLedger().rows,catalog);
    const selected=info?.paths || [];
    const available=shared ? 0 : jars.freeBudget(jars.settingsFor(store.status(),records))+(info?.cents || 0);
    this.editContext={shared,records,defs,book:this.familyBook,revision:store.notebook().revision,
      planRevision:store.status().revision,scope:this.scope};
    this.setData({error:'',editing:false,jarEdit:{key,shared,custom,name:def?.name || '',
      amount:info?.cents ? String(info.cents/100):'',selected,
      main:main.map(c=>({...c,selected:selected.includes(c.path)})),paths,available:cash(available)}});
    wx.pageScrollTo?.({scrollTop:0,duration:100});
  },
  jarInput(e) {
    this.setData({jarEdit:{...this.data.jarEdit,[e.currentTarget.dataset.field]:e.detail.value},error:''});
  },
  jarPick(e) {
    const edit=this.data.jarEdit;
    const path=e.currentTarget.dataset.path || edit.paths[Number(e.detail.value)];
    if (!path || this.data.saving) return;
    const selected=edit.selected.includes(path) ? edit.selected.filter(p=>p!==path) : [...edit.selected,path];
    this.setData({jarEdit:{...edit,selected,main:edit.main.map(c=>({...c,selected:selected.includes(c.path)}))},error:''});
  },
  cancelJar() {
    this.editContext=null;
    this.setData({jarEdit:null,error:''});
  },
  saveJar() { return this.commitJar(false); },
  deleteJar() { return this.commitJar(true); },
  async commitJar(remove) {
    const edit=this.data.jarEdit;
    if (!edit || this.data.saving) return;
    const {shared,records,defs,book,revision,planRevision,scope}=this.editContext;
    this.setData({saving:true,error:''});
    try {
      const key=edit.key || 'custom-'+ui.id();
      const selected=remove ? [] : edit.selected;
      const name=edit.name.trim();
      const next={key,paths:selected};
      if (remove && !await ui.confirm('移除「'+name+'」？','流水保留，将按剩余关联重新分配。','移除')) return;
      if (!remove && edit.custom) {
        if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(edit.amount) || Number(edit.amount)<=0)
          throw new Error('请输入每月预算，最多两位小数。');
        if (!name || defs.some(d=>d.key!==key && d.name===name)) throw new Error('请给钱罐取一个不重复的名字。');
        if (!selected.length) throw new Error('请至少关联一个分类。');
        Object.assign(next,{name,cents:Math.round(Number(edit.amount)*100)});
      }
      const others=records.filter(r=>r.key!==key);
      const conflict=others.find(r=>r.paths.some(p=>selected.includes(p)));
      if (conflict) {
        const path=conflict.paths.find(p=>selected.includes(p));
        const prior=defs.find(d=>d.key===conflict.key);
        if (prior) throw new Error('「'+path+'」已分配给「'+prior.name+'」，请先在原罐解除关联。');
      }
      const updated=others.filter(r=>defs.some(d=>d.key===r.key));
      if (selected.length) updated.splice(Math.max(0,records.findIndex(r=>r.key===key)),0,next);
      if (scope!==store.agentScope()) throw new Error('账本已切换，请重新打开。');
      if (shared) {
        if (this.familyBook?.id!==book.id || this.familyBook?.revision!==book.revision ||
          (store.familyLink() && store.familyLink().id!==book.id)) throw new Error('家庭账本已更新，请重新打开。');
        const change={type:'jars',jars:rules.validate(updated)};
        if (book.id) {
          const saved=await disk.receive(store.request,'familyChange',{id:book.id,revision:book.revision,change},book);
          if (scope!==store.agentScope() || saved?.id!==book.id || !saved.jars) throw new Error('家庭账本已变更，请刷新。');
          store.rememberFamily(saved.sync,scope);
          store.cacheFamily(saved,scope);
          this.familyBook=saved;
        } else {
          const current=disk.local();
          if (JSON.stringify(current.jars || [])!==JSON.stringify(records)) throw new Error('家庭钱罐已变更，请重新打开。');
          const saved=family.change(current,change,'a',false);
          disk.save(saved);
          this.familyBook={...saved,self:'a'};
        }
        this.paintFamily();
      } else {
        const state=store.status();
        if (planRevision!==state.revision) throw new Error('预算已变化，请重新打开。');
        const gap=jars.freeBudget(jars.settingsFor(state,updated));
        if (!remove && edit.custom && gap<0) throw new Error('超过可分配预算 '+cash(-gap)+'，请调低金额或增加每月预算。');
        await store.updateJournal(draft=>{
          const catalog=draft.catalog || (draft.catalog=journal.emptyCatalog());
          catalog.jars=updated;
        },revision,scope);
      }
      this.cancelJar();
      this.render();
      ui.toast(remove?'已移除钱罐':'已更新钱罐');
    } catch (error) {
      const changed=['CONFLICT','MEMBERSHIP'].includes(error.code);
      if (changed) this.cancelJar();
      this.setData({error:error.message});
      if (changed && shared) { this.setData({saving:false}); await this.readFamily(); }
    } finally { this.setData({saving:false}); }
  },
};
