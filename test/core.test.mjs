import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { ownerWord } from '../lib/words.mjs';
import { plan, isOpen, mdhm } from '../lib/clock.mjs';
import { classifyMigration } from '../lib/sql.mjs';
import { verifyMinisign } from '../lib/minisign.mjs';
import { renderTicket, parseTicket, morningMarker, botId } from '../lib/ticket.mjs';
import { decideRelease, noticeTime } from '../lib/decide.mjs';

const cfg = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const at = value => Date.parse('2026-12-22T' + value + '+09:00');
test('持ち主の言葉', () => {
  for (const text of ['とめてから出して', '停止', 'ＳｔＯｐ', 'ｽﾄｯﾌﾟ', '今は止める']) assert.equal(ownerWord(text), 'stop');
  for (const text of ['出して', ' 出してください。！！ ']) assert.equal(ownerWord(text), 'go');
  for (const text of ['再開', '再開して', '再開してください！']) assert.equal(ownerWord(text), 'resume');
  assert.equal(ownerWord('戻してください'), 'back');
  for (const text of ['出していい？', '出して!!!!', '戻して ！', '再開する']) assert.equal(ownerWord(text), null);
});
test('日本時間の境目', () => {
  assert.equal(plan(at('07:59'), cfg).mode, 'night');
  assert.equal(mdhm(plan(at('08:00'), cfg).outAt), '12/22 8:30');
  assert.equal(mdhm(plan(at('23:30'), cfg).outAt), '12/23 0:00');
  assert.equal(plan(at('23:30:01'), cfg).mode, 'night');
  assert.ok(isOpen(at('00:15'), cfg));
  assert.ok(!isOpen(at('00:16'), cfg));
});
const migrations = new URL('../../migrations/', import.meta.url);
test('開発用の表の更新を全件確認', { skip: !existsSync(migrations) }, t => {
  const names = readdirSync(migrations).filter(n => n.endsWith('.sql')).sort();
  t.diagnostic(`${names.length} 本`);
  const nonAdditive = names.filter(n => !classifyMigration(readFileSync(new URL(n, migrations), 'utf8')).additive);
  assert.deepEqual(nonAdditive.map(n => n.slice(0, 4)), ['0013', '0022']);
});
test('SQL の引用符・コメント・文の順序', () => {
  for (const sql of [
    "CREATE TABLE [T] (x TEXT DEFAULT 'a'';DROP'); /* ; */ INSERT INTO `t` VALUES (';')",
    'CREATE TABLE IF NOT EXISTS "x"";" (a); -- DROP\nCREATE TABLE t(a); CREATE UNIQUE INDEX IF NOT EXISTS ix ON t(a);',
    'ALTER TABLE x ADD y; PRAGMA foreign_keys = ON;',
  ]) assert.equal(classifyMigration(sql).additive, true, sql);
  for (const sql of ["CREATE TABLE x(a); /*", "ALTER TABLE x ADD y DEFAULT '", 'CREATE TABLE x([a)', 'DROP TABLE t',
    'CREATE TABLE x(a); INSERT OR IGNORE INTO x VALUES(0)', 'REPLACE INTO x VALUES(1)', 'VACUUM',
    'INSERT INTO x VALUES(1); CREATE TABLE x(a)', 'CREATE TABLE x(a); INSERT INTO x.y VALUES (0)',
    'PRAGMA foreign_keys = OFF', 'CREATE TABLE x(a); INSERT INTO x VALUES(1) ON CONFLICT DO UPDATE SET a=2',
    'CREATE TABLE x(a); UPDATE x SET a=1', 'ALTER TABLE x RENAME TO y', 'CREATE TABLE', '']) {
    assert.equal(classifyMigration(sql).additive, false, sql);
  }
});

const downloads = new URL('../../public/downloads/', import.meta.url);
const exe = new URL('Xandurbolte_x64-setup.exe', downloads);
test('本物のパソコン版と1バイトの改変', { skip: !existsSync(exe) }, () => {
  const data = readFileSync(exe);
  const signatureB64 = readFileSync(new URL(exe.href + '.sig'), 'utf8').trim();
  const manifest = JSON.parse(readFileSync(new URL('latest.json', downloads)));
  assert.equal(signatureB64, manifest.platforms['windows-x86_64'].signature);
  const input = { data, signatureB64, publicKeyB64: cfg.updaterPublicKey };
  const signed = verifyMinisign(input);
  assert.ok(signed.ok);
  assert.equal(signed.version, '0.3.6');
  assert.equal(verifyMinisign({ ...input, publicKeyB64: signedData('Ed').publicKeyB64 }).ok, false);
  data[100] ^= 1;
  assert.equal(verifyMinisign(input).ok, false);
});

