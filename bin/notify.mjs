import { direct, number, close } from '../lib/github.mjs';
import { renderTicket, parseTicket, recentTickets } from '../lib/ticket.mjs';
import { fail, validCodes } from '../lib/rules.mjs';

export async function main({ api, env, cfg, now }) {
  const { KIND: kind, SHA: sha, BASE: base, BUILD_RESULT: build } = env;
  const request = number(env.REQUEST);
  const reasons = [];
  let draft, result;
  try {
    result = JSON.parse(env.INSPECT_RESULT);
    if (!validCodes(result.fail, fail)) throw Error();
    reasons.push(...result.fail.map(k => fail[k]));
    if (!reasons.length) draft = renderTicket({ kind, sha, base, request, result, cfg, now: now() });
  } catch {
    reasons.push('検査が通りませんでした。');
  }
  if (build !== 'success' && !(kind === 'release' && build === 'skipped')) reasons.push('テストか組み立てが通りませんでした。');
  if (!reasons.length && (await api.issues('全部停止')).length) reasons.push('全部止まっています');
  if (!reasons.length) {
    // 組み立てとテストの長さは候補ごとに違うので、受け付けた順にここへ着くとは限らない。
    // 受け付けのときはまだ札が無く、上限も数えきれない。1 つずつ通るここで、両方を見直す。
    const recent = await recentTickets(api, now());
    if (recent.length >= cfg.maxTicketsPerDay) reasons.push('1 日の上限に達しました。');
    if (recent.some(row => parseTicket(row).request > request)) reasons.push('あとから受け付けた候補の札が、先に立っています。');
  }
  if (reasons.length) {
    return api.comment(request, `出せません。\n- ${reasons.join('\n- ')}\n直したら、新しい候補で札を立て直してください。`);
  }
  for (const old of await api.issues('公開待ち')) {
    await api.comment(old.number, `新しい候補 v${result.version} が来たので、この札は無効にしました。`);
    await close(api, old);
  }
  const issue = await api.create(draft);
  await api.lock(issue.number);
  const { night, red } = parseTicket(issue);
  await api.comment(request, `知らせの札を立てました: #${issue.number}`);
  if (night || !red.length) await api.dispatch(issue.number, night ? 'night' : 'wait');
}
direct(import.meta.url, main);
