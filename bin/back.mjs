import { direct, number, stopAll, currentForBack } from '../lib/github.mjs';
import { parseTicket, hasLabel } from '../lib/ticket.mjs';
import { ownerWords } from '../lib/decide.mjs';
import { mdhm } from '../lib/clock.mjs';
import { head, withBare } from '../lib/git.mjs';
import { verifyLive } from '../lib/verify.mjs';

export async function main(deps) {
  const { api, env, cfg, now } = deps;
  const id = number(env.TICKET);
  const issue = await api.issue(id);
  if (!hasLabel(issue, '公開済み') || hasLabel(issue, '戻した')) return;
  const { kind, sha, base, baseVersion, red } = parseTicket(issue);
  if (kind !== 'next' || !ownerWords(issue, await api.comments(id), cfg)?.includes('back')) return;
  if (!await currentForBack(api, cfg, id, sha)) return;
  await stopAll(api);
  if (red.includes('db-change')) {
    return api.comment(id, 'データベースの形を変える更新が入っているので、自動では戻せません。AI に相談してください。');
  }
  return withBare(deps, async git => {
    if (git.fetch(cfg.liveRepo, sha) !== sha) throw Error('本番の履歴が違います');
    const parents = git.parents(sha);
    if (parents.length !== 1 || parents[0] !== base) throw Error('戻す先が違います');
    const revert = git.commitTree(git.tree(base), [sha], 'v' + baseVersion);
    if (!(await api.issues('全部停止')).length || !await currentForBack(api, cfg, id, sha)) return;
    const refs = [revert + ':' + head('next')];
    git.push(cfg.liveRepo, refs, env.LIVE_KEY, env.RUNNER_TEMP);
    try {
      git.push(cfg.publicRepo, refs, env.PUBLIC_KEY, env.RUNNER_TEMP);
    } catch {
      await api.comment(id, '公開用の next を進められませんでした');
    }
    const verification = await verifyLive({ ...deps, sha: revert, version: baseVersion });
    if (!verification.ok) return api.comment(id, `@${cfg.owner.login} 本番の確認ができませんでした。公開は全部止まっています。`);
    await api.comment(id, `戻しました（${mdhm(now())}）。本番は v${baseVersion} です。公開は全部止まっています。「再開」と書くと、また受け付けます。`);
    await api.edit(id, { labels: ['公開の札', '公開済み', '戻した'] });
  });
}
direct(import.meta.url, main);
