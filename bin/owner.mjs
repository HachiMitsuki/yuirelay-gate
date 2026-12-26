import { direct, event, number, stopAll, currentForBack } from '../lib/github.mjs';
import { ownerWord } from '../lib/words.mjs';
import { ownerWords } from '../lib/decide.mjs';
import { botId, hasLabel, parseTicket } from '../lib/ticket.mjs';

// 届いた知らせには印が付いていないので、コメントを読み直して確かめる。読めないときも「数えない」。
async function isDirect(api, id, commentId) {
  try {
    return (await api.comments(id)).some(c => c.id === commentId && c.direct === true);
  } catch {
    return false;
  }
}

// 「再開」と書くのと同時に閉じたときのため、閉じた札に持ち主の「再開」があるかを見る。
async function hasResume(api, issue, cfg) {
  try {
    return ownerWords(issue, await api.comments(issue.number), cfg)?.includes('resume') === true;
  } catch {
    return false;
  }
}

export async function main({ api, cfg, env, payload = event(env) }) {
  const { sender, issue, action, comment } = payload;
  if (issue?.pull_request || issue?.user?.id !== botId) return;
  const stop = hasLabel(issue, '全部停止');
  // 止まりの札が閉じたときだけは、だれの名前でも見る（開け直すだけなので）。
  if (sender?.id !== cfg.owner.id && !(stop && action === 'closed')) return;
  if (!stop && !hasLabel(issue, '公開の札')) return;
  const id = number(issue.number);
  const waiting = hasLabel(issue, '公開待ち');
  let word;
  if (action === 'closed' && stop) {
    // 止まりの札は、ほかの置き場の取り込みに書いた文でも、持ち主の名前で閉じる。閉じただけでは再開しない。
    if (await hasResume(api, issue, cfg)) return api.comment(id, '再開しました。');
    await api.edit(id, { state: 'open' });
    return api.comment(id, '閉じただけでは再開しません。また受け付けるときは、ここに「再開」と書いてください。');
  }
  if (action === 'closed') {
    if (!waiting) return;
    word = 'stop';
  } else if (action === 'created' && comment?.user?.id === cfg.owner.id) {
    word = ownerWord(comment.body);
    if (word && word !== 'stop' && !await isDirect(api, id, comment.id)) {
      return api.comment(id, 'この言葉は数えませんでした（メールの返信・あとから直したコメント・GitHub の不調で確かめられなかった、のどれかです）。「出して」「再開」「戻して」は、GitHub のアプリかブラウザで、新しいコメントとして書いてください。');
    }
  } else return;
  switch (word) {
    case 'stop':
      await stopAll(api);
      if (action === 'closed') await api.edit(id, { labels: ['公開の札'] });
      return;
    case 'resume':
      for (const row of await api.issues('全部停止')) {
        await api.edit(row.number, { state: 'closed' });
        await api.comment(row.number, '再開しました。');
      }
      return;
    case 'go':
      if ((await api.issues('全部停止')).length) return api.comment(id, 'いまは全部止まっています。先に「再開」と書いてください。');
      if (issue.state !== 'open' || !waiting) return api.comment(id, 'この札はもう閉じています。');
      parseTicket(issue);
      return api.dispatch(id, 'now');
    case 'back': {
      if (!hasLabel(issue, '公開済み') || hasLabel(issue, '戻した')) {
        return api.comment(id, 'この札からは戻せません（まだ出ていないか、もう戻した版です）。');
      }
      const ticket = parseTicket(issue);
      if (ticket.kind === 'release') return api.comment(id, '配った版は、自動では戻せません。');
      if (!await currentForBack(api, cfg, id, ticket.sha)) return;
      await stopAll(api);
      return api.dispatch(id, 'back');
    }
    default:
      return api.comment(id, '使える言葉は「止めて」「出して」「再開」「戻して」です。');
  }
}
direct(import.meta.url, main);
