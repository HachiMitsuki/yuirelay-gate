import { isDeepStrictEqual } from 'node:util';
import { decode } from './git.mjs';
import { classifyMigration } from './sql.mjs';
import { verifyMinisign } from './minisign.mjs';
import { bundlePath, categories, desktopFiles, excludedFromPublic, isVersion, personalInfoPatterns, requireSha } from './rules.mjs';

const regular = entry => ['100644', '100755'].includes(entry?.mode);
const normalized = data => decode(data).replace(/\r\n?/g, '\n');
const migration = path => /^migrations\/[^/]+\.sql$/.test(path);

export function bundle(tree) {
  const migrations = [...tree.keys()].filter(path => migration(path) && regular(tree.get(path))).sort()
    .map(path => ({ name: path.slice('migrations/'.length), sql: normalized(tree.get(path).data) }));
  return '// 自動で作る。手で直さない。npm run migrations:bundle\n'
    + 'export const bundledMigrations: readonly { name: string; sql: string }[] = '
    + JSON.stringify(migrations, null, 2) + ';\n';
}

function packageData(tree) {
  const entry = tree.get('package.json');
  if (!regular(entry)) return {};
  return JSON.parse(decode(entry.data)) ?? {};
}

function lockChanged(before, after) {
  function read(tree) {
    const entry = tree.get('package-lock.json');
    if (!regular(entry)) throw Error('部品の記録がありません');
    const lock = JSON.parse(decode(entry.data));
    if (!lock || typeof lock !== 'object' || Array.isArray(lock)) throw Error('部品の記録が読めません');
    delete lock.version;
    delete lock.packages?.['']?.version;
    return lock;
  }
  try {
    return !isDeepStrictEqual(read(before), read(after));
  } catch {
    return true;
  }
}

function versionNumber(value) {
  return value.split('.').reduce((n, part) => n * 10000 + Number(part), 0);
}

function desktop(tree, publicKeyB64) {
  const [exe, sig, latest] = desktopFiles.map(path => tree.get(path));
  if (![exe, sig, latest].every(regular)) return null;
  const signatureB64 = decode(sig.data).trim();
  const manifest = JSON.parse(decode(latest.data));
  const signed = verifyMinisign({ publicKeyB64, signatureB64, data: exe.data });
  if (!signed.ok || signed.version !== manifest?.version
    || signatureB64 !== manifest.platforms?.['windows-x86_64']?.signature) return null;
  return signed.timestamp;
}

function desktopOK(before, after, cfg) {
  const current = desktop(after, cfg.updaterPublicKey);
  if (current === null) return false;
  if (!desktopFiles.some(path => before.has(path))) return true;
  const previous = desktop(before, cfg.updaterPublicKey);
  return previous !== null && current > previous;
}

function executable(path, data) {
  if (/\.(exe|msi|msix|dmg|pkg|apk|aab|bat|cmd|ps1|sh|vbs|scr|com|jar|deb|rpm|appimage|zip|7z|rar|gz|tgz|xz|cab|iso|img)$/i.test(path)) return true;
  const magic = data.subarray(0, 4).toString('hex');
  return /^(4d5a|504b0304|2321|7f454c46|feedface|feedfacf|cafebabe|cefaedfe|cffaedfe|bebafeca)/.test(magic);
}

function hosts(tree) {
  const values = new Set();
  for (const [path, entry] of tree) {
    if (!regular(entry) || !/^(src\/|functions\/|push-cron\/|index\.html$|public\/.*\.js$)/.test(path)) continue;
    for (const match of entry.data.toString('utf8').matchAll(/https?:\/\/([^\s/?#'"`<>\\]+)/gi)) {
      values.add(match[1].toLowerCase());
    }
  }
  return values;
}

function unsafeMigration(path, entry) {
  return !migration(path) || !regular(entry) || !classifyMigration(decode(entry.data)).additive;
}

export function inspect({ git, base, sha, kind, cfg }) {
  requireSha(base);
  requireSha(sha);
  if (!['next', 'release'].includes(kind)) throw Error('候補の種類が違います');
  const before = git.snapshot(base);
  const after = git.snapshot(sha);
  const paths = git.diff(base, sha);
  const oldPkg = packageData(before);
  const pkg = packageData(after);
  const version = isVersion(pkg.version) ? pkg.version : null;
  const baseVersion = isVersion(oldPkg.version) ? oldPkg.version : null;
  const fail = [], red = [], caution = [], counts = {};
  for (const path of paths) {
    const category = categories(path);
    counts[category] = (counts[category] ?? 0) + 1;
  }

  if (kind === 'next' && !isDeepStrictEqual(git.parents(sha), [base])) fail.push('not-one-commit');
  if (!version || !baseVersion || versionNumber(version) < versionNumber(baseVersion) + Number(kind === 'release')) {
    fail.push('bad-version');
  }
  const entries = [...after];
  if (entries.some(([path]) => excludedFromPublic.some(p => p.endsWith('/') ? path.startsWith(p) : path === p))) {
    fail.push('private-file');
  }
  if (entries.some(([path, entry]) => personalInfoPatterns.test(path)
    || (entry.data && personalInfoPatterns.test(entry.data.toString('latin1'))))) fail.push('personal-info');
  if (entries.some(([, entry]) => !regular(entry))) fail.push('odd-entry');
  const generated = after.get(bundlePath);
  if (!regular(generated) || normalized(generated.data) !== bundle(after)) fail.push('bundle-mismatch');
  if (paths.some(p => desktopFiles.includes(p)) && !desktopOK(before, after, cfg)) fail.push('desktop-signature');

  if (paths.some(p => p.startsWith('public/') && !desktopFiles.includes(p)
    && (p.startsWith('public/downloads/') || (regular(after.get(p)) && executable(p, after.get(p).data))))) {
    red.push('receiver-exe');
  }
  if (paths.some(p => p.startsWith('migrations/') && (before.has(p) || unsafeMigration(p, after.get(p))))) {
    red.push('db-change');
  }
  if (kind === 'release') red.push('distribute');
  if (paths.includes('public/_headers')) caution.push('headers');
  const previous = hosts(before);
  if ([...hosts(after)].some(host => !previous.has(host))) caution.push('new-hosts');
  if ((paths.includes('package-lock.json') && lockChanged(before, after)) || ['dependencies', 'devDependencies', 'scripts']
    .some(k => !isDeepStrictEqual(pkg[k], oldPkg[k]))) caution.push('packages');
  if (paths.some(p => /^(src\/server\/downloads\.ts$|functions\/downloads\/|vite\.config\.[^/]+$|public\/(_redirects|_routes\.json)$)/.test(p))) {
    caution.push('delivery');
  }
  if (paths.some(p => p.startsWith('.github/'))) caution.push('workflows');
  return { version, baseVersion, fail, red, caution, counts, files: paths.length };
}
