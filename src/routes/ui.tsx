// 画面のルート。作品・団体・会場・出店はマスタの実データ。記録（/records/*）は routes/records.tsx、統計は本人の記録を集計する（src/lib/stats.ts）。

import { type Context, Hono } from 'hono'
import { deleteAccount } from '../auth/account'
import { currentUser, requireUser } from '../auth/middleware'
import { isProviderReady } from '../auth/oauth'
import { findOAuthProvider } from '../auth/providers/types'
import { clearSessionCookie, type SessionUser } from '../auth/session'
import type { Db } from '../db/client'
import { countsFor, type WorkCounts } from '../db/counts'
import { friendCounts } from '../db/friends'
import {
  EDITION_BOOTHS_PAGE,
  getEditionDetail,
  getEditionRef,
  getOrg,
  getVenue,
  getWork,
  listGenres,
  listMarkets,
  listRoomVenues,
  listWorks,
  orgBooths,
  type WorkListItem,
  workChannels,
} from '../db/master'
import { countPendingProposals } from '../db/proposals'
import { countRequests } from '../db/requests'
import { EXPORT_PART, EXPORT_WISHLIST_LIMIT, type OwnRepo, scopedTo } from '../db/scoped'
import type { AppEnv } from '../env'
import {
  attemptsCsv,
  buildExportJson,
  exportFilename,
  marketVisitsCsv,
  parsePart,
  partsOf,
  sessionsCsv,
  wishlistCsv,
} from '../lib/export'
import { type Form, formOf } from '../lib/form'
import { masterImagesOn } from '../lib/image-url'
import { computeStats, defaultView, wishlistOldestDays } from '../lib/stats'
import { nowIso, todayJst } from '../lib/time'
import { marketVisitFields, parseMarketVisit } from '../records/validate'
import { Empty, Field, Menu, MenuItem, Pager, SearchIcon, Switch, TopBar } from '../ui/components'
import { DataPolicy, Document, Layout } from '../ui/Layout'
import {
  EditionDetail,
  type EditionVisits,
  MarketsList,
  OrgDetail,
  RoomVenueList,
  VenueDetail,
  WorkDetail,
  WorkTicket,
} from '../ui/master'
import { RequestNewWorkLink } from '../ui/requests'
import { StatsPage } from '../ui/stats'

const ui = new Hono<AppEnv>({ strict: false })

ui.use('/stats', requireUser)
// 来場の書き込み（/markets と開催回のページ自体は公開）
ui.use('/markets/:editionId/visits', requireUser)
ui.use('/markets/:editionId/visits/*', requireUser)
ui.use('/settings/*', requireUser)
// 設定は本人のデータなので共有キャッシュに載せない（既に付いていれば上書きしない）
ui.use('/settings/*', async (c, next) => {
  await next()
  if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'private, no-store')
})

// 作品一覧の形式フィルタ。LINE と Web はモックに合わせて 1 つにまとめる。
// online は line / web をまとめた UI 上だけの値（workKinds には無い）。listWorks が kind IN ('line', 'web') に変換する
const kindFilters: readonly { key: string; label: string }[] = [
  { key: 'all', label: 'すべて' },
  { key: 'hall', label: '公演' },
  { key: 'room', label: 'ルーム' },
  { key: 'stroll', label: '周遊' },
  { key: 'takeaway', label: '持ち帰り' },
  { key: 'cafe', label: 'カフェ' },
  { key: 'box', label: '箱' },
  { key: 'online', label: 'LINE・Web' },
]

const worksHref = (params: { kind?: string; q?: string }) => {
  const sp = new URLSearchParams()
  if (params.kind && params.kind !== 'all') sp.set('kind', params.kind)
  if (params.q) sp.set('q', params.q)
  const qs = sp.toString()
  return qs ? `/works?${qs}` : '/works'
}

type WorksListProps = {
  kind: string
  q: string
  page: number
  items: WorkListItem[]
  hasNext: boolean
  selectedId?: string
  // 匿名人数（プレイ済みの chip）
  counts: Map<string, WorkCounts>
  // MASTER_IMAGES === '1'
  images: boolean
}

// 作品一覧（左ページ）
const WorksList = ({
  kind,
  q,
  page,
  items,
  hasNext,
  selectedId,
  counts,
  images,
}: WorksListProps) => (
  <>
    <TopBar title="作品" />
    <form class="search" method="get" action="/works">
      <SearchIcon />
      <input
        type="search"
        name="q"
        value={q}
        placeholder="作品名・団体で検索"
        aria-label="作品を検索"
      />
      {kind !== 'all' ? <input type="hidden" name="kind" value={kind} /> : null}
    </form>
    <nav class="chips" aria-label="形式で絞り込む">
      {kindFilters.map((f) => {
        const href = worksHref({ kind: f.key, q })
        return f.key === kind ? (
          <a class="fchip on" href={href} aria-current="page">
            {f.label}
          </a>
        ) : (
          <a class="fchip" href={href}>
            {f.label}
          </a>
        )
      })}
    </nav>
    <p class="note">
      <a href="/markets">出店イベント ›</a>
    </p>
    {kind === 'room' ? (
      <p class="note">
        <a href="/rooms">店舗から探す ›</a>
      </p>
    ) : null}
    <div class="list">
      {items.length ? (
        items.map((w) => (
          <WorkTicket
            w={w}
            selected={w.id === selectedId}
            counts={counts.get(w.id)}
            images={images}
          />
        ))
      ) : q.trim() ? (
        <>
          <Empty>「{q}」に一致する作品はありません</Empty>
          <RequestNewWorkLink q={q} />
        </>
      ) : kind !== 'all' ? (
        <Empty>この形式の作品はまだありません。</Empty>
      ) : (
        <Empty>作品はまだ登録されていません。</Empty>
      )}
    </div>
    <Pager
      base="/works"
      page={page}
      hasNext={hasNext}
      params={{ kind: kind === 'all' ? '' : kind, q }}
    />
    <p class="note" style="margin-top:14px">
      誰が記録したかは表示しません。
    </p>
  </>
)

