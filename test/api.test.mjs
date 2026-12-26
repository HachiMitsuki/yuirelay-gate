import test from 'node:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as git from '../lib/git.mjs';
import assert from 'node:assert/strict';
import { config as cfg, github, stopAll } from '../lib/github.mjs';
import { verifyLive } from '../lib/verify.mjs';
import { botId, renderTicket, morningMarker } from '../lib/ticket.mjs';
import { main as intake } from '../bin/intake.mjs';
import { main as morning } from '../bin/morning.mjs';
import { main as notify } from '../bin/notify.mjs';
import { main as owner } from '../bin/owner.mjs';

const sha = 'a'.repeat(40), base = 'b'.repeat(40);
const night = Date.parse('2026-12-22T23:40:00+09:00');
const dawn = Date.parse('2026-12-23T08:12:00+09:00');
const bot = { id: botId };
const result = { version: '1.21.1', baseVersion: '1.21.0', red: [], caution: [], fail: [], files: 1, counts: { 画面: 1 } };
function fake() {
  const calls = [];
  const api = {
    issues: () => [], published: () => true, head: () => base,
    comment: (id, body) => calls.push(['comment', id, body]),
    lock: id => calls.push(['lock', id]), edit: (id, data) => calls.push(['edit', id, data]),
    create: data => { calls.push(['create', data]); return { ...data, user: bot, number: 2 }; },
    dispatch: (id, mode) => calls.push(['dispatch', id, mode]),
    comments: () => [],
  };
  const env = { SHA: sha, BASE: base, KIND: 'next', REQUEST: '1', TICKET: '2',
    INSPECT_RESULT: JSON.stringify(result), BUILD_RESULT: 'success' };
  return { cfg, calls, env, api, now: () => dawn, output: value => calls.push(['output', value]) };
}
test('未登録の AI は受けず、拒否理由を書いた依頼を閉じてロックする', async () => {
  for (const id of [0, 1, '90622998']) {
    const deps = fake();
    await intake({ ...deps, payload: { issue: { user: { id } } } });
    assert.deepEqual(deps.calls, [['output', { ok: false }]]);
  }
  for (const reason of ['題の形', '上限', '全部止まっています', '枝の先頭', '本番に出ている版']) {
    const deps = fake();
    const issue = { user: cfg.owner, number: 1, title: '出したい ' + sha };
    if (reason === '題の形') issue.title += '!';
    if (reason === '上限') deps.api.issues = label => label === '全部停止' ? [] : Array(10).fill({ created_at: new Date(dawn).toISOString() });
    if (reason === '全部止まっています') deps.api.issues = () => [{}];
    if (reason === '枝の先頭') deps.api.published = () => false;
    if (reason === '本番に出ている版') issue.title = '配りたい ' + sha;
    await intake({ ...deps, payload: { issue } });
    assert.ok(deps.calls[0][2].includes(reason));
    assert.deepEqual(deps.calls.slice(1), [['edit', 1, { state: 'closed' }], ['lock', 1], ['output', { ok: false }]]);
  }
});
test('検査結果が不明・不正・失敗なら依頼だけに書き、入力文を転記しない', async () => {
  for (const value of ['', 'null', '{"fail":["DO_NOT_COPY"]}', JSON.stringify({ ...result, counts: { DO_NOT_COPY: 1 } }),
    JSON.stringify({ fail: ['private-file'] }), JSON.stringify(result)]) {
    const deps = fake();
    deps.env.INSPECT_RESULT = value;
    if (value === JSON.stringify(result)) deps.env.BUILD_RESULT = 'skipped';
    await notify(deps);
    assert.equal(deps.calls.length, 1);
    assert.deepEqual(deps.calls[0].slice(0, 2), ['comment', 1]);
    assert.match(deps.calls[0][2], /^出せません。/);
    assert.doesNotMatch(deps.calls[0][2], /DO_NOT_COPY|@/);
  }
});
test('札を立てる直前に、追い越された古い候補と上限を超えた候補を断る', async () => {
  const row = (request, created = dawn) => ({ ...renderTicket({ kind: 'next', sha, base, request, result, cfg, now: dawn }),
    user: bot, state: 'open', number: 50 + request, created_at: new Date(created).toISOString() });
  const run = async (request, rows) => {
    const deps = fake();
    deps.env.REQUEST = String(request);
    deps.api.issues = label => label === '全部停止' ? [] : rows;
    await notify(deps);
    return deps.calls;
  };
  // 追い越された古い候補は、新しい候補の札（閉じた物も含む）に触らず、自分の依頼にだけ書く。
  for (const state of ['open', 'closed']) {
    const calls = await run(3, [{ ...row(4), state }]);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['comment', 3]);
    assert.match(calls[0][2], /^出せません。[^]*あとから受け付けた候補/);
  }
  // 同時に受け付けて受け付けの数え方を通り抜けた分も、ここで止まる。
  const ten = Array.from({ length: cfg.maxTicketsPerDay }, (_, i) => row(i + 1));
  const over = await run(11, ten);
  assert.equal(over.length, 1);
  assert.match(over[0][2], /1 日の上限/);
  // 24 時間より前の札は数えない。古い札があっても、新しい候補は今までどおり札になる。
  for (const rows of [[row(4)], ten.map(r => ({ ...r, created_at: new Date(dawn - 86400001).toISOString() }))]) {
    assert.ok((await run(11, rows)).some(c => c[0] === 'create'));
  }
});
for (const red of [[], ['db-change']]) test('夜の札と朝の知らせ ' + (red.length ? '赤' : '通常'), async () => {
  const deps = fake();
  deps.env.INSPECT_RESULT = JSON.stringify({ ...result, red });
  await notify({ ...deps, now: () => night });
  const draft = deps.calls[0][1];
  assert.deepEqual(draft.assignees, []);
  assert.ok(!draft.body.includes('@'));
  assert.deepEqual(deps.calls.at(-1), ['dispatch', 2, 'night']);
  deps.api.issue = () => ({ ...draft, state: 'open', user: bot, created_at: new Date(night).toISOString() });
  deps.calls.length = 0;
  await morning({ ...deps, now: () => night });
  assert.deepEqual(deps.calls, [['dispatch', 2, 'night']]);
  deps.calls.length = 0;
  await morning(deps);
  const body = deps.calls[1][2];
  assert.ok(body.includes(morningMarker));
  assert.ok(body.includes(red.length ? '「出して」と書くまで出ません' : '12/23 8:42'));
  if (red.length) assert.equal(deps.calls.length, 2);
  else assert.deepEqual(deps.calls.at(-1), ['dispatch', 2, 'wait']);
  deps.calls.length = 0;
  deps.api.comments = () => [{ user: bot, body, created_at: new Date(dawn).toISOString() }];
  await morning(deps);
  assert.deepEqual(deps.calls, []);
});
test('持ち主だけが出す係の札を操作できる', async () => {
  const deps = fake();
  const issue = { ...renderTicket({ kind: 'next', sha, base, request: 1, result, cfg, now: dawn }), user: bot, state: 'open', number: 2 };
  const payload = { issue, sender: cfg.owner, action: 'created', comment: { id: 5, user: cfg.owner, body: '出して' } };
  // 印の付いた自分のコメントが見つからない・読めないときは、理由を返すだけで何も動かさない。
  for (const comments of [() => [], () => [{ id: 5, direct: false }], () => [{ id: 5 }], () => [{ id: 6, direct: true }], () => { throw Error(); }]) {
    deps.api.comments = comments;
    await owner({ ...deps, payload });
    assert.match(deps.calls.pop()[2], /数えませんでした/);
    assert.deepEqual(deps.calls, []);
  }
  deps.api.comments = () => [{ id: 5, direct: true }];
  for (const changes of [{ sender: { id: 1 } }, { issue: { ...issue, pull_request: {} } }, { issue: { ...issue, user: cfg.owner } }]) {
    await owner({ ...deps, payload: { ...payload, ...changes } });
  }
  assert.deepEqual(deps.calls, []);
  await owner({ ...deps, payload });
  assert.deepEqual(deps.calls.pop(), ['dispatch', 2, 'now']);
  await owner({ ...deps, payload: { ...payload, comment: { ...payload.comment, body: '戻して' } } });
  assert.match(deps.calls.pop()[2], /この札からは戻せません/);
  assert.deepEqual(deps.calls, []);
  await owner({ ...deps, payload: { ...payload, action: 'closed' } });
  assert.deepEqual(deps.calls[0][1].labels, ['全部停止']);
  const stop = { ...deps.calls[0][1], user: bot, number: 3 };
  deps.api.issues = () => [stop];
  await owner({ ...deps, payload: { ...payload, issue: stop, comment: { ...payload.comment, body: '再開' } } });
  assert.deepEqual(deps.calls.at(-1), ['comment', 3, '再開しました。']);
});

