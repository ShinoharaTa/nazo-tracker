// 記録系テーブルを scopedTo 以外から読ませないための検査（docs/auth.md §6 実装上の規約）。
// src/** の .ts / .tsx / .js / .jsx / .mts / .cts / .mjs / .cjs を見る。違反があれば exit 1。規則は上から:
// - src/db/schema からの import / re-export に禁止語があり、許可リスト外なら違反。
// - schema の `import * as` / `export *` は全ファイルで違反（全テーブルを持ち出せる。src/db/client.ts も schema を渡さない）。
// - dynamic `import()` / `require()` は全ファイルで違反（静的 import の検査をすり抜けるので。`typeof import()` の型も含む）。
// - drizzle の内部 `db._.fullSchema` / `db._.schema` は全ファイルで違反。
// - 許可リストのファイルでも、schema の禁止語を `export { … } from` / `export { … }` で再輸出したら違反。
// - フレンドの射影（vFriendAttempt）は許可リストのファイルでも src/db/scoped.ts 以外は違反。
// - 許可リスト外では、文字列中の生 SQL で FROM / JOIN / UPDATE / INTO の後ろに記録系の表名・ビュー名があっても違反。
//   生 SQL の v_friend_attempt は許可リストのファイルでも src/db/scoped.ts 以外は違反。
// - ネタバレ本文・エクスポートの型と部品（下の namedOnly の表）は、import / re-export してよいファイルを名前で絞る。
//   import 元は問わず元の名前（`as` の左側）で見るので、別名 import・別ファイル経由の再輸出も落ちる。
//   src/db/scoped と src/ui/spoiler の `import * as` / `export *` は、表のどこにも出ないファイルでは違反。
// - own().getSpoiler / own().exportPart の語は下の callOnly の表のファイル以外では違反（戻り値の型は import なしで使えるので）。
// - agent / admin 側（noScoped の表）からの src/db/scoped の import は違反（記録系は 403。docs/design.md §6.4）。
// - 実ツリーで走るとき（または --tables）は、表に書いた名前が定義元に在ること・表に書いたファイルが在ることも確かめる。
// 引数でルートを差し替えられる（test/check-scoped-negative.mjs が一時ディレクトリで陰性を確かめる）。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const rootArg = args.find((a) => !a.startsWith('--'))
const root = rootArg ? resolve(rootArg) : resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 一時ディレクトリの陰性テストは表のファイルを揃えないので、既定では実ツリーのときだけ見る
const checkTables = !rootArg || args.includes('--tables')
const schemaPath = join(root, 'src/db/schema')

const forbidden = new Set([
  'attempt',
  'attemptGenre',
  'session',
  'image',
  'wishlist',
  'marketVisit',
  'vAttemptEnriched',
  'vFriendAttempt',
])
// フレンドの射影は src/db/scoped.ts の 2 口（asFriendOf の listAttempts と scopedTo().friendsPlayed）だけが読む。
// 許可リスト（counts.ts など）でも import させない
const friendOnly = new Set(['vFriendAttempt'])
// 生 SQL で読み書きさせない表名・ビュー名（forbidden の各テーブルの SQL 上の名前）
const forbiddenSql = [
  'attempt',
  'attempt_genre',
  'session',
  'image',
  'wishlist',
  'market_visit',
  'v_attempt_enriched',
  'v_friend_attempt',
]
// FROM attempt / JOIN "session" / UPDATE `image` / INTO wishlist（大文字小文字は問わない）
const rawSqlRe = new RegExp(
  `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+["\`\\[]?(${forbiddenSql.join('|')})(?![\\w$])`,
  'gi',
)
const rawFriendSqlRe = /\b(?:FROM|JOIN|UPDATE|INTO)\s+["`[]?v_friend_attempt(?![\w$])/i
const allowed = new Set([
  'src/db/scoped.ts',
  'src/db/counts.ts',
  'src/auth/account.ts',
  // 統合時の FK 付け替え（UPDATE / DELETE のみ。行を SELECT しない）
  'src/db/merge.ts',
])

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name)
    if (e.isDirectory()) return walk(p)
    return /\.(tsx?|jsx?|mts|cts|mjs|cjs)$/.test(e.name) ? [p] : []
  })