// 詳細ページの左に出す一覧（1 頁目・フィルタ無し）
const defaultWorksList = async (c: Context<AppEnv>, selectedId?: string) => {
  const db = c.get('db')
  const { items, hasNext } = await listWorks(db, { page: 1 })
  const counts = await countsFor(
    db,
    items.map((w) => w.id),
  )
  return (
    <WorksList
      kind="all"
      q=""
      page={1}
      items={items}
      hasNext={hasNext}
      selectedId={selectedId}
      counts={counts}
      images={masterImagesOn(c.env.MASTER_IMAGES)}
    />
  )
}

// 1 始まり。不正値は 1
export const toPage = (v: string | undefined): number => {
  if (!v || !/^[1-9]\d{0,8}$/.test(v)) return 1
  return Number(v)
}

export const NotFound = ({ back }: { back: string }) => (
  <>
    <TopBar back={back} label="404" />
    <Empty>見つかりませんでした。</Empty>
  </>
)

ui.get('/', (c) => c.redirect(c.get('user') ? '/records' : '/login', 302))

ui.get('/works', async (c) => {
  const k = c.req.query('kind') ?? 'all'
  const kind = kindFilters.some((f) => f.key === k) ? k : 'all'
  const q = c.req.query('q') ?? ''
  const page = toPage(c.req.query('page'))
  const db = c.get('db')
  const { items, hasNext } = await listWorks(db, { q, kind, page })
  const counts = await countsFor(
    db,
    items.map((w) => w.id),
  )
  return c.html(
    <Layout
      title="作品"
      tab="works"
      left={
        <WorksList
          kind={kind}
          q={q}
          page={page}
          items={items}
          hasNext={hasNext}
          counts={counts}
          images={masterImagesOn(c.env.MASTER_IMAGES)}
        />
      }
    />,
  )
})

// ルーム型の店舗一覧。クエリパラメータは取らない
ui.get('/rooms', async (c) => {
  const { items, truncated } = await listRoomVenues(c.get('db'), todayJst())
  return c.html(
    <Layout
      title="ルーム型の店舗"
      tab="works"
      single
      left={<RoomVenueList items={items} truncated={truncated} loggedIn={!!c.get('user')} />}
    />,
  )
})

// 作品・団体・会場の詳細で共通の 404（左は作品一覧）
const masterNotFound = async (c: Context<AppEnv>) => (
  <Layout
    title="見つかりませんでした"
    tab="works"
    left={await defaultWorksList(c)}
    right={<NotFound back="/works" />}
  />
)

const isOwner = (c: Context<AppEnv>) => c.get('user')?.role === 'owner'

// 統合済みの行は統合先へ 302（Location は自サイトの相対パスだけ）
ui.get('/works/:id', async (c) => {
  const db = c.get('db')
  const r = await getWork(db, c.req.param('id'))
  if (!r) return c.html(await masterNotFound(c), 404)
  if ('redirect' in r) return c.redirect(`/works/${encodeURIComponent(r.redirect)}`, 302)
  const owner = isOwner(c)
  const user = c.get('user')
  const scoped = user ? scopedTo(db, user.id) : null
  const repo = scoped ? scoped.own() : null
  // 互いに依存しない読み出しはまとめて投げる。
  // 「うちフレンド n 人」は未ログインでは引かない（応答は今までと同じで共有キャッシュに載る）
  const [mine, friends, countsMap, channels] = await Promise.all([
    repo
      ? Promise.all([repo.isWished(r.found.id), repo.attemptsOfWork(r.found.id)]).then(
          ([wished, attempts]) => ({ wished, attempts }),
        )
      : null,
    scoped ? scoped.friendsPlayed(r.found.id) : null,
    countsFor(db, [r.found.id]),
    workChannels(db, r.found.id, r.found.runs),
  ])
  const counts = countsMap.get(r.found.id) ?? { played: 0, wish: 0 }
  // ログイン中は本人の記録を含むので共有キャッシュに載せない
  if (user) c.header('Cache-Control', 'private, no-store')
  return c.html(
    <Layout
      title={r.found.title}
      tab="works"
      left={await defaultWorksList(c, r.found.id)}
      right={
        <WorkDetail
          w={r.found}
          today={todayJst()}
          mine={mine}
          counts={counts}
          friends={friends}
          channels={channels}
          editHref={owner ? `/admin/works/${r.found.id}` : undefined}
          runEditHref={owner ? (runId) => `/admin/runs/${runId}` : undefined}
          images={masterImagesOn(c.env.MASTER_IMAGES)}
        />
      }
    />,
  )
})

