# データモデル

主文書: [design.md](./design.md)。D1 (SQLite)。ID は ULID（TEXT 26 桁）。日時は ISO 8601 TEXT（UTC）、日付は `YYYY-MM-DD` TEXT。真偽は INTEGER 0/1。

## 1. ER 図

```mermaid
erDiagram
  organization ||--o{ organization_alias : has
  organization ||--o{ work : "primary org"
  organization ||--o{ run : "billed as"
  organization ||--o{ booth : exhibits
  work ||--o{ work_alias : has
  work ||--o{ run : "performed / sold as"
  work ||--o{ attempt : "tried by user"
  work ||--o{ booth_item : "sold at"
  venue ||--o{ run : hosts
  shop ||--o{ run : sells
  market ||--o{ market_edition : "held as"
  market_edition ||--o{ booth : has
  market_edition }o--|| venue : at
  booth ||--o{ booth_item : lists
  run ||--o{ attempt : "attended run"
  attempt ||--o{ session : "progress log"
  attempt ||--o{ attempt_genre : tagged
  genre ||--o{ attempt_genre : used
  attempt ||--o{ image : "photos"
  image ||--o{ image_report : reported
  user ||--o{ identity : "logs in via"
  user ||--o{ attempt : owns
  user ||--o{ market_visit : owns
  user ||--o{ wishlist : wants
  work ||--o{ wishlist : "wanted by"
  user ||--o{ friend_request : "sends / receives"
  user ||--o{ friendship : "has"
  user ||--o{ block : "blocks"
  market_edition ||--o{ market_visit : visited
  user ||--o{ request : submits
  request ||--o{ proposal : yields
  proposal ||--o{ proposal_field : "field diff"
  proposal_field }o--|| source : "cited from"
  proposal ||--o{ change_log : applied
  api_token ||--o{ proposal : "created by"
```

## 2. マスタ（全ユーザー共有、読み取りは誰でも）

### organization（団体）
| 列 | 型 | 備考 |
|---|---|---|
| id | TEXT PK | |
| name | TEXT NOT NULL | 現在の正式名 |
| name_norm | TEXT NOT NULL | 正規化名（§5）。INDEX |
| slug | TEXT UNIQUE NULL | escape.id の `<slug>-org` |
| site_url | TEXT NULL | |
| escape_id_url | TEXT UNIQUE NULL | `https://escape.id/<slug>-org/` |
| note | TEXT | 非公開 |
| logo_url | TEXT NULL | ロゴの URL（正規化後）。実体は持たない。host は `IMAGE_HOSTS`（`src/lib/image-url.ts`）に限る（design.md §3.4.2） |
| logo_page_url | TEXT NULL | そのロゴを og:image にしているページ（出典リンク先）。`logo_url` と組で入れる |
| image_blocked | INTEGER NOT NULL DEFAULT 0 | 1 = この団体のロゴと、この団体が primary の作品の画像を載せない（権利者の依頼など）。オーナーだけが変えられる |
| merged_into_id | TEXT NULL FK | マージ先 |
| created_at / updated_at | TEXT | |

### organization_alias
| 列 | 備考 |
|---|---|
| id, organization_id FK | |
| name, name_norm | INDEX(name_norm)。UNIQUE(organization_id, name_norm)（同じ団体に同じ表記の別名は 1 つ） |
| kind | `former_name` / `alt_spelling` / `label`（レーベル・ブランド名） |
| since / until | 日付 NULL 可 |

### work（作品）
| 列 | 備考 |
|---|---|
| id | |
| title, title_norm | INDEX(title_norm) |
| kind | `hall` / `room` / `stroll`(周遊) / `line` / `web` / `takeaway`(持ち帰り) / `cafe`(カフェ謎) / `box`(箱謎) / `other` |
| primary_organization_id FK NULL | |
| official_url UNIQUE NULL | 正規化後 |
| description | |
| image_url | 画像の URL（正規化後。公演ページの og:image）。実体は持たない。host は `IMAGE_HOSTS` に限る。escape.id の `imageUrl`（縦ポスター優先）は使わない（design.md §3.4.2） |
| image_page_url | その画像を og:image にしているページ（出典リンク先）。`image_url` と組で入れる |
| image_blocked | INTEGER NOT NULL DEFAULT 0。1 = この作品には画像を載せない（権利者の依頼など）。オーナーだけが変えられる（agent は書けない） |
| player_min / player_max / estimated_minutes / time_limit_minutes | escape.id から |
| first_released_on | 初演・発売日（分かれば） |
| merged_into_id FK NULL | |
| created_at / updated_at | |

### 画像の URL の検証（work / organization）

`validateWork` / `validateOrg`（`src/admin/validate.ts`）。URL のパーサは `src/lib/image-url.ts`。

- `image_url` / `logo_url`: 2000 文字以内・空白なし、`https:` のみ、userinfo・ポート指定なし、host（小文字・末尾ドット除去）が `IMAGE_HOSTS` に完全一致（サブドメインの後方一致はしない）。パスの最後のセグメントの拡張子が png / jpg / jpeg / webp / gif（大文字小文字は区別しない。query と hash は見ない）のときだけ通す。末尾 `/`・拡張子なし・`.svg` / `.svgz`・`;x`・`%00`・`%20`・末尾ドットは拒否。保存値は host を規則の host に揃え、hash を落とす（`static.escape.id` は query も落とす）。この URL は `<img src>` にだけ載せる（`<object>`・CSS・リンク先として開く用途に使わない）。
- `image_page_url` / `logo_page_url`: `https:` のみ、userinfo なし、escape.id のマイページ（`/me` 以下）と X 系 host は不可。hash を落とす。
- 組: 画像と取得元は両方入れる（片方だけはエラー）。行が `image_blocked=1` なら画像の URL は入れられず、取得元だけ入っているときは「取得元ページの URL も空にしてください」と案内する。作品の団体（`primary_organization_id`）が `image_blocked=1` なら作品に画像の URL は入れられない（`@organization` は対象外）。
- **変わっていない値は検証し直さない。** 既存行の更新（オーナーの編集フォーム・agent の update・承認時の再検証）で、画像の URL と取得元が今の行の値と同じなら、上の規則（許可ホスト・拡張子・取得元・組・載せない設定）を掛けない。値が変わるとき（空 → 値、値 → 別の値）と新規作成では全部掛ける。値 → 空は常に通す。これで、団体を止めたあとも、その団体の画像つき作品への無関係な更新（題名だけ等）が通る。`IMAGE_HOSTS` からホストを外した場合も同じ。表示するかは表示側の判定関数が見る（保存値が残っていても出さない）。
- オーナーのフォームで「画像を載せない」にチェックした保存は、URL が残っていても空にして保存する。

### work_alias
`id, work_id, title, title_norm, kind(former_title / alt_spelling / subtitle)` UNIQUE(work_id, title_norm)（同じ作品に同じ表記の別名は 1 つ）

### venue（会場）
`id, name, name_norm, prefecture, address, organization_id NULL(常設店舗の運営団体), merged_into_id`

