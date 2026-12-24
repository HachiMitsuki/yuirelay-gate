import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { main, bypass, onlyGate } from '../setup/setup.mjs';
import { main as check } from '../setup/check.mjs';
import { config as cfg } from '../lib/github.mjs';

function fixture(t) {
  const root = mkdtempSync(fileURLToPath(new URL('./prepare-', import.meta.url)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'config.json'), '{}');
  const calls = [], output = [], steps = [];
  const account = { login: 'test-ai', id: 7, type: 'User' };
  const gate = { full_name: cfg.gateRepo, private: false, has_issues: true, has_projects: false, has_wiki: false, fork: false };
  const admin = { actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'pull_request' };
  const protect = { id: 9, name: 'protect-release-next', target: 'branch', enforcement: 'active',
    conditions: { ref_name: { include: ['refs/heads/next','refs/heads/release'], exclude: [] } },
    rules: [{ type: 'non_fast_forward' }], bypass_actors: [admin] };
  const responses = {
    user: cfg.owner, 'orgs/Xandurbolte': { deploy_keys_enabled_for_repositories: true },
    'users/test-ai': account, 'user/repos': gate, ['repos/' + cfg.gateRepo]: gate,
    ['repos/' + cfg.gateRepo + '/environments']: { environments: [] },
    ['repos/' + cfg.gateRepo + '/environments/release/secrets']: { secrets: [] },
    ['repos/' + cfg.publicRepo + '/rulesets']: [protect],
    ['repos/' + cfg.publicRepo + '/rulesets/9']: protect,
  };
  const marker = 'PRIVATE_FIXTURE_ONLY';
  const hash = 'a'.repeat(40);
  let secrets = 0;
  function runner(cmd, args, opts) {
    calls.push([cmd, ...args]);
    assert.ok(!args.join(' ').includes(marker));
    if (cmd === 'git') {
      if (args.includes('hash-object') && opts.input !== '手順') {
        assert.deepEqual(JSON.parse(opts.input).ai, { id: 7, login: 'test-ai' });
      }
      if (args.includes('push')) {
        assert.ok(args.includes('credential.helper=!gh auth git-credential'));
        assert.equal(args.at(-1), hash + ':refs/heads/main');
        steps.push('main');
      }
      return Buffer.from(hash);
    }
    if (cmd === 'ssh-keygen') {
      assert.deepEqual(args.slice(0, 7), ['-t', 'ed25519', '-N', '', '-C', 'yuirelay-gate', '-f']);
      writeFileSync(args.at(-1), marker);
      writeFileSync(args.at(-1) + '.pub', 'ssh-ed25519 public');
      steps.push('keygen');
      return;
    }
    assert.equal(cmd, 'gh');
    if (args[0] === 'secret') {
      assert.ok(opts.input.toString() === marker);
      assert.deepEqual(args.slice(3), ['--env','release','-R',cfg.gateRepo]);
      secrets++;
      steps.push(args[2]);
      return;
    }
    assert.equal(args[0], 'api');
    const path = args[1].split('?')[0];
    const method = args[2] ? args[3] : 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(opts.input);
      steps.push(method + ' ' + path);
      if (path.endsWith('rulesets/9')) {
        const { id, ...original } = protect;
        assert.deepEqual(body, { ...original, bypass_actors: [admin, bypass] });
      }
      if (path.endsWith('rulesets')) assert.deepEqual(body, onlyGate);
      if (path.endsWith('/keys')) assert.deepEqual(body, { title: 'yuirelay-gate', key: 'ssh-ed25519 public', read_only: false });
      if (path.endsWith('branch-policies')) assert.deepEqual(body, { name: 'main', type: 'branch' });
      if (path.includes('/environments/') && method === 'PUT') {
        assert.ok(!('can_admins_bypass' in body));
        responses[path] = { ...body, can_admins_bypass: true,
          protection_rules: [{ type: 'wait_timer', wait_timer: body.wait_timer }] };
        responses[path + '/deployment-branch-policies'] = { branch_policies: [] };
      }
      if (path.endsWith('wait-30')) assert.equal(body.wait_timer, 30);
    }
    if (args[1].startsWith('user/repos?')) return Buffer.from('[]');
    return Buffer.from(JSON.stringify(responses[path] ?? []));
  }
  return { root, temp: root, runner, log: line => output.push(line), calls, steps, output, responses, marker, secrets: () => secrets };
}

