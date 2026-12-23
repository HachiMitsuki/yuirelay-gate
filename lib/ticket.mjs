import { categoryNames, caution, red, validCodes, isVersion, isSha, isId } from './rules.mjs';
import { hhmm, mdhm, plan, readDate } from './clock.mjs';

export const botId = 41898282;
export const morningMarker = '<!-- yuirelay-gate-morning -->';
export const labels = ['公開の札', '公開待ち', '公開済み', '戻した', '全部停止'];
export const hasLabel = (issue, label) => Array.isArray(issue.labels)
  && issue.labels.some(item => (typeof item === 'string' ? item : item?.name) === label);

function validate(t) {
  if (t?.v !== 1 || !['next', 'release'].includes(t.kind) || !isSha(t.sha) || !isSha(t.base)
      || !isVersion(t.version) || !isVersion(t.baseVersion) || typeof t.night !== 'boolean'
      || !isId(t.request) || !validCodes(t.red, red) || !validCodes(t.caution, caution)
      || (t.kind === 'release') !== t.red.includes('distribute') || Object.keys(t).length !== 10) {
    throw Error('札の記録が読めません');
  }
  return t;
}

export function record(ticket) {
  const json = JSON.stringify(validate(ticket)).replaceAll('--', '\\u002d\\u002d');
  return `<!-- yuirelay-gate ${json} -->`;
}

export function parseTicket(issue) {
  if (issue?.user?.id !== botId || issue.pull_request || !hasLabel(issue, '公開の札')
      || typeof issue.body !== 'string' || issue.body.split('<!-- yuirelay-gate').length !== 2) {
    throw Error('出す係の札ではありません');
  }
  const line = issue.body.split(/\r?\n/).at(-1);
  const match = /^<!-- yuirelay-gate (\{.*\}) -->$/.exec(line);
  if (!match) throw Error('札の記録がありません');
  const ticket = JSON.parse(match[1]);
  if (record(ticket) !== line) throw Error('札の記録が違います');
  return ticket;
}

// この 24 時間に立てた知らせの札（閉じた札も数える）。
export async function recentTickets(api, now) {
  return (await api.issues('公開の札', 'all')).filter(row => {
    const created = readDate(row.created_at);
    if (!Number.isFinite(created)) throw Error('日時が読めません');
    return created >= now - 86400000;
  });
}

export function ticketTitle(ticket, outAt, cfg) {
  const prefix = ticket.kind === 'release' ? '配る版 ' : '';
  const version = `${prefix}v${ticket.version}`;
  if (ticket.red.length) return `${version} は「出して」と書くまで出ません`;
  return outAt === null ? `${version} は朝 ${cfg.openFromHour} 時のあとに出します`
    : `${version} を ${hhmm(outAt)} に出します`;
}

export function renderTicket({ kind, sha, base, request, result, cfg, now }) {
  const { outAt } = plan(now, cfg);
  const night = outAt === null;
  const { version, baseVersion, red: risks, caution: warnings, counts, files } = result;
  const ticket = validate({ v: 1, kind, sha, base, version, baseVersion, red: risks, caution: warnings, night, request });
  if (!Array.isArray(result.fail) || result.fail.length || !Number.isSafeInteger(files) || files < 0
      || !counts || Array.isArray(counts) || typeof counts !== 'object'
      || Object.keys(counts).some(k => !categoryNames.includes(k) || !isId(counts[k]))
      || Object.values(counts).reduce((n, x) => n + x, 0) !== files) throw Error('検査結果が読めません');

  const lines = [];
  if (!night) lines.push(`@${cfg.owner.login}`);
  if (risks.length) {
    lines.push('**戻しにくい物が入っているので、自動では出ません。** 入っている物: ' + risks.map(k => red[k]).join('・'),
      '', '- 出す: 「出して」と書く', '- やめる: この札を閉じる。公開が全部止まります');
  } else {
    lines.push(night
      ? `**朝 ${cfg.openFromHour} 時のあとに、もう一度知らせてから ${cfg.waitMinutes} 分待って出します。**`
      : `**何もしなければ、${mdhm(outAt)} ごろに本番へ出ます。**`,
    '', '- 止める: この札を閉じる（または「止めて」と書く）。公開が全部止まります', '- 待たずに出す: 「出して」と書く');
  }
  const groups = categoryNames.filter(k => Object.hasOwn(counts, k)).map(k => `${k} ${counts[k]}`);
  lines.push('', '| | |', '| --- | --- |', `| 版 | v${baseVersion} → v${version} |`,
    `| 変わったファイル | ${files} 個（${groups.join('・')}） |`, '| 機械の検査 | すべて通りました |',
    `| 気をつけて見る所 | ${warnings.map(k => caution[k]).join('・') || 'なし'} |`);
  if (warnings.length) lines.push('', '中身を見てから決めてください');
  lines.push('', `[変わった所を全部見る](https://github.com/${cfg.publicRepo}/compare/${base}...${sha})`, '',
    '**頼んだ覚えの無い版なら、止めてください。** この文は出す係が書いています。AI が書いた説明は入っていません。',
    record(ticket));
  return { title: ticketTitle(ticket, outAt, cfg), body: lines.join('\n'),
    labels: ['公開の札', '公開待ち'], assignees: night ? [] : [cfg.owner.login] };
}