- 同じ `name_norm` の未統合の会場は作れない（管理画面・提案の承認とも validators で「同じ名前の会場があります（<既存の名前>）。」。統合済みの会場とは同名でよい）。編集では名前（`name_norm`）を変えるときだけ検査する。DB の UNIQUE は無い。
- 同名の判定は `norm()` 後の一致。末尾の年（20xx）・「第 n 弾」・【…】・記号は落ちるので、「ROOM 2025」と「ROOM」、「NAZO+」と「NAZO」は同名になる。
- 別の会場なのに同名で弾かれたら、名前で区別する（例「中央公民館（川崎市）」）。
- 店舗（ルーム型の常設店舗）も会場の 1 行。1 店舗 = 1 行で、部屋ごとには分けない。名前は `<団体名> <店舗名>`（半角スペース 1 つ。団体名は `organization.name` の表記）。例「謎ハウス 池袋店」「東京密室 秋葉原店」。店舗が固有の名前を持つなら公式名だけ（例「東京ミステリーサーカス」「NANICA」）で、団体名を重ねない。`organization_id` に運営団体、`prefecture` は必ず入れる（agent は住所から。分からなければ提案しない）。

### shop（販売先）
`id, name, kind(booth / official_store / physical_store / other), url UNIQUE NULL, organization_id NULL`

### run（回: 公演・配信・販売）
| 列 | 備考 |
|---|---|
| id, work_id FK NOT NULL | |
| channel | `performance`（会場公演）/ `online`（LINE・Web 配信）/ `sale`（持ち帰り販売） |
| organization_id FK NULL | 当時の主催（名義団体） |
| billed_as | TEXT 当時の表記スナップショット |
| venue_id FK NULL | performance のみ。performance でも NULL 可（会場未定） |
| shop_id FK NULL | sale |
| start_on / end_on | NULL 可（周遊・常設は end 無し） |
| is_permanent | INTEGER 0/1。常設ルーム・カフェ型など。performance のみ（オーナー画面で検証）。`end_on` を入れたら終了扱い |
| escape_id_url UNIQUE NULL | `https://escape.id/<org>-org/e-<slug>/` 正規化 |
| ticket_url, price_yen | |
| escape_type_raw | escape.id `type` の生値（参考のみ。kind 判定には使わない） |
| note | |
| created_at / updated_at | |

**持ち帰り謎の販路**: 1 作品に販売サイト・イベントが複数ある前提。販売サイトごとに `run(channel='sale', shop_id)` を 1 行、マーケット出店は `booth_item(work_id)` で紐付ける。作品ページの節「頒布・販売」で `v_work_channels`（work ⋈ run(sale) ⋈ shop ∪ work ⋈ booth_item ⋈ booth ⋈ market_edition）を「どこで売っている/売っていたか」として 1 つの一覧にする。並びは「公演・配信・販売」と同じ `compareRuns`（終了日なし = 継続中が先、次に `end_on` の新しい順、同じなら `start_on` の新しい順。頒布物は開催回の期間を使う）。**D1 ビューは作らず** `src/db/master.ts` の `workChannels` にした。販売の回は `getWork` の runs（shop を JOIN 済み）をそのまま使い、追加のクエリは頒布物（booth_item ⋈ booth ⋈ market_edition ⋈ market）の 1 文だけ。**節は頒布物が 1 件以上ある作品にだけ出す**（販売の回しか無い作品では、直上の「公演・配信・販売」と同じ行の重複になるため）。これはマスタ側の情報で、個人の購入記録とは結び付けない。

CHECK: `channel='sale' → shop_id NOT NULL`、`channel = 'performance' OR venue_id IS NULL`、`channel = 'sale' OR shop_id IS NULL`（venue_id は performance のみ、shop_id は sale のみ）。

run は削除しない（P2 は作成・編集のみ。`attempt.run_id` から参照されるため）。例外は自動反映の 7 日以内の取り消し（`POST /admin/proposals/:id/revert`）だけで、作った run・work を物理削除する。あとから記録・別名・別の回などが付いていれば FK 違反で batch ごと失敗し、取り消せない（統合で直す）。

**ルーム型・常設**: `work.kind='room'` + `run(channel='performance', venue_id=店舗, start_on NULL 可, end_on NULL, is_permanent=1)`。店舗一覧（`/rooms`）は `src/db/master.ts` の `listRoomVenues(db, today)`: venue ⋈ run(channel='performance' AND (end_on IS NULL OR end_on >= 今日（JST）)) ⋈ work(kind='room')。開始前の回・日付が空の回も含む。統合済みの作品・会場は除く。常設に限らない（期間限定のルーム型も出す。`is_permanent` は表示だけ）。会場ごとに作品数（`COUNT(DISTINCT work.id)`）を数え、`name_norm` 順で最大 300 件。都道府県（`src/lib/prefectures.ts` の順、未設定は最後）へのまとめは画面側。ビュー `v_room_by_venue` は作らない（`date('now')` が UTC で、画面の今日とずれるため）。都道府県 → 店舗 → 作品で並べ、作品は会場ページで見る。

### work.kind の決め方
escape.id は謎解きの「枠（チケット）」を売る場で、作品の形式（ルーム型か等）を信頼できる形では区別していない前提とする。`work.kind` は提案時に Claude が説明文・公式サイトから**推定して confidence 付きで提示**し、オーナーが承認時に確定する。escape.id の `type`・表示ラベルは `run.escape_type_raw` に生値で残すだけで、自動変換表は持たない。

### market / market_edition / booth / booth_item（出店）
- `market(id, name, name_norm, site_url)` — 例: ゲームマーケット、ナゾトキマーケット
- `market_edition(id, market_id, label, start_on, end_on, venue_id NULL, escape_id_url NULL, source_url, external_key)` — `external_key` = gamemarket.jp の `target_gm=2026a`。UNIQUE(market_id, external_key)、UNIQUE(escape_id_url)
- `booth(id, market_edition_id, organization_id NULL, name_as_listed, booth_no, detail_url, days)` — UNIQUE(market_edition_id, detail_url)、INDEX(organization_id)（団体ページの「出店」）
- `booth_item(id, booth_id, work_id NULL, title_as_listed, price_yen)` — INDEX(work_id)、INDEX(booth_id)（ブースの頒布物）
- 4 表とも `created_at` / `updated_at` は持たない（履歴は change_log）。索引 2 つは `migrations/0010_market_indexes.sql`
- オーナーの入力（`/admin/markets`・`/admin/markets/new`・`/admin/markets/:id`・`/admin/markets/:id/editions/new`・`/admin/editions/:id`、検証は `src/admin/validate.ts` の `validateMarket` / `validateEdition`、書き込みは change_log に create / update）:
  - market: `name` 必須 100 字（`name_norm` が既存と同じなら「同じ名前のマーケットがあります（既存の名前）。年や回は開催回に入れてください。」）、`site_url` は http(s)
  - market_edition: `label`（画面の項目名は「開催回の名前」）必須 60 字で同じマーケット内で重複不可（trim 後の完全一致。DB の UNIQUE は無い）、`start_on` / `end_on` は日付で start <= end、`venue_id` は未統合の会場、`escape_id_url` は run と同じ escape.id イベント URL の形に正規化して全開催回で重複不可、`source_url` は http(s)、`external_key` は `[a-z0-9_-]` 40 字で同じマーケット内で重複不可。`market_id` は URL から取りフォームでは受け取らない。検証の後に入った escape_id_url / external_key の重複（書き込みの UNIQUE 違反）も同じエラー文で 400
  - market と market_edition は削除しない（`market_visit` が参照する。run と同じ扱い）。統合も無い