const b64 = data => Buffer.from(data).toString('base64');
function signedData(mode) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const data = Buffer.from('data');
  const sig = sign(null, mode === 'Ed' ? data : createHash('blake2b512').update(data).digest(), privateKey);
  const comment = 'timestamp:123\tfile:a.exe\tversion:0.3.6';
  const packet = b64(Buffer.concat([Buffer.from(mode + '12345678'), sig]));
  const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
  const signatureB64 = b64(`untrusted comment: a\n${packet}\ntrusted comment: ${comment}\n${b64(global)}\n`);
  const publicKeyB64 = b64('untrusted comment: key\n' + b64(Buffer.concat([Buffer.from('Ed12345678'), key])));
  return { publicKeyB64, signatureB64, data };
}
for (const mode of ['ED', 'Ed']) test(`署名 ${mode}・添え書き・別鍵`, () => {
  const input = signedData(mode);
  assert.equal(verifyMinisign(input).timestamp, 123);
  assert.equal(verifyMinisign({ ...input, publicKeyB64: signedData(mode).publicKeyB64 }).ok, false);
  const changed = Buffer.from(input.signatureB64, 'base64').toString().replace('123', '456');
  assert.equal(verifyMinisign({ ...input, signatureB64: b64(changed) }).ok, false);
  assert.equal(verifyMinisign({ ...input, signatureB64: '!' }).ok, false);
});