test('GitHub の一覧は2ページ目まで読み、エラーは投げる', async () => {
  const env = { GITHUB_REPOSITORY: cfg.gateRepo, GITHUB_TOKEN: 'fixture' };
  const api = github({ cfg, env, fetch: async url => {
    const page = new URL(url).searchParams.get('page');
    if (!url.includes('/comments')) return new Response('', { status: 403 });
    return Response.json(page === '1' ? Array.from({ length: 100 }, (_, i) => ({ id: i + 1 })) : [{ id: 101 }]);
  } });
  assert.equal((await api.comments(1)).length, 101);
  await assert.rejects(api.issues('全部停止'));
  env.GITHUB_REPOSITORY = 'other';
  await assert.rejects(api.comment(2, 'message'));
});

test('持ち主のコメントだけ、その場で書いた物かの印を付ける', async () => {
  const env = { GITHUB_REPOSITORY: cfg.gateRepo, GITHUB_TOKEN: 'fixture' };
  const row = (id, more = {}) => ({ id, node_id: 'N' + id, user: cfg.owner, performed_via_github_app: null, ...more });
  const plain = { createdViaEmail: false, lastEditedAt: null };
  const read = (rows, marks, asked = []) => github({ cfg, env, fetch: async (url, options) => {
    if (!url.endsWith('/graphql')) return Response.json(rows);
    const { query, variables } = JSON.parse(options.body);
    assert.equal(options.method, 'POST');
    assert.ok(query.startsWith('query('));
    asked.push(variables.ids);
    return typeof marks === 'function' ? marks() : Response.json({ data: { nodes: variables.ids.map((id, i) => marks[i] && { id, ...marks[i] }) } });
  } }).comments(1);
  const asked = [];
  const rows = await read([row(1), row(2), row(3), row(4, { performed_via_github_app: { slug: 'x' } }), row(5, { performed_via_github_app: undefined }), { id: 6, user: { id: 9 } }],
    [plain, { ...plain, createdViaEmail: true }, { ...plain, lastEditedAt: '2026-12-26T00:00:00Z' }, plain, plain], asked);
  assert.deepEqual(rows.map(c => c.direct), [true, false, false, false, false, undefined]);
  assert.deepEqual(asked, [['N1', 'N2', 'N3', 'N4', 'N5']]);
  // 持ち主のコメントが無ければ聞かない。
  await read([{ id: 6, user: { id: 9 } }], () => assert.fail());
  // 印が 1 つでも読めなければ、一覧ごと失敗にする。
  for (const marks of [[null], [{}], [{ ...plain, createdViaEmail: undefined }], [{ ...plain, createdViaEmail: 'false' }], [{ createdViaEmail: false }],
    [{ ...plain, id: 'other' }], () => new Response('', { status: 502 }), () => Response.json({ data: null, errors: [{}] }),
    () => Response.json({ data: { nodes: [{ id: 'N1', ...plain }] }, errors: [{}] }), () => Response.json({ data: { nodes: [] } })]) {
    await assert.rejects(read([row(1)], marks));
  }
  await assert.rejects(read([row(1, { node_id: undefined })], [plain]));
});