- ブース・頒布物のオーナー入力（ブース一覧は開催回の編集ページ `/admin/editions/:id`。`/admin/editions/:id/booths/new`・`/admin/booths/:id`・`/admin/booths/:id/items`・`/admin/booth-items/:id/delete`・`/admin/booths/:id/delete`、検証は `validateBooth` / `validateBoothItem`、書き込みは change_log に create / update / delete）:
  - booth: `name_as_listed`（画面の項目名は「出展者名」）必須 200 字、`organization_id` は未統合の団体か空、`booth_no`（ブース番号）・`days`（出展日。「土」「両日」などの自由記述）は 40 字、`detail_url`（詳細ページの URL）は http(s) で、同じ開催回の中で重複不可（別の開催回なら可、空は何件でも可）。`market_edition_id` は URL から取りフォームでは受け取らない。検証の後に入った detail_url の重複（書き込みの UNIQUE 違反）も同じエラー文で 400
  - booth_item: `title_as_listed`（頒布物の名前）必須 200 字、`work_id` は未統合の作品か空、`price_yen` は 0〜1,000,000 の整数か空。追加と削除だけ（編集は無い）
  - ブースの削除は確認ページ（`GET /admin/booths/:id/delete`、「確認しました」のチェック）から。頒布物ごと 1 batch で物理削除し、頒布物ごととブースに change_log の `delete`（ユーザーの行からは参照されないので消せる）。頒布物の DELETE は親 id の 1 文なので、確認ページを読んだ後に足された頒布物も消えるが、その頒布物の `delete` のログは残らない
  - 消えたブースへの頒布物の追加（外部キー違反）は 404
  - ブースの並び（開催回のページ）: `booth_no` の文字列の昇順（NULL は最後）、同じなら `name_as_listed` の昇順（`src/db/master.ts` の `boothOrder`）。文字列順なので A-2 と A-10 はゼロ埋め（A-02）で揃える
- 公開ページ（未ログインでも読める。`/works` と同じ扱い。Bearer 付きは 403。読み取りは `src/db/master.ts`）:
  - `/markets`（`listMarkets`）: 開催回のあるマーケットを `name_norm` の順に、各マーケットの開催回を `start_on` の新しい順（NULL は最後）。行 = 開催回の名前・期間・会場・ブース数。入口は `/works` の形式の chip の下のリンク「出店イベント ›」（`.note`）
  - `/markets/:editionId`（`getEditionDetail`）: 期間・会場・公式サイト（market.site_url）・escape.id・出典（source_url）と、ブースを `boothOrder` で 100 件ずつ（`?page=`。2 頁目以降でブースが 0 件なら 1 頁目へ 302）。開催回・ブース・頒布物（その頁のブースの分を `booth_id IN (SELECT … ORDER BY boothOrder LIMIT … OFFSET …)` の 1 文）の 3 文を並行に引く。ブースの行 = 番号・出展者名（団体に紐付いていれば団体ページへ）・出展日・詳細ページ（外部）・頒布物（作品に紐付いていれば作品ページへ、価格）。無い id は 404
  - 団体ページの節「出店」（`orgBooths`）: その団体のブースを開催回の新しい順に 20 件（「マーケット名 開催回の名前 · 番号」、番号なしは区切りごと出さない）。0 件なら節を出さない
  - 団体・作品・会場へのリンクは `COALESCE(merged_into_id, id)`（統合済みなら統合先。統合時の付け替えは `src/db/merge.ts`）
  - 来場（market_visit、§3）は本人の分だけ、ログイン中の `/markets` の印と開催回のページの節「来場」に出す。ログイン中の応答は `Cache-Control: private, no-store`（未ログインの応答は変えない）。agent 用 API（`/api/agent/*`）には出店の情報も来場も返さない

## 3. ユーザー領域（本人。フレンドには status 射影のみ）

### user / identity / session_token / recovery_code → [auth.md](./auth.md)

### attempt（挑戦 = 記録の単位）
| 列 | 備考 |
|---|---|
| id, user_id FK NOT NULL | **全クエリで user_id を絞る** |
| work_id FK NOT NULL | |
| run_id FK NULL | 公演回が分かるとき |
| status | `purchased`(買った) / `in_progress` / `cleared` / `failed` / `dropped` |
| purchased_on | 買った日 NULL 可。status=purchased で作り、遊び始めても値は残す |
| attempt_no | 同一 work の何回目か（再挑戦）。作成時に同じ user・work の `MAX(attempt_no) + 1` を INSERT の副問い合わせで求める |
| started_on / finished_on | NULL 可。session があれば派生（min/max）で埋める |
| duration_sec | 公演なら所要、周遊なら合計（session の合計で上書き可） |
| party_size | |
| companions | TEXT 自由記述（決定） |
| rating | 1-5 NULL 総合評価 |
| difficulty | 1-5 NULL 自分にとっての難易度 |
| volume | 1-5 NULL 謎の物量 |
| memo | 通常メモ。share level `memo` でフレンドに見える |
| spoiler_memo | ネタバレメモ。**本人のみ。認可層で常に除外、設定項目なし（決定）** |
| share_override | NULL（ユーザー既定に従う）/ `hidden` / `status` / `rating` / `memo`。**v1 では常に NULL（UI 無し）**、P11 で使う |
| source_ref | trailcast at-uri 等。UNIQUE(user_id, source_ref) |
| created_at / updated_at | |

INDEX(user_id, status), INDEX(user_id, finished_on), INDEX(user_id, work_id), **INDEX(work_id, status, user_id)**（匿名人数用）.

**軽い記録** = `work_id + status` + 日付 1 つ（同行者・評価は NULL）。**詳しい記録** = 上記 + session + 評価項目 + 画像。

軽い記録（`POST /records`。日付 `on` は 1 欄、既定値は今日（JST）、空なら NULL）で日付を書く列:

| status | 書く列 |
|---|---|
| purchased | `purchased_on = on` |
| in_progress | `started_on = on` |
| cleared / failed / dropped | `finished_on = on` |

`run_id` は軽い記録では書かない（NULL）。

ステータス変更（`POST /records/:id/status`。`on` 空可。`??` は左が NULL のとき右、today は今日（JST））:

| 新 status | 書く列 |
|---|---|
| purchased | `purchased_on = on ?? purchased_on ?? today`、`finished_on = NULL` |
| in_progress | `started_on = started_on ?? on ?? today`、`finished_on = NULL` |
| cleared / failed / dropped | `finished_on = on ?? finished_on ?? today` |

新しい日付が `started_on` より前なら `started_on` をその日付に下げる（in_progress は `started_on = MIN(COALESCE(started_on, d), d)`（d = `on ?? today`）、cleared / failed / dropped は `started_on = MIN(started_on, finished_on)` で NULL は NULL のまま。進行ログの追加も同じ）。これで `started_on <= finished_on` を常に保つ。同じ status に再送しても上の表どおり（日付の更新になる）。詳しい編集（`/records/:id/edit`）は日付 3 つを明示的に受け取り、この表は適用しない（入力値をそのまま保存。空は NULL）。ジャンルは attempt の UPDATE と同じ `db.batch` で attempt_genre を DELETE → INSERT する。

削除（`POST /records/:id/delete`、確認チェック付き）は `db.batch` で image → session → attempt_genre → attempt の順に消す（全て `user_id = viewer`）。image の R2 オブジェクトの削除は P9。

**表示日（`display_on`、`v_attempt_enriched` の列）**: 一覧の日付スタブ。NULL なら「日付なし」。

| status | display_on |
|---|---|
| purchased | `purchased_on` |
| in_progress | 最新の session の `played_on` → `started_on` |
| cleared / failed / dropped | `finished_on` → 最新の session の `played_on` → `started_on` |

記録一覧の並びは `COALESCE(display_on, created_at の JST の日付) DESC, created_at DESC`（`date(created_at, '+9 hours')`）。

