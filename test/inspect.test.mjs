import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { bundle, inspect } from '../lib/inspect.mjs';
import { bundlePath, desktopFiles, fail, red, caution } from '../lib/rules.mjs';

const cfg = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const base = 'a'.repeat(40), sha = 'b'.repeat(40);
const blob = (text, mode = '100644') => ({ mode, data: Buffer.from(text) });
const pkg = (version, extra) => blob(JSON.stringify({ version, ...extra }));
const old = new Map([['package.json', pkg('1.9.0')], ['migrations/1.sql', blob('CREATE TABLE t(x);')],
  ['src/app.js', blob('https://old.test/a')]]);
old.set(bundlePath, blob(bundle(old)));

function check(changes = {}, { before = old, kind = 'next', parents = [base] } = {}) {
  const after = new Map(before);
  for (const [path, value] of Object.entries(changes)) {
    if (value) after.set(path, value);
    else after.delete(path);
  }
  if (!Object.hasOwn(changes, bundlePath)) after.set(bundlePath, blob(bundle(after).replaceAll('\n', '\r\n')));
  const git = { snapshot: ref => ref === base ? before : after, parents: () => parents,
    diff: () => Object.keys(changes) };
  return inspect({ git, base, sha, kind, cfg });
}

const clean = check({ 'package.json': pkg('1.10.0'), 'migrations/2.sql': blob('ALTER TABLE t ADD y;'),
  'public/app.js': blob('https://old.test/b') });
for (const [type, codes] of Object.entries({ fail, red, caution })) {
  for (const code of Object.keys(codes)) test('検査 ' + code, () => {
    assert.deepEqual(clean[type], []);
    const [changes, options] = {
      'not-one-commit': [{}, { parents: [base, sha] }],
      'bad-version': [{ 'package.json': pkg('1.8.99') }],
      'private-file': [{ 'release-gate/setup/a': blob('a') }],
      'personal-info': [{ 'data.bin': blob('\0a@GMAIL.com') }],
      'odd-entry': [{ link: blob('file', '120000') }],
      'bundle-mismatch': [{ [bundlePath]: blob('') }],
      'desktop-signature': [{ [desktopFiles[0]]: blob('data') }],
      'receiver-exe': [{ 'public/なし': blob('MZ') }],
      'db-change': [{ 'migrations/1.sql': null }],
      distribute: [{ 'package.json': pkg('1.10.0') }, { kind: 'release', parents: [] }],
      delivery: [{ 'src/server/downloads.ts': blob('') }],
      headers: [{ 'public/_headers': blob('') }],
      'new-hosts': [{ 'src/app.js': blob('https://new.test/b') }],
      packages: [{ 'package.json': pkg('1.9.0', { scripts: { build: 'x' } }) }],
      workflows: [{ '.github/a': blob('') }],
    }[code];
    assert.deepEqual(check(changes, options)[type], [code]);
  });
}
test('見落としやすい変更・削除・不正な形式', () => {
  assert.deepEqual(check({}, { kind: 'release' }).fail, ['bad-version']);
  assert.deepEqual(check({ 'package.json': pkg('1.21.0\n') }).fail, ['bad-version']);
  assert.throws(() => check({ 'package.json': blob('{') }));
  assert.deepEqual(check({ 'abc@gmail.com': blob('') }).fail, ['personal-info']);
  assert.deepEqual(check({ sub: { mode: '160000' } }).fail, ['odd-entry']);
  for (const magic of ['7f454c46','feedface','feedfacf','cafebabe','cefaedfe','cffaedfe','bebafeca','2321']) {
    assert.deepEqual(check({ 'public/a': blob(Buffer.from(magic, 'hex')) }).red, ['receiver-exe']);
  }
  for (const name of ['x.ExE', 'downloads/receiver.json']) {
    assert.deepEqual(check({ ['public/' + name]: blob('') }).red, ['receiver-exe']);
  }
  for (const path of ['migrations/1.sql','migrations/2.sql','migrations/file']) {
    assert.deepEqual(check({ [path]: blob('DROP TABLE a') }).red, ['db-change']);
  }
  assert.deepEqual(check({ 'package-lock.json': blob('') }).caution, ['packages']);
  const before = new Map(old);
  before.set('public/downloads/file', blob(''));
  before.set(desktopFiles[0], blob(''));
  const deleted = check({ 'public/downloads/file': null, [desktopFiles[0]]: null }, { before });
  assert.deepEqual(deleted.fail, ['desktop-signature']);
  assert.deepEqual(deleted.red, ['receiver-exe']);
});
const root = new URL('../../', import.meta.url);
test('開発用の束ねと署名の組・同じ時刻は不可', { skip: !existsSync(new URL(desktopFiles[0], root)) }, () => {
  const tree = new Map();
  for (const name of readdirSync(new URL('migrations/', root))) {
    tree.set('migrations/' + name, blob(readFileSync(new URL('migrations/' + name, root))));
  }
  assert.equal(bundle(tree), readFileSync(new URL(bundlePath, root), 'utf8').replaceAll('\r\n','\n'));
  const files = Object.fromEntries(desktopFiles.map(p => [p, blob(readFileSync(new URL(p, root)))]));
  assert.deepEqual(check(files).fail, []);
  assert.deepEqual(check(files, { before: new Map([...old, ...Object.entries(files)]) }).fail, ['desktop-signature']);
  files[desktopFiles[2]] = blob('{"version":"1.0.0"}');
  assert.deepEqual(check(files).fail, ['desktop-signature']);
});

test('lockの版だけ無視', () => {
  const path = 'package-lock.json';
  const lock = (version, dep = '1') => blob(JSON.stringify({ version, packages: { '': { version }, lib: { version: dep } } }));
  const before = new Map(old).set(path, lock('1.0.0'));
  const compare = file => check({ [path]: file }, { before }).caution;
  assert.deepEqual(compare(lock('2.0.0')), []);
  for (const data of [lock('2.0.0','2'), null, blob('{')]) assert.deepEqual(compare(data), ['packages']);
  before.set(path, blob('{'));
  assert.deepEqual(compare(lock('1.0.0')), ['packages']);
});
test('配布経路と書庫', () => {
  for (const path of ['src/server/downloads.ts', 'functions/downloads/a.ts', 'vite.config.ts',
    'vite.config.js', 'public/_redirects', 'public/_routes.json']) {
    const report = check({ [path]: blob('') });
    assert.deepEqual(report.red, []);
    assert.deepEqual(report.caution, ['delivery']);
  }
  for (const ext of ['zip','7z','RAR','gz','tgz','xz','cab','iso','img']) {
    assert.deepEqual(check({ ['public/a.' + ext]: blob('') }).red, ['receiver-exe']);
  }
  assert.deepEqual(check({ 'public/a': blob(Buffer.from('504b0304','hex')) }).red, ['receiver-exe']);
  assert.deepEqual(check({ 'public/a.wasm': blob('') }).red, []);
});
