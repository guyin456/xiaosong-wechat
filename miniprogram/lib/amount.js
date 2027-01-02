// Amounts are entered in yuan. Keep reduced fractions until the one rounding
// step at the end, including for expressions such as 100 ÷ 3 × 3.
const limit = 48;
const operator = /[+−×÷]/;
const normalize = value => String(value ?? '').replace(/-/g,'−').replace(/\*/g,'×').replace(/\//g,'÷');
function safe(n) {
  if (!Number.isSafeInteger(n)) throw new Error('算式过大，请分步计算。');
  return n;
}
function gcd(a,b) {
  a=Math.abs(a);
  while (b) [a,b]=[b,a%b];
  return a;
}
function fraction(n,d) {
  if (!d) throw new Error('除数不能为 0。');
  const factor=gcd(n,d);
  return [n/factor,d/factor];
}
function add([a,b],[c,d]) {
  const g=gcd(b,d);
  return fraction(safe(safe(a*(d/g))+safe(c*(b/g))),safe(b*(d/g)));
}
function multiply([a,b],[c,d]) {
  if (!d) throw new Error('除数不能为 0。');
  const left=gcd(a,d), right=gcd(c,b);
  return [safe((a/left)*(c/right)),safe((b/right)*(d/left))];
}
function calculate(raw, opts = {}) {
  const text=normalize(raw);
  if (!text) return {error:'请输入金额。'};
  if (text.length>limit || !/^\d{1,9}(?:\.\d{0,2})?(?:[+−×÷]\d{1,9}(?:\.\d{0,2})?)*$/.test(text))
    return {error:'请补全算式，每个数最多 9 位整数、2 位小数。'};
  try {
    let total=[0,1], term=[0,1], op='+';
    for (const token of text.split(/([+−×÷])/)) {
      if (operator.test(token)) { op=token; continue; }
      const [whole, decimals='']=token.split('.');
      const [n,d]=fraction(Number(whole+decimals),10**decimals.length);
      if (op==='×') term=multiply(term,[n,d]);
      else if (op==='÷') term=multiply(term,[d,n]);
      else {
        total=add(total,term);
        term=[op==='−' ? -n : n,d];
      }
    }
    const value=add(total,term);
    const [n,d]=multiply(value,[100,1]);
    const rest=Math.abs(n%d);
    const cents=Math.sign(n)*((Math.abs(n)-rest)/d + Number(rest>=d-rest));
    if (Math.abs(cents)>99999999999) return {error:'金额不能超过 999,999,999.99 元。'};
    const result=(cents/100).toFixed(2);
    const clean=result.replace(/\.00$/,'').replace(/(\.\d)0$/,'$1');
    const valid=opts.allowZero ? cents>=0 : cents>0;
    return {cents,result,clean,error:valid ? '' : (opts.allowZero ? '金额不能为负数。' : '记账金额需要大于 0。')};
  } catch (e) { return {error:e.message}; }
}
function press(raw,key,replace=false) {
  const current=normalize(raw);
  if (key==='AC') return '';
  if (key==='⌫') return current.slice(0,-1);
  key=normalize(key);
  if (key.length!==1) return current;
  if (operator.test(key)) {
    if (!current) return '';
    const head=current.replace(/[+−×÷.]$/,'');
    return head.length<limit ? head+key : current;
  }
  if (!/^[.0-9]$/.test(key)) return current;
  const input=replace ? '' : current;
  const last=input.split(operator).pop();
  if (key==='.' && last.includes('.')) return input;
  const next=key==='.' && !last ? input+'0.' :
    last==='0' && key!=='.' ? input.slice(0,-1)+key : input+key;
  if (next.length>limit) throw new Error('算式过长，请先按等号。');
  if (!/^\d{1,9}(?:\.\d{0,2})?$/.test(next.split(operator).pop()))
    throw new Error('每个数最多 9 位整数、2 位小数。');
  return next;
}
module.exports={ calculate, press, operator };
