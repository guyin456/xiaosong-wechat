const store = require('../../lib/store');
const categories = require('../../lib/classification');
const { emptyCatalog, validPath } = require('../../lib/journal');

Page({
  data:{ kind:'expense', pick:false, current:'', main:'', edit:false, adding:'', value:'', error:'', busy:false },
  onLoad(options = {}) {
    this.scope = store.agentScope();
    this.entries = store.ledger();
    const pick = options.pick === '1';
    let current = options.current || '';
    try { current = decodeURIComponent(current); } catch { /* percent signs in an already decoded name */ }
    this.setData({ pick, edit:!pick, current, localOnly:store.catalogLocalOnly(),
      kind: options.kind === 'income' ? 'income' : 'expense' });
    if (pick) wx.setNavigationBarTitle({ title:'选择分类' });
    this.render(categories.parent(current));
  },
  render(prefer = '') {
    if (store.agentScope() !== this.scope) return this.setData({ error:'账本已切换，请返回。', busy:true });
    const book = store.notebook();
    this.revision = book.revision;
    if (!this.groups || this.groupKind !== this.data.kind || this.groupRevision !== book.revision) {
      this.groups = categories.groups(this.data.kind, this.entries, book.catalog);
      this.groupKind = this.data.kind;
      this.groupRevision = book.revision;
    }
    const visible = node => this.data.edit || !node.hidden;
    const groups = this.groups.filter(visible);
    const group = groups.find(g => g.name === prefer) || groups[0];
    this.setData({ groups:groups.map(({name,hidden}) => ({name,hidden})), main:group?.name || '', activeId:'group' + Math.max(0,groups.indexOf(group)),
      subs:group?.children.filter(visible) || [], mainHidden:!!group?.hidden, adding:'', value:'' });
  },
  kind(event) {
    if (this.data.busy) return;
    this.setData({ kind:event.currentTarget.dataset.kind, error:'' });
    this.render();
  },
  manage() {
    if (this.data.busy) return;
    this.setData({ edit:!this.data.edit, error:'' });
    this.render(this.data.main);
  },
  select(event) {
    if (this.data.busy) return;
    this.setData({ error:'' });
    this.render(event.currentTarget.dataset.name);
  },
  sub(event) {
    if (this.data.edit) return this.toggle(event);
    return this.pick(event);
  },
  pick(event) {
    if (this.data.edit || this.data.busy || store.agentScope() !== this.scope) return;
    this.getOpenerEventChannel()?.emit('pick',event.currentTarget.dataset.path || '');
    wx.navigateBack();
  },
  start(event) {
    this.setData({ adding:event.currentTarget.dataset.type || '', error:'', value:'' });
  },
  input(event) { this.setData({ value:event.detail.value, error:'' }); },
  async commit(path, change) {
    if (this.data.busy) return false;
    this.setData({ busy:true, error:'' });
    try {
      const saved = await store.updateJournal(book => {
        const catalog = book.catalog || (book.catalog = emptyCatalog());
        change(catalog, categories.prefix(this.data.kind) + path);
      }, this.revision, this.scope);
      this.getOpenerEventChannel?.()?.emit?.('changed', { before:this.revision, revision:saved.revision });
      this.render(categories.parent(path));
      return true;
    } catch (error) { this.setData({ error:error.message }); return false; }
    finally { this.setData({ busy:false }); }
  },
  async add() {
    const { adding, main, value, kind, edit } = this.data;
    const name = value.trim();
    const path = adding === 'sub' ? main + ' / ' + name : name;
    if (!name || /[/／]/.test(name) || !validPath(categories.prefix(kind) + path))
      return this.setData({ error:'请填写分类名称，不含斜杠。' });
    const existing = this.groups.some(g => g.path === path || g.children.some(s => s.path === path));
    if (existing) return this.setData({ error:'已有这个分类，隐藏的分类可以在管理中恢复。' });
    if (await this.commit(path,(catalog, code) => { catalog.added.push(code); })) {
      if (!edit && adding === 'sub') this.pick({ currentTarget:{dataset:{path}} });
    }
  },
  toggle(event) {
    const { path } = event.currentTarget.dataset;
    return this.commit(path,(catalog,code) => {
      const i = catalog.hidden.indexOf(code);
      if (i < 0) catalog.hidden.push(code);
      else catalog.hidden.splice(i,1);
    });
  },
});