ui.get('/orgs/:id', async (c) => {
  const db = c.get('db')
  const r = await getOrg(db, c.req.param('id'))
  if (!r) return c.html(await masterNotFound(c), 404)
  if ('redirect' in r) return c.redirect(`/orgs/${encodeURIComponent(r.redirect)}`, 302)
  const [counts, booths] = await Promise.all([
    countsFor(
      db,
      r.found.works.map((w) => w.id),
    ),
    orgBooths(db, r.found.id),
  ])
  return c.html(
    <Layout
      title={r.found.name}
      tab="works"
      left={await defaultWorksList(c)}
      right={
        <OrgDetail
          o={r.found}
          counts={counts}
          booths={booths}
          editHref={isOwner(c) ? `/admin/orgs/${r.found.id}` : undefined}
          images={masterImagesOn(c.env.MASTER_IMAGES)}
        />
      }
    />,
  )
})

ui.get('/venues/:id', async (c) => {
  const db = c.get('db')
  const r = await getVenue(db, c.req.param('id'))
  if (!r) return c.html(await masterNotFound(c), 404)
  if ('redirect' in r) return c.redirect(`/venues/${encodeURIComponent(r.redirect)}`, 302)
  return c.html(
    <Layout
      title={r.found.name}
      tab="works"
      left={await defaultWorksList(c)}
      right={
        <VenueDetail
          v={r.found}
          today={todayJst()}
          editHref={isOwner(c) ? `/admin/venues/${r.found.id}` : undefined}
        />
      }
    />,
  )
})

// 出店（公開。作品・団体・会場と同じく未ログインでも読める）。PC は 1 カラム（右ページに作品一覧の表紙を出さない）。
// ログイン中は自分の来場（印「行った」・来場の節）を含むので共有キャッシュに載せない
ui.get('/markets', async (c) => {
  const db = c.get('db')
  const user = c.get('user')
  const [markets, visited] = await Promise.all([
    listMarkets(db),
    user ? scopedTo(db, user.id).own().visitedEditionIds() : undefined,
  ])
  if (user) c.header('Cache-Control', 'private, no-store')
  return c.html(
    <Layout
      title="出店イベント"
      tab="works"
      single
      left={<MarketsList markets={markets} visited={visited} />}
    />,
  )
})

const editionNotFound = (c: Context<AppEnv>) =>
  c.html(
    <Layout title="見つかりませんでした" tab="works" single left={<NotFound back="/markets" />} />,
    404,
  )

type EditionData = NonNullable<Awaited<ReturnType<typeof getEditionDetail>>>

const editionPage = (e: EditionData, page: number, mine?: EditionVisits) => (
  <Layout
    title={`${e.market.name} ${e.label}`}
    tab="works"
    single
    left={<EditionDetail e={e} page={page} pageSize={EDITION_BOOTHS_PAGE} mine={mine} />}
  />
)

ui.get('/markets/:editionId', async (c) => {
  const db = c.get('db')
  const user = c.get('user')
  const editionId = c.req.param('editionId')
  const page = toPage(c.req.query('page'))
  const [e, visits] = await Promise.all([
    getEditionDetail(db, editionId, page),
    user ? scopedTo(db, user.id).own().marketVisitsOf(editionId) : null,
  ])
  if (user) c.header('Cache-Control', 'private, no-store')
  if (!e) return editionNotFound(c)
  // 範囲外の頁（2 頁目以降でブースが 0 件）は 1 頁目へ
  if (page > 1 && e.booths.length === 0) {
    return c.redirect(`/markets/${encodeURIComponent(e.id)}`, 302)
  }
  const values: Form = { visited_on: todayJst(), memo: '' }
  return c.html(editionPage(e, page, visits ? { visits, values } : undefined))
})

const VISIT_DUPLICATE = 'その日は記録済みです。'
// 1 つの開催回に記録できる来場の数
const VISITS_PER_EDITION = 10

// 来場の追加。開催回の id は URL の :editionId だけから取る。
// 成功時は開催回の存在と本人の来場だけを読み、ブース・頒布物（getEditionDetail）は 400 の再描画のときだけ引く
ui.post('/markets/:editionId/visits', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const db = c.get('db')
  const own = scopedTo(db, currentUser(c).id).own()
  const editionId = c.req.param('editionId')
  const [ref, visits] = await Promise.all([
    getEditionRef(db, editionId),
    own.marketVisitsOf(editionId),
  ])
  if (!ref) return editionNotFound(c)
  const f = formOf(await c.req.parseBody(), marketVisitFields)
  const v = parseMarketVisit(f, { today: todayJst() })
  let errors: string[]
  if (!v.ok) errors = v.errors
  else if (visits.some((x) => x.visitedOn === v.value.visitedOn)) errors = [VISIT_DUPLICATE]
  else if (visits.length >= VISITS_PER_EDITION) {
    errors = [`この開催回の来場は ${VISITS_PER_EDITION} 件までです。`]
  }
  // 確かめた後の二重登録（二度押しなど）は UNIQUE 違反で false
  else if (!(await own.addMarketVisit(ref.id, v.value))) errors = [VISIT_DUPLICATE]
  else return c.redirect(`/markets/${encodeURIComponent(ref.id)}`, 302)
  const e = await getEditionDetail(db, ref.id, 1)
  if (!e) return editionNotFound(c)
  return c.html(editionPage(e, 1, { visits, values: f, errors }), 400)
})

