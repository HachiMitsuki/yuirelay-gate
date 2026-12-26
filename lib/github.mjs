import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { isId, requireSha } from './rules.mjs';
import { reasonLine } from './git.mjs';
import { labels, hasLabel, botId } from './ticket.mjs';

export const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));

export function number(value) {
  if (!isId(Number(value)) || String(Number(value)) !== String(value)) throw Error('札の番号が違います');
  return Number(value);
}

export function output(env, values) {
  for (const [name, value] of Object.entries(values)) {
    if (/[\r\n]/.test(String(value))) throw Error('出力が読めません');
    appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}

export function event(env) {
  return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
}

export function direct(url, main) {
  if (!process.argv[1] || pathToFileURL(process.argv[1]).href !== url) return;
  const env = process.env;
  Promise.resolve().then(() => main({
    env, cfg: config, api: github({ cfg: config, env, fetch }), now: Date.now, fetch, sleep,
    output: values => output(env, values), log: console.log,
  })).catch(error => {
    console.error('処理に失敗しました。札と検査の結果を確認してください。', reasonLine(error));
    process.exitCode = 1;
  });
}

export function github({ cfg, env, fetch }) {
  const gate = '/repos/' + cfg.gateRepo;
  const issues = gate + '/issues';
  const path = id => issues + '/' + number(id);
  async function request(route, method = 'GET', body, missing = false) {
    if (env.GITHUB_REPOSITORY !== cfg.gateRepo || !env.GITHUB_TOKEN
      || (method !== 'GET' && route !== '/graphql' && !route.startsWith(gate + '/'))) throw Error('出す係を確認できません');
    const send = authenticated => fetch('https://api.github.com' + route, {
      redirect: 'error', signal: AbortSignal.timeout(30000), method,
      headers: { ...(authenticated ? { authorization: 'Bearer ' + env.GITHUB_TOKEN } : {}), accept: 'application/vnd.github+json',
        'content-type': 'application/json', 'x-github-api-version': '2022-11-28' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let response = await send(true);
    if (method === 'GET' && !route.startsWith(gate + '/') && [401, 403, 404].includes(response.status)) {
      response = await send(false);
    }
    if (missing && response.status === 404) return null;
    if (!response.ok) throw Error('GitHub に接続できません');
    if (response.status === 204 || response.status === 205) return;
    return response.json();
  }
  async function list(route, key) {
    const all = [];
    for (let page = 1; ; page++) {
      const data = await request(route + (route.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const items = key ? data[key] : data;
      if (!Array.isArray(items)) throw Error('一覧が読めません');
      all.push(...items);
      if (items.length < 100) {
        if (key && data.total_count !== all.length) throw Error('一覧が足りません');
        return all;
      }
    }
  }
  // 持ち主のコメントに direct（持ち主がその場で書いた物か）を付ける。
  // 知らせのメールに返信しても持ち主の名前のコメントになるが、一覧の返事にはその印が無いので、別に聞く。
  // 印が 1 つでも読めなければ失敗にする（合図を数えられないまま先へ進まない）。
  async function markDirect(rows) {
    const own = rows.filter(c => c.user?.id === cfg.owner.id);
    for (let i = 0; i < own.length; i += 100) {
      const part = own.slice(i, i + 100);
      const { data, errors } = await request('/graphql', 'POST', {
        query: 'query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{id createdViaEmail lastEditedAt}}}',
        variables: { ids: part.map(c => c.node_id) },
      });
      if (errors || data?.nodes?.length !== part.length) throw Error('コメントの印が読めません');
      part.forEach((c, n) => {
        const mark = data.nodes[n];
        if (!mark || typeof c.node_id !== 'string' || mark.id !== c.node_id || typeof mark.createdViaEmail !== 'boolean'
          || (mark.lastEditedAt !== null && typeof mark.lastEditedAt !== 'string')) throw Error('コメントの印が読めません');
        c.direct = !mark.createdViaEmail && mark.lastEditedAt === null && c.performed_via_github_app === null;
      });
    }
    return rows;
  }
  async function ensureLabels(names) {
    for (const name of names) {
      if (!labels.includes(name)) throw Error('札の種類が違います');
      if (!await request(gate + '/labels/' + encodeURIComponent(name), 'GET', undefined, true)) {
        await request(gate + '/labels', 'POST', { name });
      }
    }
  }
  return {
    issue: id => request(path(id)),
    async comments(id) {
      const rows = await list(path(id) + '/comments');
      if (new Set(rows.map(c => c.id)).size !== rows.length || rows.some(c => !isId(c.id))) {
        throw Error('コメントの一覧が読めません');
      }
      return markDirect(rows);
    },
    async issues(label, state = 'open') {
      const rows = await list(`${issues}?state=${state}&labels=${encodeURIComponent(label)}`);
      if (!rows.every(row => isId(row.number) && hasLabel(row, label)
        && (state === 'all' || row.state === state))) throw Error('札の一覧が読めません');
      return rows.filter(row => !row.pull_request);
    },
    async create(values) {
      await ensureLabels(values.labels);
      const issue = await request(issues, 'POST', values);
      if (issue.user?.id !== botId || !isId(issue.number) || !values.labels.every(l => hasLabel(issue, l))) {
        throw Error('札を確認できません');
      }
      return issue;
    },
    async edit(id, values) {
      if (values.labels) await ensureLabels(values.labels);
      return request(path(id), 'PATCH', values);
    },
    lock: id => request(path(id) + '/lock', 'PUT'),
    comment: (id, body) => request(path(id) + '/comments', 'POST', { body }),
    dispatch(id, mode) {
      const ticket = String(number(id));
      const name = mode === 'back' ? 'back' : 'release';
      return request(`${gate}/actions/workflows/${name}.yml/dispatches`, 'POST',
        { ref: 'main', inputs: mode === 'back' ? { ticket } : { ticket, mode } });
    },
    async head(repo, branch) {
      const ref = await request(`/repos/${repo}/git/ref/heads/${branch}`);
      if (ref.ref !== 'refs/heads/' + branch || ref.object.type !== 'commit') throw Error('枝が違います');
      return requireSha(ref.object.sha);
    },
    async published(sha) {
      const refs = await request(`/repos/${cfg.publicRepo}/git/matching-refs/heads/publish/`);
      return refs.some(ref => ref.ref.startsWith('refs/heads/publish/') && ref.object.type === 'commit' && ref.object.sha === sha);
    },
    async tagged(version) {
      const ref = 'refs/tags/v' + version;
      const refs = await request(`/repos/${cfg.publicRepo}/git/matching-refs/tags/v${version}`);
      if (!refs.every(row => typeof row.ref === 'string' && row.ref.startsWith(ref))) throw Error('タグが読めません');
      return refs.some(row => row.ref === ref);
    },
    checks: sha => list(`/repos/${cfg.liveRepo}/commits/${requireSha(sha)}/check-runs`, 'check_runs'),
  };
}

export function baseHead(api, cfg, kind) {
  return kind === 'next' ? api.head(cfg.liveRepo, 'next') : api.head(cfg.publicRepo, 'release');
}

export function close(api, issue, label) {
  const next = ['公開の札'];
  if (label) next.push(label);
  return api.edit(issue.number, { state: 'closed', labels: next });
}

export async function currentForBack(api, cfg, id, sha) {
  if (await api.head(cfg.liveRepo, 'next') === sha) return true;
  await api.comment(id, 'いま本番に出ているのは、この版ではありません。いちばん新しい「出ました」の札に書いてください。');
  return false;
}

export async function stopAll(api) {
  if (!(await api.issues('全部停止')).length) {
    const issue = await api.create({ title: 'いま、公開は全部止まっています', labels: ['全部停止'],
      body: '「再開」と書くと、また受け付けます（この札を閉じただけでは再開しません）。止めた候補は自動では出ません（出すなら AI に作り直しを頼んでください）。' });
    await api.lock(issue.number);
  }
  for (const issue of await api.issues('公開待ち')) await close(api, issue);
}
