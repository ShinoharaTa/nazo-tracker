// trailcast の 1 スレッドから、作品マスタの種にする列だけを TSV に書き出す（skill import-trailcast の取得手順）。
// PDS の com.atproto.repo.listRecords（認証不要・公開）で thread と post を全頁取り、
// `rkey / 題名行 / 種類ラベル / 団体ラベル` の 4 列だけを書く。
// 感想（本文の 2 行目以降）・成否・参加日（checkpointAt）・画像・位置は、出力にも標準出力にも出さない。
// 標準出力に出すのは件数だけ。依存なし（Node 24 の fetch のみ）。
//
// 使い方: node fetch.mjs <PDS の URL> <DID> <thread の rkey> <出力先 .tsv> [--kind-field=種類] [--org-field=団体・場所]
//   --kind-field / --org-field はスレッドの記録項目（thread.fields）の名前。既定は「種類」「団体・場所」。

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const THREAD_COLLECTION = 'net.shino3.trailcast.thread'
export const POST_COLLECTION = 'net.shino3.trailcast.post'
export const HEADER = ['rkey', 'title', 'kind_label', 'org_label']

const PAGE_LIMIT = 100
// 頁送りの上限（100 件 × 1000 頁）。cursor が回り続けても止める
const MAX_PAGES = 1000
const TIMEOUT_MS = 20_000

// at://<repo>/<collection>/<rkey> の rkey
export const rkeyOf = (uri) => {
  const m = /^at:\/\/[^/]+\/[^/]+\/([^/]+)$/.exec(uri ?? '')
  return m ? m[1] : ''
}

// 行の区切り: CRLF / LF / VT / FF / CR / NEL / 行区切り（Zl）/ 段落区切り（Zp）
const LINE_BREAK = /\r\n|[\n\v\f\r\x85\p{Zl}\p{Zp}]/u