test('既定の plan と明示した plan は何も実行しない', t => {
  const f = fixture(t);
  for (const args of [[], ['--ai','test-ai'], ['plan','--ai','test-ai']]) main({ ...f, args });
  assert.equal(f.calls.length, 0);
  assert.equal(f.output.length, 21);
  assert.throws(() => main({ ...f, args: ['prepare','--ai','test-ai','--extra'] }));
  assert.equal(f.calls.length, 0);
});
test('prepare の順番、鍵は標準入力だけ、元の例外を残す', t => {
  const f = fixture(t);
  main({ ...f, args: ['prepare','--ai','test-ai'] });
  const env = 'repos/' + cfg.gateRepo + '/environments/';
  assert.deepEqual(f.steps, ['POST user/repos','main',
    'PUT ' + env + 'wait-30', 'POST ' + env + 'wait-30/deployment-branch-policies',
    'PUT ' + env + 'release', 'POST ' + env + 'release/deployment-branch-policies',
    'keygen','POST repos/' + cfg.liveRepo + '/keys','LIVE_KEY',
    'keygen','POST repos/' + cfg.publicRepo + '/keys','PUBLIC_KEY',
    'PUT repos/' + cfg.publicRepo + '/rulesets/9',
    'PUT repos/' + cfg.devRepo + '/collaborators/test-ai', 'PUT repos/' + cfg.publicRepo + '/collaborators/test-ai']);
  assert.equal(f.secrets(), 2);
  assert.ok(!f.output.join('\n').includes(f.marker));
  assert.deepEqual(readdirSync(f.root), ['config.json']);
});
test('別人・無効な鍵・既存の違う枝・途中の例外で止まる', t => {
  for (const changes of [{ user: { id: 1 } }, { 'orgs/Xandurbolte': {} }, { 'users/test-ai': cfg.owner },
    { ['repos/' + cfg.gateRepo + '/branches']: [{ name: 'other' }] }]) {
    const f = fixture(t);
    Object.assign(f.responses, changes);
    assert.throws(() => main({ ...f, args: ['prepare','--ai','test-ai'] }));
    assert.ok(!f.steps.includes('main'));
  }
  const f = fixture(t);
  assert.throws(() => main({ ...f, args: ['prepare','--ai','test-ai'], runner(cmd, args, opts) {
    if (args[0] === 'secret') throw Error();
    return f.runner(cmd, args, opts);
  } }));
  assert.deepEqual(readdirSync(f.root), ['config.json']);
  assert.equal(f.output.filter(line => line.endsWith('（完了）')).length, 4);
  assert.equal(f.output.filter(line => line.includes('3-3')).length, 2);
});
const gate = 'repos/' + cfg.gateRepo;
const targets = [cfg.liveRepo, cfg.publicRepo].map(repo => 'repos/' + repo);
const prepare = ['prepare','--ai','test-ai'];
const close = ['close-old-road'];
const key = { title: 'yuirelay-gate', read_only: false };
function ready(f) {
  for (const path of targets) f.responses[path + '/keys'] = [key, { title: 'reader', read_only: true }];
  f.responses[targets[1] + '/rulesets/9'].bypass_actors.push(bypass);
}

function existingGate(t, changes) {
  const f = fixture(t);
  ready(f);
  for (const path of targets) {
    const url = path + '/rulesets';
    f.responses[url] ??= [];
    f.responses[url].push({ name: onlyGate.name, id: 2 });
    f.responses[url + '/2'] = path === targets[1] ? { ...onlyGate, ...changes } : onlyGate;
  }
  return f;
}