function verifyDeps() {
  const delays = [], visits = [];
  const runs = cfg.cloudflare.checks.map(name => ({ name, app: { id: cfg.cloudflare.appId }, status: 'completed', conclusion: 'success' }));
  const fetch = async (url, options) => {
    visits.push(url);
    const { pathname } = new URL(url);
    if (pathname === '/') return new Response('<script src="//elsewhere.test/assets/a.js"></script><script src="/assets/b.js"></script>',
      { headers: { 'content-security-policy': "frame-ancestors 'none'" } });
    if (pathname.endsWith('.js')) return new Response('version="1.2.3"');
    if (pathname === '/mcp' && options.method !== 'POST') return new Response('', { status: 405 });
    return new Response('', { status: pathname.endsWith('config') ? 200 : 401 });
  };
  return { sha, cfg, version: '1.2.3', api: { checks: () => runs }, fetch, sleep: ms => delays.push(ms), delays, visits, runs };
}
test('Cloudflare のアプリと2つの印を待ち、古い画面を再確認し、外の住所は読まない', async () => {
  const deps = verifyDeps();
  let attempts = 0;
  const checked = await verifyLive({ ...deps,
    api: { checks: () => ++attempts === 1 ? deps.runs.map(r => ({ ...r, app: { id: 1 } })) : deps.runs },
    fetch: async (url, options) => url.endsWith('.js') && !deps.delays.includes(20000) ? new Response('11.2.3') : deps.fetch(url, options),
  });
  assert.ok(checked.ok);
  assert.deepEqual(deps.delays, [15000, 20000]);
  assert.ok(deps.visits.every(url => cfg.sites.includes(new URL(url).origin)));
});
test('確認の上限と API 失敗、CSP・認証の不備で停止', async () => {
  const deps = verifyDeps();
  deps.runs.pop();
  assert.equal((await verifyLive(deps)).ok, false);
  assert.ok(deps.delays.length <= 48);
  assert.equal(deps.visits.length, 0);
  for (const path of ['/', '/api/auth/config', '/api/auth/me', '/mcp']) {
    const fixture = verifyDeps();
    const fetch = (url, opts) => new URL(url).pathname === path
      ? new Response('', { status: path.endsWith('config') ? 500 : 200 }) : fixture.fetch(url, opts);
    assert.equal((await verifyLive({ ...fixture, fetch })).ok, false);
    assert.equal(fixture.delays.length, 9);
  }
  assert.equal((await verifyLive({ ...deps, api: { checks: () => { throw Error(); } } })).ok, false);
});

