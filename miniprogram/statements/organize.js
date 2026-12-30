const store=require('../lib/store'),ui=require('../lib/ui'),classification=require('../lib/classification');
const finance=require('../lib/finance-tools');
const {cash}=require('../lib/ledger-view');
function merchant(row){return String(row.merchant||row.note||'').trim()}
function learn(book,row,path){
  const name=merchant(row),tag=classification.prefix(row.reportKind)+path;
  const old=Object.entries(book.tools?.rules||{}).find(([,x])=>x.merchant===name&&x.tag[0]===tag[0]);
  finance.set(book,'rules',old?.[0]||ui.id(),{merchant:name,tag});
}
module.exports={
  toggleAllMonths(){
    this.setData({allMonths:!this.data.allMonths,limit:60});
    this.refreshDetails();
  },
  batch(){
    this.chosen=new Set();
    this.setData({batch:!this.data.batch,chosenCount:0,batchAmount:'',error:''});
    this.refreshDetails();
  },
  selectOne(key){
    if(!this.chosen)return;
    if(this.chosen.has(key))this.chosen.delete(key);
    else {
      const row=this.visibleRows.find(x=>x.key===key);
      if(!row||!['expense','income'].includes(row.reportKind)||row.parts)return ui.toast('仅支持未拆分的收入或支出');
      if(this.chosen.size&&this.batchKind!==row.reportKind)return ui.toast('请分开选择收入和支出');
      this.batchKind=row.reportKind;
      this.chosen.add(key);
    }
    this.countPicked();
  },
  selectExpenses(){
    this.batchKind='expense';
    this.chosen=new Set(this.visibleRows.filter(x=>x.reportKind==='expense'&&!x.parts).map(x=>x.key));
    this.countPicked();
  },
  countPicked(){
    const total=this.result.rows.reduce((n,x)=>n+(this.chosen.has(x.key)?x.cents:0),0);
    this.setData({chosenCount:this.chosen.size,batchAmount:cash(total)});
    this.refreshDetails();
  },
  pickCategory(){
    if(!this.chosen?.size)return;
    const selected=this.result.rows.filter(x=>this.chosen.has(x.key));
    let version=this.revision;
    const owner=this.owner;
    classification.open(this.batchKind,'',async path=>{
      if(!path||owner!==store.agentScope())return;
      if(!await ui.confirm('更改 '+selected.length+' 笔分类？','合计 '+this.data.batchAmount+'，改为「'+path+'」。仅更新个人分类及对应钱罐。','确认修改'))return;
      const prev={};
      try{
        const saved=await store.updateJournal(book=>{
          for(const row of selected){
            prev[row.key]=book.catalog?.tags?.[row.key]||'';
            classification.tag(book,row.key,row.reportKind,path);
          }
        },version,owner);
        this.undoTags={prev,revision:saved.revision,owner};
        this.batch();this.render();
      }catch(e){this.setData({error:e.message})}
    },({before,revision})=>{if(before===version)version=revision});
  },
  async undoCategories(){
    const undo=this.undoTags;
    if(!undo)return;
    try{
      await store.updateJournal(book=>{
        for(const [key,tag] of Object.entries(undo.prev)){
          if(tag)book.catalog.tags[key]=tag;else delete book.catalog.tags[key];
        }
      },undo.revision,undo.owner);
      this.undoTags=null;this.render();
    }catch(e){this.setData({error:e.message})}
  },
  async offerRule(row,kind,path){
    const name=merchant(row);
    if(!name||name.length>120||!path||!['expense','income'].includes(kind)||
        finance.rule(store.notebook().tools,name,kind)===path)return false;
    return ui.confirm('记住这个分类？','将同名「'+name+'」的未手动分类记录归到「'+path+'」，包括历史和以后导入的记录。可在资产账户移除规则。','记住');
  },
  learn
};