// 文字列リテラルは残し、// と /* */ のコメントだけを空白に置き換える
// （コメント内の import を拾わない・コメントで import 文を分断して検査をすり抜けさせない）
const stripComments = (src) => {
  let out = ''
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    const next = src[i + 1]
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++
      out += ' '
    } else if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end === -1 ? src.length : end + 2
      out += ' '
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, j + 1)
      i = j + 1
    } else {
      out += ch
      i++
    }
  }
  return out
}

// import { a, type b as c } from '…' / import d, { … } from '…' / export { … } from '…'
const namedRe =
  /\b(import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
// import * as X from '…' / import d, * as X from '…' / export * from '…' / export * as X from '…'
const starRe =
  /\b(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\*\s*(?:as\s+[\w$]+\s+)?from\s*['"]([^'"]+)['"]/g
// export { a, b as c }（from なし。許可リストのファイルが import した表をそのまま出す）
const localExportRe = /\bexport\s+(?:type\s+)?\{([^}]*)\}(?!\s*from\b)/g
// import '…' / … from '…' の指定子（agent / admin 側の import 元を見る）
const specRe = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g
// import() / require()（typeof import('…') の型も含む。f.import(…) / f.require(…) などのメソッドは除く）
const dynamicRe = /(?<![\w$.])import\s*\(|(?<![\w$.])require\s*\(/
// drizzle の内部（db._.fullSchema で schema を引ける）
const drizzleInternalRe = /\._\.(fullSchema|schema)\b/

const scopedPath = join(root, 'src/db/scoped')
const spoilerPath = join(root, 'src/ui/spoiler')

// 名前 → import / re-export してよいファイル。import 元のモジュールは問わない。
// ネタバレ本文・画像を持つ型や取得関数を足したら（P9 の画像、P11 の射影）ここに 1 行足す
const spoilerParts = [
  'src/ui/spoiler.tsx',
  'src/routes/records.tsx',
  // 部品見本（モックの記録で OwnSpoiler を作れない）
  'src/routes/gallery.tsx',
]
const exportFiles = ['src/db/scoped.ts', 'src/lib/export.ts']
const namedOnly = new Map([
  // own().getSpoiler だけが作る brand 付きの型（ネタバレ本文）
  ['OwnSpoiler', ['src/db/scoped.ts', 'src/ui/spoiler.tsx']],
  // OwnSpoiler を受けて本文を描く応答。ここに渡す値を `as never` などで作らせない
  ['spoilerResponse', ['src/ui/spoiler.tsx', 'src/routes/records.tsx']],
  // ネタバレ本文を描く部品。spoilerResponse を通さずに本文を出せる
  ['SpoilerFragment', spoilerParts],
  ['SpoilerPage', spoilerParts],
  ['spoilerHeaders', spoilerParts],
  // エクスポートの型（ネタバレメモを持ち得る）。src/lib/export.ts で直列化する
  ['OwnExportAttempt', exportFiles],
  ['OwnExportWish', exportFiles],
  ['OwnExportMarketVisit', exportFiles],
])
// namedOnly の名前の定義元（表が古くなっていないかの確認に使う）
const definedIn = new Map([
  ['OwnSpoiler', 'src/db/scoped.ts'],
  ['spoilerResponse', 'src/ui/spoiler.tsx'],
  ['SpoilerFragment', 'src/ui/spoiler.tsx'],
  ['SpoilerPage', 'src/ui/spoiler.tsx'],
  ['spoilerHeaders', 'src/ui/spoiler.tsx'],
  ['OwnExportAttempt', 'src/db/scoped.ts'],
  ['OwnExportWish', 'src/db/scoped.ts'],
  ['OwnExportMarketVisit', 'src/db/scoped.ts'],
])
// 表のどこかに出るファイル（src/db/scoped・src/ui/spoiler の star を許す）
const namedFiles = new Set([...namedOnly.values()].flat())
// 語 → 書いてよいファイル。own() のメソッドで、戻り値の型は import なしで推論や
// `OwnRepo['exportPart']` で使えるので、名前そのものを絞る（定義元は src/db/scoped.ts）
const callOnly = new Map([
  // ネタバレ本文（OwnSpoiler）を返す
  ['getSpoiler', ['src/db/scoped.ts', 'src/routes/records.tsx']],
  // spoiler: true でネタバレメモを返す。エクスポートのルートだけが呼ぶ
  ['exportPart', ['src/db/scoped.ts', 'src/routes/ui.tsx']],
])
// src/db/scoped を import してはいけない agent / admin 側（ディレクトリは / で終える）
const noScoped = [
  'src/routes/api-agent.ts',
  'src/routes/api-admin.ts',
  'src/routes/admin/',
  'src/pipeline/',
  'src/admin/',
]
const inNoScoped = (rel) => noScoped.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p))

const resolvesTo = (file, spec, target) =>
  spec.startsWith('.') &&
  resolve(dirname(file), spec).replace(/\.(tsx?|jsx?|mts|cts|mjs|cjs)$/, '') === target

// `a, type b as c` の元の名前（as の左側）
const namesIn = (list) =>
  list
    .split(',')
    .map(
      (s) =>
        s
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0],
    )
    .filter(Boolean)