test('停止札の施錠', async () => {
  const { api, calls } = fake();
  await stopAll(api);
  assert.deepEqual(calls.map(a => a[0]), ['create', 'lock']);
  assert.equal(calls[1][1], 2);
  api.issues = name => name === '全部停止' ? [{ number: 2 }] : [];
  await stopAll(api);
  assert.equal(calls.length, 2);
});

test('公開GETだけ匿名再試行', async () => {
  for (const status of [401, 403, 404, 500]) {
    const auth = [];
    const env = { GITHUB_REPOSITORY: cfg.gateRepo, GITHUB_TOKEN: 'fixture' };
    const api = github({ cfg, env, fetch: async (url, options) => {
      auth.push(new Headers(options.headers).has('authorization'));
      if (auth.length === 2 && url.includes('check-runs')) return Response.json({ total_count: 0, check_runs: [] });
      return new Response('', { status });
    } });
    if (status !== 500) assert.deepEqual(await api.checks(sha), []);
    else await assert.rejects(api.checks(sha));
    assert.deepEqual(auth, status === 500 ? [true] : [true,false]);
    auth.length = 0;
    await assert.rejects(api.head(cfg.publicRepo, 'release'));
    assert.deepEqual(auth, status === 500 ? [true] : [true,false]);
    auth.length = 0;
    await assert.rejects(api.issue(1));
    await assert.rejects(api.comment(1, 'x'));
    assert.deepEqual(auth, [true,true]);
  }
});

test('失敗理由と鍵の非表示', () => {
  const keyPath = 'private-fixture/deploy';
  const args = ['-c','a.b=test','--no-replace-objects','-c','credential.helper=', 'push', keyPath];
  assert.equal(git.commandName('git', args), 'git push');
  assert.equal(git.commandName('ssh-keygen', ['-f', keyPath]), 'ssh-keygen');
  assert.throws(() => git.run('git', ['-c','a.b=test','cat-file','blob',keyPath], {
    cwd: fileURLToPath(new URL('./missing-fixture/', import.meta.url)), input: 'dummy-secret',
  }), { message: '命令を実行できませんでした（git cat-file）' });
  const reason = git.reasonLine(Error('原因\r\n続き' + 'あ'.repeat(230)));
  assert.equal(reason.length, 200);
  assert.match(reason, /^原因 続き/);
  assert.ok(!git.reasonLine(Object.assign(Error(keyPath), { path: keyPath })).includes(keyPath));
  assert.ok(!git.reasonLine(Error('dummy-secret'), { LIVE_KEY: 'dummy-secret' }).includes('dummy-secret'));
});
test('入口の理由表示とテストの直接実行', () => {
  assert.equal(existsSync(new URL('./index.js', import.meta.url)), false);
  for (const [path, reason] of [['../bin/back.mjs','札の番号'], ['../setup/setup.mjs','引数'],
    ['../../scripts/propose-release.mjs','引数']]) {
    const file = new URL(path, import.meta.url);
    if (!existsSync(file)) continue;
    const result = spawnSync(process.execPath, [fileURLToPath(file), '--unknown'], {
      env: { ...process.env, TICKET: 'bad', LIVE_KEY: 'dummy-secret' }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(reason + 'が違います'));
    assert.ok(!result.stderr.includes('dummy-secret'));
  }
});
