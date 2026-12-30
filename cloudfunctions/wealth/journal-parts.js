// Leave headroom for UTF-8, JSON escaping and encrypted document overhead.
const SIZE=145000, MAX=40;
function split(book) {
  const text=JSON.stringify(book), pages=[];
  for(let i=0;i<text.length;){
    let end=Math.min(i+SIZE,text.length);
    // Never split a UTF-16 surrogate pair across requests.
    if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    pages.push(text.slice(i,end));i=end;
  }
  if(pages.length>MAX) throw new Error('手记容量已满，请先导出备份并检查回收站。');
  return pages;
}
function join(parts,revision) {
  if(Array.from(parts).some(x=>typeof x!=='string'||!x.length)) throw new Error('手记分块不全，请重新同步。');
  const book=JSON.parse(parts.join(''));
  if(book.revision!==revision) throw new Error('手记版本已更新，请重新同步。');
  return book;
}
module.exports={SIZE,MAX,split,join};
