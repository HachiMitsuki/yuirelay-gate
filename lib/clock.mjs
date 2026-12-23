const minute = 60_000;
const day = 1440 * minute;

function jst(ms) {
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) throw Error('日時が読めません');
  return new Date(ms + 9 * 60 * minute);
}

export function plan(nowMs, cfg) {
  const date = jst(nowMs);
  const outAt = nowMs + cfg.waitMinutes * minute;
  const elapsed = ((date.getTime() % day) + day) % day;
  if (date.getUTCHours() >= cfg.openFromHour && elapsed + cfg.waitMinutes * minute <= day) {
    return { mode: 'wait', outAt };
  }
  return { mode: 'night', outAt: null };
}

export function isOpen(nowMs, cfg) {
  const date = jst(nowMs);
  const hour = date.getUTCHours();
  return hour >= cfg.openFromHour || (hour === 0 && date.getUTCMinutes() <= 15);
}

export function hhmm(ms) {
  const date = jst(ms);
  return `${date.getUTCHours()}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

export function mdhm(ms) {
  const date = jst(ms);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${hhmm(ms)}`;
}

// Date.parse は実在しない日を翌月へ繰り上げるため、往復で確かめる。
export function readDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z') ? ms : NaN;
}
