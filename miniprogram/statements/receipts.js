const store=require('../lib/store'),ui=require('../lib/ui'),books=require('../lib/bookkeeping');
const {cash}=require('../lib/ledger-view'),{CashPlan}=require('../lib/engine');
const classes=require('../lib/classification');
Page({
  data:{text:'',busy:false,lines:[],error:''},
  onLoad(){
    this.scope=store.agentScope();
    this.getOpenerEventChannel?.()?.on?.('entries',text=>this.setData({text}));
  },
  onUnload(){this.closed=true},
  edit(e){this.setData({text:e.detail.value,lines:[],error:''})},
  async pictures(){
    if(!wx.chooseMedia)return this.setData({error:'此版本请使用文字记账。'});
    if(this.data.busy)return;
    this.setData({busy:true,error:'',lines:[]});
    const rows=[];
    try{
      const files=await new Promise((resolve,reject)=>wx.chooseMedia({count:6,mediaType:['image'],sourceType:['album'],
        success:r=>resolve(r.tempFiles),fail:reject}));
      for(const file of files){
        if(this.closed||store.agentScope()!==this.scope)return;
        const line=await require('./ocr').read(file.tempFilePath);
        if(line)rows.push(line);
      }
      if(!this.closed&&this.scope===store.agentScope())this.setData({
        text:[this.data.text,...rows].filter(Boolean).join('\n'),
        error:'识别出 '+rows.length+' / '+files.length+' 张。请逐行核对日期、商户和实付金额。'});
    }catch(e){
      if(!/cancel/i.test(e.errMsg||''))this.setData({error:'本机暂时无法识别这组截图，请改用文字输入。'});
    }finally{if(!this.closed)this.setData({busy:false})}
  },
  async preview(){
    try{
      await store.ensureOnline();await store.waitForBills();
      if(this.scope!==store.agentScope()||this.closed)return;
      const notes=store.notebook(),ledger=store.checkedLedger(),family=store.familyLink();
      const seen=new Set(ledger.rows.map(x=>[x.date,x.cents,x.reportKind==='review'?x.kind:x.reportKind].join('|')));
      const defs=require('../lib/jars').definitions(require('../lib/jars').settingsFor(store.status(),notes.catalog?.jars));
      const lines=this.data.text.split(/[;\n；]/).map(x=>x.trim()).filter(Boolean);
      if(!lines.length||lines.length>30)throw Error('请一次输入 1 到 30 笔。');
      this.version=notes.revision;this.token=store.importToken();this.family=family;
      this.accounts=Object.entries(notes.tools?.accounts||{}).map(([id,a])=>({...a,id}));
      this.items=lines.map((line,i)=>{
        const parsed=books.parse('记一笔 '+line.replace(/^记一笔\s*/,''),CashPlan.today(),notes.catalog);
        if(!parsed||parsed.issue)throw Error('第 '+(i+1)+' 行请写清一笔收支，如「今天 午餐 28 元」。');
        const {date,cents,channel,kind,note}=parsed;
        const learned=require('../lib/finance-tools').rule(notes.tools,note,kind);
        const path=learned&&require('../lib/category-library').canSuggest(notes.catalog,kind,learned)?learned:parsed.path;
        const category=kind==='income'?'其他':classes.base(path,note,notes.catalog);
        const row={id:'m'+ui.id(),kind,cents,date,channel:channel||'any',category,note};
        const k=[date,cents,kind].join('|'),duplicate=seen.has(k);
        seen.add(k);
        const jar=require('../lib/jars').assignments(defs,[{...row,key:'tmp',reportKind:kind,reportCategory:category,categoryPath:path,merchant:note}]).get('tmp');
        const label=defs.find(x=>x.key===jar)?.name;
        const automatic=require('../lib/finance-tools').resolveAccount(notes.tools,{...row,source:'manual'},this.accounts);
        const account=notes.tools?.accounts?.[automatic];
        const options=[account?'自动 · '+account.name:'待分配',...this.accounts.map(a=>a.name)];
        return {line,id:row.id,row,path,duplicate,options,selected:0,share:!!family?.enabled&&!parsed.privateOnly,personal:parsed.privateOnly,
          value:cash(cents),info:[date,kind==='income'?'收入':'支出',path||category,label].filter(Boolean).join(' · ')};
      });
      this.setData({lines:this.items,canShare:!!family,error:''});
    }catch(e){this.setData({error:e.message,lines:[]})}
  },
  chooseFund(e){
    const item=this.items[e.currentTarget.dataset.i],index=Number(e.detail.value);
    if(!item||item.saved||this.data.busy)return;
    if(index&&this.accounts[index-1]?.day>item.row.date)return ui.toast('该渠道在这一天还未启用');
    item.selected=index;
    this.setData({lines:this.items});
  },
  toggle(e){
    const item=this.items[e.currentTarget.dataset.i];
    if(!item.personal&&!item.saved){item.share=!item.share;this.setData({lines:this.items})}
  },
  async confirm(e){
    const item=this.items[e.currentTarget.dataset.i];
    if(this.data.busy||item.saved)return;
    this.setData({busy:true,error:''});
    try{
      const {row,share,path}=item;
      if(item.duplicate&&!await ui.confirm('可能记过这笔','同日已有同额记录，仍要单独记吗？','另记一笔'))return;
      if(this.scope!==store.agentScope()||this.token!==store.importToken()||this.family?.id!==store.familyLink()?.id)
        throw Error('账本已更新，请重新预览剩余记录。');
      const target=share?{id:this.family.id,note:row.id,share:true,defaultOn:this.family.enabled}:undefined;
      if(share&&row.kind==='expense'){
        const match=require('../lib/jar-rules').select(this.family.rules||[],path||'',row.category);
        const published=match?.published?.find(x=>x===path||x===classes.parent(path||''));
        if(published&&!this.family.allowed?.includes(published)){
          if(!await ui.confirm('关联共同钱罐？','允许已同步的「'+published+'」流水计入共同钱罐。','同意'))return;
          target.familyPath=published;
        }
      }
      const saved=await store.updateJournal(book=>{
        const account=this.accounts[item.selected-1];
        if(account)require('../lib/finance-tools').set(book,'bindings','manual:'+row.id,account.id);
        book.rows.push(row);classes.tag(book,'manual:'+row.id,row.kind,path);
      },this.version,this.scope,target);
      this.family=store.familyLink();item.saved=true;this.version=saved.revision;this.token=store.importToken();
      this.setData({lines:this.items,text:this.items.filter(x=>!x.saved).map(x=>x.line).join('\n')});
    }catch(e){this.setData({error:e.message})}
    finally{this.setData({busy:false})}
  }
});
