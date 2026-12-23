import { isDeepStrictEqual } from 'node:util';
import { direct, number, baseHead, close, stopAll } from '../lib/github.mjs';
import { withBare, fetchPair, head, tag } from '../lib/git.mjs';
import { parseTicket, record } from '../lib/ticket.mjs';
import { decideRelease, noticeTime, changed } from '../lib/decide.mjs';
import { mdhm } from '../lib/clock.mjs';
import { inspect } from '../lib/inspect.mjs';
import { verifyLive } from '../lib/verify.mjs';

async function ready({ api, cfg, now, log = console.log }, id, previous) {
  const issue = await api.issue(id);
  const ticket = parseTicket(issue);
  if (previous && !isDeepStrictEqual(ticket, previous)) throw Error('札が変わりました');
  const comments = await api.comments(id);
  const liveHead = await baseHead(api, cfg, ticket.kind);
  const stopIssues = await api.issues('全部停止');
  const decision = decideRelease({ ticket, issue, comments, stopIssues, liveHead, now: now(), cfg,
    noticeAt: noticeTime(issue, ticket, comments) });
  if (decision.action === 'go') return ticket;
  log(decision.reason);
  if (decision.reason === changed) {
    await api.comment(id, changed);
    await close(api, issue);
  } else if (decision.action === 'later') {
    const body = issue.body.slice(0, -record(ticket).length) + record({ ...ticket, night: true });
    await api.edit(id, { body });
    await api.dispatch(id, 'night');
  }
  return null;
}

async function failed(deps, git, id, ticket) {
  const { api, cfg, env } = deps;
  const errors = [];
  async function attempt(name, action) {
    try {
      await action();
      return true;
    } catch {
      errors.push(name);
      return false;
    }
  }

  // GitHub の障害で復旧、停止、通知のすべてが途切れないようにする。
  let reverted = false;
  if (!ticket.red.includes('db-change')) {
    reverted = await attempt('復旧', async () => {
      if (await api.head(cfg.liveRepo, 'next') !== ticket.sha) throw Error('本番が変わりました');
      const revert = git.commitTree(git.tree(ticket.base), [ticket.sha], 'v' + ticket.baseVersion);
      git.push(cfg.liveRepo, [revert + ':' + head('next')], env.LIVE_KEY, env.RUNNER_TEMP);
    });
  }
  await attempt('全部停止', () => stopAll(api));
  const message = reverted ? '前の版に戻しました' : '自動では戻せません';
  await attempt('通知', () => api.comment(id, `@${cfg.owner.login} 本番の確認ができませんでした。${message}`));
  const labels = ['公開の札', '公開済み'];
  if (reverted) labels.push('戻した');
  await attempt('札の更新', () => api.edit(id, { state: 'closed', labels }));
  const detail = errors.length ? `（${errors.join('・')}にも失敗しました）` : '';
  throw Error('本番の確認ができませんでした。' + detail);
}

export async function main(deps) {
  const { api, cfg, env, now } = deps;
  const id = number(env.TICKET);
  const ticket = await ready(deps, id);
  if (!ticket) return;
  const { sha, base, kind, version } = ticket;
  return withBare(deps, async git => {
    fetchPair(git, cfg, ticket);
    // 札に赤が抜けている場合にも、鍵を使う前に止める。
    const result = inspect({ git, cfg, sha, base, kind });
    if (result.fail.length || version !== result.version || ticket.baseVersion !== result.baseVersion
      || !isDeepStrictEqual(ticket.red, result.red) || !isDeepStrictEqual(ticket.caution, result.caution)) {
      throw Error('検査と札の記録が違います');
    }
    if (kind === 'release') {
      const live = await api.head(cfg.liveRepo, 'next');
      if (git.fetch(cfg.liveRepo, live) !== live || !git.ancestor(sha, live)) throw Error('本番にない候補です');
      if (await api.tagged(version)) {
        await api.comment(id, `この版（v${version}）は、もう配ってあります`);
        return close(api, { number: id });
      }
      const merge = git.commitTree(git.tree(sha), [base, sha], 'v' + version);
      if (!await ready(deps, id, ticket)) return;
      git.push(cfg.publicRepo, [merge + ':' + head('release'), merge + ':' + tag(version)], env.PUBLIC_KEY, env.RUNNER_TEMP);
      await api.comment(id, `配りました（${mdhm(now())}）。release と タグ v${version} を進めました。`);
    } else {
      const refs = [sha + ':' + head('next')];
      if (!await ready(deps, id, ticket)) return;
      git.push(cfg.liveRepo, refs, env.LIVE_KEY, env.RUNNER_TEMP);
      try {
        await api.edit(id, { labels: ['公開の札', '公開済み'] });
      } catch {
        // 最後に閉じるときに同じ印を付け直す。先に本番の確認を進める。
      }
      const verification = await verifyLive({ ...deps, sha, version }).catch(() => null);
      if (verification?.ok !== true) return failed(deps, git, id, ticket);
      try {
        git.push(cfg.publicRepo, refs, env.PUBLIC_KEY, env.RUNNER_TEMP);
      } catch {
        await api.comment(id, '公開用の next を進められませんでした');
      }
      await api.comment(id, `出ました（${mdhm(now())}）。\n- ${verification.notes.join('\n- ')}\n\n前の版に戻すとき: この札に「戻して」と書く。`);
    }
    await close(api, { number: id }, '公開済み');
  });
}
direct(import.meta.url, main);
