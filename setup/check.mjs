import { pathToFileURL } from 'node:url';
import { config } from '../lib/github.mjs';
import { run, head, reasonLine } from '../lib/git.mjs';
import { isId } from '../lib/rules.mjs';
import { environments, mainOnly, isDeploy, onlyGate, onlyGateKey, gateRules } from './setup.mjs';

export async function main({ cfg = config, runner = run, fetch = globalThis.fetch, log = console.log } = {}) {
  let failed = false;
  function show(label, value) {
    if (value === false) failed = true;
    const status = value === undefined ? '見られない（持ち主のログインで見てください）' : value ? 'OK' : 'NG';
    log(`${label}　${status}`);
  }
  async function read(route) {
    try {
      return JSON.parse(runner('gh', ['api', route], {}).toString());
    } catch {
      try {
        const response = await fetch('https://api.github.com/' + route, {
          redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (response.ok) return await response.json();
      } catch {
        // ログインなしでは見えない項目も、他の点検は続ける。
      }
    }
  }
  async function list(path) {
    const rows = [];
    for (let page = 1; ; page++) {
      const items = await read(`${path}?per_page=100&page=${page}`);
      if (!Array.isArray(items)) return undefined;
      rows.push(...items);
      if (items.length < 100) return rows;
    }
  }
  const gate = 'repos/' + cfg.gateRepo;
  const repo = await read(gate);
  show('出す係が公開', repo && repo.private === false);
  for (const [name, wait] of environments(cfg)) {
    const path = gate + '/environments/' + name;
    const env = await read(path);
    const policies = await read(path + '/deployment-branch-policies');
    const rules = env?.protection_rules;
    show(name + ' の待ち時間', rules && (rules.find(r => r.type === 'wait_timer')?.wait_timer ?? 0) === wait);
    show(name + ' の枝が main だけ', env && policies && env.deployment_branch_policy?.protected_branches === false
      && env.deployment_branch_policy.custom_branch_policies === true && policies.total_count === 1 && mainOnly(policies.branch_policies));
    show(name + ' の管理者の例外なし', env?.can_admins_bypass === undefined ? undefined : env.can_admins_bypass === false);
  }
  for (const repo of [cfg.liveRepo, cfg.publicRepo]) {
    const keys = await list(`repos/${repo}/keys`);
    show(repo + ' の書ける鍵が出す係の 1 本だけ', keys && onlyGateKey(keys));
    const path = `repos/${repo}/rulesets`;
    const rows = await list(path);
    for (const name of ['protect-release-next', onlyGate.name]) {
      const label = repo + ' ' + name;
      const row = rows?.find(r => r.name === name);
      if (!row) {
        show(label, rows ? false : undefined);
        continue;
      }
      const rule = await read(path + '/' + row.id);
      const refs = rule?.conditions?.ref_name;
      const exclusive = name === onlyGate.name;
      const { needsRepo, resolve } = gateRules(exclusive ? rule?.rules : undefined);
      const rules = resolve(needsRepo ? await read('repos/' + repo) : undefined);
      show(label + ' が有効', rule && rule.enforcement === 'active' && rule.target === 'branch'
        && refs?.include?.includes(head('next')) === true && refs.exclude?.length === 0
        && refs.include.includes(head('release')) && (!exclusive || (refs.include.length === 2
          && rules?.some(r => r.type === 'update' && r.parameters?.update_allows_fetch_and_merge === false) === true)));
      const actors = rule?.bypass_actors;
      show(label + ' の例外', Array.isArray(actors) ? (exclusive ? actors.length === 1 && isDeploy(actors[0])
        : repo === cfg.liveRepo ? actors.length === 0 : actors.some(isDeploy)
          && actors.every(a => isDeploy(a) || (a.actor_type === 'RepositoryRole' && a.actor_id === 5 && a.bypass_mode === 'pull_request'))) : undefined);
    }
  }
  const remote = await read(gate + '/contents/config.json?ref=main');
  let valid, aiId;
  if (remote) {
    try {
      const { ai } = JSON.parse(Buffer.from(remote.content, 'base64').toString());
      valid = isId(ai.id) && ai.id !== cfg.owner.id;
      if (valid) aiId = ai.id;
    } catch { valid = false; }
  }
  show('config.json の AI の番号', valid);
  const gateMembers = await list(gate + '/collaborators');
  const liveMembers = await list(`repos/${cfg.liveRepo}/collaborators`);
  show('出す係の共同作業者が持ち主だけ', gateMembers && gateMembers.length === 1 && gateMembers[0].id === cfg.owner.id);
  show('組織の写しの共同作業者に AI の番号がいない', liveMembers && aiId
    && liveMembers.every(user => isId(user.id) && user.id !== aiId));
  return failed ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error('点検できませんでした。', reasonLine(error));
    process.exitCode = 1;
  });
}
