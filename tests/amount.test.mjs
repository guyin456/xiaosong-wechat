import assert from 'node:assert/strict';
import test from 'node:test';
import {calculate,press} from '../miniprogram/lib/amount.js';

const enter = text => Array.from(text).reduce((amount,key)=>press(amount,key),'');
test('keypad uses precedence, normalizes operators and rounds once to fen',()=>{
  for (const [text,cents] of [
    ['.1+.2',30],['18.5×2+6.8',4380],['17-2*3+8/2',1500],['10-4-1',500],
    ['10÷0.5',2000],['100÷3×3',10000],['8/4/2',100],['1÷3+2÷3',100],['2.01/2',101],
    ['1.00+0.01÷2',101],['0.1×0.05',1],['999999999.99',99999999999],
    ['999999999.99÷999999999.99',100],['0.01',1],['20-30+16',600],
  ]) {
    const value=calculate(enter(text));
    assert.equal(value.error,'',text);
    assert.equal(value.cents,cents,text);
    assert.equal(value.result,(cents/100).toFixed(2));
  }
});
test('invalid or unrepresentable amounts cannot be booked',()=>{
  for (const raw of ['','0','2÷0','1÷0.00','1÷1000','1.005','1000000000','999999999.99+0.01',
    '1−4','2×','1+×3','−5','1e4','1;1','1 + 1','1.1.2','1/0+9','1+'.repeat(25)+'1',
    '999999999×999999999×999999999']) assert.ok(calculate(raw).error,raw);
});
test('clear, undo digit, replacement and decimal entry are local to the current term',()=>{
  assert.equal(enter('00.8++×.5'),'0.8×0.5');
  assert.equal(enter('3..2+0.08⌫'),'3.2+0.0');
  assert.equal(press('51.32','AC'),'');
  assert.equal(press('51.32','7',true),'7');
  assert.equal(press('51.32','−',true),'51.32−');
  assert.equal(press('51.32','⌫',true),'51.3');
  assert.throws(()=>enter('20.533'),/小数/);
  assert.throws(()=>enter('1000000000'),/整数/);
});