### genre / attempt_genre（ジャンル、固定リスト・複数選択）
- `genre(id, label, sort_order, archived INT)` — 初期値: ひらめき / 論理 / 物量 / ストーリー / 探索 / 大謎一発 / 協力 / 体験・演出（決定）。オーナーが追加・archived。自由タグは v1 では持たない
- `attempt_genre(attempt_id, genre_id, user_id)` PK(attempt_id, genre_id)。user_id 冗長（絞り込み用）

### image（写真。全てユーザー撮影、記録に属する）
| 列 | 備考 |
|---|---|
| id, user_id FK, attempt_id FK | |
| kind | `key_visual`（会場のキービジュアルパネル）/ `clear_panel` / `other` |
| spoiler | INT。本人は既定で畳む。**spoiler=1 は常に本人のみ（認可で固定）** |
| r2_key, thumb_r2_key | `u/<user_id>/<image_id>.webp` 等。バケットは非公開 |
| width, height, bytes, content_type | |
| removed_at, removed_reason | オーナーの非表示。7 日後に R2 から削除 |
| created_at | |

制約: 1 attempt 4 枚、1 枚 2MB、ユーザー合計 300MB（`SUM(bytes)` を INSERT 前に確認）。
`image_report(id, image_id, reporter_user_id, reason, created_at)` UNIQUE(image_id, reporter_user_id)。

### friend_request / friendship / block
- `friend_request(id, from_user_id, to_user_id, status(pending / accepted / declined / canceled), created_at, responded_at)` UNIQUE(from,to) WHERE pending、CHECK(from_user_id <> to_user_id)
- `friendship(user_lo, user_hi, created_at)` PK(user_lo, user_hi)、`user_lo < user_hi` で 1 行。INDEX(user_hi)。解除で削除
- `block(user_id, blocked_user_id, created_at)` PK(user_id, blocked_user_id)、CHECK(user_id <> blocked_user_id) — ブロック中は friendship を削除し、申請不可、相手からは「存在しない」と同じ応答
- `user.friend_code`（短いランダム、再発行可、NULL で招待停止）、`user.default_share_level`（既定 `status`、v1 は固定で UI 無し）、`user.exclude_from_counts`（匿名人数から外す、既定 0）→ auth.md

### session（進行ログ）
| 列 | 備考 |
|---|---|
| id, attempt_id FK, user_id FK | user_id を冗長に持ち、絞り込みを単純化 |
| played_on NOT NULL, started_at / ended_at NULL | |
| duration_sec | |
| progress_note | 「第 3 章まで」等 |
| companions, memo, venue_id NULL, location_text | |
| created_at | |

公演型は session 0〜1 件。周遊・持ち帰り・Web 謎は複数。attempt.status の更新は手動（セッション追加時に「進行中のまま / クリア / 断念」を選ぶ）。session の公開範囲は親 attempt に従う（`memo` level で日付・メモ、`status` level では日付のみ）。

進行ログの追加（`POST /records/:id/sessions`）で選ぶ結果 `outcome` と attempt への書き込み（session の INSERT と attempt の UPDATE を同じ `db.batch`。どちらも「その attempt が本人のもの」を同じ文の中で確かめる）:

| outcome | ラベル | attempt への書き込み |
|---|---|---|
| `keep` | 進行中のまま | `status = purchased` なら `in_progress` に（`finished_on = NULL`）。それ以外は不変。`started_on = MIN(started_on ?? played_on, played_on)`。status が cleared / failed / dropped のままなら `MIN(started_on ?? played_on, played_on, finished_on ?? played_on)`（終了日を超えない） |
| `cleared` | クリア | `status = cleared`、`finished_on = played_on`、`started_on = MIN(started_on ?? played_on, played_on)` |
| `dropped` | 断念 | `status = dropped`、`finished_on = played_on`、`started_on = MIN(started_on ?? played_on, played_on)` |

失敗は結果に入れない（ステータス変更で付ける）。`session.venue_id` は P3 では書かない（場所は `location_text`）。進行ログの削除（`POST /records/:id/sessions/:sid/delete`。`<details>` を開いてから押す 2 段、JS なし）では attempt の status / 日付を戻さない。進行ログの編集は P3 に入れない（削除して足す）。記録の詳細では新しい順に 5 件まで出し、残りは畳む。

### 購入の扱い
購入専用テーブルは持たない。「買った」は attempt の `status = purchased` で表す（買った場所・価格は持たない）。遊び始めたら同じ行を `in_progress` 以降に進める。

### wishlist（マイリスト: これから遊びたい）
| 列 | 備考 |
|---|---|
| user_id FK, work_id FK | PK(user_id, work_id) |
| memo | 「友達と行く」「冬まで」等 |
| created_at | |

- **外すのは手動のみ（決定）。** attempt の状態で自動削除・自動アーカイブはしない。一覧は本人の attempt を LEFT JOIN して status の印（買った / 進行中 / クリア済み / 失敗 / 断念）を付け、「未プレイのみ」フィルタを持つ。
- 中身は**本人のみ**（v1 はフレンドにも出さない）。
- **escape MCP の watchlist とは別物**（あちらは MCP サーバーの DB。同期しない）。
- INDEX(work_id) — 匿名人数用。

### market_visit（マーケット来場）
`id, user_id, market_edition_id, visited_on, memo`
- UNIQUE(user_id, market_edition_id, visited_on)（`market_visit_user_edition_day_unique`、0010）— 同じ日の重複防止 + 本人の絞り込み
- **本人だけ**（フレンド・他人・未ログイン・agent・オーナーの管理画面にも出さない）。来場人数・集計は公開ページに出さない。専用の来場一覧ページは作らない。購入記録・ブースとは結び付けない。読み書きは `own()` の `marketVisitsOf` / `visitedEditionIds` / `addMarketVisit` / `deleteMarketVisit` / `marketVisitCount` / `exportMarketVisits` だけ
- 書き込み（要ログイン。`requireUser` なので未ログインの POST は 401、Bearer 付きは 403、Origin 違いは CSRF で 403）:
  - `POST /markets/:editionId/visits`: `visited_on`（必須、YYYY-MM-DD の実在する日、2000-01-01 以降、未来（今日 JST より後）は不可。開催回の期間とは照らし合わせない。フォームの既定は今日 JST）・`memo`（500 字、改行可）。同じ日の二重登録は 400「その日は記録済みです。」（先に本人の来場を見て弾き、その後の競合は UNIQUE 違反を `isUniqueViolation` で拾う）。1 つの開催回の来場は 10 件まで（超えたら 400「この開催回の来場は 10 件までです。」。エクスポートは上限なし）。無い開催回は 404。成功時は開催回の存在（`getEditionRef`）と本人の来場だけを読み、ブース・頒布物（`getEditionDetail`）は 400 の再描画のときだけ引く
  - `POST /markets/:editionId/visits/:id/delete`: 確認なし（進行ログの削除と同じ）。他人の id・無い id・別の開催回の来場は 404 で行は残る
- 表示: `/markets` の開催回の行に印「行った」、開催回のページに節「来場」（visited_on DESC、各行に削除）と追加フォーム。ふりかえり（`/stats?view=all`）に「来場したイベント n 回」（来場のある開催回の数 = `count(DISTINCT market_edition_id)`。同じ開催回に 2 日来場しても 1 回で、`/markets` の印と同じ単位）。退会で消える（`src/auth/account.ts`）

## 4. 補完パイプライン（→ [agent-pipeline.md](./agent-pipeline.md)）

