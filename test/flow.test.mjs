import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { repository, run, head, tag } from '../lib/git.mjs';
import { bundle } from '../lib/inspect.mjs';
import { config as cfg } from '../lib/github.mjs';
import { botId, hasLabel } from '../lib/ticket.mjs';
import { bundlePath } from '../lib/rules.mjs';
import { main as intake } from '../bin/intake.mjs';
import { main as inspect } from '../bin/inspect.mjs';
import { main as notify } from '../bin/notify.mjs';
import { main as release } from '../bin/release.mjs';
import { main as back } from '../bin/back.mjs';
import { main as owner } from '../bin/owner.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const marker = 'NEVER_SHOW_ON_TICKET';
const next = head('next'), dist = head('release');
const day = Date.parse('2026-12-22T09:00:00Z');
const night = Date.parse('2026-12-22T16:00:00Z'); // 日本時間の 1:00
const bot = { id: botId };

function commit(repo, version, parent, db = false) {
  const tree = new Map();
  function file(name, data) { tree.set(name, { data: Buffer.from(data), mode: '100644' }); }
  file('package.json', JSON.stringify({ version }));
  if (parent) {
    file('CHANGELOG.md', marker);
    file('src/client/日本語-' + marker + '.js', 'test');
  }
  if (db) file('migrations/1.sql', 'DROP TABLE t;');
  file(bundlePath, bundle(tree));
  const entries = [];
  for (const [name, { data }] of tree) {
    const id = repo.git(['hash-object', '-w', '--stdin'], { input: data }).toString().trim();
    entries.push(`100644 ${id}\t${name}\0`);
  }
  repo.git(['read-tree', '--empty']);
  repo.git(['update-index', '-z', '--index-info'], { input: entries.join('') });
  return repo.commitTree(repo.text('write-tree'), parent ? [parent] : [], marker);
}

