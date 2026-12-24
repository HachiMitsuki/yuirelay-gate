import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { config } from '../lib/github.mjs';
import { run, repository, head, https, ghCredentials, reasonLine } from '../lib/git.mjs';
import { isId, requireSha } from '../lib/rules.mjs';

export const bypass = { actor_id: null, actor_type: 'DeployKey', bypass_mode: 'always' };
export const onlyGate = {
  name: 'only-gate-updates', target: 'branch', enforcement: 'active', bypass_actors: [bypass],
  conditions: { ref_name: { include: [head('next'), head('release')], exclude: [] } },
  rules: [{ type: 'update', parameters: { update_allows_fetch_and_merge: false } }],
};
export const isDeploy = actor => Object.entries(bypass).every(([k, v]) => actor[k] === v);
export const mainOnly = policies => policies.length === 1 && policies[0].name === 'main' && policies[0].type === 'branch';
export const environments = cfg => [['wait-30', cfg.waitMinutes], ['release', 0]];

export function client(runner) {
  function api(route, method = 'GET', body) {
    const args = ['api', route];
    if (method !== 'GET') args.push('--method', method);
    if (body) args.push('--input', '-');
    const raw = runner('gh', args, { input: body && JSON.stringify(body) }).toString().trim();
    if (!raw && method !== 'GET') return;
    return JSON.parse(raw);
  }
  function list(route, key) {
    const all = [];
    for (let page = 1; ; page++) {
      const rows = api(route + (route.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const items = key ? rows[key] : rows;
      if (!Array.isArray(items)) throw Error('一覧が読めません');
      all.push(...items);
      if (items.length < 100) return all;
    }
  }
  function ruleset(repo, name) {
    const path = 'repos/' + repo + '/rulesets';
    const rows = list(path).filter(r => r.name === name);
    if (!rows.length) return null;
    if (rows.length !== 1 || !isId(rows[0].id)) throw Error('決まりが読めません');
    return api(path + '/' + rows[0].id);
  }
  return { api, list, ruleset };
}

function gateTree(git, root, cfg) {
  const records = [];
  function add(path) {
    const data = path === 'config.json' ? JSON.stringify(cfg, null, 2) + '\n'
      : readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
    const hash = requireSha(git.git(['hash-object', '-w', '--stdin'], { input: data }).toString().trim());
    records.push(`100644 ${hash}\t${path}\0`);
  }
  function visit(prefix) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (!prefix && !['.github', 'README.md', 'config.json', 'known_hosts', 'bin', 'lib', 'setup', 'test'].includes(path)) continue;
      if (entry.isDirectory()) visit(path + '/');
      else if (entry.isFile() && (/\.(m?js|ya?ml|md)$/.test(path) || ['known_hosts', 'config.json'].includes(path))) add(path);
      else throw Error('送るファイルを確認できません');
    }
  }
  visit('');
  git.git(['update-index', '-z', '--index-info'], { input: records.join('') });
  return requireSha(git.text('write-tree'));
}

