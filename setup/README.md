# 出す係の準備（最初の 1 回）

本番に出す鍵を、AI のいるパソコンから「出す係」（GitHub の別の置き場）へ移す手順です。上から順に進めます。

- 使う物: スマホ、このパソコン、AI（Claude Code）
- **命令を打つのは AI です。** あなたは、画面での操作と、AI に「はい」と答えるだけです
- **途中でやめて大丈夫です。** 5 を終えるまでは、今までの出し方がそのまま使えます
- 守りが働くのは 6 まで全部終わってからです。それまでは今までと同じで、安全にはなっていません

| 順 | すること | だれが |
| --- | --- | --- |
| 1 | 自分のアカウントを固める | あなた |
| 2 | AI 用の GitHub アカウントを作る | あなた |
| 3 | 出す係を作る | AI（あなたは「はい」と、画面で 5 か所） |
| 4 | 小さな版で試す | AI と、あなたのスマホ |
| 5 | 今までの出し方を閉じる | AI（あなたは「はい」） |
| 6 | パソコンから自分の鍵を外す | あなた |

## 1. 自分のアカウントを固める

出す係に「出して」と言えるのは、あなたの GitHub アカウントだけになります。そこを取られると守りが無くなるので、先に固めます。

1. GitHub: https://github.com/settings/security を開き、**Passkeys** の **Add a passkey** でスマホを登録する。2 段階（Two-factor authentication）も入れる
2. Cloudflare: 右上の人の絵 → **Profile** → **Authentication** で 2 段階を入れる
3. この 2 つに登録しているメールのアカウントにも、パスキーか 2 段階を入れる（パスワードの作り直しに使われるため）

## 2. AI 用の GitHub アカウントを作る

1. **自分のとは別のメールアドレス**を用意する（GitHub は 1 つのアドレスで 1 アカウントだけ）
2. ブラウザのシークレットウィンドウで https://github.com/signup を開き、作る
3. そのアカウントにも 2 段階を入れる。パスワードと予備の番号は、AI の読めない所（スマホのパスワード管理など）に置く
4. AI に「AI 用のアカウントを作った。名前は〇〇」と伝える。**パスワードは伝えない**

## 3. 出す係を作る

### 3-1. 組織で、出す係の鍵を使えるようにする【あなた】

1. https://github.com/organizations/Xandurbolte/settings/member_privileges を開く
2. **Deploy keys** を **Enabled** にして **Save**

はじめは切れていて、このままだと出す係が本番に届かないためです。

### 3-2. 作る【AI】

AI に「出す係の準備をして」と頼みます。AI は次の順で進め、変える前に「はい／いいえ」を聞きます。

```powershell
# 開発用リポジトリの release-gate フォルダで
node setup/setup.mjs plan                          # 何をするかを出すだけ（何も変えない）
node setup/setup.mjs prepare --ai <AI用の名前>      # 「はい」のあと
```

`prepare` がすること: AI 用アカウントの確認 → 出す係の公開リポジトリを作る → プログラムを入れる → 待ち時間 30 分 → 鍵 2 組 → 枝の決まりの例外 → AI 用アカウントを招く。鍵は画面に出ません。作る途中で一時ファイルになりますが、入れたらすぐ消します（このときのパソコンは、今までと同じで「信用できる」のが前提です）。途中で止まったら、理由を直してもう一度同じ命令を打てば、済んだ所は飛ばします。

### 3-3. 画面でしか切れない印を外す【あなた】

1. https://github.com/HachiMitsuki/yuirelay-gate/settings/environments を開く
2. **wait-30** を開き、**Allow administrators to bypass configured protection rules** の印を外して **Save protection rules**
3. **release** でも同じことをする

### 3-4. ほかのアプリから出す係を見えなくする【あなた】

出す係を書き換えられるアプリがあると、そこから鍵を取られるためです。

1. https://github.com/settings/installations を開く
2. 並んでいるアプリ（Cloudflare・Claude など）を 1 つずつ **Configure** で開く
3. **All repositories** になっていたら **Only select repositories** に変え、今使っているリポジトリだけを選ぶ。**`yuirelay-gate` は選ばない** → **Save**

### 3-5. スマホで知らせを受け取る【あなた】

1. スマホに GitHub のアプリを入れ、**自分の**アカウントで入る
2. 自分の絵 → 歯車 → 知らせの設定（Android は **Configure Notifications**、iPhone は **Notifications**）
3. **Direct Mentions** と **Assignments** を入れる

### 3-6. AI 用アカウントで招待を受ける【あなた】

2 のシークレットウィンドウ（AI 用アカウント）で、次の 2 つを開いて **Accept invitation** を押す。