function repos(t, db) {
  const temp = mkdtempSync(join(root, 'bare-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const pubPath = join(temp, 'public'), livePath = join(temp, 'live');
  mkdirSync(pubPath);
  mkdirSync(livePath);
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '' };
  const pub = repository(pubPath, { env });
  pub.init();
  const live = repository(livePath, { env: { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(pubPath, 'objects') } });
  live.init();
  const base = commit(pub, '1.0.0');
  const sha = commit(pub, '1.1.0', base, db);
  for (const repo of [live, pub]) repo.git(['update-ref', next, base]);
  pub.git(['update-ref', dist, base]);
  const pushes = [];
  // 送信は禁止のため、同じ参照を一時リポジトリ内の取引で更新する。
  const runner = (cmd, args, options) => {
    if (args.includes('fetch')) {
      const source = args.at(-2).includes(cfg.liveRepo) ? livePath : pubPath;
      return run(cmd, [...args.slice(0, -2), source, args.at(-1)], options);
    }
    if (!args.includes('push')) return run(cmd, args, options);
    const remote = args.find(s => s.startsWith('git@'));
    const repo = remote.includes(cfg.liveRepo) ? live : pub;
    const refs = args.slice(args.indexOf(remote) + 1);
    assert.equal(args.includes('--atomic'), refs.length === 2);
    assert.match(options.env.GIT_SSH_COMMAND, /StrictHostKeyChecking=yes/);
    assert.ok(!args.includes('fixture'));
    pushes.push(remote);
    const updates = refs.map(spec => {
      const [id, ref] = spec.split(':');
      if (ref.startsWith('refs/tags/')) return `create ${ref} ${id}\n`;
      const prior = repo.resolve(ref);
      assert.ok(pub.ancestor(prior, id));
      return `update ${ref} ${id} ${prior}\n`;
    });
    return repo.git(['update-ref', '--stdin'], { input: updates.join('') });
  };
  const git = repository(pubPath, { runner, env });
  return { git, pub, live, temp, base, sha, pushes };
}

function fakePages(version) {
  return async (url, options) => {
    assert.equal(options.redirect, 'error');
    const { origin, pathname } = new URL(url);
    assert.ok(cfg.sites.includes(origin));
    if (pathname === '/') return new Response('<script src="https://invalid.example/assets/a.js"></script><script type="module" src="/assets/main.js"></script>',
      { headers: { 'content-security-policy': "default-src 'self'; frame-ancestors 'none';" } });
    if (pathname === '/assets/main.js') return new Response('"' + version + '"');
    if (pathname === '/mcp') {
      assert.equal(options.method, 'POST');
      assert.equal(JSON.parse(options.body).method, 'tools/list');
    }
    return new Response('', { status: pathname === '/api/auth/config' ? 200 : 401 });
  };
}

async function setup(t, db = false, start = day) {
  const r = repos(t, db);
  let time = start;
  const issues = [], comments = [], actions = [];
  const date = () => new Date(time).toISOString();
  function create(fields, user = bot) {
    const issue = { number: issues.length + 1, user, created_at: date(), labels: [], state: 'open', ...fields };
    issues.push(issue);
    return issue;
  }
  function comment(issue, body, user = bot, direct = true) {
    comments.push({ id: comments.length + 1, issue, user, body, direct, created_at: date() });
  }
  const api = {
    issue: id => structuredClone(issues[id - 1]),
    issues: (label, state = 'open') => issues.filter(i => hasLabel(i, label) && (state === 'all' || i.state === state)),
    comments: id => comments.filter(c => c.issue === id),
    edit: (id, data) => Object.assign(issues[id - 1], data),
    lock: id => { issues[id - 1].locked = true; },
    comment, create, published: sha => sha === r.sha,
    head: (repo, branch) => (repo === cfg.liveRepo ? r.live : r.pub).resolve(head(branch)),
    dispatch: (id, mode) => actions.push([id, mode]),
    tagged: () => false,
    checks: () => cfg.cloudflare.checks.map(name => ({ name, app: { id: cfg.cloudflare.appId }, status: 'completed', conclusion: 'success' })),
  };
  const env = { RUNNER_TEMP: r.temp, LIVE_KEY: 'fixture', PUBLIC_KEY: 'fixture', BUILD_RESULT: 'success' };
  const deps = { api, cfg, env, now: () => time, sleep: async () => {}, log: () => {}, git: r.git, fetch: fakePages('1.1.0') };
  async function request(kind) {
    const issue = create({ title: (kind === 'next' ? '出したい ' : '配りたい ') + r.sha }, cfg.owner);
    await intake({ ...deps, payload: { issue }, output: result => {
      assert.equal(result.ok, true);
      Object.assign(env, { KIND: result.kind, BASE: result.base, SHA: result.sha, REQUEST: String(result.request) });
    } });
    assert.ok(issue.locked && issue.state === 'closed');
    await inspect({ ...deps, output: data => { env.INSPECT_RESULT = data.result; } });
    await notify(deps);
    const [ticket] = api.issues('公開待ち');
    assert.ok(ticket?.locked);
    assert.ok(!(ticket.title + ticket.body).includes(marker));
    env.TICKET = String(ticket.number);
    time += 1800000;
    return ticket;
  }
  const ticket = await request('next');
  return { ...r, deps, ticket, request, actions, comments, api };
}

test('札に候補の文字を入れず30分後に両方の next を進め、持ち主の「戻して」で戻す', async t => {
  const { deps, api, ticket, base, sha, pub, live, actions, temp } = await setup(t);
  assert.deepEqual(actions, [[ticket.number, 'wait']]);
  await release({ ...deps, now: () => day + 1799999 });
  assert.equal(live.resolve(next), base);
  await release(deps);
  for (const repo of [pub, live]) assert.equal(repo.resolve(next), sha);
  assert.ok(hasLabel(ticket, '公開済み'));
  await back(deps);
  assert.equal(live.resolve(next), sha);
  api.comment(ticket.number, '戻して', cfg.owner);
  await owner({ ...deps, payload: { sender: cfg.owner, issue: ticket, action: 'created', comment: api.comments(ticket.number).at(-1) } });
  assert.deepEqual(actions.at(-1), [ticket.number, 'back']);
  await back({ ...deps, fetch: fakePages('1.0.0') });
  const reverted = live.resolve(next);
  assert.equal(pub.resolve(next), reverted);
  assert.deepEqual(live.parents(reverted), [sha]);
  assert.equal(live.tree(reverted), live.tree(base));
  assert.ok(hasLabel(ticket, '戻した'));
  assert.deepEqual(readdirSync(temp).sort(), ['live', 'public']);
});
test('直前に持ち主が止めた札は動かない', async t => {
  const { deps, api, base, live, pushes } = await setup(t);
  let calls = 0;
  api.comments = () => ++calls === 1 ? [] : [{ body: '止めて', user: cfg.owner, created_at: new Date(day).toISOString() }];
  await release(deps);
  assert.equal(calls, 2);
  assert.deepEqual(pushes, []);
  assert.equal(live.resolve(next), base);
});
test('夜の札は 30 分たっても出ず、AI 用アカウントの「出して」でも出ず、持ち主の「出して」ですぐ出る', async t => {
  const { deps, api, ticket, base, sha, pub, live, actions, pushes } = await setup(t, false, night);
  const say = async (user, body) => {
    api.comment(ticket.number, body, user);
    await owner({ ...deps, payload: { sender: user, issue: ticket, action: 'created', comment: api.comments(ticket.number).at(-1) } });
  };
  // 夜は、呼び出しの付かない札が立ち、朝まで待つ形で回る。
  assert.deepEqual(actions, [[ticket.number, 'night']]);
  assert.ok(!ticket.body.includes('@') && !ticket.assignees?.length);
  await release(deps);
  await say({ id: cfg.ai.id || 9 }, '出して'); // 開発用の設定では番号が空なので、別人の番号で試す
  await release(deps);
  assert.equal(actions.length, 1);
  assert.deepEqual(pushes, []);
  assert.equal(live.resolve(next), base);
  await say(cfg.owner, '出して');
  assert.deepEqual(actions.at(-1), [ticket.number, 'now']);
  await release(deps);
  for (const repo of [pub, live]) assert.equal(repo.resolve(next), sha);
  assert.ok(hasLabel(ticket, '公開済み'));
});
for (const [name, direct] of [['メールの返信', false], ['印の読めない', undefined]]) {
  test(name + '「出して」「再開」「戻して」は、持ち主の名前でも効かない。「止めて」は効く', async t => {
    const { deps, api, ticket, base, sha, live, actions, pushes } = await setup(t, true);
    const say = async (issue, body, mark) => {
      api.comment(issue.number, body, cfg.owner);
      const comment = api.comments(issue.number).at(-1);
      comment.direct = mark;
      await owner({ ...deps, payload: { sender: cfg.owner, issue, action: 'created', comment: { ...comment, direct: undefined } } });
      return api.comments(issue.number).at(-1).body;
    };
    // 「出して」を待つ札（表を変える候補）は、30 分たっても、数えない「出して」があっても出ない。
    assert.match(await say(ticket, '出して', direct), /数えませんでした/);
    await release(deps);
    assert.deepEqual(actions, []);
    assert.deepEqual(pushes, []);
    assert.equal(live.resolve(next), base);
    // 止めるのはどこからでも効き、数えない「再開」では解けない。
    await say(ticket, '止めて', direct);
    const [stop] = api.issues('全部停止');
    assert.match(await say(stop, '再開', direct), /数えませんでした/);
    assert.equal(stop.state, 'open');
    await say(stop, '再開', true);
    assert.equal(stop.state, 'closed');
    // もう出ている版も、数えない「戻して」では戻らない。
    live.git(['update-ref', next, sha, base]);
    ticket.labels = ['公開の札', '公開済み'];
    assert.match(await say(ticket, '戻して', direct), /数えませんでした/);
    await back(deps);
    assert.deepEqual(actions, []);
    assert.deepEqual(pushes, []);
    assert.equal(live.resolve(next), sha);
    assert.equal(api.issues('全部停止').length, 0);
  });
}
test('止まりの札は、閉じただけでは再開しない。「再開」と書いて閉じたときは開け直さない', async t => {
  const { deps, api, ticket } = await setup(t);
  const send = (issue, action, comment) => owner({ ...deps, payload: { sender: cfg.owner, issue, action, comment } });
  const write = (issue, body, mark) => {
    api.comment(issue.number, body, cfg.owner);
    const comment = api.comments(issue.number).at(-1);
    comment.direct = mark;
    return comment;
  };
  await send(ticket, 'created', write(ticket, '止めて', true));
  const [stop] = api.issues('全部停止');
  // 閉じただけ・メールの「再開」があるだけでは、開け直して知らせる。
  for (const mark of [null, false, undefined]) {
    if (mark !== null) write(stop, '再開', mark);
    stop.state = 'closed';
    await send(stop, 'closed');
    assert.equal(stop.state, 'open');
    assert.match(api.comments(stop.number).at(-1).body, /閉じただけでは再開しません/);
  }
  // ほかの名前で閉じたことになっていても、開け直す。ほかの名前の言葉は、何も動かさない。
  stop.state = 'closed';
  await owner({ ...deps, payload: { sender: { id: 1 }, issue: stop, action: 'closed' } });
  assert.equal(stop.state, 'open');
  const count = api.comments(stop.number).length;
  await owner({ ...deps, payload: { sender: { id: 1 }, issue: stop, action: 'created', comment: { ...write(stop, '再開', true) } } });
  assert.equal(stop.state, 'open');
  assert.equal(api.comments(stop.number).length, count + 1);
});
test('「再開」と書くのと同時に閉じた札は、どちらの知らせが先でも開け直さない', async t => {
  for (const order of [['created', 'closed'], ['closed', 'created']]) {
    const { deps, api, ticket } = await setup(t);
    const send = (issue, action, comment) => owner({ ...deps, payload: { sender: cfg.owner, issue, action, comment } });
    api.comment(ticket.number, '止めて', cfg.owner);
    await send(ticket, 'created', api.comments(ticket.number).at(-1));
    const [stop] = api.issues('全部停止');
    api.comment(stop.number, '再開', cfg.owner);
    const comment = api.comments(stop.number).at(-1);
    stop.state = 'closed';
    for (const action of order) await send(stop, action, action === 'created' ? comment : undefined);
    assert.equal(stop.state, 'closed');
    assert.equal(api.comments(stop.number).filter(c => c.body === '再開しました。').length, 1);
  }
});
test('夜も、持ち主が「止めて」と書けば「出して」があっても出ない', async t => {
  const { deps, api, ticket, base, live, pushes } = await setup(t, false, night);
  api.comment(ticket.number, '出して', cfg.owner);
  api.comment(ticket.number, '止めて', cfg.owner);
  await owner({ ...deps, payload: { sender: cfg.owner, issue: ticket, action: 'created', comment: api.comments(ticket.number).at(-1) } });
  assert.equal(api.issues('全部停止').length, 1);
  await release(deps);
  assert.deepEqual(pushes, []);
  assert.equal(live.resolve(next), base);
});
for (const db of [false, true]) test('確認失敗で全部停止し、' + (db ? 'DB変更なら戻さない' : '前の木に戻る'), async t => {
  const { deps, api, base, sha, live, ticket, pub } = await setup(t, db);
  if (db) api.comment(ticket.number, '出して', cfg.owner);
  api.checks = () => [{ app: { id: cfg.cloudflare.appId }, name: cfg.cloudflare.checks[0], status: 'completed', conclusion: 'failure' }];
  await assert.rejects(release(deps), /本番の確認/);
  assert.equal(api.issues('全部停止').length, 1);
  assert.ok(api.issues('全部停止')[0].locked);
  assert.equal(ticket.state, 'closed');
  assert.ok(hasLabel(ticket, '公開済み'));
  assert.equal(hasLabel(ticket, '戻した'), !db);
  assert.ok(!api.comments(ticket.number).some(c => c.body.startsWith('出ました')));
  assert.equal(pub.resolve(next), base);
  if (db) assert.equal(live.resolve(next), sha);
  else {
    assert.deepEqual(live.parents(live.resolve(next)), [sha]);
    assert.equal(live.tree(live.resolve(next)), live.tree(base));
  }
});
test('足す以外の表の更新は「戻して」でも戻らない', async t => {
  const { deps, api, ticket, live, sha } = await setup(t, true);
  api.comment(ticket.number, '出して', cfg.owner);
  await release(deps);
  api.comment(ticket.number, '戻して', cfg.owner);
  await back(deps);
  assert.match(api.comments(ticket.number).at(-1).body, /データベース/);
  assert.equal(live.resolve(next), sha);
});
test('配る版は人の承認後、親2つ・同じ木・同じタグ', async t => {
  const { deps, api, request, pub, sha, base } = await setup(t);
  await release(deps);
  const ticket = await request('release');
  await release(deps);
  assert.equal(pub.resolve(dist), base);
  api.comment(ticket.number, '出して', cfg.owner);
  api.tagged = () => true;
  await release(deps);
  assert.equal(pub.resolve(dist), base);
  assert.equal(ticket.state, 'closed');
  assert.deepEqual(ticket.labels, ['公開の札']);
  assert.equal(api.comments(ticket.number).at(-1).body, 'この版（v1.1.0）は、もう配ってあります');
  api.tagged = () => false;
  const retry = await request('release');
  api.comment(retry.number, '出して', cfg.owner);
  await release(deps);
  const merge = pub.resolve(dist);
  assert.deepEqual(pub.parents(merge), [base, sha]);
  assert.equal(pub.tree(merge), pub.tree(sha));
  assert.equal(pub.resolve(tag('1.1.0')), merge);
});

test('途中の破壊的な SQL を後で消しても自動では戻さない', async t => {
  const { deps, api, ticket, pub, live, sha } = await setup(t);
  await release(deps);
  const middle = commit(pub, '1.2.0', sha, true);
  const last = commit(pub, '1.3.0', middle);
  live.git(['update-ref', next, last, sha]);
  api.comment(ticket.number, '戻して', cfg.owner);
  await back(deps);
  assert.match(api.comments(ticket.number).at(-1).body, /いちばん新しい/);
  assert.equal(api.issues('全部停止').length, 0);
  assert.equal(live.resolve(next), last);
});

test('古い札は両入口で停止も復旧もしない', async t => {
  const { deps, api, ticket, live, pub, sha, actions } = await setup(t);
  await release(deps);
  const latest = commit(pub, '1.2.0', sha);
  live.git(['update-ref', next, latest, sha]);
  api.comment(ticket.number, '戻して', cfg.owner);
  await owner({ ...deps, payload: { sender: cfg.owner, issue: ticket, action: 'created', comment: api.comments(ticket.number).at(-1) } });
  assert.equal(actions.length, 1);
  await back(deps);
  const message = 'いま本番に出ているのは、この版ではありません。いちばん新しい「出ました」の札に書いてください。';
  assert.equal(api.comments(ticket.number).filter(c => c.body === message).length, 2);
  assert.equal(api.issues('全部停止').length, 0);
  assert.equal(live.resolve(next), latest);
});

for (const fault of ['印', '復旧', '停止', '通知']) test('公開後の失敗 ' + fault, async t => {
  const { deps, api, ticket, live, base, git, pushes, sha } = await setup(t);
  const order = [];
  const { edit, create, comment } = api;
  const push = git.push;
  git.push = (...args) => {
    if (pushes.length) {
      order.push('復旧');
      if (fault === '復旧') throw Error();
    }
    return push(...args);
  };
  api.edit = (id, data) => {
    if (!data.state && data.labels?.includes('公開済み')) {
      order.push('印');
      if (fault === '印') throw Error();
    }
    return edit(id, data);
  };
  api.checks = () => { order.push('確認'); throw Error(); };
  api.create = data => {
    order.push('停止');
    if (fault === '停止') throw Error();
    return create(data);
  };
  api.comment = (id, body) => {
    order.push('通知');
    if (fault === '通知') throw Error();
    return comment(id, body);
  };
  await assert.rejects(release(deps), /本番の確認/);
  assert.deepEqual(order, ['印','確認','復旧','停止','通知']);
  assert.equal(ticket.state, 'closed');
  assert.ok(hasLabel(ticket, '公開済み'));
  assert.equal(hasLabel(ticket, '戻した'), fault !== '復旧');
  if (fault === '復旧') assert.equal(live.resolve(next), sha);
  else assert.equal(live.tree(live.resolve(next)), live.tree(base));
  assert.equal(api.issues('全部停止').length, Number(fault !== '停止'));
  if (fault !== '通知') assert.match(api.comments(ticket.number).at(-1).body, /本番の確認ができませんでした/);
});
test('印の失敗後も確認して閉じる', async t => {
  const { deps, api, ticket } = await setup(t);
  const original = api.edit;
  let failed = false;
  api.edit = (id, data) => {
    if (!failed) { failed = true; throw Error(); }
    return original(id, data);
  };
  await release(deps);
  assert.equal(ticket.state, 'closed');
  assert.deepEqual(ticket.labels, ['公開の札','公開済み']);
  assert.match(api.comments(ticket.number).at(-1).body, /^出ました/);
});

const script = new URL('../../scripts/propose-release.mjs', import.meta.url);
test('候補作成の dry-run は一時 index から除外し作業中の index と枝を保つ', { skip: !existsSync(script) }, async t => {
  const { main } = await import(script);
  const { pub, temp, sha, base } = repos(t, false);
  const path = join(temp, 'public');
  pub.git(['config', 'core.bare', 'false']);
  pub.git(['config', 'core.worktree', path]);
  pub.git(['update-ref', 'refs/remotes/origin/main', sha]);
  pub.git(['update-ref', head('main'), base]);
  const id = pub.git(['hash-object', '-w', '--stdin'], { input: 'secret' }).toString().trim();
  pub.git(['update-index', '-z', '--index-info'], { input: `100644 ${id}\twrangler.toml\0` });
  const source = pub.commitTree(pub.text('write-tree'), [sha], 'test');
  const index = pub.text('write-tree');
  const runner = (cmd, args, options) => {
    assert.equal(cmd, 'git');
    assert.ok(!args.includes('push'));
    if (args.includes('fetch')) args = [...args.slice(0, -2), path, 'next'];
    return run(cmd, args, options);
  };
  const messages = [];
  await main({ args: ['--dry-run','--commit',source], runner, cwd: path, temp, log: s => messages.push(s) });
  assert.equal(messages[0], '不合格　なし');
  assert.equal(pub.resolve('HEAD'), base);
  assert.equal(pub.text('write-tree'), index);
});

test('候補の枝とgh認証', { skip: !existsSync(script) }, async t => {
  const { main } = await import(script);
  const { temp, pub, sha, base } = repos(t, false);
  const cwd = join(temp, 'public');
  pub.git(['config', 'core.bare', 'false']);
  pub.git(['config', 'core.worktree', cwd]);
  pub.git(['update-ref', head('main'), base]);
  let sent;
  const runner = (cmd, args, opts) => {
    if (cmd === 'gh') {
      assert.deepEqual(args, ['issue','create','-R',cfg.gateRepo,'--title','出したい ' + sent,'--body','']);
      return Buffer.from('https://github.com/' + cfg.gateRepo + '/issues/1');
    }
    if (args.includes('fetch')) args = [...args.slice(0,-2),cwd,'next'];
    if (args.includes('push')) {
      sent = args.at(-1).split(':')[0];
      assert.equal(args.at(-1), sent + ':refs/heads/publish/v1.1.0-' + sent.slice(0,7));
      assert.deepEqual(args.slice(-7,-2), ['-c','credential.helper=','-c','credential.helper=!gh auth git-credential','push']);
      return Buffer.alloc(0);
    }
    return run(cmd, args, opts);
  };
  const opts = { cwd, runner, temp, log: () => {} };
  await assert.rejects(main({ ...opts, args: ['--name','old','--dry-run','--commit',sha] }), /引数/);
  await main({ ...opts, args: ['--commit',sha] });
  assert.ok(sent);
});
