const ui = require('./ui');
const finance = require('./finance-tools');
const { find, manualKey } = require('./refunds');
const { cash, recordText } = require('./ledger-view');

// The editor and both lists must apply the same refund, pairing and family rules.
async function removeRecord(store, key, scope, revision, token = store.importToken()) {
  const book = store.notebook(), family = store.familyLink();
  const changed = () => Error('记录已变更，请刷新后重试。');
  if (scope !== store.agentScope() || revision !== book.revision || token !== store.importToken()) throw changed();
  const rows = store.checkedLedger().rows;
  let target, change, date, title, detail, message;
  if (key.startsWith('move:')) {
    const id = key.slice(5);
    const move = book.tools?.moves?.[id];
    if (!move) throw changed();
    const fee = move.feeId && rows.find(r => r.manualId === move.feeId);
    if (fee?.returnedCents) throw Error('请先解除手续费的关联退款。');
    if (move.feeId && family?.linked.includes(move.feeId))
      target = {id:family.id, note:move.feeId, share:false};
    date = move.day;
    title = '撤销这笔资金周转？';
    detail = date + ' · ' + cash(move.cents) + '，周转本金将原路冲回。' +
      (move.fee ? '同时撤销' + (target ? '个人和家庭的 ' : ' ') + cash(move.fee) + ' 手续费。' : '') +
      (fee && fee.source !== 'manual' ? '已匹配的原始账单仍计入收支。' : '');
    change = draft => { finance.removeMove(draft,id); };
    message = '已撤销周转';
  } else {
    const row = find(rows,key);
    if (!row) throw changed();
    if (row.transferFee) throw Error('手续费与周转绑定，请在对应周转中撤销。');
    if (row.returnedCents) throw Error('请先在退款记录中解除关联，再删除原订单。');
    const manual = key.startsWith('manual:');
    const note = manual && book.rows.find(r => r.id === key.slice(7));
    if (manual && !note) throw changed();
    if (manual && family?.linked.includes(note.id))
      target = {id:family.id, note:note.id, share:false};
    date = note ? note.date : row.date;
    const { label, memo } = recordText(row);
    title = '移到回收站？';
    detail = [date, label, cash(note ? note.cents : row.cents), note ? note.note : memo].filter(Boolean).join(' · ') + '\n';
    if (manual) {
      detail += target ? '对应的家庭记录会一起删除。恢复时默认仅自己可见。' : '可在「我的」恢复。原始支付流水保留。';
    } else {
      detail += (row.manualId ? '配对的手记会保留。' : '') + '这笔流水将退出个人统计，可在「我的」恢复。已共享的家庭记录不变。';
    }
    change = draft => {
      if (manual) {
        finance.set(draft,'trash',key,{row:note,refund:draft.refunds?.[key],tag:draft.catalog?.tags[key],pin:draft.tools?.pins?.[key]});
        if (draft.tools.pins) delete draft.tools.pins[key];
        draft.rows = draft.rows.filter(r => r.id !== note.id);
      } else {
        const changes = draft.changes || (draft.changes = {});
        changes[key] = {...changes[key],deleted:true};
        draft.accepted = draft.accepted.filter(k => k !== key);
        for (const r of draft.rows) if (r.link === key) delete r.link;
      }
      if (draft.refunds) for (const alias of [key,row.key,manualKey(row)]) if (alias) delete draft.refunds[alias];
    };
    message = '已移到回收站';
  }
  if (!await ui.confirm(title, detail, key.startsWith('move:') ? '撤销' : '删除')) return;
  if (token !== store.importToken()) throw changed();
  await store.updateJournal(change,revision,scope,target);
  return {month:date.slice(0,7),message};
}

async function removeFromList(store, page, items, key) {
  if (page.data.busy || page.data.batch || page.data.locked || !items?.some(r=>r.key===key && r.canRemove)) return;
  page.setData({busy:true});
  try {
    const result = await removeRecord(store,key,page.owner,page.revision,page.listToken);
    if (result) ui.toast(result.message);
  } catch (error) { ui.toast(error.message); }
  finally {
    page.setData({busy:false});
    page.render();
  }
}

module.exports = { removeRecord, removeFromList };