- `request(id, requester_user_id NULL, kind, payload_json, status, triage_note, question NULL, reply NULL, agent_note NULL, created_at, updated_at)`
  - kind: `new_work` / `fix_work` / `new_organization` / `new_shop` / `new_booth` / `new_room_venue`（常設店舗の公式 URL を渡す）/ `new_genre` / `import_trailcast` / `other`
  - status: `open` → `triaged` | `rejected` → `processing` → `proposed` → `done` | `needs_info`
  - `question`: needs_info の質問（依頼者に見える）/ `reply`: 依頼者の返信 / `agent_note`: agent のメモ（オーナーだけが見る）
  - `payload_json`: `{"url","title","organization","note","target_id"}`（値の無いキーは省く。`target_id` は fix_work の対象作品）
  - 状態遷移（判定は `src/requests/transitions.ts` の `canTransition` 1 か所。表に無い遷移は HTML 400「この状態からは変えられません。」、agent 409 `invalid_transition`）

    | 誰 | from → to | 付随 |
    |---|---|---|
    | 依頼者 | `needs_info` → `open` | `reply` 必須（2000 字） |
    | オーナー | `open` → `triaged` | `triage_note` 任意 |
    | オーナー | `open` / `triaged` / `needs_info` → `rejected` | `triage_note` 必須（見送る理由。依頼者には見えない） |
    | オーナー | `done` / `rejected` 以外 → `needs_info` | `question` 必須（1000 字）。元の状態に関係なく前の `reply` を消す（古い返信が新しい質問の答えに見えないように） |
    | オーナー | `done` / `rejected` 以外 → `done` | — |
    | オーナー | `processing` → `triaged` | agent（Claude）が途中で止まったときの戻し |
    | agent | `open` / `triaged` → `processing` | — |
    | agent | `processing` → `proposed` / `needs_info` / `triaged` | needs_info は `question` 必須。`note` は `agent_note` に |
    | Worker | `proposed` / `processing` → `done` | 紐付く提案が 1 件以上あり、`pending` が 0 件になった時点（承認・却下の batch の中。agent が proposed にする前に処理し終えたときも） |
  - INDEX(status), INDEX(requester_user_id, created_at)
- `source(id, url, domain, method(escape_mcp / webfetch / manual / pds), fetched_at, content_hash, excerpt, robots_checked)`
- `proposal(id, request_id NULL, kind, target_table, target_id NULL, confidence REAL, status(pending / applied / auto_applied / rejected / superseded / suppressed / reverted), fingerprint（部分 UNIQUE: `WHERE status = 'pending'`）, created_by_token_id, created_at, reviewed_at, reviewer_user_id, review_note, revert_until, applied_json NULL, reverted_at NULL, reverted_by_user_id NULL FK user, follow_up_of_id NULL FK proposal)`
  - kind: `create` / `update` / `link`（run→work）/ `merge` / `create_attempt_import`
  - `match_candidates_json`: 名寄せ候補 `[{table,id,score,reason}]`
  - `reverted`: 自動反映を取り消した後
  - `applied_json`: 反映で作った / 変えた行の id `{"organization"?,"venue"?,"shop"?,"work"?,"run"?}`
  - `follow_up_of_id`: 元の提案（自己参照）
  - INDEX(status), INDEX(target_table, target_id), INDEX(request_id)
- `proposal_field(id, proposal_id, field, old_value, new_value, source_id NULL, confidence REAL NULL, accepted NULL)` — フィールド単位の差分と出典
  - CHECK: `confidence BETWEEN 0 AND 1`、`accepted IN (0, 1)`（承認時に入れる）。INDEX(proposal_id)
- `rejection_memory(fingerprint PK, reason, created_at)` — 却下した提案の fingerprint。同じ fingerprint の提案は proposal の行を作らず 409 `{"error":"suppressed","reason"}` だけを返す（status の `suppressed` は使わない。enum には残す）
- `change_log(id, table_name, row_id, action, before_json, after_json, actor_user_id NULL FK user, actor_token_id NULL FK api_token, proposal_id NULL, created_at)` — CHECK: actor_user_id と actor_token_id のちょうど片方が NOT NULL。INDEX(table_name, row_id)
- `api_token(id, name, token_hash, role(agent), scopes_json, expires_at, last_used_at, revoked_at, created_at)`
- `app_setting(key PK, value NOT NULL, updated_at NOT NULL, updated_by_user_id NULL FK user)` — 運用の設定。CHECK: `key IN ('auto_apply')`。行が無ければ既定値

## 5. 名寄せ

正規化 `norm()`（`src/lib/norm.ts`）:

```
norm(s):
  t = s.normalize('NFKC').toLowerCase()
  u = t.replace(/【[^】]*】/gu, '')                // 【…】は中身ごと除去（【追加公演】など）
        .replace(/[\s\p{P}\p{S}]/gu, '')       // 空白・句読点・記号。「」『』・〜 は \p{P} に入る（括弧文字だけ消える）
  if (u === '') u = t.replace(/\s/gu, '')          // 記号だけの名前は記号を残す
  v = u.replace(/(再演|再々演|20\d\d|第\d+弾)+$/u, '')
  return v === '' ? u : v                          // 「2026」だけの題名を空にしない
```