const update = value => ({ type: 'update', parameters: { update_allows_fetch_and_merge: value } });
const missing = [{ type: 'update' }, { type: 'update', parameters: {} }, { type: 'update', parameters: null }];
const cases = [
  [update(false), { fork: false }, true, 0],
  [update(false), { fork: true }, true, 0],
  [update(true), { fork: false }, false, 0],
  [update(null), { fork: false }, false, 0],
  [update(0), { fork: false }, false, 0],
  ...missing.flatMap(rule => [
    [rule, { fork: false }, true, 1],
    [rule, { fork: true }, false, 1],
    [rule, {}, false, 1],
    [rule, null, false, 1],
  ]),
];

for (const [rule, repo, ok, reads] of cases) {
  test(`点検と再開 ${JSON.stringify(rule)} / ${JSON.stringify(repo)}`, async t => {
    const f = existingGate(t, { rules: [rule] });
    const path = targets[1];
    let count = 0, retries = 0;
    function runner(cmd, args, opts) {
      if (args[1] === path) {
        count++;
        if (!repo) throw Error();
      }
      return f.runner(cmd, args, opts);
    }
    f.responses[path] = repo;
    const fetch = async () => { retries++; throw Error(); };
    await check({ ...f, runner, fetch });
    const label = cfg.publicRepo + ' only-gate-updates が有効　';
    assert.ok(f.output.includes(label + (ok ? 'OK' : 'NG')));
    assert.equal(count, reads);
    assert.equal(retries, repo ? 0 : 1);
    count = 0;
    const resume = () => main({ ...f, runner, args: close });
    if (ok) resume();
    else assert.throws(resume);
    assert.equal(count, reads);
    assert.ok(!f.calls.some(call => call[2] === targets[0]));
    assert.deepEqual(f.steps, []);
  });
}

test('写しでなくても再開時にほかの違いは許さない', t => {
  for (const changes of [
    { rules: [missing[0], { type: 'non_fast_forward' }] },
    { rules: [{ type: 'update', parameters: { extra: true } }] },
    { rules: [missing[0]], bypass_actors: [] },
  ]) {
    const f = existingGate(t, changes);
    f.responses[targets[1]] = { fork: false };
    assert.throws(() => main({ ...f, args: close }), /決まりが違います/);
    assert.deepEqual(f.steps, []);
  }
});

