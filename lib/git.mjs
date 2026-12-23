import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireSha } from './rules.mjs';

export const ghCredentials = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];

export function commandName(cmd, args) {
  if (cmd === 'ssh-keygen') return cmd;
  if (cmd !== 'git' && cmd !== 'gh') return '外部命令';
  let i = 0;
  while (args[i]?.startsWith('-')) {
    i += ['-c', '-C', '--git-dir', '--work-tree'].includes(args[i]) ? 2 : 1;
  }
  const action = args[i];
  return action && /^[a-z][a-z0-9-]*$/.test(action) ? cmd + ' ' + action : cmd;
}

export function reasonLine(error, env = process.env) {
  // ファイル操作の例外には一時鍵の絶対パスが含まれる。
  if (error?.path || error?.dest) return 'ファイルを操作できませんでした';
  let text = String(error?.message || '原因が分かりません');
  for (const value of [env.LIVE_KEY, env.PUBLIC_KEY, env.GITHUB_TOKEN, env.GH_TOKEN]) {
    if (value?.trim()) text = text.replaceAll(value.trim(), '***');
  }
  return Array.from(text.replace(/[\r\n\u2028\u2029]+/g, ' ')).slice(0, 200).join('');
}

export function run(cmd, args, { input, cwd, env = {}, allowMissing = false } = {}) {
  const child = { ...process.env, ...env };
  for (const name of ['LIVE_KEY', 'PUBLIC_KEY', 'GITHUB_TOKEN']) delete child[name];
  const failure = () => Error(`命令を実行できませんでした（${commandName(cmd, args)}）`);
  let result;
  try {
    result = spawnSync(cmd, args, {
      input, cwd, env: child, windowsHide: true, maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    throw failure();
  }
  if (allowMissing && result.status === 1) return null;
  if (result.status !== 0 || result.error) throw failure();
  return result.stdout;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const decode = bytes => utf8.decode(bytes);
export const https = repo => `https://github.com/${repo}.git`;
export const head = branch => 'refs/heads/' + branch;
export const tag = version => 'refs/tags/v' + version;

function fields(bytes) {
  if (!bytes.length) return [];
  if (bytes.at(-1) !== 0) throw Error('ファイルの一覧が読めません');
  return decode(bytes.subarray(0, -1)).split('\0');
}

export function repository(cwd, { runner = run, env = {}, owner } = {}) {
  const name = owner?.login ?? 'yuirelay-gate';
  const email = owner ? `${owner.id}+${name}@users.noreply.github.com` : '41898282+github-actions[bot]@users.noreply.github.com';
  const settings = ['-c', `user.name=${name}`, '-c', `user.email=${email}`,
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'push.followTags=false',
    '-c', 'core.hooksPath=disabled-hooks', '--no-replace-objects'];
  function git(args, options = {}) {
    return runner('git', [...settings, ...args], { cwd, ...options,
      env: { ...env, ...options.env, GIT_TERMINAL_PROMPT: '0' } });
  }
  const text = (...args) => decode(git(args)).trim();
  const resolve = ref => requireSha(text('rev-parse', '--verify', '--end-of-options', ref));
  return {
    git, text, resolve,
    init() { git(['init', '--bare', '--initial-branch=main', '--template=']); },
    fetch(repo, ref) {
      git(['fetch', '--no-tags', '--no-recurse-submodules', https(repo), ref]);
      return resolve('FETCH_HEAD');
    },
    tree(sha) { return resolve(requireSha(sha) + '^{tree}'); },
    parents(sha) {
      const headers = git(['cat-file', 'commit', requireSha(sha)]).toString('latin1').split('\n\n', 1)[0];
      return headers.split('\n').filter(s => s.startsWith('parent ')).map(s => requireSha(s.slice(7)));
    },
    ancestor(older, newer) {
      return git(['merge-base', '--is-ancestor', requireSha(older), requireSha(newer)], { allowMissing: true }) !== null;
    },
    commitTree(tree, parents, message) {
      return requireSha(text('commit-tree', requireSha(tree), ...parents.flatMap(p => ['-p', requireSha(p)]), '-m', message));
    },
    diff(base, sha) {
      return fields(git(['diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', '--name-only',
        requireSha(base), requireSha(sha), '--']));
    },
    snapshot(sha) {
      const entries = new Map();
      const ids = new Set();
      for (const row of fields(git(['ls-tree', '-r', '-z', requireSha(sha), '--']))) {
        const match = /^(100644|100755|120000|160000) (blob|commit) ([0-9a-f]{40})\t(.+)$/s.exec(row);
        if (!match) throw Error('ファイルの種類が読めません');
        const [, mode, type, id, path] = match;
        if (entries.has(path) || (type === 'commit') !== (mode === '160000')) throw Error('木が読めません');
        entries.set(path, { mode, id });
        if (type === 'blob') ids.add(id);
      }
      if (!ids.size) return entries;
      // バイナリにも改行が入るため、ヘッダーの長さで切り出す。
      const bytes = git(['cat-file', '--batch'], { input: [...ids].join('\n') + '\n' });
      const blobs = new Map();
      let pos = 0;
      for (const id of ids) {
        const end = bytes.indexOf(10, pos);
        const [hash, type, size] = bytes.toString('ascii', pos, end).split(' ');
        if (end < 0 || hash !== id || type !== 'blob' || !/^\d+$/.test(size)) throw Error('中身が読めません');
        pos = end + 1 + Number(size);
        if (bytes[pos] !== 10) throw Error('中身が足りません');
        blobs.set(id, bytes.subarray(end + 1, pos++));
      }
      if (pos !== bytes.length) throw Error('中身の長さが違います');
      for (const entry of entries.values()) entry.data = blobs.get(entry.id);
      return entries;
    },
    push(repo, refs, key, temp) {
      if (!key?.trim()) throw Error('鍵がありません');
      const folder = mkdtempSync(join(temp, 'deploy-'));
      try {
        const file = join(folder, 'key');
        writeFileSync(file, key.trimEnd() + '\n', { mode: 0o600, flag: 'wx' });
        const quote = path => "'" + path.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
        const hosts = fileURLToPath(new URL('../known_hosts', import.meta.url));
        const command = `ssh -i ${quote(file)} -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${quote(hosts)}`;
        git(['push', ...(refs.length > 1 ? ['--atomic'] : []), `git@github.com:${repo}.git`, ...refs],
          { env: { GIT_SSH_COMMAND: command } });
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

export async function withBare({ git, env }, work) {
  if (git) return work(git);
  const folder = mkdtempSync(join(env.RUNNER_TEMP, 'gate-'));
  try {
    const repo = repository(folder);
    repo.init();
    return await work(repo);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function fetchPair(git, cfg, { base, sha, kind }) {
  if (!['next', 'release'].includes(kind)) throw Error('候補の種類が違います');
  const next = kind === 'next';
  if (git.fetch(next ? cfg.liveRepo : cfg.publicRepo, requireSha(base)) !== base
    || git.fetch(next ? cfg.publicRepo : cfg.liveRepo, requireSha(sha)) !== sha) throw Error('候補を取得できません');
}