// 来場の削除（確認なし。進行ログの削除と同じ）。他人の id・無い id・別の開催回の来場は 404
ui.post('/markets/:editionId/visits/:visitId/delete', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const editionId = c.req.param('editionId')
  const own = scopedTo(c.get('db'), currentUser(c).id).own()
  if (!(await own.deleteMarketVisit(editionId, c.req.param('visitId')))) {
    return editionNotFound(c)
  }
  return c.redirect(`/markets/${encodeURIComponent(editionId)}`, 302)
})

// year は 4 桁で STATS_MIN_YEAR〜今年（JST）。それ以外は今年
const STATS_MIN_YEAR = 2000
const toStatsYear = (v: string | undefined, thisYear: number): number => {
  if (!v || !/^\d{4}$/.test(v)) return thisYear
  const n = Number(v)
  return n >= STATS_MIN_YEAR && n <= thisYear ? n : thisYear
}

ui.get('/stats', async (c) => {
  const db = c.get('db')
  const own = scopedTo(db, currentUser(c).id).own()
  const today = todayJst()
  const thisYear = Number(today.slice(0, 4))
  const year = toStatsYear(c.req.query('year'), thisYear)
  const [{ rows, genres, capped }, wishlist] = await Promise.all([
    own.statsRows(),
    own.wishlistSummary(),
  ])
  // view が visit / done / all 以外（無し・不正値）ならデータ次第で決める。集計はその見方の分だけ
  const v = c.req.query('view')
  const view = v === 'visit' || v === 'done' || v === 'all' ? v : defaultView(rows)
  // ラベルは並び順（同率・同数ならラベル順）にも使うので集計の前に引く。archived のジャンルも出す。
  // ジャンル別は来場型の見方にしか無いので、それ以外では引かない
  // 「来場したイベント n 回」はふりかえりだけに出す
  const marketVisits = view === 'all' ? await own.marketVisitCount() : undefined
  const genreRows =
    view === 'visit'
      ? await listGenres(db, { includeIds: [...new Set(genres.map((g) => g.genreId))] })
      : []
  const stats = computeStats(rows, genres, new Map(genreRows.map((g) => [g.id, g.label])), {
    year,
    today,
    view,
  })
  c.header('Cache-Control', 'private, no-store')
  return c.html(
    <Layout
      title="統計"
      tab="stats"
      single
      columns={2}
      left={
        <StatsPage
          stats={stats}
          year={year}
          thisYear={thisYear}
          minYear={STATS_MIN_YEAR}
          capped={capped}
          marketVisits={marketVisits}
          wishlist={{
            total: wishlist.total,
            played: wishlist.played,
            oldestDays: wishlistOldestDays(wishlist.oldestCreatedAt, today),
          }}
        />
      }
    />,
  )
})

const linkNote = (linked: Set<string>, provider: string) =>
  linked.has(provider) ? '連携済み' : '未連携'

// 設定一覧（左ページ）の中身。linked は連携済みの provider 名。displayName は DB の現在値（表示名フォーム用）
// openRequests / pendingProposals はオーナーのときだけ（未選別のリクエスト・承認待ちの提案の件数）
// friendCode は招待コード（NULL で招待停止。フレンド画面 src/routes/friends.tsx が使う）
// friends / incomingRequests はフレンドの人数と届いた申請の件数（「フレンド」の note）
export type SettingsState = {
  linked: Set<string>
  excludeFromCounts: boolean
  displayName: string
  friendCode: string | null
  friends: number
  incomingRequests: number
  openRequests: number | null
  pendingProposals: number | null
}

export const settingsState = async (db: Db, user: SessionUser): Promise<SettingsState> => {
  const own = scopedTo(db, user.id).own()
  const owner = user.role === 'owner'
  const [linked, profile, friend, openRequests, pendingProposals] = await Promise.all([
    own.linkedProviders(),
    own.profile(),
    friendCounts(db, user.id),
    owner ? countRequests(db, 'open') : null,
    owner ? countPendingProposals(db) : null,
  ])
  return {
    linked,
    excludeFromCounts: profile.excludeFromCounts,
    displayName: profile.displayName,
    friendCode: profile.friendCode,
    friends: friend.friends,
    incomingRequests: friend.incoming,
    openRequests,
    pendingProposals,
  }
}