- `name_norm` / `title_norm` は INSERT / UPDATE 時にサーバーが必ず計算する（フォームに項目を出さない）。
- 検索では `norm()` の結果を `LIKE ? ESCAPE '\'` に渡し、`\` `%` `_` をエスケープする（記号だけの名前はフォールバックで記号が残るため、`norm()` の結果に頼らない）。D1 の LIKE パターン上限（50 バイト）に合わせ、本体は UTF-8 で 48 バイト以内に切り詰める（文字の途中では切らない）。
- 年号を含む別名は alias に残す（検索で当たるように）。

候補スコア:
1. `escape_id_url` 完全一致 → 1.0（同一 run）
2. 同団体内 `title_norm` 一致 → 0.95（同一 work、新 run）
3. 全体 `title_norm` 一致 → 0.85
4. 類似度（trigram Dice）≥ 0.8 → `min(Dice, 0.84)`（**Workers は返さない。CLI（P5）が計算して提案に添える**）
5. それ以下 → 新規

Workers（`src/db/match.ts` の `findCandidates`）は完全一致（1〜3 と団体名の完全一致）まで。全件を読んで類似度を測る走査は Workers ではしない（#47）。類似度は CLI（P5）がオーナー API の軽い一覧から `src/lib/match.ts` の純関数で計算し、提案の候補に添える。

候補の取り方（Workers の `findCandidates`）:
- 1 は `url` を正規化（host 小文字、query / hash 除去、末尾 `/` 付与。http(s) 以外は 400）して `run.escape_id_url` と完全一致。返す候補に `runId` を付ける。userinfo（`user:pass@`）付きの URL は一致なし。
- 2 の団体は `norm(org)` を `organization.name_norm` / `organization_alias.name_norm` に完全一致で引き、統合済みは統合先へ解決する。団体の作品 = `primary_organization_id` がその団体か、その団体名義の run を持つ作品（団体ページと同じ）。
- 2・3 の題名一致は `work.title_norm` と `work_alias.title_norm` の両方を見る（別名で当たれば `via: 'alias'`）。
- 同じ作品が複数の段階に当たったら上の段階の `reason` が残る（`escape_id_url`（1.0）> `same_org_title`（0.95）> `title`（0.85））。
- 団体候補: `norm(org)` の完全一致 → 1.0（`reason: 'name'`）。
- 統合済みの作品・団体は候補に出さない。同じ id は最大スコアだけ残し、降順で各 10 件。

類似度（CLI 用。`src/lib/match.ts` の `trigrams` / `dice`。Workers では呼ばない）:
- trigram: `norm()` 後の文字列の長さ 3 の部分文字列の集合（パディング無し、コードポイント単位）。3 文字未満は文字列そのもの 1 つ。Dice = `2|A∩B| / (|A|+|B|)`。
- tn / `norm(org)` が 3 文字未満なら類似度は測らない（完全一致だけで拾う）。
- similar のスコアは `min(Dice, 0.84)`。`title`（0.85）より必ず下に置く。

API `GET /api/admin/match?title=&org=&url=`（オーナーのみ。非オーナーは `404 {"error":"not_found"}`、`Cache-Control: no-store`）:
- `title` と `url` が両方空 → `400 {"error":"title_or_url_required"}`。`url` が http(s) の URL でない → `400 {"error":"invalid_url"}`。`title` / `org` が trim 後 200 文字（コードポイント）超 → `400 {"error":"title_too_long"}` / `{"error":"org_too_long"}`。
- 200 の本文。`titleNorm` / `orgNorm` は入力が無ければ `null`。`reason` は作品が `escape_id_url` / `same_org_title` / `title`、団体が `name`（`similar` は返さない）。
  ```json
  { "titleNorm": "wordeal", "orgNorm": "crazylemon",
    "works": [{ "id": "01M7…", "name": "WORDEAL", "score": 0.95, "reason": "same_org_title", "via": "name", "organization": { "id": "01M7…", "name": "CrazyLemon" } }],
    "organizations": [{ "id": "01M7…", "name": "CrazyLemon", "score": 1, "reason": "name", "via": "name" }] }
  ```

Claude は完全一致の候補を API `GET /api/admin/match?title=&org=` から受け取り、近い名前の候補はローカル MCP（`mcp/`）の `search_master` で探して提案に添える。オーナーは承認画面で「既存に紐付け / 新規作成 / マージ」を選ぶ。

マージ手順（A → B。`db.batch` の 1 回 = D1 の 1 トランザクション。実装は `src/db/merge.ts`、画面は `/admin/{works,orgs,venues}/:id/merge`）。旧行は削除せず `merged_into_id` を立てる。A・B が存在し未統合で A ≠ B であることを事前に確かめる（違えば 400、A が無ければ 404）。統合できるのは work / organization / venue だけ。**shop と run は統合しない**（`merged_into_id` が無い）。

work A → B:

| # | 文 |
|---|---|
| 1 | `UPDATE run SET work_id=B, updated_at=now WHERE work_id=A` |
| 2 | `UPDATE attempt SET work_id=B WHERE work_id=A`（`run_id` はそのまま。`attempt_no` の重複は許容。attempt_genre / image は attempt 経由で追従） |
| 3 | `DELETE FROM wishlist WHERE work_id=A AND user_id IN (SELECT user_id FROM wishlist WHERE work_id=B)` → `UPDATE wishlist SET work_id=B WHERE work_id=A`（PK `(user_id, work_id)` の衝突回避。両方に入れていた人は B の行が残る） |
| 4 | `UPDATE booth_item SET work_id=B WHERE work_id=A` |
| 5 | B に同じ `title_norm` の別名がある A の別名を DELETE（change_log に `delete`。UNIQUE(work_id, title_norm) のため）→ `UPDATE work_alias SET work_id=B WHERE work_id=A` |
| 6 | 統合後の B（B の題名・B と A の別名）に `title_norm = A.title_norm` が無ければ `INSERT work_alias(B, A.title, A.title_norm, 'former_title')` |
| 7 | `B.official_url IS NULL AND A.official_url IS NOT NULL` なら `UPDATE work SET official_url=NULL WHERE id=A` → `UPDATE work SET official_url=A.official_url WHERE id=B`（UNIQUE 列は統合先が空のときだけ引き継ぐ。衝突しない） |
| 8 | `UPDATE work SET merged_into_id=B, updated_at=now WHERE id=A` |
| 9 | change_log: (`work`, A, `merge`, before=A, after=統合後の A) を 1 行。5 で消した別名ごとに (`work_alias`, その id, `delete`, before=消した行)、6 を実行したら (`work_alias`, 新 id, `create`)、7 または画像の規則を実行したら (`work`, B, `update`) も（1 行にまとめる） |

画像（work A → B）: A が `image_blocked=1` なら B も 1 にし、B の `image_url` / `image_page_url` を NULL にする（取り下げの依頼を統合で失わない）。そうでなく、B が `image_blocked=0` かつ `image_url` NULL で A にあれば、A の 2 列を B に写す（A はそのまま。UNIQUE ではないので空ける必要なし）。B の update は 7 と同じ change_log 1 行にまとめる。

organization A → B: `work.primary_organization_id` / `run.organization_id`（`billed_as` は書き換えない）/ `venue.organization_id` / `shop.organization_id` / `booth.organization_id` を B に → `organization_alias` を B に（B に同じ `name_norm` がある A の別名は DELETE して change_log に `delete`）→ A.name を `former_name` alias として B に（統合後の B の名前・別名に同じ `name_norm` が無ければ）→ `escape_id_url` と `slug`（slug は URL から導くので組で扱う）を、B の `escape_id_url` が NULL で A にあるときだけ B へ移す → A の `merged_into_id` → change_log（`merge` 1 行 + 消した別名ごとの `delete` + 別名の `create` + B の `update`）。ロゴは work の画像と同じ規則（A が `image_blocked=1` なら B も 1 にして B の `logo_url` / `logo_page_url` を NULL。そうでなく B が `image_blocked=0` かつ `logo_url` NULL で A にあれば A の 2 列を B に写す）で、B の `update` 1 行にまとめる。

venue A → B: `run.venue_id` / `session.venue_id` / `market_edition.venue_id` を B に → A の `merged_into_id` → change_log（`merge` 1 行）。venue に alias 表は無いので旧名は change_log にだけ残る。

統合済みを指す自己 FK も統合先へ向け直す（3 表とも `UPDATE … SET merged_into_id=B WHERE merged_into_id=A` を同じ batch に入れ、C → A → B の鎖を C → B に畳む。change_log には出さない）。

統合済みを指す FK を残さない（管理画面の選択肢は未統合の行だけなので、残すと次の保存で NULL になる）。統合後の公開ページ `/works/A` `/orgs/A` `/venues/A` は統合先へ 302。確認画面には記録・マイリストの件数を出さない。

## 6. 本人向け統計（`/api/me/stats`）

全て `WHERE user_id = ?`。他人の行を混ぜる集計は存在しない。

統計は 2 つの見方に分ける（`/stats?view=visit` / `?view=done`。指定が無い・不正なら、来場型 0 件かつ完了型ありのとき done、それ以外は visit）。
- **来場型**（work.kind = hall / room）: 成功か失敗かの勝負なので**成功率**を見る。分母は cleared + failed。
  in_progress / dropped（来場型では選べなくなった旧ステータス）はどの集計にも入れず、件数だけ注記する。
- **完了型**（それ以外の kind と NULL）: 成功率は出さず、**完了数**（cleared の件数）を形式別・月別に見る。

| 指標 | 定義 |
|---|---|
| 参加数（来場型） | attempt のうち status ∈ {cleared, failed}（来場型の dropped / in_progress は旧ステータスとして除外） |
| クリア数 / 失敗数 / 断念数 | status 別 |
| 成功率（挑戦ベース、来場型のみ） | cleared / (cleared + failed)。dropped を失敗に含めるトグルは廃止（`?drop=fail` は無視） |
| 成功率（作品ベース、来場型のみ） | work ごとの代表 attempt で同上。代表は cleared / failed の attempt のうち attempt_no 最大（同値なら created_at 最大）。最新が予約済み・旧ステータスならその前の結果を使い、結果が 1 件も無い work は分母に入れない |
| 予約済み（来場型） | status = purchased |
| 完了数（完了型） | status = cleared の件数。形式別（workKinds 順、NULL が最後）・月別（形式ごとに積み上げ） |
| 進行中 / 積み謎（完了型） | status = in_progress / purchased（積み謎は purchased のみ） |
| 月別・年別件数 | finished_on（NULL なら started_on、さらに NULL なら created_at）の年月。来場型は成功・失敗、完了型は cleared だけを数える |
| 形式別・団体別・会場/都道府県別 | work.kind / run.organization_id → work.primary_organization_id / venue.prefecture |
| 合計プレイ時間 | duration_sec 合計（session があれば session 合計を優先） |
| 同行者トップ | companions を `、` `,` `，` `/` `／` と空白で分割、空を捨て、1 記録内の重複は 1 回にして集計（表示のみ、保存しない。`src/lib/companions.ts` の `splitCompanions`） |
| 再挑戦数 | attempt_no ≥ 2 |
| 難易度別 件数・成功率 | difficulty でグループ、分母は上と同じ |
| 物量の平均 | AVG(volume)、形式別にも |
| ジャンル別 件数・成功率 | attempt_genre で展開（複数選択なので合計は参加数を超える。来場型のみ） |
| 評価の分布 | rating 1-5 の件数 |

**得意傾向（本人向け）**

| 指標 | 定義 |
|---|---|
| 得意ジャンル | ジャンル別成功率の並び（成功率 → 件数の降順）で、件数 5 件以上の行のうち成功率が最高の 1 行（同率は並びの先頭）を、その成功率が 50% 以上のときだけ「得意」（visual-design.md §4.5）。「苦手」は出さない |
| 形式別の傾向 | work.kind 別に 件数・成功率・平均難易度・平均物量 |
| 団体別の相性 | work の団体（`v_attempt_enriched` の org、id でまとめる）別に成功率。3 件以上のみ、成功率 → 件数の降順 → 名前の昇順で上位 10。注記に平均評価（分母に入った記録のうち rating がある行の平均、小数 1 桁。無ければ出さない） |
| 物量別の成功率 | volume 1〜5 の 5 行固定（NULL は除外）。帯にはまとめない |
| 同行者別の成功率 | companions の分割結果ごと（上の「同行者トップ」と同じ分割。表示時計算、保存しない）。3 件以上のみ、並びは団体別と同じ、上位 10 |
| 再挑戦 | attempt_no ≥ 2 かつ cleared / failed の件数。来場型の「参加」の注記に出す（0 なら出さない） |
| 積み謎の年齢 | 完了型で status=purchased（来場型の予約済みは除く）。`purchased_on` の古い順（NULL は最後、同じ日は created_at 順）に上位 10、今日（JST）からの経過日数 |
| マイリスト | 件数、登録からの経過日数、うちプレイ済み（cleared / failed の attempt がある）の割合 |

分母は常に §6 冒頭の定義（来場型の cleared + failed）。全て `WHERE user_id = ?`。

ビュー（D1 で定義、クエリ側は必ず `user_id` 条件を付ける）:
- `v_attempt_enriched`（`migrations/0004_v_attempt_enriched.sql`、P3 で作成）: attempt ⋈ work ⋈ run(LEFT) ⋈ venue(LEFT) ⋈ organization(LEFT、`run.organization_id` → `work.primary_organization_id`)。列は attempt の `spoiler_memo` 以外の全列 + `last_played_on` / `session_count` / `session_duration_sec`（session の MAX / COUNT / SUM）+ `display_on`（§3 attempt）+ `work_title` / `work_kind` / `org_id` / `org_name` / `run_channel` / `run_start_on` / `run_end_on` / `venue_id` / `venue_name` / `venue_prefecture`。**`spoiler_memo` は含めない。** 読むのは `src/db/scoped.ts` だけ（`check:scoped` の禁止語に `vAttemptEnriched`）
- `v_friend_attempt`（`migrations/0008_v_friend_attempt.sql`、P8 で作成）: フレンドに見せる射影。attempt ⋈ work。列は `user_id` / `work_id` / `status` / `started_on` / `finished_on` / `share_override` / `created_at` / `work_title` / `work_kind` だけ（`share_override` と `created_at` は絞り込みと並び順にだけ使う）。**`spoiler_memo`・memo・rating・companions・`purchased_on`・attempt の id・session 由来の列は含めない。** 読むのは `src/db/scoped.ts` の `asFriendOf` だけ（`check:scoped` の禁止語に `vFriendAttempt`、許可リストのファイルからも不可）。attempt / work を作り直す migration では `v_attempt_enriched` と同じく DROP VIEW → 作り直し → CREATE VIEW
- 集計ビュー（`v_attempt_monthly` / `v_attempt_by_difficulty` / `v_attempt_by_genre`）は作らない。統計は 1 ユーザー分の `v_attempt_enriched` をアプリ側で集計する（`src/lib/stats.ts`、純関数）。読むのは `own().statsRows()`（`created_at DESC` で最大 5000 行。超えたら直近 5000 件で集計し、画面に「直近 5000 件だけを集計しています」と出す）

**P3 で出す指標**（HTML の `/stats`。JSON の `/api/me/stats` は出す段階で足す）: 見方は GET パラメータ `view`（`visit` / `done` / `all`。無し・不正値は §6 冒頭の既定）。来場型（visit）: 成功率（挑戦ベース・作品ベース）、参加（成功＋失敗、内訳に成功 / 失敗）、予約済み、難易度別の成功率（1〜5 の 5 行）、ジャンル別の成功率（分母 1 以上、成功率 → 件数の降順）、形式別の成功率（公演・ルームの 2 行）、月別の成功・失敗、旧ステータスの件数の注記。完了型（done）: 完了数（内訳に断念・失敗）、進行中、積み謎（買ったのみ）、形式別の完了数（`work_kind` NULL は「形式未設定」）、月別の完了数（形式ごとの積み上げ）。月別は年ごと 12 か月。基準日は上の「月別・年別件数」、`created_at` は JST の日付にする。両方にマイリストの件数とうちプレイ済み。年は `year`（2000〜今年、不正値は今年）。「断念を失敗に含める」（`drop=fail`）は廃止し、付いていても無視する。

**P7 で足した指標**（来場型 `?view=visit`）: ジャンル別の「得意」、物量別・団体別・同行者別の成功率、「参加」の注記の再挑戦数。難易度帯・物量帯・直近 12 か月の推移・JSON の `/api/me/stats` は作らない。
（完了型 `?view=done`）: 積み謎の古い順（上の「積み謎の年齢」）、形式別の平均（cleared の記録を形式ごとに平均難易度・平均物量。値がある行だけ、小数 1 桁、無ければ「—」。並びは形式別の完了数と同じ）。

（ふりかえり `?view=all`、来場型・完了型の両方）: 遊んだ数（来場型の cleared + failed と完了型の cleared）、合計プレイ時間（`session_duration_sec ?? duration_sec` の合計。値がある記録だけ、その件数を注記）、再挑戦（attempt_no ≥ 2 で遊んだ数に入る記録の件数。遊んだ数の内数）、年別の遊んだ数（基準日は上の「月別・年別件数」、新しい年が上）、評価の分布（1〜5 の 5 行、NULL は除外）、都道府県別（`venue_prefecture` がある記録だけ、件数の降順 → 名前の昇順で上位 10、会場が分かる記録の件数を注記）、同行者トップ（上の分割、全ステータス、並びは都道府県別と同じ）、マイリストのいちばん古い登録からの経過日数（ふりかえりだけに出す）。集計は `computeStats` に渡した見方の分だけ行う（他の見方の節は計算しない）。

### フレンド向け射影（`/api/friends/:userId/attempts`）
| level | 返す列 |
|---|---|
| `status`（**v1 はこれのみ**） | work_id, status, started_on, finished_on |
| `rating`（P11） | + rating, difficulty, volume, genres |
| `memo`（P11） | + memo, companions, session(played_on, memo), image(spoiler=0 のみ) |
| 常に除外 | `spoiler_memo`、`spoiler=1` の image、`share_override='hidden'` の行、相手を block している場合は全件 |

作品ページの「フレンド n 人がプレイ済み」（決定）: friendship ⋈ attempt(status ∈ cleared/failed) で数える（匿名人数と同じ定義）。v1 は status 固定なので全フレンドが対象。P11 以降は share level ≥ status かつ hidden でない行だけ。

### 匿名の人数（全ユーザーに表示、design.md §6.5）

```sql
-- プレイ済み人数（DISTINCT ユーザー）
SELECT a.work_id, COUNT(DISTINCT a.user_id) AS played_users
FROM attempt a JOIN user u ON u.id = a.user_id
WHERE a.work_id IN (...) AND a.status IN ('cleared','failed')   -- 決定: dropped は含めない
  AND u.exclude_from_counts = 0 AND u.deleted_at IS NULL
  -- P11: AND COALESCE(a.share_override,'') <> 'hidden'
