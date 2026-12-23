import { direct, number } from '../lib/github.mjs';
import { parseTicket, hasLabel, morningMarker, ticketTitle } from '../lib/ticket.mjs';
import { noticeTime } from '../lib/decide.mjs';
import { plan, mdhm } from '../lib/clock.mjs';

export async function main({ api, env, cfg, now }) {
  const id = number(env.TICKET);
  const issue = await api.issue(id);
  if (issue.state !== 'open' || !hasLabel(issue, '公開待ち') || (await api.issues('全部停止')).length) return;
  const ticket = parseTicket(issue);
  if (!ticket.night) return;
  const previous = noticeTime(issue, ticket, await api.comments(id));
  if (Number.isNaN(previous)) throw Error('日時が読めません');
  if (previous !== null) return;
  const { mode, outAt } = plan(now(), cfg);
  if (mode === 'night') return api.dispatch(id, 'night');
  await api.edit(id, { title: ticketTitle(ticket, outAt, cfg), assignees: [cfg.owner.login] });
  const message = ticket.red.length ? '「出して」と書くまで出ません。'
    : `何もしなければ、${mdhm(outAt)} ごろに v${ticket.version} を本番へ出します。止めるときは、この札を閉じてください。`;
  await api.comment(id, `@${cfg.owner.login} おはようございます。${message}\n${morningMarker}`);
  if (!ticket.red.length) await api.dispatch(id, 'wait');
}
direct(import.meta.url, main);
