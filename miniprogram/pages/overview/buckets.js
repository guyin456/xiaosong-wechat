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

const art=require('../../lib/icons');
const {canonical}=require('../../lib/catalog');
function choices(shared, rows, catalog, records, editing) {
  const tree=new Map();
  const hidden=new Set(catalog?.hidden || []);
  function add(path, keep=false) {
    if (!path || !journal.validPath('e:'+path)) return;
    if (!keep && (hidden.has('e:'+path) || hidden.has('e:'+categories.parent(path)))) return;
    const value=shared && !keep && rules.isStandard(path) ? canonical(path) : path;
    const root=categories.parent(value);
    if (!tree.has(root)) tree.set(root,new Set());
    if (root!==value) tree.get(root).add(value);
  }
  for (const group of categories.groups('expense',rows,catalog)) {
    add(group.path);
    for (const sub of group.children) add(sub.path);
  }
  if (catalog?.preset !== 'couple') {
    for (const row of rows) if (['expense','refund'].includes(row.reportKind)) add(row.categoryPath);
  }
  // Keep old bindings on the jar that owns them without offering removed
  // choices when creating a different jar.
  for (const rule of records) for (const p of rule.paths) add(p,rule.key===editing);
  const choice=path=>({path,name:path.split(' / ').pop(),icon:art.picture(path,'expense',catalog)});
  return [...tree].map(([path,sub])=>({...choice(path),children:[...sub].map(choice)}));
}

