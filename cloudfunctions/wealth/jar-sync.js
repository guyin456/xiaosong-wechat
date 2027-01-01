// The two member namespaces belong to membership, never to an imported backup.
// Only send jar metadata and references to already shared entries to the family.
const rules=require('./jar-rules');
const {canonical}=require('./catalog');
const sharedPaths=book=>(book.jars||[]).flatMap(j=>j.published||[]);
function project(book,side,link,notes) {
  const enabled=new Set(link.jarKeys||[]);
  const linked=new Set(link.linked||[]);
  const personal=notes?.catalog?.jars || [];
  const selected=personal.filter(r=>enabled.has(r.key) && r.key.startsWith('custom-'));
  link.jarKeys=selected.map(r=>r.key);
  link.rules=book.jars||[];
  const allowed=new Set(sharedPaths(book));
  link.allowed=(link.allowed||[]).filter(path=>allowed.has(path));
  const accepted=new Set(link.allowed);
  const view={jars:selected.map(({key,name,cents,cadence})=>({key,name,cents,...(cadence&&{cadence})})),own:{},joint:{}};
  const validKeys=new Set(personal.map(r=>r.key));
  if (link.pins) for (const [id,key] of Object.entries(link.pins))
    if (!validKeys.has(key) || !linked.has(id)) delete link.pins[id];
  const privatePaths=new Map();
  for (const jar of personal) for (const p of jar.paths) privatePaths.set(p,jar.key);
  for (const row of notes?.rows || []) {
    if (!linked.has(row.id) || !['expense','refund'].includes(row.kind)) continue;
    const tag=notes.catalog?.tags?.['manual:'+row.id];
    const path=tag?.startsWith('e:') ? tag.slice(2) : (['房租','水电燃气'].includes(row.category) ? '住房水电 / '+row.category : row.category);
    const key=notes.tools?.pins?.["manual:"+row.id] || link.pins?.[row.id] || privatePaths.get(path) || privatePaths.get(path.split(' / ')[0]);
    const id='auto_'+row.id;
    if (key && enabled.has(key)) view.own[id]=key;
    // A partner cannot discover a private custom label by inventing a matching rule.
    const root=canonical(path).split(' / ')[0];
    const use=accepted.has(path) ? path : rules.isStandard(path) ? canonical(path) :
      rules.standard.has(root) || accepted.has(root) ? root : '';
    const common=rules.select(link.rules,use,row.category);
    if (common) view.joint[id]=common.key;
  }
  if (!book.views) book.views={};
  book.views[side]=view;
}
async function rebuild(tx,book,owner,consent,AppError) {
  const writes=[];
  for (const [i,scope] of book.members.entries()) {
    const link=await tx.get('hm-'+scope);
    if (link?.id!==book.id) throw new AppError('家庭关系已变更，请刷新。','MEMBERSHIP');
    if (scope===owner && Array.isArray(consent)) {
      link.allowed=[...new Set([...(link.allowed||[]),...consent])];
    }
    const notes=link.linked?.length || link.jarKeys?.length ? await require('./journal-db').read(tx,scope,await tx.get(scope+'-journal')) : null;
    project(book,i?'b':'a',link,notes);
    writes.push([scope,link]);
  }
  return {owner:writes.find(([scope])=>scope===owner)[1], async flush() {
    for (const [scope,link] of writes) await tx.put('hm-'+scope,link);
  }};
}
module.exports={project,rebuild,sharedPaths};
