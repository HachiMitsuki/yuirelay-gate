import { direct, event, number, baseHead } from '../lib/github.mjs';
import { recentTickets } from '../lib/ticket.mjs';
import { isId } from '../lib/rules.mjs';

export async function main({ api, env, cfg, now, output, payload = event(env) }) {
  const issue = payload.issue;
  const id = issue?.user?.id;
  if (!isId(id) || (id !== cfg.owner.id && id !== cfg.ai.id) || issue.pull_request) return output({ ok: false });
  const request = number(issue.number);
  let decision;
  try {
    decision = await screen(issue, request, api, cfg, now);
    await api.comment(request, decision.body);
  } finally {
    try { await api.edit(request, { state: 'closed' }); }
    finally { await api.lock(request); }
  }
  return output(decision.values);
}

async function screen(issue, request, api, cfg, now) {
  const answer = (body, values = { ok: false }) => ({ body, values });
  const match = typeof issue.title === 'string' && /^(出したい|配りたい) ([0-9a-f]{40})$/.exec(issue.title);
  if (!match) return answer('題の形が違います。');
  const [, word, sha] = match;
  const kind = word === '出したい' ? 'next' : 'release';
  if ((await api.issues('全部停止')).length) return answer('いまは全部止まっています。持ち主が「再開」と書くまで受け付けません。');
  if ((await recentTickets(api, now())).length >= cfg.maxTicketsPerDay) return answer('1 日の上限に達しました。');
  if (kind === 'next' && !await api.published(sha)) return answer('候補が publish/ の枝の先頭にありません。');
  if (kind === 'release' && await api.head(cfg.liveRepo, 'next') !== sha) return answer('配れるのは、いま本番に出ている版だけです。');
  const base = await baseHead(api, cfg, kind);
  return answer('受け付けました。検査の結果は、ここに続けて書きます。', { ok: true, kind, sha, base, request });
}
direct(import.meta.url, main);