const now = at('19:15');
const base = 'b'.repeat(40);
const result = { version: '1.21.1', baseVersion: '1.21.0', red: [], caution: [], fail: [], counts: { 画面: 2 }, files: 2 };
const input = { now, base, sha: 'c'.repeat(40), kind: 'next', result, request: 1, cfg };
const issue = { ...renderTicket(input), user: { id: botId }, state: 'open', created_at: new Date(now).toISOString() };
const ticket = parseTicket(issue);
test('札の表示と改変防止', () => {
  assert.equal(issue.title, 'v1.21.1 を 19:45 に出します');
  for (const bad of [{ user: { id: 1 } }, { labels: [] }, { body: issue.body + '\n' + issue.body },
    { body: issue.body.replace('"red":[]', '"red":["unknown"]') }, { body: issue.body + 'x' }]) {
    assert.throws(() => parseTicket({ ...issue, ...bad }));
  }
  for (const bad of [{ counts: { unknown: 2 } }, { version: '1.2.3\n@xxx' }, { caution: ['toString'] }, { files: '2' }]) {
    assert.throws(() => renderTicket({ ...input, result: { ...result, ...bad } }));
  }
  const night = renderTicket({ ...input, now: at('01:00') });
  assert.deepEqual(night.assignees, []);
  assert.ok(!night.body.includes('@'));
});
const comment = (body, id = cfg.owner.id, time = now) => ({ body, user: { id }, created_at: new Date(time).toISOString(), direct: true });
const normal = { cfg, issue, ticket, comments: [], stopIssues: [], liveHead: base, now: at('19:45'), noticeAt: now };
const risk = { ...ticket, red: ['db-change'] };
for (const [name, change, action] of [
  ['30分経過', {}, 'go'],
  ['停止の札', { stopIssues: [{}], comments: [comment('出して')] }, 'no'],
  ['閉じた札', { issue: { ...issue, state: 'closed' } }, 'no'],
  ['待ちの印なし', { issue: { ...issue, labels: [] } }, 'no'],
  ['持ち主の止めて', { comments: [comment('出して'), comment('止めて')] }, 'no'],
  ['先頭が変わった', { liveHead: input.sha, comments: [comment('出して')] }, 'no'],
  ['赤', { ticket: risk }, 'no'],
  ['待ち時間の前', { now: now + 1799999 }, 'no'],
  ['夜', { now: at('01:00') + 86400000 }, 'later'],
  ['持ち主の出して', { ticket: risk, comments: [comment('出して')], now, noticeAt: null }, 'go'],
  ['メールから書いた出して', { ticket: risk, comments: [{ ...comment('出して'), direct: false }] }, 'no'],
  ['印の無い出して', { comments: [{ ...comment('出して'), direct: undefined }] }, 'no'],
  ['メールから書いた止めて', { comments: [{ ...comment('止めて'), direct: false }] }, 'no'],
  ['メールから書いた、合図でない言葉', { comments: [{ ...comment('了解'), direct: false }] }, 'go'],
  ['別人の出して', { ticket: risk, comments: [comment('出して', 9)] }, 'no'],
  ['別人の止めて', { comments: [comment('止めて', 9)] }, 'go'],
  ['過去・匿名', { comments: [comment('止めて', cfg.owner.id, now - 1), { body: '止めて' }] }, 'go'],
  ['朝の知らせなし', { ticket: { ...ticket, night: true }, noticeAt: null }, 'no'],
  ['壊れた日付', { issue: { ...issue, created_at: '2026-02-30T00:00:00Z' } }, 'no'],
  ['コメントの日付不明', { comments: [{ ...comment('出して'), created_at: 'bad' }] }, 'no'],
]) test('公開判定 ' + name, () => assert.equal(decideRelease({ ...normal, ...change }).action, action));
// 夜（0〜8 時）でも、持ち主が自分で「出して」と書いたときだけは朝を待たない。30 分待ちだけでは夜に出ない。
const aiId = cfg.ai.id || 9; // 開発用の設定では番号が空なので、別人の番号で試す
const midnight = at('01:00') + 86400000;
const sleeping = { ...normal, ticket: { ...ticket, night: true }, now: midnight, noticeAt: null };
const atNight = (body, id) => comment(body, id, midnight - 60000);
for (const [name, change, action] of [
  ['持ち主の出して', { comments: [atNight('出して')] }, 'go'],
  ['昼に立てた札でも持ち主の出して', { ticket, noticeAt: now, comments: [atNight('出して')] }, 'go'],
  ['赤でも持ち主の出して', { ticket: { ...risk, night: true }, comments: [atNight('出して')] }, 'go'],
  ['だれも書かない', {}, 'no'],
  ['AI 用アカウントの出して', { comments: [atNight('出して', aiId)] }, 'no'],
  ['昼に立てた札に AI 用アカウントの出して', { ticket, noticeAt: now, comments: [atNight('出して', aiId)] }, 'later'],
  ['出す係自身の出して', { comments: [atNight('出して', botId)] }, 'no'],
  ['持ち主の出してと止めて', { comments: [atNight('出して'), atNight('止めて')] }, 'no'],
  ['持ち主の止めてと AI 用アカウントの出して', { comments: [atNight('止めて'), atNight('出して', aiId)] }, 'no'],
  ['全部停止の札があるときの出して', { stopIssues: [{}], comments: [atNight('出して')] }, 'no'],
]) test('夜の公開判定 ' + name, () => {
  assert.ok(!isOpen(midnight, cfg));
  assert.notEqual(aiId, cfg.owner.id);
  assert.equal(decideRelease({ ...sleeping, ...change }).action, action);
});
test('朝の知らせは最初のものだけ', () => {
  const night = { ...ticket, night: true };
  const list = [comment(morningMarker), comment(morningMarker, botId, now - 1)];
  assert.equal(noticeTime(issue, night, list), null);
  list.push(comment(morningMarker, botId, now + 20), comment(morningMarker, botId, now + 10));
  assert.equal(noticeTime(issue, night, list), now + 10);
});

test('SQL改行・条件付き作成・一意索引', () => {
  for (const eol of ['\r', '\r\n']) {
    assert.equal(classifyMigration('CREATE TABLE t(x); -- memo' + eol + 'DROP TABLE users;').additive, false);
  }
  const maybe = 'CREATE TABLE IF NOT EXISTS users(x); ';
  for (const sql of [maybe + 'INSERT INTO users VALUES(1)', maybe + 'CREATE UNIQUE INDEX ux ON users(x)',
    'CREATE UNIQUE INDEX IF NOT EXISTS ix ON t(a)']) assert.equal(classifyMigration(sql).additive, false);
  for (const sql of ['CREATE TABLE t(a); CREATE UNIQUE INDEX ix ON [T](a)',
    'CREATE INDEX ix ON users(x)', 'ALTER TABLE users ADD COLUMN n INTEGER CHECK(n>0)']) {
    assert.equal(classifyMigration(sql).additive, true);
  }
});