// 設定一覧（左ページ）
export const SettingsList = ({
  user,
  state: { linked, excludeFromCounts, friends, incomingRequests, openRequests, pendingProposals },
}: {
  user: SessionUser
  state: SettingsState
}) => (
  <>
    <TopBar title="設定" />
    <div class="sect" style="margin-top:4px">
      <h2>表示名</h2>
      <Menu>
        <MenuItem label="表示名を変える" note={user.displayName} href="/settings/name" />
      </Menu>
    </div>
    <div class="sect">
      <h2>ログイン方法</h2>
      <Menu>
        <MenuItem label="Google" note={linkNote(linked, 'google')} disabled />
        <MenuItem label="Discord" note={linkNote(linked, 'discord')} disabled />
        <MenuItem label="LINE" note={linkNote(linked, 'line')} disabled />
        <MenuItem label="ほかのログイン方法を連携" note="準備中" disabled />
        <MenuItem label="復旧コード" note="準備中" disabled />
      </Menu>
      <p class="note">ログイン方法を 2 つ連携しておくと、片方が使えなくなっても戻れます。</p>
    </div>
    <div class="sect">
      <h2>フレンド</h2>
      <Menu>
        <MenuItem
          label="フレンド"
          note={
            incomingRequests > 0 ? `${friends} 人・申請 ${incomingRequests} 件` : `${friends} 人`
          }
          href="/settings/friends"
        />
      </Menu>
      <p class="note">
        フレンドに見えるのは、作品名・ステータス・日付だけです。メモやネタバレは見えません。
      </p>
    </div>
    <div class="sect">
      <h2>データ</h2>
      <Menu>
        <MenuItem
          label="作品の人数に自分を含める"
          note={excludeFromCounts ? '含めない' : '含める'}
          href="/settings/counts"
        />
        <MenuItem label="自分のデータをエクスポート" href="/settings/export" />
        <MenuItem label="データの扱い" href="/about" />
      </Menu>
    </div>
    <div class="sect">
      <h2>リクエスト</h2>
      <Menu>
        <MenuItem label="作品の追加・修正をお願いする" href="/requests" />
      </Menu>
    </div>
    {user.role === 'owner' ? (
      <div class="sect">
        <h2>管理（オーナーのみ）</h2>
        <Menu>
          <MenuItem label="マスタ管理" href="/admin" />
          <MenuItem
            label="リクエスト"
            note={`未選別 ${openRequests ?? 0}`}
            href="/admin/requests"
          />
          <MenuItem label="agent トークン" href="/admin/tokens" />
          <MenuItem
            label="承認待ちの提案"
            note={`${pendingProposals ?? 0} 件`}
            href="/admin/proposals"
          />
        </Menu>
      </div>
    ) : null}
    <div class="sect">
      <Menu>
        <MenuItem label="ログアウト" action="/auth/logout" />
        <MenuItem
          label="すべての端末からログアウト"
          note="ほかのスマホや PC でのログインもすべて切れます。"
          action="/auth/logout/all"
        />
        <MenuItem label="退会" href="/settings/delete" />
      </Menu>
    </div>
  </>
)

ui.get('/settings', async (c) => {
  const user = currentUser(c)
  const state = await settingsState(c.get('db'), user)
  return c.html(
    <Layout title="設定" tab="settings" left={<SettingsList user={user} state={state} />} />,
  )
})

const DISPLAY_NAME_MAX = 20

