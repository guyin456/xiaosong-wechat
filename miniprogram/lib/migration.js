// The task belongs to the verified ledger, never to a particular Page.
// Only confirmed rows are staged. A checkpoint advances after both the cloud
// response and the new local page index are durable. Replaying a batch is safe.
const SIZE = 40;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function createMigration({ owner, load, save, remove, send, append, keys }) {
  const listeners = new Set();
  const name = 'qing-job';
  const part = (id, offset) => name + '-' + id + '-' + offset;
  let running = null;
  const current = () => owner() && load(name);
  const valid = run => owner() === run.owner && current()?.id === run.id;
  function status() {
    const task = current();
    if (!task) return null;
    const active = running?.owner === owner() && running?.id === task.id;
    const state = task.done === task.total ? 'done' : task.paused ? 'paused' : active ? 'running' : 'waiting';
    const eta = state === 'running' && running.rate ?
      Math.ceil((task.total-task.done) * running.rate / 1000) : 0;
    return { ...task, state, eta:eta > 60 ? '约 ' + Math.ceil(eta/60) + ' 分钟' : eta ? '约 ' + eta + ' 秒' : '', settling:!!(active && task.paused), percent:Math.floor(task.done * 100 / task.total),
      title:state === 'done' ? '导入完成' : state === 'paused' ? '导入已暂停' :
        state === 'waiting' ? '等待继续' : '正在导入账单' };
  }
  function notify() {
    for (const listener of listeners) {
      try { listener(status()); } catch { /* an unloaded page cannot interrupt a write */ }
    }
  }
  function watch(listener) {
    listeners.add(listener);
    listener(status());
    return () => listeners.delete(listener);
  }
  function forget(task, from = 0) {
    for (let i = from; i < task.total; i += SIZE) remove(part(task.id,i));
  }
  function discard() {
    const task = current();
    if (!task) return;
    if (running && valid(running) && task.done < task.total) return;
    remove(name);
    forget(task);
    notify();
  }
  async function work(run) {
    const seen = new Set(keys());
    let retry = false;
    while (valid(run)) {
      const task = current();
      if (task.paused || task.done >= task.total) return;
      const offsets = [task.done];
      if (!retry && task.done + SIZE < task.total) offsets.push(task.done + SIZE);
      const batches = offsets.map(offset => load(part(task.id,offset)));
      if (batches.some((batch,i) => !Array.isArray(batch) || batch.length !== Math.min(SIZE,task.total-offsets[i])))
        throw new Error('暂存数据不完整，请结束任务后重新选择原文件。');
      // Keep both requests bounded and checkpoint in source order, even if
      // responses arrive out of order or one of the requests fails.
      const began = Date.now();
      const replies = await Promise.all(batches.map(async entries => {
        try {
          const missing = entries.filter(row => !seen.has(row.key));
          return missing.length ? await send(missing) : {entries:[], added:0};
        } catch (error) { return {error}; }
      }));
      if (!valid(run)) return;
      const latest = current();
      let failure;
      for (let i=0; i<replies.length; i++) {
        const reply = replies[i];
        if (reply.error) { failure = reply.error; break; }
        const expected = new Set(batches[i].map(row=>row.key).filter(key => !seen.has(key)));
        if (!Array.isArray(reply.entries) || !Number.isSafeInteger(reply.added) || reply.added < 0 ||
            reply.added > expected.size || reply.entries.length !== expected.size ||
            !reply.entries.every(row => expected.delete(row.key)))
          throw new Error('同步结果不完整，请刷新后继续。');
        append(reply.entries,reply.addedKeys||[],task.id,offsets[i]);
        for (const row of reply.entries) seen.add(row.key);
        latest.done += batches[i].length;
        latest.added += reply.added;
        if (latest.done === latest.total) latest.paused = false;
        save(name,latest);
        remove(part(task.id,offsets[i]));
      }
      if (!failure && latest.done > task.done) {
        const rate = (Date.now()-began)/(latest.done-task.done);
        run.rate = run.rate ? run.rate * .6 + rate * .4 : rate;
      }
      notify();
      if (failure) {
        if (retry || ['AUTH','CLOSED','CLOSING','INVALID'].includes(failure.code)) throw failure;
        retry = true;
        await wait(800);
      } else retry = false;
    }
  }
  function start(auto = false) {
    const task = current();
    if (!task || task.done === task.total || (auto && task.paused && !task.recoverable)) return;
    if (task.paused) {
      task.paused = false;
      task.error = '';
      task.recoverable = false;
      save(name,task);
    }
    if (running && valid(running)) { notify(); return running.promise; }
    const run = {owner:owner(), id:task.id};
    running = run;
    run.promise = Promise.resolve().then(() => work(run)).catch(error => {
      if (!valid(run)) return;
      const latest = current();
      latest.recoverable = !latest.paused && /连接|网络|超时|繁忙/.test(error.message);
      latest.paused = true;
      latest.error = /storage|quota|空间/i.test(error.message) ? '本机空间不足，释放空间后继续。' :
        error.message || '网络中断，请稍后继续。';
      try { save(name,latest); } catch { /* the previous checkpoint is still valid */ }
    }).finally(() => {
      if (running === run) running = null;
      notify();
      if (owner() && owner() !== run.owner && current()?.id === run.id) start(true);
    });
    notify();
    return run.promise;
  }
  function begin(entries, info) {
    if (!owner() || !entries.length) throw new Error('请先连接个人账本。');
    const old = current();
    if (old && old.done < old.total) throw new Error('请先处理上一次导入。');
    if (old) discard();
    const task = {id:Date.now().toString(36) + Math.random().toString(36).slice(2,9),
      total:entries.length, done:0, added:0, skipped:info.skipped, ...(info.breakdown&&{breakdown:info.breakdown}), month:info.month, range:info.range };
    try {
      for (let i=0; i<entries.length; i+=SIZE) save(part(task.id,i),entries.slice(i,i+SIZE));
      save(name,task);
    } catch {
      forget(task);
      throw new Error('本机空间不足，未开始上传。请清理空间或分月导入。');
    }
    return start();
  }
  function pause() {
    const task = current();
    if (!task || task.done >= task.total) return;
    save(name,{...task,paused:true,recoverable:false});
    notify();
  }
  return { begin, pause, resume:() => start(false), auto:() => start(true), status, watch, discard, notify };
}
module.exports = {createMigration,SIZE};