// TSV の 1 セル。タブと行の区切りは空白 1 つにし、ほかの制御文字は落とし、前後の空白を落とす
export const cell = (v) =>
  String(v ?? '')
    .replace(/[\t\n\v\f\r\x85\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()

// 本文の最初の空でない行（題名行）。2 行目以降（感想）は読まない
export const titleLine = (text) => {
  for (const line of String(text ?? '').split(LINE_BREAK)) {
    const c = cell(line)
    if (c) return c
  }
  return ''
}

// タグと選択肢の名前の照合用（trailcast は大文字小文字を区別しない）
const tagKey = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()

// thread.fields から名前の一致する select 項目
export const findField = (thread, label) =>
  (thread?.fields ?? []).find((f) => f?.type === 'select' && f.label === label) ?? null

// post の select 値の名前（複数は「 / 」でつなぐ）。post.fields が無い古い投稿は、tags を選択肢の名前と照合する
export const selectLabels = (post, def) => {
  if (!def) return ''
  const options = def.options ?? []
  const byId = new Map(options.map((o) => [o.id, o.label]))
  const value = (post?.fields ?? []).find(
    (v) => v?.$type === `${POST_COLLECTION}#selectValue` && v.field === def.id,
  )
  let labels
  if (value) {
    labels = (value.options ?? []).map((id) => byId.get(id)).filter(Boolean)
  } else {
    const tags = new Set((post?.tags ?? []).map(tagKey))
    labels = options.filter((o) => tags.has(tagKey(o.label))).map((o) => o.label)
  }
  return labels.map(cell).filter(Boolean).join(' / ')
}

// レコード（listRecords の {uri, value}）→ TSV の行。threadUri に属する post だけを rkey 順に。
// 読むのは uri・value.thread・value.text の 1 行目・value.fields / value.tags の 2 項目だけ
export const rowsFromRecords = (threadUri, thread, posts, opts = {}) => {
  const kindDef = findField(thread, opts.kindField ?? '種類')
  const orgDef = findField(thread, opts.orgField ?? '団体・場所')
  return posts
    .filter((r) => r?.value?.thread === threadUri)
    .map((r) => [
      cell(rkeyOf(r.uri)),
      titleLine(r.value.text),
      selectLabels(r.value, kindDef),
      selectLabels(r.value, orgDef),
    ])
    .filter((row) => row[0])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

export const toTsv = (rows) => `${[HEADER, ...rows].map((r) => r.join('\t')).join('\n')}\n`

// listRecords の全頁。fetchPage(cursor) → {records, cursor}。cursor が無い・前と同じ・頁が空なら終わる
export const listAll = async (fetchPage, maxPages = MAX_PAGES) => {
  const out = []
  let cursor
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor)
    const records = page?.records ?? []
    out.push(...records)
    if (!page?.cursor || page.cursor === cursor || records.length === 0) return out
    cursor = page.cursor
  }
  throw new Error(`listRecords の頁が ${maxPages} を超えました`)
}

export const listRecordsUrl = (pds, did, collection, cursor) => {
  const u = new URL('/xrpc/com.atproto.repo.listRecords', pds)
  u.searchParams.set('repo', did)
  u.searchParams.set('collection', collection)
  u.searchParams.set('limit', String(PAGE_LIMIT))
  if (cursor) u.searchParams.set('cursor', cursor)
  return u
}

const pageFetcher = (pds, did, collection) => async (cursor) => {
  const res = await fetch(listRecordsUrl(pds, did, collection, cursor), {
    headers: { accept: 'application/json' },
    // リダイレクトには従わない（転送先の中身を読まない）
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  // 本文は出さない（状態だけ）
  if (!res.ok) throw new Error(`listRecords(${collection}) が HTTP ${res.status}`)
  try {
    return await res.json()
  } catch {
    // 解析エラーの文言には本文の一部が入りうるので、固定の文言にする
    throw new Error(`listRecords(${collection}) の応答が JSON として読めません`)
  }
}

const usage =
  '使い方: node fetch.mjs <PDS の URL> <DID> <thread の rkey> <出力先 .tsv> [--kind-field=名前] [--org-field=名前]'

export const parseArgs = (argv) => {
  const opts = {}
  const pos = []
  for (const a of argv) {
    const m = /^--(kind-field|org-field)=(.+)$/.exec(a)
    if (m) opts[m[1] === 'kind-field' ? 'kindField' : 'orgField'] = m[2]
    else if (a.startsWith('--')) throw new Error(`不明なオプション: ${a}\n${usage}`)
    else pos.push(a)
  }
  if (pos.length !== 4) throw new Error(usage)
  const [pds, did, rkey, out] = pos
  let u
  try {
    u = new URL(pds)
  } catch {
    throw new Error('PDS の URL が読めません')
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('PDS の URL は https://（http:// は 127.0.0.1 / localhost だけ）')
  }
  if (!/^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(did)) throw new Error('DID の形ではありません')
  if (!/^[A-Za-z0-9._~:-]{1,512}$/.test(rkey)) throw new Error('rkey の形ではありません')
  if (!/\.tsv$/.test(out)) throw new Error('出力先は .tsv で終わるパスにしてください')
  return { pds: u.origin, did, rkey, out: resolve(out), ...opts }
}

export const main = async (argv) => {
  const a = parseArgs(argv)
  const threadUri = `at://${a.did}/${THREAD_COLLECTION}/${a.rkey}`
  const threads = await listAll(pageFetcher(a.pds, a.did, THREAD_COLLECTION))
  const thread = threads.find((r) => r?.uri === threadUri)?.value
  if (!thread) throw new Error('thread が見つかりません（DID と rkey を確かめてください）')
  const posts = await listAll(pageFetcher(a.pds, a.did, POST_COLLECTION))
  const opts = { kindField: a.kindField, orgField: a.orgField }
  const rows = rowsFromRecords(threadUri, thread, posts, opts)
  const dir = dirname(a.out)
  // このとき作ったディレクトリだけ 0700 に直す（umask で緩くなるため）。
  // 既にあるディレクトリ（/tmp など共有の場所もありうる）の mode は変えない。skill 側で chmod 700 する
  const created = mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (created) {
    for (let d = dir; d.length >= created.length; d = dirname(d)) chmodSync(d, 0o700)
  }
  writeFileSync(a.out, toTsv(rows), { mode: 0o600 })
  // 既にあったファイルには mode が効かないので、書いたあとに直す
  chmodSync(a.out, 0o600)
  const missing = (name, label) =>
    findField(thread, label) ? '' : `（項目「${label}」が無い: ${name}は空）`
  console.log(
    [
      `書き出し: ${a.out}`,
      `行数: ${rows.length}（見出しを除く）`,
      `題名行が空: ${rows.filter((r) => !r[1]).length}`,
      `種類ラベルが空: ${rows.filter((r) => !r[2]).length}${missing('種類', opts.kindField ?? '種類')}`,
      `団体ラベルが空: ${rows.filter((r) => !r[3]).length}${missing('団体', opts.orgField ?? '団体・場所')}`,
    ].join('\n'),
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