// target からの import / re-export。star は import * as / export *、names は名前付きの元の名前、
// exported は names のうち export { … } from で再輸出したもの
const importsOf = (file, src, target) => {
  let star = false
  const names = []
  const exported = []
  for (const m of src.matchAll(starRe)) {
    if (resolvesTo(file, m[1], target)) star = true
  }
  for (const m of src.matchAll(namedRe)) {
    if (!resolvesTo(file, m[3], target)) continue
    const n = namesIn(m[2])
    names.push(...n)
    if (m[1] === 'export') exported.push(...n)
  }
  return { star, names, exported }
}

// import 元を問わない、名前付き import / re-export の元の名前
const allNamed = (src) => [...new Set([...src.matchAll(namedRe)].flatMap((m) => namesIn(m[2])))]

const violations = []

// 表が古くなっていないか（改名・移動で表だけが残ると、その行は何も止めなくなる）
if (checkTables) {
  const stale = []
  const read = (rel) => stripComments(readFileSync(join(root, rel), 'utf8'))
  const exportsName = (rel, n) =>
    new RegExp(`\\bexport\\s+(?:const|let|function|class|type|interface)\\s+${n}\\b`).test(
      read(rel),
    )
  const files = [
    'src/db/schema.ts',
    ...allowed,
    ...namedFiles,
    ...definedIn.values(),
    ...[...callOnly.values()].flat(),
  ]
  for (const f of new Set(files)) if (!existsSync(join(root, f))) stale.push(`${f} が無い`)
  for (const p of noScoped) if (!existsSync(join(root, p))) stale.push(`${p} が無い`)
  const has = (f) => existsSync(join(root, f))
  if (has('src/db/schema.ts')) {
    for (const n of forbidden)
      if (!exportsName('src/db/schema.ts', n)) stale.push(`${n} が src/db/schema.ts に無い`)
    for (const n of forbiddenSql)
      if (!new RegExp(`['"\`]${n}['"\`]`).test(read('src/db/schema.ts')))
        stale.push(`表名 ${n} が src/db/schema.ts に無い`)
  }
  for (const [n, f] of definedIn)
    if (has(f) && !exportsName(f, n)) stale.push(`${n} が ${f} に無い`)
  for (const n of namedOnly.keys())
    if (!definedIn.has(n)) stale.push(`${n} の定義元が definedIn に無い`)
  for (const n of callOnly.keys())
    if (has('src/db/scoped.ts') && !new RegExp(`\\b${n}\\b`).test(read('src/db/scoped.ts')))
      stale.push(`${n} が src/db/scoped.ts に無い`)
  for (const s of stale)
    violations.push(`scripts/check-scoped.mjs の表: ${s}（改名・移動したら表も直す）`)
}

