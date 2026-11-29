// 記録系テーブルを scopedTo 以外から読ませないための検査（docs/auth.md §6 実装上の規約）。
// src/** の .ts / .tsx / .js / .jsx / .mts / .cts / .mjs / .cjs を見る。違反があれば exit 1。規則は上から:
// - src/db/schema からの import / re-export に禁止語があり、許可リスト外なら違反。
// - schema の `import * as` / `export *` は全ファイルで違反（全テーブルを持ち出せる。src/db/client.ts も schema を渡さない）。
// - dynamic `import()` / `require()` は全ファイルで違反（静的 import の検査をすり抜けるので。`typeof import()` の型も含む）。
// - drizzle の内部 `db._.fullSchema` / `db._.schema` は全ファイルで違反。
// - 許可リストのファイルでも、schema の禁止語を `export { … } from` で再輸出したら違反。
// - フレンドの射影（vFriendAttempt）は許可リストのファイルでも src/db/scoped.ts 以外は違反。
// - 許可リスト外では、文字列中の生 SQL で FROM / JOIN / UPDATE / INTO の後ろに記録系の表名・ビュー名があっても違反。
//   生 SQL の v_friend_attempt は許可リストのファイルでも src/db/scoped.ts 以外は違反。
// - ネタバレ本文・エクスポートの型と部品（下の namedOnly の表）は、import / re-export してよいファイルを名前で絞る。
//   import 元は問わず元の名前（`as` の左側）で見るので、別名 import・別ファイル経由の再輸出も落ちる。
//   src/db/scoped と src/ui/spoiler の `import * as` / `export *` は、表のどこにも出ないファイルでは違反。
// - own().getSpoiler の呼び出しは src/db/scoped.ts と src/routes/records.tsx 以外では違反（戻り値の型は import なしで使えるので）。
// 引数でルートを差し替えられる（test/check-scoped-negative.mjs が一時ディレクトリで陰性を確かめる）。

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(dirname(fileURLToPath(import.meta.url)), '..')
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
// import() / require()（typeof import('…') の型も含む）
const dynamicRe = /\bimport\s*\(|\brequire\s*\(/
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
])
// 表のどこかに出るファイル（src/db/scoped・src/ui/spoiler の star を許す）
const namedFiles = new Set([...namedOnly.values()].flat())
// own().getSpoiler を呼んでよいファイル（戻り値の OwnSpoiler は import なしで推論で使える）
const getSpoilerAllowed = ['src/db/scoped.ts', 'src/routes/records.tsx']
const getSpoilerRe = /\bgetSpoiler\b/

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
for (const file of walk(join(root, 'src'))) {
  const rel = relative(root, file)
  const src = stripComments(readFileSync(file, 'utf8'))
  const { star, names, exported } = importsOf(file, src, schemaPath)
  if (star) violations.push(`${rel}: *（schema 全体。名前付きで import する）`)
  if (dynamicRe.test(src)) violations.push(`${rel}: dynamic import / require（静的 import を使う）`)
  if (drizzleInternalRe.test(src)) violations.push(`${rel}: drizzle の内部（db._）`)
  if (!allowed.has(rel)) {
    const hit = names.filter((n) => forbidden.has(n))
    if (hit.length > 0) violations.push(`${rel}: ${hit.join(', ')}`)
    const tables = [...new Set([...src.matchAll(rawSqlRe)].map((m) => m[1].toLowerCase()))]
    if (tables.length > 0) violations.push(`${rel}: 生 SQL の ${tables.join(', ')}`)
  } else {
    const reexported = exported.filter((n) => forbidden.has(n))
    if (reexported.length > 0)
      violations.push(`${rel}: ${reexported.join(', ')}（schema から再輸出しない）`)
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
    if (importsOf(file, src, scopedPath).star) violations.push(`${rel}: *（scoped 全体）`)
    if (importsOf(file, src, spoilerPath).star) violations.push(`${rel}: *（ネタバレ部品）`)
  }
  if (!getSpoilerAllowed.includes(rel) && getSpoilerRe.test(src)) {
    violations.push(`${rel}: getSpoiler（呼べるのは ${getSpoilerAllowed.join('・')}）`)
  }
}

if (violations.length > 0) {
  console.error(
    '型・ルートを足したときは scripts/check-scoped.mjs の表に 1 行足す（docs/auth.md §6）。' +
      '記録系テーブル・ネタバレ部品は src/db/scoped.ts（scopedTo）経由で使ってください:',
  )
  for (const v of violations) console.error(`  ${v}`)
  process.exit(1)
}
console.log('check:scoped ok')
