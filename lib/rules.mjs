export const excludedFromPublic = [
  'wrangler.toml', 'docs/2026-12-17_タスクを速く回す仕組みの設計.md',
  'release-gate/', 'scripts/propose-release.mjs',
];
export const personalInfoPatterns = /mitsu[k]ii|desktop-uhs5hu[v]|D:[\\/]clau[d]e|@gmail[.]com/i;
export const bundlePath = 'src/server/migrations-bundle.ts';
export const installer = 'public/downloads/Xandurbolte_x64-setup.exe';
export const desktopFiles = [installer, installer + '.sig', 'public/downloads/latest.json'];

export const categoryNames = ['画面', 'サーバー', 'データベース', '部品', '受け取り役', 'パソコン版', 'テスト', '文書', 'そのほか'];
export function categories(path) {
  if (path === bundlePath || path.startsWith('migrations/')) return 'データベース';
  if (desktopFiles.includes(path) || path.startsWith('desktop/')) return 'パソコン版';
  if (/^(receiver(-rs)?|public\/downloads)\//.test(path)) return '受け取り役';
  if (/^(src\/client|public)\//.test(path) || path === 'index.html') return '画面';
  if (/^(src|functions|push-cron)\//.test(path)) return 'サーバー';
  if (/^package(-lock)?\.json$/.test(path)) return '部品';
  if (/^(tests|bench)\//.test(path)) return 'テスト';
  if (path.endsWith('.md') || path.startsWith('docs/')) return '文書';
  return 'そのほか';
}

export const fail = {
  'not-one-commit': '候補が、今の本番の上の 1 コミットになっていません',
  'bad-version': '版の番号が読めないか、今の本番より小さいです',
  'private-file': '公開しない決まりのファイルが入っています',
  'personal-info': '個人情報の検索に当たりました',
  'odd-entry': 'ふつうのファイルでない物が入っています',
  'bundle-mismatch': '表の更新の束ねが、元のファイルと合っていません',
  'desktop-signature': 'パソコン版の署名が確かめられません',
};
export const red = {
  'receiver-exe': '受け取り役の実行ファイル（人のパソコンで動く物）',
  'db-change': 'データベースの表を「足す」以外で変える更新',
  'distribute': 'ほかの人に配る版',
};
export const caution = {
  'headers': '画面の守りの設定',
  'new-hosts': '新しい外の住所への通信',
  'packages': '部品（外のプログラム）の入れ替え',
  'delivery': '受け取り役を渡すプログラム',
  'workflows': 'GitHub の自動の仕組み',
};

export const isSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
export const isVersion = value => typeof value === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value);
export const isId = value => Number.isSafeInteger(value) && value > 0;
export function requireSha(value) {
  if (!isSha(value)) throw Error('コミットの番号が読めません');
  return value;
}
export function validCodes(list, table) {
  return Array.isArray(list) && list.every(code => typeof code === 'string' && Object.hasOwn(table, code))
    && new Set(list).size === list.length;
}
