import { ownerWord } from './words.mjs';
import { isOpen, readDate } from './clock.mjs';
import { botId, hasLabel, morningMarker } from './ticket.mjs';
import { isId, isSha } from './rules.mjs';

export const changed = '候補を作ったあとに、本番（または配る版）が変わりました';

export function noticeTime(issue, ticket, comments) {
  const start = readDate(issue.created_at);
  if (!ticket.night || !Number.isFinite(start)) return start;
  let first = null;
  for (const c of comments) {
    if (c.user?.id !== botId || !c.body?.includes(morningMarker)) continue;
    const time = readDate(c.created_at);
    if (!Number.isFinite(time)) return NaN;
    if (time >= start && (first === null || time < first)) first = time;
  }
  return first;
}

export function ownerWords(issue, comments, cfg) {
  const start = readDate(issue.created_at);
  if (!Number.isFinite(start) || !isId(cfg.owner.id) || !Array.isArray(comments)) return null;
  const words = [];
  for (const c of comments) {
    if (!c.user) continue;
    const time = readDate(c.created_at);
    if (!Number.isFinite(time) || !isId(c.user.id)) return null;
    if (c.user.id !== cfg.owner.id || time < start) continue;
    if (typeof c.body !== 'string') return null;
    const word = ownerWord(c.body);
    // 止める合図は、どこから書かれても効かせる。ほかの合図は、持ち主がその場で書いた物だけを数える。
    if (word && word !== 'stop' && typeof c.direct !== 'boolean') return null;
    words.push(word === 'stop' || c.direct ? word : null);
  }
  return words;
}

export function decideRelease({ ticket, issue, comments, stopIssues, liveHead, now, cfg, noticeAt }) {
  const no = reason => ({ action: 'no', reason });
  const go = { action: 'go', reason: '出します' };
  if (!Array.isArray(stopIssues) || stopIssues.length) return no('全部止まっています');
  if (issue.state !== 'open' || !hasLabel(issue, '公開待ち')) return no('札が閉じられています');
  const words = ownerWords(issue, comments, cfg);
  if (!words || !Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())
      || (noticeAt != null && (!Number.isSafeInteger(noticeAt) || noticeAt < readDate(issue.created_at)))) {
    return no('日時か、コメントの印が読めません');
  }
  if (words.includes('stop')) return no('止めてと書かれています');
  if (!isSha(liveHead) || liveHead !== ticket.base) return no(changed);
  if (words.includes('go')) return go;
  if (ticket.red.length) return no('「出して」を待っています');
  if (noticeAt == null || !(now >= noticeAt + cfg.waitMinutes * 60_000)) return no('まだ待ち時間です');
  if (!isOpen(now, cfg)) return { action: 'later', reason: '夜なので朝まで待ちます' };
  return go;
}