function sendGate({ runner, temp, root, cfg }, list) {
  const folder = mkdtempSync(join(temp, 'gate-main-'));
  try {
    const git = repository(folder, { runner, owner: cfg.owner });
    git.init();
    const tree = gateTree(git, root, cfg);
    const branches = list(`repos/${cfg.gateRepo}/branches`);
    if (branches.length) {
      if (branches.length !== 1 || branches[0].name !== 'main'
        || git.tree(git.fetch(cfg.gateRepo, 'main')) !== tree) throw Error('出す係の中身が違います');
      return;
    }
    if (list(`repos/${cfg.gateRepo}/tags`).length) throw Error('出す係にタグがあります');
    const sha = git.commitTree(tree, [], '出す係の準備');
    git.git([...ghCredentials, 'push', https(cfg.gateRepo), sha + ':' + head('main')]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function setEnvironments({ api, list }, cfg, log) {
  const path = `repos/${cfg.gateRepo}/environments`;
  const existing = list(path, 'environments');
  for (const [name, wait_timer] of environments(cfg)) {
    const url = path + '/' + name;
    const policy = url + '/deployment-branch-policies';
    if (!existing.some(e => e.name === name)) {
      api(url, 'PUT', { wait_timer,
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } });
    }
    const current = api(url);
    const wait = current.protection_rules.find(r => r.type === 'wait_timer')?.wait_timer ?? 0;
    if (wait !== wait_timer || current.deployment_branch_policy?.protected_branches !== false
        || current.deployment_branch_policy.custom_branch_policies !== true) throw Error('環境の決まりが違います');
    if (current.can_admins_bypass !== false) {
      log(`${name} の管理者の例外を画面で外してください（setup/README.md の 3-3）`);
    }
    const policies = list(policy, 'branch_policies');
    if (mainOnly(policies)) continue;
    if (policies.length) throw Error('環境の枝が違います');
    api(policy, 'POST', { name: 'main', type: 'branch' });
  }
}

const title = 'yuirelay-gate';

export function onlyGateKey(keys) {
  const writable = keys.filter(key => key.read_only !== true);
  return writable.length === 1 && writable[0].read_only === false && writable[0].title === title;
}

function checkKeys(list, cfg, requireGate) {
  // DeployKey の例外は、名前に関係なく書ける鍵すべてに効く。
  for (const repo of [cfg.liveRepo, cfg.publicRepo]) {
    const keys = list(`repos/${repo}/keys`);
    const others = keys.filter(key => key.read_only !== true && key.title !== title);
    if (others.length) throw Error(`${repo} に別の書ける鍵があります（${others.map(k => k.title).join('・')}）`);
    if ((requireGate || keys.some(key => key.title === title)) && !onlyGateKey(keys)) {
      throw Error(`${repo} の出す係の鍵を確認できません`);
    }
  }
}

function keys({ api, list }, { runner, temp, cfg }) {
  const secrets = list(`repos/${cfg.gateRepo}/environments/release/secrets`, 'secrets');
  for (const [repo, name] of [[cfg.liveRepo, 'LIVE_KEY'], [cfg.publicRepo, 'PUBLIC_KEY']]) {
    const url = `repos/${repo}/keys`;
    const found = list(url).filter(k => k.title === title);
    const saved = secrets.some(s => s.name === name);
    if (found.length === 1 && found[0].read_only === false && saved) continue;
    if (found.length || saved) throw Error('鍵の組が確認できません');
    const folder = mkdtempSync(join(temp, 'gate-key-'));
    try {
      const file = join(folder, 'deploy');
      runner('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', title, '-f', file], {});
      const key = readFileSync(file + '.pub', 'utf8').trim();
      if (!key.startsWith('ssh-ed25519 ')) throw Error('公開鍵が違います');
      api(url, 'POST', { title, key, read_only: false });
      runner('gh', ['secret', 'set', name, '--env', 'release', '-R', cfg.gateRepo], { input: readFileSync(file) });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

function allowDeploy({ api, ruleset }, repo) {
  const rule = ruleset(repo, 'protect-release-next');
  if (!rule || !isId(rule.id) || !Array.isArray(rule.bypass_actors) || rule.enforcement !== 'active') throw Error('決まりが読めません');
  if (rule.bypass_actors.some(isDeploy)) return;
  const { name, target, enforcement, conditions, rules, bypass_actors } = rule;
  api(`repos/${repo}/rulesets/${rule.id}`, 'PUT', { name, target, enforcement, conditions, rules, bypass_actors: [...bypass_actors, bypass] });
}

// 写しでないリポジトリには取り込む元が無く、GitHub はこの項目を返さない（2026-12-24 に実物で確認）。
// 写しで項目が無いときは、許しているのか分からないので補わない。返ってきた値も変えない。
export function gateRules(rules) {
  const missing = r => r?.type === 'update' && r.parameters?.update_allows_fetch_and_merge === undefined;
  const needsRepo = Array.isArray(rules) && rules.some(missing);
  function resolve(repo) {
    if (!needsRepo || repo?.fork !== false) return rules;
    return rules.map(r => {
      if (!missing(r)) return r;
      const params = r.parameters ?? {};
      if (typeof params !== 'object' || Array.isArray(params)) return r;
      return { ...r, parameters: { ...params, update_allows_fetch_and_merge: false } };
    });
  }
  return { needsRepo, resolve };
}

function closeRoad({ api, ruleset }, cfg) {
  const protect = ruleset(cfg.publicRepo, 'protect-release-next');
  if (protect?.enforcement !== 'active' || !protect.bypass_actors?.some(isDeploy)) {
    throw Error('公開用のデプロイ用の鍵の例外がありません');
  }
  for (const repo of [cfg.liveRepo, cfg.publicRepo]) {
    const existing = ruleset(repo, onlyGate.name);
    if (!existing) {
      api(`repos/${repo}/rulesets`, 'POST', onlyGate);
      continue;
    }
    const { needsRepo, resolve } = gateRules(existing.rules);
    const rules = resolve(needsRepo ? api('repos/' + repo) : undefined);
    for (const [key, value] of Object.entries(onlyGate)) {
      const actual = key === 'rules' ? rules : existing[key];
      if (!isDeepStrictEqual(actual, value)) throw Error(`${repo} の決まりが違います`);
    }
  }
}

const steps = ['AI 用のアカウントを確かめます', '出す係の公開リポジトリを作ります', '出す係を main に送ります',
  '待ち時間と枝を設定します', 'デプロイ用の鍵を 2 組用意します', '公開用の決まりに鍵の例外を足します', '共同作業者に招きます'];

export function main({ args = process.argv.slice(2), runner = run, log = console.log, cfg = config,
  temp = tmpdir(), root = fileURLToPath(new URL('../', import.meta.url)) } = {}) {
  const [mode = 'plan', ...rest] = args[0]?.startsWith('--') ? ['plan', ...args] : args;
  const login = rest[1];
  if (!['plan', 'prepare', 'close-old-road'].includes(mode)
    || (mode === 'close-old-road' ? rest.length : (rest.length || mode === 'prepare')
      && (rest.length !== 2 || rest[0] !== '--ai' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(login)))) throw Error('引数が違います');
  if (mode === 'plan') return steps.forEach((step, i) => log(`${i + 1}. ${step}`));
  const gh = client(runner);
  const { api, list } = gh;
  if (api('user').id !== cfg.owner.id) throw Error('持ち主のログインではありません');
  if (api('orgs/' + cfg.liveRepo.split('/')[0]).deploy_keys_enabled_for_repositories !== true) {
    log('組織の Settings → Member privileges → Deploy keys で有効にしてください。');
    throw Error('組織の鍵が使えません');
  }
  checkKeys(list, cfg, mode === 'close-old-road');
  if (mode === 'close-old-road') return closeRoad(gh, cfg);
  function done(step) { log(`${step}. ${steps[step - 1]}（完了）`); }
  const ai = api('users/' + login);
  if (ai.type !== 'User' || !isId(ai.id) || ai.id === cfg.owner.id || ai.login.toLowerCase() !== login.toLowerCase()) {
    throw Error('AI 用のアカウントが違います');
  }
  cfg = { ...cfg, ai: { login: ai.login, id: ai.id } };
  done(1);
  const found = list('user/repos?affiliation=owner').some(r => r.full_name.toLowerCase() === cfg.gateRepo.toLowerCase());
  const gate = found ? api('repos/' + cfg.gateRepo) : api('user/repos', 'POST', {
    name: cfg.gateRepo.split('/')[1], private: false, has_issues: true, has_wiki: false, has_projects: false,
  });
  if (gate.full_name !== cfg.gateRepo || gate.private !== false || gate.has_issues !== true
    || gate.has_wiki !== false || gate.has_projects !== false || gate.fork !== false) throw Error('出す係の形が違います');
  done(2);
  sendGate({ runner, temp, root, cfg }, list);
  done(3);
  setEnvironments(gh, cfg, log);
  done(4);
  keys(gh, { runner, temp, cfg });
  done(5);
  allowDeploy(gh, cfg.publicRepo);
  done(6);
  for (const repo of [cfg.devRepo, cfg.publicRepo]) {
    const url = 'repos/' + repo;
    if (list(url + '/collaborators').some(c => c.id === ai.id && c.permissions?.push === true)) continue;
    if (list(url + '/invitations').some(i => i.invitee?.id === ai.id && i.permissions === 'write')) continue;
    api(url + '/collaborators/' + ai.login, 'PUT', { permission: 'push' });
  }
  done(7);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); }
  catch (error) {
    console.error('準備を中止しました。最後に完了した手順と設定を確認してください。', reasonLine(error));
    process.exitCode = 1;
  }
}
