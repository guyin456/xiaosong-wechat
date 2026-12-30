const {SIZE,MAX,split,join}=require('./journal-parts');
const page=(scope,i)=>scope+'-j-page-'+i;
const stage=(scope,i)=>scope+'-j-stage-'+i;
const index=i=>Number.isInteger(i)&&i>=0&&i<MAX;
const nonce=s=>typeof s==='string'&&/^[a-z0-9]{8,55}$/.test(s);
const stale=ErrorClass=>new ErrorClass('手记版本已变动，请刷新后重试。','CONFLICT');
async function read(tx,scope,head) {
  if(!head?.pages) return head;
  const data=[];
  for(let i=0;i<head.pages;i++)data.push(await tx.get(page(scope,i)));
  if(data.some(v=>!v||v.revision!==head.revision)) throw new Error('手记分块版本不一致');
  return join(data.map(v=>v.part),head.revision);
}
async function write(tx,scope,head,result,upload) {
  const parts=split(result), paged=parts.length>1;
  if(paged)for(let i=0;i<parts.length;i++)await tx.put(page(scope,i),{revision:result.revision,part:parts[i]});
  if(tx.remove){
    for(let i=paged?parts.length:0;i<(head?.pages||0);i++) await tx.remove(page(scope,i));
    for(const i of upload?.changed||[]) await tx.remove(stage(scope,i));
  }
  await tx.put(scope+'-journal',paged?{pages:parts.length,revision:result.revision}:result);
}
async function assemble(tx,scope,current,upload,E) {
  const {total,changed,token,revision}=upload;
  if(!Number.isInteger(total)||!index(total-1)||!Array.isArray(changed)||changed.length>total||!nonce(token)||
     changed.some(i=>!index(i)||i>=total)||new Set(changed).size!==changed.length||
     revision!==(current?.revision||0))throw stale(E);
  const parts=current?split(current):[];
  parts.length=total;
  for(const i of changed){
    const row=await tx.get(stage(scope,i));
    if(row?.token!==token||row.revision!==revision)throw stale(E);
    parts[i]=row.part;
  }
  try{return join(parts,revision)}catch{throw stale(E)}
}
function actions(db,scope,actor,E) {
  return {
    async putJournalPart({token,revision,i,part}){
      if(!actor||!nonce(token)||!index(i)||typeof part!=='string'||!part||part.length>SIZE||
          !Number.isSafeInteger(revision))throw new E('手记分块无效。');
      return db.transaction(async tx=>{
        const head=await tx.get(scope+'-journal');
        if((head?.revision||0)!==revision)throw stale(E);
        await tx.put(stage(scope,i),{token,revision,part});
        return {i};
      });
    },
    async getJournalPart({revision,i}){
      if(!actor||!index(i))throw new E('请重新连接账本。');
      const row=await db.get(page(scope,i));
      if(!row||row.revision!==revision)throw stale(E);
      return row.part;
    }
  }
}
module.exports={actions,read,write,assemble};
