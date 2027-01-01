const links = require('./refunds');
const { channelOf, sourceName } = require('./reconcile');

const DAY_MS = 86400000;
function dayDiff(later, earlier) {
  if (!later || !earlier) return 999;
  const a = Date.parse(later + 'T00:00:00Z');
  const b = Date.parse(earlier + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.max(0, Math.round((a - b) / DAY_MS));
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}

function bigrams(str) {
  const s = norm(str).replace(/[^\p{L}\p{N}]/gu, '');
  const set = new Set();
  if (s.length === 1) set.add(s);
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function isSubsequence(needle, haystack) {
  if (!needle || needle.length < 2 || needle.length > haystack.length) return false;
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i++) {
    if (haystack[i] === needle[j]) j++;
  }
  return j === needle.length;
}

function rowText(row) {
  return [
    row.overrideNote, row.manualNote, row.note, row.merchant,
    row.description, row.categoryPath, row.fundName, sourceName(row), row.date,
  ].filter(Boolean).join(' ').toLowerCase();
}

function parseAmountToken(token) {
  const m = /^(?:[¥￥])?(\d{1,7}(?:\.\d{1,2})?)(?:元|块)?$/.exec(token);
  return m ? Math.round(Number(m[1]) * 100) : null;
}

function matchDateToken(token, rowDate, refDate) {
  if (!rowDate) return 0;
  const today = refDate || rowDate;
  if (token === '今天') return rowDate === today ? 40 : 0;
  if (token === '昨天') return dayDiff(today, rowDate) === 1 ? 40 : 0;
  if (token === '前天') return dayDiff(today, rowDate) === 2 ? 40 : 0;
  if (token === '本周' || token === '这周') return dayDiff(today, rowDate) <= 6 ? 25 : 0;
  if (token === '上周') {
    const d = dayDiff(today, rowDate);
    return d >= 7 && d <= 14 ? 25 : 0;
  }
  if (token === '本月' || token === '这个月') return rowDate.slice(0, 7) === today.slice(0, 7) ? 25 : 0;
  if (token === '上月' || token === '上个月') {
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    const prev = m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
    return rowDate.slice(0, 7) === prev ? 25 : 0;
  }
  // e.g. "1月", "01月", "12月"
  const mOnly = /^(\d{1,2})月$/.exec(token);
  if (mOnly) {
    const mm = String(Number(mOnly[1])).padStart(2, '0');
    return rowDate.slice(5, 7) === mm ? 32 : 0;
  }
  // e.g. "1月15", "1月15日", "1.15", "1-15", "1/15"
  const md = /^(\d{1,2})(?:月|[.\-/])(\d{1,2})(?:日|号)?$/.exec(token);
  if (md) {
    const mm = String(Number(md[1])).padStart(2, '0');
    const dd = String(Number(md[2])).padStart(2, '0');
    return rowDate.slice(5) === mm + '-' + dd ? 45 : 0;
  }
  // e.g. "2027-01" or "2027年1月"
  const ym = /^(\d{4})(?:年|[-./])(\d{1,2})月?$/.exec(token);
  if (ym) {
    const target = ym[1] + '-' + String(Number(ym[2])).padStart(2, '0');
    return rowDate.slice(0, 7) === target ? 38 : 0;
  }
  return 0;
}

function tokenScore(token, row, avail, refDate, fullText, compactText) {
  let best = 0;
  const dScore = matchDateToken(token, row.date, refDate);
  if (dScore > best) best = dScore;

  const amt = parseAmountToken(token);
  if (amt !== null && amt > 0) {
    if (row.cents === amt || avail === amt) best = Math.max(best, 80);
    else if ((row.cents / 100).toFixed(2).includes(token.replace(/[¥￥元块]/g, ''))) best = Math.max(best, 42);
    else if (row.cents > 0 && Math.abs(row.cents - amt) / row.cents <= 0.15) best = Math.max(best, 24);
  }

  const clean = norm(token);
  if (clean) {
    if (fullText.includes(clean)) best = Math.max(best, 55);
    else if (compactText.includes(clean)) best = Math.max(best, 48);
    else if (isSubsequence(clean, compactText)) best = Math.max(best, 30);
    else if (clean.length >= 2) {
      const qBi = bigrams(clean);
      const rBi = bigrams(compactText);
      let hits = 0;
      for (const b of qBi) if (rBi.has(b)) hits++;
      if (qBi.size && hits / qBi.size >= 0.5) best = Math.max(best, Math.round(28 * hits / qBi.size));
    }
  }
  return best;
}

function contextScore(row, avail, ctx = {}) {
  let score = 0;
  const tags = [];
  const gap = dayDiff(ctx.date, row.date);
  if (gap <= 7) score += 20;
  else if (gap <= 30) score += 12;
  else if (gap <= 90) score += 5;

  if (ctx.amountCents > 0) {
    if (avail === ctx.amountCents || row.cents === ctx.amountCents) {
      score += 100;
      tags.push('金额一致');
    } else if (avail > ctx.amountCents) {
      score += 22;
      tags.push('可部分退');
    } else if (ctx.amountCents > row.cents && row.cents > 0 && ctx.amountCents <= row.cents * 2) {
      score += 8;
      tags.push('超原单');
    }
  }
  if (ctx.walletId && row.fundId && row.fundId === ctx.walletId) {
    score += 24;
    tags.push('同账户');
  } else if (ctx.channel && ctx.channel !== 'any' && channelOf(row) === ctx.channel) {
    score += 14;
    tags.push('同渠道');
  }
  if (ctx.note && ctx.note.trim()) {
    const noteClean = norm(ctx.note);
    const rText = norm(rowText(row));
    if (noteClean.length >= 2 && (rText.includes(noteClean) || isSubsequence(noteClean, rText))) {
      score += 42;
      tags.push('名称相近');
    } else {
      const qBi = bigrams(noteClean);
      const rBi = bigrams(rText);
      let hits = 0;
      for (const b of qBi) if (rBi.has(b)) hits++;
      if (hits > 0 && qBi.size) {
        score += Math.min(35, hits * 14);
        tags.push('名称相近');
      }
    }
  }
  return { score, matchTag: tags.length ? tags.slice(0, 2).join(' · ') : '' };
}

function rankOrders(candidates, query = '', ctx = {}, editing = null) {
  const tokens = String(query || '').trim().toLowerCase().split(/[\s,，、]+/).filter(Boolean);
  const scored = [];
  for (const row of candidates || []) {
    const avail = links.available(row, editing);
    const base = contextScore(row, avail, ctx);
    if (!tokens.length) {
      scored.push({ row, score: base.score, matchTag: base.score >= 80 ? '智能推荐 · ' + base.matchTag : base.matchTag });
      continue;
    }
    const full = rowText(row);
    const compact = norm(full);
    let qScore = 0;
    let matchedAll = true;
    for (const tk of tokens) {
      const s = tokenScore(tk, row, avail, ctx.date, full, compact);
      if (s <= 0) { matchedAll = false; break; }
      qScore += s;
    }
    if (!matchedAll) continue;
    scored.push({ row, score: qScore * 2 + base.score, matchTag: base.matchTag });
  }
  scored.sort((a, b) => b.score - a.score || b.row.date.localeCompare(a.row.date));
  return scored;
}

module.exports = { rankOrders, matchDateToken, parseAmountToken };