for (const file of walk(join(root, 'src'))) {
  const rel = relative(root, file)
  const src = stripComments(readFileSync(file, 'utf8'))
  const { star, names, exported } = importsOf(file, src, schemaPath)
  if (star) violations.push(`${rel}: *（schema 全体）→ 使う名前だけ名前付きで import する`)
  if (dynamicRe.test(src))
    violations.push(
      `${rel}: dynamic import / require は使えません。静的 import にしてください` +
        '（文字列中の `import(` にも当たります。当たったら言い回しを変える）',
    )
  if (drizzleInternalRe.test(src))
    violations.push(
      `${rel}: drizzle の内部（db._）→ 表は schema から名前付きで import する（記録系は scopedTo 経由）`,
    )
  if (!allowed.has(rel)) {
    const hit = names.filter((n) => forbidden.has(n))
    if (hit.length > 0)
      violations.push(
        `${rel}: ${hit.join(', ')}（記録系テーブル）→ scopedTo / own() のメソッドを使う`,
      )
    const tables = [...new Set([...src.matchAll(rawSqlRe)].map((m) => m[1].toLowerCase()))]
    if (tables.length > 0)
      violations.push(`${rel}: 生 SQL の ${tables.join(', ')} → scopedTo / own() のメソッドを使う`)
  } else {
    const local = [...src.matchAll(localExportRe)].flatMap((m) => namesIn(m[1]))
    const reexported = [...exported, ...local].filter((n) => forbidden.has(n))
    if (reexported.length > 0)
      violations.push(
        `${rel}: ${reexported.join(', ')} の再輸出 → 再輸出せず、使う側で scopedTo を通す`,
      )
    if (rel !== 'src/db/scoped.ts') {
      const hit = names.filter((n) => friendOnly.has(n))
      if (rawFriendSqlRe.test(src)) hit.push('生 SQL の v_friend_attempt')
      if (hit.length > 0)
        violations.push(
          `${rel}: ${hit.join(', ')}（scoped.ts の listAttempts / friendsPlayed だけが読む）`,
        )
    }
  }
  for (const n of allNamed(src)) {
    const files = namedOnly.get(n)
    if (files && !files.includes(rel))
      violations.push(`${rel}: ${n}（import / re-export できるのは ${files.join('・')}）`)
  }
  if (!namedFiles.has(rel)) {
    if (importsOf(file, src, scopedPath).star)
      violations.push(`${rel}: *（scoped 全体）→ 使う名前だけ名前付きで import する`)
    if (importsOf(file, src, spoilerPath).star)
      violations.push(`${rel}: *（ネタバレ部品）→ 使う名前だけ名前付きで import する`)
  }
  for (const [n, files] of callOnly) {
    if (!files.includes(rel) && new RegExp(`\\b${n}\\b`).test(src))
      violations.push(`${rel}: ${n}（書けるのは ${files.join('・')}）`)
  }
  if (inNoScoped(rel)) {
    const specs = [...src.matchAll(specRe)].map((m) => m[1] ?? m[2])
    if (specs.some((s) => resolvesTo(file, s, scopedPath)))
      violations.push(`${rel}: src/db/scoped の import（agent / admin 側は記録系を読まない。403）`)
  }
}

if (violations.length > 0) {
  console.error(
    '記録系テーブル・ネタバレ本文は src/db/scoped.ts（scopedTo / own()）経由で使ってください。' +
      '本当に新しい出口が要るときだけ scripts/check-scoped.mjs の表に足す（レビューで見る。docs/auth.md §6）:',
  )
  for (const v of violations) console.error(`  ${v}`)
  process.exit(1)
}
console.log('check:scoped ok')