// 制御文字・行/段落区切り・双方向制御（表示を乱すので禁止）
const FORBIDDEN_CHARS = /[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/u
// 文字としては数えられるが見えないもの（ハングルのフィラー・ゼロ幅文字・BOM）
const INVISIBLE_CHARS = /[ᅟᅠㅤﾠ​-‍⁠﻿]/gu
const VISIBLE_CHAR = /[\p{L}\p{N}\p{P}\p{S}]/u

// NFC 正規化 → trim。判定順は 空 → 制御文字 → 見える文字 → 長さ（コードポイントで 1〜20）
const parseDisplayName = (raw: string): { name: string; error: string | null } => {
  const name = raw.normalize('NFC').trim()
  if (name.length === 0) return { name, error: '表示名を入力してください。' }
  if (FORBIDDEN_CHARS.test(name)) return { name, error: '表示名に改行や制御文字は使えません。' }
  if (!VISIBLE_CHAR.test(name.replace(INVISIBLE_CHARS, ''))) {
    return { name, error: '表示名に見える文字を 1 つ以上入れてください。' }
  }
  if ([...name].length > DISPLAY_NAME_MAX) {
    return { name, error: `表示名は ${DISPLAY_NAME_MAX} 文字以内にしてください。` }
  }
  return { name, error: null }
}

const DisplayNameForm = (props: { value: string; welcome?: boolean; error?: string | null }) => (
  <>
    <TopBar back="/settings" label="表示名を変える" />
    <div class="sect" style="margin-top:4px">
      {props.welcome ? (
        <p class="note" role="status">
          はじめに表示名を決めてください（あとで変えられます）
        </p>
      ) : null}
      {props.error ? (
        <p class="note" role="alert">
          {props.error}
        </p>
      ) : null}
      <form method="post" action="/settings/name" class="list">
        <Field label="表示名" name="displayName" value={props.value} />
        <button type="submit" class="btn pri">
          保存
        </button>
      </form>
    </div>
  </>
)

const displayNamePage = (
  user: SessionUser,
  state: SettingsState,
  form: Parameters<typeof DisplayNameForm>[0],
) => (
  <Layout
    title="表示名を変える"
    tab="settings"
    left={<SettingsList user={user} state={state} />}
    right={<DisplayNameForm {...form} />}
  />
)

ui.get('/settings/name', async (c) => {
  const user = currentUser(c)
  const state = await settingsState(c.get('db'), user)
  return c.html(
    displayNamePage(user, state, {
      value: state.displayName,
      welcome: c.req.query('welcome') === '1',
    }),
  )
})

ui.post('/settings/name', async (c) => {
  const user = currentUser(c)
  const body = await c.req.parseBody()
  const raw = typeof body.displayName === 'string' ? body.displayName : ''
  const { name, error } = parseDisplayName(raw)
  if (error) {
    const state = await settingsState(c.get('db'), user)
    return c.html(displayNamePage(user, state, { value: name, error }), 400)
  }
  await scopedTo(c.get('db'), user.id).own().updateDisplayName(name)
  return c.redirect('/settings', 302)
})

// 匿名人数のオプトアウト（右ページ）。説明は Layout の Cover「データの扱い」と同じ趣旨
const CountsForm = ({ excludeFromCounts }: { excludeFromCounts: boolean }) => (
  <>
    <TopBar back="/settings" label="作品の人数" />
    <div class="sect" style="margin-top:4px">
      <p class="note">
        作品一覧・作品ページの「プレイ済み」「マイリスト」の人数には、誰が記録したかを出しません。それでも人数の増え方から推測される可能性があるため、気になる場合は自分を含めないようにできます。
      </p>
      <form method="post" action="/settings/counts" class="list">
        <Switch label="作品の人数に自分を含める" name="include" checked={!excludeFromCounts} />
        <button type="submit" class="btn pri">
          保存
        </button>
      </form>
    </div>
  </>
)

ui.get('/settings/counts', async (c) => {
  const user = currentUser(c)
  const state = await settingsState(c.get('db'), user)
  return c.html(
    <Layout
      title="作品の人数"
      tab="settings"
      left={<SettingsList user={user} state={state} />}
      right={<CountsForm excludeFromCounts={state.excludeFromCounts} />}
    />,
  )
})

// checkbox は on のときだけ include=on が届く。無ければ含めない
ui.post('/settings/counts', async (c) => {
  const user = currentUser(c)
  const body = await c.req.parseBody()
  await scopedTo(c.get('db'), user.id)
    .own()
    .setExcludeFromCounts(body.include !== 'on')
  return c.redirect('/settings', 302)
})

// 自分のデータのエクスポート（右ページ）。ネタバレメモは GET フォームで spoiler=1 を付けて出し直し、リンクに引き継ぐ
const ExportForm = (props: {
  counts: { attempts: number; sessions: number; wishlist: number }
  parts: number
  spoiler: boolean
}) => {
  const q = props.spoiler ? '&spoiler=1' : ''
  const parts = Array.from({ length: props.parts }, (_, i) => i + 1)
  return (
    <>
      <TopBar back="/settings" label="エクスポート" />
      <div class="sect" style="margin-top:4px">
        <h2>件数</h2>
        <Menu>
          <MenuItem label="記録" note={`${props.counts.attempts} 件`} />
          <MenuItem label="進行ログ" note={`${props.counts.sessions} 件`} />
          <MenuItem
            label="マイリスト"
            note={
              props.counts.wishlist > EXPORT_WISHLIST_LIMIT
                ? `${props.counts.wishlist} 件（先頭 ${EXPORT_WISHLIST_LIMIT} 件まで）`
                : `${props.counts.wishlist} 件`
            }
          />
        </Menu>
      </div>
      <form method="get" action="/settings/export" class="sect">
        <h2>ネタバレメモ</h2>
        <label>
          <input type="checkbox" name="spoiler" value="1" checked={props.spoiler} />{' '}
          ネタバレメモを含める
        </label>
        <p class="note">人に渡すファイルには入れないでください。</p>
        <button type="submit" class="btn">
          反映
        </button>
      </form>
      <div class="sect">
        <h2>JSON</h2>
        <Menu>
          {parts.map((p) => (
            <MenuItem
              label={`JSON ${p}/${props.parts}`}
              note={props.spoiler ? 'ネタバレメモあり' : undefined}
              href={`/settings/export/data.json?part=${p}${q}`}
            />
          ))}
        </Menu>
        <p class="note">
          1 ファイルに記録 {EXPORT_PART} 件ずつ入ります。マイリストと出店イベントの来場は 1
          つ目のファイルに入ります。
        </p>
      </div>
      <div class="sect">
        <h2>CSV</h2>
        <Menu>
          {parts.map((p) => (
            <MenuItem
              label={`記録 ${p}/${props.parts}`}
              note={props.spoiler ? 'ネタバレメモあり' : undefined}
              href={`/settings/export/attempts.csv?part=${p}${q}`}
            />
          ))}
          {parts.map((p) => (
            <MenuItem
              label={`進行ログ ${p}/${props.parts}`}
              href={`/settings/export/sessions.csv?part=${p}`}
            />
          ))}
          <MenuItem label="マイリスト" href="/settings/export/wishlist.csv" />
          <MenuItem label="出店イベントの来場" href="/settings/export/market-visits.csv" />
        </Menu>
        <p class="note">進行ログは、同じ番号の記録のファイルに入っている記録の分です。</p>
        <p class="note">
          = + - @ で始まるセルは、表計算ソフトで数式として動かないよう先頭に '
          を付けています。元のままの値が要るときは JSON を使ってください。
        </p>
      </div>
    </>
  )
}

ui.get('/settings/export', async (c) => {
  const user = currentUser(c)
  const db = c.get('db')
  const spoiler = c.req.query('spoiler') === '1'
  const [state, counts] = await Promise.all([
    settingsState(db, user),
    scopedTo(db, user.id).own().exportCounts(),
  ])
  return c.html(
    <Layout
      title="エクスポート"
      tab="settings"
      left={<SettingsList user={user} state={state} />}
      right={
        <ExportForm
          counts={counts}
          parts={partsOf(counts.attempts, EXPORT_PART)}
          spoiler={spoiler}
        />
      }
    />,
  )
})

// ?part=N を記録の件数で検査する。part は 1 始まり。整数でない・範囲外は null（呼び出し側が 404）
const exportPartOf = async (c: Context<AppEnv>, own: OwnRepo) => {
  const counts = await own.exportCounts()
  const parts = partsOf(counts.attempts, EXPORT_PART)
  const part = parsePart(c.req.query('part'), parts)
  return part === null ? null : { part, parts }
}

const exportHeaders = (contentType: string, filename: string) => ({
  'Content-Type': contentType,
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex',
  'Content-Disposition': `attachment; filename="${filename}"`,
})

const CSV_TYPE = 'text/csv; charset=utf-8'

// wishlist と market_visits は part 1 だけ
ui.get('/settings/export/data.json', async (c) => {
  const user = currentUser(c)
  const own = scopedTo(c.get('db'), user.id).own()
  const spoiler = c.req.query('spoiler') === '1'
  const p = await exportPartOf(c, own)
  if (p === null) return c.notFound()
  const { part, parts } = p
  const [attempts, wishlist, marketVisits] = await Promise.all([
    own.exportPart(part, { spoiler }),
    part === 1 ? own.exportWishlist() : null,
    part === 1 ? own.exportMarketVisits() : null,
  ])
  const body = buildExportJson({
    exportedAt: nowIso(),
    part,
    parts,
    spoiler,
    attempts,
    wishlist,
    marketVisits,
  })
  return c.body(
    body,
    200,
    exportHeaders(
      'application/json; charset=utf-8',
      exportFilename('data', todayJst(), part, 'json'),
    ),
  )
})

ui.get('/settings/export/attempts.csv', async (c) => {
  const user = currentUser(c)
  const own = scopedTo(c.get('db'), user.id).own()
  const spoiler = c.req.query('spoiler') === '1'
  const p = await exportPartOf(c, own)
  if (p === null) return c.notFound()
  const attempts = await own.exportPart(p.part, { spoiler })
  return c.body(
    attemptsCsv(attempts, spoiler),
    200,
    exportHeaders(CSV_TYPE, exportFilename('attempts', todayJst(), p.part, 'csv')),
  )
})

// part N の記録に属する進行ログ（attempts.csv と同じ区切り）。ネタバレは持たないので spoiler は見ない
ui.get('/settings/export/sessions.csv', async (c) => {
  const user = currentUser(c)
  const own = scopedTo(c.get('db'), user.id).own()
  const p = await exportPartOf(c, own)
  if (p === null) return c.notFound()
  const attempts = await own.exportPart(p.part, { spoiler: false })
  return c.body(
    sessionsCsv(attempts),
    200,
    exportHeaders(CSV_TYPE, exportFilename('sessions', todayJst(), p.part, 'csv')),
  )
})

// マイリスト全件（EXPORT_WISHLIST_LIMIT まで）。part は無いのでファイル名は p1
ui.get('/settings/export/wishlist.csv', async (c) => {
  const user = currentUser(c)
  const { items } = await scopedTo(c.get('db'), user.id).own().exportWishlist()
  return c.body(
    wishlistCsv(items),
    200,
    exportHeaders(CSV_TYPE, exportFilename('wishlist', todayJst(), 1, 'csv')),
  )
})

// 出店イベントの来場の全件。part は無いのでファイル名は p1
ui.get('/settings/export/market-visits.csv', async (c) => {
  const user = currentUser(c)
  const visits = await scopedTo(c.get('db'), user.id).own().exportMarketVisits()
  return c.body(
    marketVisitsCsv(visits),
    200,
    exportHeaders(CSV_TYPE, exportFilename('market-visits', todayJst(), 1, 'csv')),
  )
})

// 退会の確認（右ページ）。オーナーは退会できない（ロックアウト防止）
const DeleteAccount = ({ user, error }: { user: SessionUser; error?: string }) => (
  <>
    <TopBar back="/settings" label="退会" />
    <div class="sect" style="margin-top:4px">
      <h2>退会すると消えるもの</h2>
      <ul>
        <li>記録・進行ログ・写真</li>
        <li>マイリスト</li>
        <li>フレンド関係（申請・ブロックを含む）</li>
        <li>ログイン連携</li>
        <li>この操作は元に戻せません。</li>
      </ul>
      <p class="note">補足</p>
      <ul>
        <li>同じアカウントで再ログインすると、新規ユーザーになります。</li>
        <li>作品マスタへのリクエストは、匿名化して残ります。</li>
      </ul>
    </div>
    {user.role === 'owner' ? (
      <p class="note">オーナーは退会できません。</p>
    ) : (
      <form method="post" action="/settings/delete" class="sect">
        {error ? (
          <p class="note" role="alert">
            {error}
          </p>
        ) : null}
        <label>
          <input type="checkbox" name="confirm" value="yes" /> 上の内容を確認しました
        </label>
        <button type="submit" class="btn danger">
          退会する
        </button>
      </form>
    )}
  </>
)

const deletePage = (user: SessionUser, state: SettingsState, error?: string) => (
  <Layout
    title="退会"
    tab="settings"
    left={<SettingsList user={user} state={state} />}
    right={<DeleteAccount user={user} error={error} />}
  />
)

ui.get('/settings/delete', async (c) => {
  const user = currentUser(c)
  return c.html(deletePage(user, await settingsState(c.get('db'), user)))
})

ui.post('/settings/delete', async (c) => {
  const user = currentUser(c)
  if (user.role === 'owner') {
    return c.html(deletePage(user, await settingsState(c.get('db'), user)), 400)
  }
  const body = await c.req.parseBody()
  if (body.confirm !== 'yes') {
    const state = await settingsState(c.get('db'), user)
    return c.html(deletePage(user, state, '確認のチェックを入れてください。'), 400)
  }
  await deleteAccount(c.get('db'), user.id)
  clearSessionCookie(c)
  return c.redirect('/login?deleted=1', 302)
})

// 「データの扱い」の公開ページ（ログイン不要）。本文は PC の設定タブの表紙と同じ DataPolicy。
// 作品詳細・団体詳細の出典行「掲載について」は #images（画像の段落）へ飛ぶ
ui.get('/about', (c) =>
  c.html(
    <Layout
      title="データの扱い"
      tab="settings"
      single
      left={
        <>
          <TopBar title="データの扱い" />
          <div class="sect" style="margin-top:4px">
            <DataPolicy />
          </div>
        </>
      }
    />,
  ),
)

const loginMessage = (error: string | undefined, deleted: string | undefined): string | null => {
  if (deleted === '1') return '退会しました。'
  if (error === 'denied') return 'ログインがキャンセルされました。'
  if (error === 'failed') return 'ログインに失敗しました。もう一度お試しください。'
  if (error === 'busy')
    return 'アクセスが集中しています。1 分ほど待ってからもう一度お試しください。'
  return null
}

// CLIENT_ID か CLIENT_SECRET が未設定（または未登録）のプロバイダは押せない「準備中」のボタンにする
const LoginButton = ({
  name,
  label,
  ready,
  primary = false,
}: {
  name: string
  label: string
  ready: boolean
  primary?: boolean
}) => {
  if (!ready) {
    return (
      <button type="button" class="btn" aria-disabled="true" disabled>
        {label} でログイン（準備中）
      </button>
    )
  }
  return (
    <a class={primary ? 'btn pri' : 'btn'} href={`/auth/${name}`}>
      {label} でログイン
    </a>
  )
}

ui.get('/login', (c) => {
  if (c.get('user')) return c.redirect('/records', 302)
  const message = loginMessage(c.req.query('error'), c.req.query('deleted'))
  const ready = (name: string) => {
    const provider = findOAuthProvider(name)
    return !!provider && isProviderReady(c, provider)
  }
  return c.html(
    <Document title="ログイン">
      <div id="app">
        <div class="login">
          <h1>NAZO LOG</h1>
          <p class="note" style="font-size:14px;margin:0">
            謎解きの参加記録と、遊びたい作品のリスト。
          </p>
          {message ? (
            <p class="note" role="status" style="margin:0">
              {message}
            </p>
          ) : null}
          <div class="list">
            <LoginButton name="google" label="Google" ready={ready('google')} primary />
            <LoginButton name="discord" label="Discord" ready={ready('discord')} />
            <LoginButton name="line" label="LINE" ready={ready('line')} />
          </div>
          <p class="note" style="margin:0">
            メールアドレスは保存しません。ログイン先のアカウント ID だけを使います。
          </p>
          <a class="btn ghost" href="/works">
            ログインせずに作品を見る
          </a>
          <p class="note" style="margin:0">
            <a href="/about">データの扱い ›</a>
          </p>
        </div>
      </div>
    </Document>,
  )
})

export default ui