test('両方の枝と例外・再開', t => {
  const f = fixture(t);
  const [live, pub] = targets.map(path => path + '/rulesets');
  assert.throws(() => main({ ...f, args: close }));
  assert.deepEqual(f.steps, []);
  ready(f);
  f.responses[pub + '/9'].bypass_actors.pop();
  assert.throws(() => main({ ...f, args: close }));
  assert.deepEqual(f.steps, []);
  ready(f);
  f.calls.length = 0;
  main({ ...f, args: close });
  assert.deepEqual(f.calls.map(a => a[2].split('?')[0]), ['user','orgs/Xandurbolte',
    ...targets.map(path => path + '/keys'),pub,pub + '/9',live,live,pub,pub]);
  assert.equal(onlyGate.name, 'only-gate-updates');
  assert.deepEqual(onlyGate.rules, [{ type: 'update', parameters: { update_allows_fetch_and_merge: false } }]);
  assert.deepEqual(onlyGate.conditions.ref_name, { include: ['refs/heads/next','refs/heads/release'], exclude: [] });
  assert.deepEqual(onlyGate.bypass_actors, [bypass]);
  assert.deepEqual(f.steps, ['POST ' + live, 'POST ' + pub]);
  f.responses[live] = [{ ...onlyGate, id: 2 }];
  f.responses[live + '/2'] = onlyGate;
  main({ ...f, args: close });
  assert.deepEqual(f.steps, ['POST ' + live, 'POST ' + pub, 'POST ' + pub]);
  f.responses[pub].push({ ...onlyGate, id: 3 });
  f.responses[pub + '/3'] = onlyGate;
  main({ ...f, args: close });
  assert.equal(f.steps.length, 3);
  f.responses[live + '/2'] = { ...onlyGate, rules: [{ type: 'update' }] };
  assert.throws(() => main({ ...f, args: close }));
});
test('他の書込み鍵', t => {
  for (const args of [prepare, close]) for (const path of targets) {
    const f = fixture(t);
    ready(f);
    f.responses[path + '/keys'].push({ title: 'other-deploy', read_only: false });
    assert.throws(() => main({ ...f, args }), /other-deploy/);
    assert.deepEqual(f.steps, []);
  }
});
test('手順書の収録と環境の再実行', t => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'setup'));
  writeFileSync(join(f.root, 'setup', 'README.md'), '手順');
  const url = gate + '/environments/wait-30';
  f.responses[gate + '/environments'].environments.push({ name: 'wait-30' });
  const env = f.responses[url] = { protection_rules: [{ type: 'wait_timer', wait_timer: 30 }],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, can_admins_bypass: true };
  f.responses[url + '/deployment-branch-policies'] = { branch_policies: [{ name: 'main', type: 'branch' }] };
  let included = false;
  main({ ...f, args: prepare, runner(cmd, args, opts) {
    if (args.includes('update-index')) included = opts.input.includes('\tsetup/README.md\0');
    return f.runner(cmd, args, opts);
  } });
  assert.ok(included);
  assert.ok(f.output.some(line => line.includes('wait-30') && line.includes('画面で外してください（setup/README.md の 3-3）')));
  assert.ok(f.output.some(line => line.includes('release') && line.includes('3-3')));
  assert.equal(f.secrets(), 2);
  env.protection_rules[0].wait_timer = 0;
  assert.throws(() => main({ ...f, args: prepare }), /環境/);
  env.protection_rules[0].wait_timer = 30;
  f.responses[url + '/deployment-branch-policies'].branch_policies[0].name = 'other';
  assert.throws(() => main({ ...f, args: prepare }), /枝/);
});
test('共同作業者・鍵・環境の点検', async t => {
  const f = fixture(t);
  ready(f);
  f.responses[gate + '/contents/config.json'] = { content: Buffer.from('{"ai":{"id":7}}').toString('base64') };
  f.responses[gate + '/collaborators'] = [cfg.owner];
  f.responses[targets[0] + '/collaborators'] = [{ id: 7 }];
  f.responses[targets[0] + '/keys'].push({ title: 'extra', read_only: false });
  f.responses[gate + '/environments/release'] = { can_admins_bypass: true };
  for (const path of targets) {
    const url = path + '/rulesets';
    f.responses[url] ??= [];
    f.responses[url].push({ name: 'only-gate-updates', id: 2 });
    f.responses[url + '/2'] = onlyGate;
  }
  const offline = async () => { throw Error(); };
  await check({ ...f, fetch: offline });
  const lines = f.output.join('\n');
  assert.match(lines, /wait-30 の管理者の例外なし　見られない/);
  assert.match(lines, /release の管理者の例外なし　NG/);
  assert.match(lines, /出す係の共同作業者.*　OK/);
  assert.match(lines, /組織の写しの共同作業者.*　NG/);
  assert.match(lines, /Xandurbolte\/.*書ける鍵.*　NG/);
  assert.match(lines, /HachiMitsuki\/.*書ける鍵.*　OK/);
  assert.equal(lines.match(/only-gate-updates が有効　OK/g)?.length, 2);
  f.output.length = 0;
  await check({ ...f, runner(cmd, args, opts) {
    if (/\/(keys|collaborators)\?/.test(args[1])) throw Error();
    return f.runner(cmd, args, opts);
  }, fetch: offline });
  assert.equal(f.output.filter(s => /(?:共同作業者|書ける鍵).*見られない/.test(s)).length, 4);
});
test('点検は読むだけ、例外が非公開なら見られない、AI未設定はNG', async t => {
  const f = fixture(t);
  const gate = 'repos/' + cfg.gateRepo;
  f.responses[gate + '/contents/config.json'] = { content: Buffer.from('{"ai":{"id":0}}').toString('base64') };
  delete f.responses['repos/' + cfg.publicRepo + '/rulesets/9'].bypass_actors;
  const code = await check({ ...f, fetch: async () => { throw Error(); } });
  assert.equal(code, 1);
  assert.deepEqual(f.steps, []);
  assert.ok(f.output.some(line => line.includes('例外　見られない')));
  assert.ok(f.output.some(line => line.includes('AI の番号　NG')));
});