function selection(tree,selected,focus) {
  const group=tree.find(g=>g.path===focus) || tree[0];
  const picked=new Set(selected);
  const main=tree.map(({path,icon,children})=>({path,icon,
    count:Number(picked.has(path))+children.filter(sub=>picked.has(sub.path)).length}));
  return {main,anchor:'jar-group-'+Math.max(0,tree.indexOf(group)),focus:group?.path || '',selected,whole:picked.has(group?.path),
    children:(group?.children||[]).map(sub=>({...sub,selected:picked.has(sub.path)}))};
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
      this.familyBook = remote || (store.status().personalOnly?null:disk.local());
      if(!this.familyBook)return;
      this.paintFamily();
      if (this.requestedJar && this.requestedBook===this.familyBook.id && this.data.tab==='family') {
        const key=this.requestedJar;
        this.requestedJar='';
        if (this.familyDetails?.get(key)?.length) this.familyDetailsFor(key);
      }
    } catch (error) {
      if (request===this.readId) this.setData({familyError:error.message || '家庭账本暂时不可用'});
    } finally { if (request===this.readId) this.setData({reading:false}); }
  },
  paintFamily() {
    if (!this.familyBook || this.scope !== store.agentScope()) return;
    const {summary,details} = jars.household(this.familyBook,this.data.month);
    this.familyDetails = details;
    this.setData({house:summary,breakdown:null,activeFamily:!!store.familyLink()});
  },
  familyDetailsFor(key) {
    const entries=this.familyDetails?.get(key);
    if (!entries?.length && key.startsWith('custom-')) return this.editJar({currentTarget:{dataset:{key}}});
    if (!entries?.length) return ui.toast('本月还没有这类支出');
    const label = key==='other' ? '未分罐' : key==='scheduled' ? '固定开销' :
      this.familyBook.jars?.find(r=>r.key===key)?.name || this.data.house.members.find(r=>r.key===key)?.name;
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
  editJar(e,quickDelete=false) {
    const shared = this.data.tab === 'family';
    if (this.data.saving || this.scope!==store.agentScope() || (shared && !this.familyBook)) return;
    const key=e.currentTarget.dataset.key || '';
    const catalog=store.notebook().catalog;
    const records=shared ? this.familyBook.jars || [] : catalog?.jars || [];
    const info=records.find(r=>r.key===key);
    const custom=!key || key.startsWith('custom-');
    const defs=shared ? records : jars.definitions(jars.settingsFor(store.status(),records));
    const def=defs.find(r=>r.key===key);
    if (key && !def) return;
    const tree=quickDelete ? [] : choices(shared,store.checkedLedger().rows,catalog,records,key);
    const link=store.familyLink();
    const canSync=!shared && custom && !!link;
    const publish=canSync && !!link.jarKeys?.includes(key);
    const selected=info?.paths || [];
    const available=shared ? 0 : jars.freeBudget(jars.settingsFor(store.status(),records))+(info?.cents || 0);
    this.editContext={shared,records,defs,tree,familyId:link?.id,wasPublished:publish,book:this.familyBook,revision:store.notebook().revision,
      planRevision:store.status().revision,scope:this.scope};
    if (quickDelete) return this.commitJar(true,{key,shared,custom,name:def.name,publish});
    this.setData({error:'',editing:false,jarEdit:{key,shared,custom,name:def?.name || '',
      cadence:info?.cadence || 'month',
      amount:info?.cents ? String(info.cents/100):'',canSync,publish,
      ...selection(tree,selected,categories.parent(selected[0]||'')),available:cash(available)}});
    wx.pageScrollTo?.({scrollTop:0,duration:100});
  },
  jarCadence(e) {
    const cadence = e.currentTarget.dataset.cadence;
    if (!this.data.saving && ['month', 'quarter', 'year'].includes(cadence)) {
      this.setData({ jarEdit: { ...this.data.jarEdit, cadence }, error: '' });
    }
  },
  jarInput(e) {
    this.setData({jarEdit:{...this.data.jarEdit,[e.currentTarget.dataset.field]:e.detail.value},error:''});
  },
  jarTiming(){
    const jarEdit=this.data.jarEdit;
    this.setData({jarEdit:{...jarEdit,later:!jarEdit.later}});
  },
  jarPublish() {
    const edit=this.data.jarEdit;
    if (!this.data.saving && edit.canSync) this.setData({jarEdit:{...edit,publish:!edit.publish}});
  },
  focusGroup(e) {
    const edit=this.data.jarEdit;
    this.setData({jarEdit:{...edit,...selection(this.editContext.tree,edit.selected,e.currentTarget.dataset.path)}});
  },
  jarPick(e) {
    const edit=this.data.jarEdit;
    const path=e.currentTarget.dataset.path;
    if (!path || this.data.saving) return;
    const selected=edit.selected.includes(path) ? edit.selected.filter(p=>p!==path) : [...edit.selected,path];
    this.setData({jarEdit:{...edit,...selection(this.editContext.tree,selected,categories.parent(path))},error:''});
  },
  cancelJar() {
    this.editContext=null;
    this.setData({jarEdit:null,error:''});
  },
  saveJar() { return this.commitJar(false); },
  deleteJar(e) {
    if (e?.currentTarget.dataset.key && !this.data.jarEdit) return this.editJar(e,true);
    return this.commitJar(true);
  },
  async commitJar(remove,edit=this.data.jarEdit) {
    if (!edit || this.data.saving || !this.editContext || (remove && (!edit.key || edit.key==='living-rest'))) return;
    const {shared,records,defs,book,revision,planRevision,scope,familyId,wasPublished}=this.editContext;
    this.setData({saving:true,error:''});
    try {
      const key=edit.key || 'custom-'+ui.id();
      const selected=remove ? [] : edit.selected;
      const source=defs.find(d=>d.key===key);
      const name=remove ? source.name : edit.name.trim();
      const next={key,paths:selected};
      if (remove) {
        const effect=shared ? '双方的共同预算都会移除这项，成员的个人钱罐不变。' :
          wasPublished ? '家庭账本也将停止展示这个个人钱罐。' :
          edit.custom ? '释放这个钱罐的预算和分类关联。' :
          source.annual || source.rule || require('../../lib/fixed').list(store.status()).some(r=>key==='living-'+r.id) ?
          '这会同时删除对应的固定或年度开销，停止后续预留。' : '移除这项预算分配，每月总预算保持不变。';
        if (!await ui.confirm('删除「'+name+'」？',effect+' 保留所有流水，按剩余规则重新归类。','删除')) return;
        if (scope!==store.agentScope() || revision!==store.notebook().revision ||
            (!shared && (familyId!==store.familyLink()?.id || planRevision!==store.status().revision)))
          throw new Error('账本已变化，请重新打开钱罐。');
      }
      if (!remove && edit.custom) {
        if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(edit.amount) || Number(edit.amount)<=0)
          throw new Error('请输入每月预算，最多两位小数。');
        if (!name || defs.some(d=>d.key!==key && d.name===name)) throw new Error('请给钱罐取一个不重复的名字。');
        if (!selected.length) throw new Error('请至少关联一个分类。');
        Object.assign(next,{name,cents:Math.round(Number(edit.amount)*100),...(edit.cadence&&edit.cadence!=='month'&&{cadence:edit.cadence})});
        const current=require('../../lib/engine').CashPlan.today().slice(0,7);
        rules.schedule(records.find(r=>r.key===key),next,edit.later?require('../../lib/saving-goal').offset(current,1):current);
      }
      const published=shared ? selected.filter(path=>!rules.standard.has(path)) : [];
      if (published.length) next.published=published;
      const others=records.filter(r=>r.key!==key);
      const conflict=others.find(r=>r.paths.some(p=>selected.includes(p)));
      if (conflict) {
        const path=conflict.paths.find(p=>selected.includes(p));
        const prior=defs.find(d=>d.key===conflict.key);
        if (prior) throw new Error('「'+path+'」已分配给「'+prior.name+'」，请先在原罐解除关联。');
      }
      const updated=remove ? others : others.filter(r=>defs.some(d=>d.key===r.key));
      if (selected.length) updated.splice(Math.max(0,records.findIndex(r=>r.key===key)),0,next);
      if (scope!==store.agentScope()) throw new Error('账本已切换，请重新打开。');
      if (shared) {
        if(!remove&&book.coop?.rules?.some(r=>r.name===name&&!r.until))throw new Error('已有同名共同预留，请勿重复安排。');
        if (this.familyBook?.id!==book.id || this.familyBook?.revision!==book.revision ||
          (store.familyLink() && store.familyLink().id!==book.id)) throw new Error('家庭账本已更新，请重新打开。');
        const change={type:'jars',jars:rules.validate(updated),allow:published};
        if (published.length && !await ui.confirm('共享自定义分类？',published.join('、')+' 对另一半可见。已同步的同类支出会重新分配。','确认共享')) return;
        if (book.id) {
          const saved=await disk.receive(store.request,'familyChange',{id:book.id,revision:book.revision,change},book);
          if (scope!==store.agentScope() || saved?.id!==book.id || !saved.jars) throw new Error('家庭账本已变更，请刷新。');
          store.rememberFamily(saved.sync,scope);
          store.cacheFamily(saved,scope);
          this.familyBook=saved;
        } else {
          if(store.status().personalOnly)throw Error('请先创建或加入家庭账本。');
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
        const refresh=familyId && (wasPublished || edit.publish || store.familyLink()?.jarKeys?.length);
        if (!remove && edit.publish && !wasPublished && !await ui.confirm('同步「'+name+'」？','家人可见钱罐名称、月预算和已共享的支出。其他流水和分类设置仍仅自己可见。','同步')) return;
        const planned=remove && !edit.custom;
        if (planned) {
          const next=require('../../lib/jar-plan').remove(state,source,store.agentState());
          await store.saveAgent(next.profile,next.agent,planRevision,scope,undefined,store.chatVersion(),next.starter);
        }
        try {
          if (!planned || records.some(r=>r.key===key) || Object.values(store.jarChoices()).includes(key)) {
            const sync=refresh ? {id:familyId,jar:key,share:!remove && !!edit.publish} : undefined;
            await store.updateJournal(draft=>{
              const catalog=draft.catalog || (draft.catalog=journal.emptyCatalog());
              catalog.jars=updated;
              if(remove&&draft.tools?.pins)for(const [id,pin] of Object.entries(draft.tools.pins))
                if(pin===key)delete draft.tools.pins[id];
            },revision,scope,sync);
            if (sync) this.familyChecked=false;
          }
        } catch(error) {
          if (!planned) throw error;
          this.cancelJar();
          this.render();
          return this.setData({error:'预算已删除，但旧分类关联未清理。请刷新后重试。'});
        }
      }
      this.cancelJar();
      this.render();
      ui.toast(remove?'已删除钱罐':'已更新钱罐');
    } catch (error) {
      const changed=['CONFLICT','MEMBERSHIP'].includes(error.code);
      if (changed) this.cancelJar();
      this.setData({error:error.message});
      if (changed && shared) { this.setData({saving:false}); await this.readFamily(); }
    } finally { this.setData({saving:false}); }
  },
};