GROUP BY a.work_id;

-- マイリスト登録者数
SELECT w.work_id, COUNT(DISTINCT w.user_id) AS wish_users
FROM wishlist w JOIN user u ON u.id = w.user_id
WHERE w.work_id IN (...) AND u.exclude_from_counts = 0 AND u.deleted_at IS NULL
GROUP BY w.work_id;
```

- 実装は `src/db/counts.ts` の `countsFor(db, workIds)` だけ（`IN (...)` は 90 件ずつ、1 チャンクで上の 2 文を `db.batch`）。戻り値は作品ごとの `{ played: number; wish: number }`（0 以上の整数）で、無い id は `{ 0, 0 }`。user_id や行は返さない。
- 人数はぼかさず実数で返す（#69 で決定）。`countsFor` の外に出すのは人数だけで、誰が記録したか（user_id・行）は出さない。
- 表示文言は `countLabel(n)`（`src/ui/labels.ts`）: 1 以上 → 「n 人」、0 → 出さない（null）。
  - 作品一覧（`/works`、`/orgs/:id` の作品）: `played` が 1 以上なら chip「プレイ済み {label}」。マイリスト人数は一覧に出さない。詳細ページ（`/works/:id`・`/orgs/:id`・`/venues/:id`）の左に出す作品一覧も同じ。`/records/new` の検索結果では数えない。
  - 作品ページ（`/works/:id`）: `.nums` に「プレイ済み」「マイリスト」。0 の方は出さず、両方 0 なら「まだ記録はありません」。
- オプトアウトは `/settings/counts`（`own().setExcludeFromCounts`、`user.exclude_from_counts`）。その場で人数から外れる。
- その都度 COUNT。一覧 50 件で 2 クエリ。INDEX(work_id, status, user_id) と wishlist(work_id) で足りる。数十万行を超えたら Cache API で 5 分キャッシュ（カウンタ列は持たない: DISTINCT・オプトアウト・hidden との整合が崩れる）。
- これ以外の他人由来の集計（成功率・平均難易度・平均評価）は **v1 では作らない。将来出すときは design.md §6.5 の前提**（同じ閾値・オプトアウト尊重・丸め・分布を出さない）で別ビューを足す。

## 7. 分析向けの配慮（D1）

分析は **本人向けのみ**（決定）。オーナーが他人の記録を横断する集計ビューは作らない。

- 集計キーを JSON に入れない（status / kind / difficulty / volume / prefecture / 日付は列、ジャンルは結合表）。JSON は `payload_json` 系のみ。
- 日付は TEXT の ISO 形式で統一し `substr(finished_on,1,7)` で年月。
- 全ての統計ビューは `user_id` 列を持ち、クエリ側が必ず `WHERE user_id = ?` を付ける（`scopedTo(viewer).own()` 経由でしか呼べない）。
- INDEX(user_id, status) / (user_id, finished_on) / (user_id, work_id) / attempt_genre(user_id, genre_id) で 1 ユーザー数千件までは D1 の無料枠で十分。
- `change_log` で全マスタ変更の履歴を持ち、提案由来か手編集かを追える。
- エクスポート: 本人が `GET /settings/export`（cookie 認証。`/api/me` は作らない）から自分の attempt / session / genre / マイリストを取得。`/settings/export/data.json?part=N` は記録を `attempt.id ASC` で 500 件ずつ（`EXPORT_PART`）に分け、マイリストは part 1 だけに入れる。ネタバレメモは `spoiler=1` のときだけ含める（既定は含めない）。読むのは `own().exportCounts / exportPart / exportWishlist`、直列化は `src/lib/export.ts`。CSV は `attempts.csv?part=N[&spoiler=1]` / `sessions.csv?part=N`（同じ part の記録に属する進行ログ）/ `wishlist.csv`（全件）。UTF-8（BOM 付き）・CRLF・RFC 4180 の引用、文字列セルが `=` `+` `-` `@`（全角の `＝` `＋` `－` `＠` も）・タブ・CR・LF で始まるときは先頭に `'` を足す（数値・日付・id 列には足さない。元の値は JSON にある）。マイリストが上限を超えるときはエクスポート画面の件数に「先頭 5000 件まで」と出す。genres は ` | ` 区切り。出店イベントの来場は JSON の `market_visits`（part 1 だけ。`[{ id, market_edition: { id, label, market }, visited_on, memo }]`、visited_on ASC）と `market-visits.csv`（全件。列 `id, market_edition_id, market_name, edition_label, visited_on, memo`）、読むのは `own().exportMarketVisits`。画像一覧（画像本体は ZIP で別途）は P9 で足す。
  - 記録の `work.organization` は「回の主催 → 作品の主団体」（`v_attempt_enriched` と同じ）、マイリストの `work.organization` は作品の主団体。マイリストが上限（`EXPORT_WISHLIST_LIMIT` = 5000）で切れたときは `wishlist_truncated: true`。`wrangler d1 export` は障害時のバックアップ専用（design.md §6.4）。
- 運用監視の総数（決定）: `COUNT(*)` だけのビュー `v_ops_totals`（users, attempts, images, image_bytes, wishlists）。ユーザー別の内訳を持たない。オーナー画面にこの値だけ出す。
- 復旧: D1 Time Travel（30 日）。

## 8. trailcast からの対応

| trailcast post | nazo-tracker |
|---|---|
| `text` | work 候補の手がかり + attempt.memo |
| `tags`/`fields` 種類（ホール/ルーム/周遊） | work.kind |
| 成否（成功/失敗） | attempt.status cleared / failed |
| 団体・場所タグ | organization 候補 / venue 候補 |
| `checkpointAt` | attempt.finished_on, session.played_on |
| at-uri | attempt.source_ref |