- https://github.com/HachiMitsuki/xandurbolte-app/invitations
- https://github.com/HachiMitsuki/xandurbolte/invitations

### 3-7. このパソコンに AI 用アカウントを足す【あなたと AI】

AI に「AI 用アカウントを gh に足して」と頼む。画面に出た番号を、**AI 用アカウントで入ったブラウザ**に入れる。自分のアカウントはまだ外さない。

### 3-8. 点検【AI】

AI に「出す係を点検して」と頼む（`node setup/check.mjs`。見るだけ。gh は、まだあなたのアカウントのまま）。`NG` が残るのは `only-gate-updates` だけのはずです（5 で入れるため）。

## 4. 小さな版で試す

AI に「出す係の試しをして」と頼む。AI が文の直しなどの小さな版を作り、AI 用アカウントで札を立てます。あなたはスマホで次を確かめます。

| 試すこと | こうなれば OK |
| --- | --- |
| 知らせを見て、何もしない | スマホが鳴る。約 30 分後に本番が変わり、札に「出ました」と出る |
| 次の候補の札を閉じる | 出ない。「いま、公開は全部止まっています」の札が立つ |
| 止まりの札に「再開」と書く | その札が閉じる |
| 次の候補の札に「出して」と書く | 待たずに出る |
| 出た札に「戻して」と書く | 前の版に戻り、全部止まる。「再開」と書いて元に戻す |
| 表の決まりを変える候補（AI が、出ても何も起きない物を作る） | 「出して」と書くまで出ない、と出る。**閉じて終わる** |
| 【AI】AI 用アカウントで札に「出して」と書く | 書けない |
| 【AI】AI 用アカウントで組織の写しの `next` に送る | 断られる |

**札に「戻しました」と付く前に「再開」と書かない。** 先に書くと、戻すのが取りやめになります（取りやめの知らせは出ません）。

**1 つでも違ったら、5 に進まない。** とくにスマホが鳴らないときは、止める機会が無いまま出ることになるので、直すまで切り替えません。

GitHub の説明書に書いておらず、ここで初めて分かること: 出す係の名指しでスマホが鳴るか、出す係の鍵で `.github/` の入った版を送れるか、出す係から Cloudflare の「公開できた」の印を読めるか、鍵を掛けた札に出す係が書き込めるか、アプリのテストが GitHub の Windows でも通るか。

## 5. 今までの出し方を閉じる

AI に「今までの出し方を閉じて」と頼み、「はい」と答える。

```powershell
node setup/setup.mjs close-old-road
```

本番の元（組織の写しの `next`）と、配る元（公開用の `next`・`release`）を、出す係の鍵でしか進められなくします。

- アプリの「今すぐ更新する」ボタンと、GitHub の「Sync fork」では、あなたの本番は進まなくなります。ほかの人の写しは今までどおりです
- ボタン用の鍵 `UPDATE_GITHUB_TOKEN` は要らなくなるので消します: Cloudflare → Workers & Pages → `xandurbolte-app` → Settings → Variables and Secrets で消し、https://github.com/settings/personal-access-tokens でも同じ物を消す
- もう一度 `node setup/check.mjs`。`NG` が 0 なら次へ

戻したいとき: 2 つのリポジトリの Settings → Rules → Rulesets → **only-gate-updates** を **Disabled** にすると、今までの出し方に戻ります。

## 6. パソコンから自分の鍵を外す

**先に、ほかのサイトを Cloudflare に出す手を移してから**行います（外すと、このパソコンから出せなくなるため。サイトごとの移し方は、ゴールの本文にあります）。AI のいるパソコン全部で同じことをします。

1. PowerShell で `gh auth logout --hostname github.com --user HachiMitsuki`（AI 用アカウントは残す）→ `gh auth setup-git`
2. Windows の「資格情報マネージャー」→ Windows 資格情報 → `git:https://github.com` を削除（git が別に覚えている、あなたのログイン）
3. PowerShell で `wrangler logout`
4. https://dash.cloudflare.com/?to=/profile/access-management/authorization で **Wrangler** を取り消す
5. ブラウザの GitHub と Cloudflare からログアウトする。管理はスマホでする
6. そのパソコンから入れるサーバーに、あなたの GitHub のログインや Cloudflare の鍵が残っていないか、AI に見てもらう

**外れたかの確かめ**【AI】: `gh auth status` に出るのが AI 用アカウントだけ／`wrangler whoami` が「ログインしていない」／`git push` で組織の写しに送ると断られる。

困ったときは、`gh auth login` と `wrangler login` でいつでも元に戻せます。戻しているあいだは守りが無いので、終わったらまた外します。
