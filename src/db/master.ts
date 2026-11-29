// マスタ（作品・団体・会場・販売先・回・出店）の読み取り。全ユーザー共有なので scopedTo を通さない。
// 記録系テーブル（scripts/check-scoped.mjs の禁止語）はここから import しない。

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { alias, type SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { ImageSource } from '../lib/image-url'
import { norm } from '../lib/norm'
import { columnRow } from './change-log'
import type { Db } from './client'
import {
  booth,
  boothItem,
  genre,
  market,
  marketEdition,
  organization,
  organizationAlias,
  type organizationAliasKinds,
  run,
  type runChannels,
  shop,
  venue,
  work,
  workAlias,
  type workAliasKinds,
  type workKinds,
} from './schema'

export const PAGE_SIZE = 50
// 統合済みの鎖をたどる上限。超えたら 404
const MERGE_HOPS = 5
const ORG_WORKS_LIMIT = 100
// D1 のバインド変数は 1 文 100 個まで。IN (...) はこの件数ずつに分ける
const IN_CHUNK = 90
// D1 の LIKE パターンは 50 バイトまで。前後の % を除いた本体をこのバイト数に収める
const LIKE_BODY_MAX_BYTES = 48

type WorkKind = (typeof workKinds)[number]

export type RunRow = {
  id: string
  channel: (typeof runChannels)[number]
  billedAs: string | null
  startOn: string | null
  endOn: string | null
  isPermanent: number
  escapeIdUrl: string | null
  ticketUrl: string | null
  priceYen: number | null
  org: { id: string; name: string } | null
  venue: { id: string; name: string; prefecture: string | null } | null
  shop: { id: string; name: string; url: string | null } | null
}

export type WorkListItem = {
  id: string
  title: string
  kind: WorkKind | null
  org: { id: string; name: string } | null
  // 代表 run（compareRuns の先頭）。run が無ければ null
  rep: RunRow | null
  // 出すかは shownImage で決める
  image: ImageSource
}

// 代表 run の並び: COALESCE(end_on,'9999-12-31') DESC, COALESCE(start_on,'') DESC, id DESC
// （is_permanent=1 で end_on NULL も end を 9999-12-31 扱い = COALESCE と同じ）
export const compareRuns = (
  a: Pick<RunRow, 'id' | 'startOn' | 'endOn'>,
  b: Pick<RunRow, 'id' | 'startOn' | 'endOn'>,
): number => {
  const cmp = (x: string, y: string) => (x < y ? 1 : x > y ? -1 : 0)
  return (
    cmp(a.endOn ?? '9999-12-31', b.endOn ?? '9999-12-31') ||
    cmp(a.startOn ?? '', b.startOn ?? '') ||
    cmp(a.id, b.id)
  )
}

const runOrg = alias(organization, 'run_org')

const runColumns = {
  id: run.id,
  workId: run.workId,
  channel: run.channel,
  billedAs: run.billedAs,
  startOn: run.startOn,
  endOn: run.endOn,
  isPermanent: run.isPermanent,
  escapeIdUrl: run.escapeIdUrl,
  ticketUrl: run.ticketUrl,
  priceYen: run.priceYen,
  orgId: runOrg.id,
  orgName: runOrg.name,
  venueId: venue.id,
  venueName: venue.name,
  venuePrefecture: venue.prefecture,
  shopId: shop.id,
  shopName: shop.name,
  shopUrl: shop.url,
}

type RunSelect = Awaited<ReturnType<typeof selectRuns>>[number]

const toRunRow = (r: RunSelect): RunRow => ({
  id: r.id,
  channel: r.channel,
  billedAs: r.billedAs,
  startOn: r.startOn,
  endOn: r.endOn,
  isPermanent: r.isPermanent,
  escapeIdUrl: r.escapeIdUrl,
  ticketUrl: r.ticketUrl,
  priceYen: r.priceYen,
  org: r.orgId && r.orgName ? { id: r.orgId, name: r.orgName } : null,
  venue:
    r.venueId && r.venueName
      ? { id: r.venueId, name: r.venueName, prefecture: r.venuePrefecture }
      : null,
  shop: r.shopId && r.shopName ? { id: r.shopId, name: r.shopName, url: r.shopUrl } : null,
})

const selectRuns = (db: Db) =>
  db
    .select(runColumns)
    .from(run)
    .leftJoin(runOrg, eq(runOrg.id, run.organizationId))
    .leftJoin(venue, eq(venue.id, run.venueId))
    .leftJoin(shop, eq(shop.id, run.shopId))

// 作品ごとの run を compareRuns の順で
const runsByWork = async (db: Db, workIds: string[]): Promise<Map<string, RunRow[]>> => {
  const out = new Map<string, RunRow[]>()
  if (workIds.length === 0) return out
  const rows: RunSelect[] = []
  for (let i = 0; i < workIds.length; i += IN_CHUNK) {
    rows.push(...(await selectRuns(db).where(inArray(run.workId, workIds.slice(i, i + IN_CHUNK)))))
  }
  for (const r of rows) {
    const list = out.get(r.workId) ?? []
    list.push(toRunRow(r))
    out.set(r.workId, list)
  }
  for (const list of out.values()) list.sort(compareRuns)
  return out
}

// run 1 件（作品を問わない）。無ければ null
export const getRunById = async (db: Db, id: string): Promise<RunRow | null> => {
  const r = await selectRuns(db).where(eq(run.id, id)).get()
  return r ? toRunRow(r) : null
}

const workListColumns = {
  id: work.id,
  title: work.title,
  kind: work.kind,
  orgId: organization.id,
  orgName: organization.name,
  imageUrl: work.imageUrl,
  imagePageUrl: work.imagePageUrl,
  imageBlocked: work.imageBlocked,
  orgImageBlocked: organization.imageBlocked,
}

const selectWorkList = (db: Db) =>
  db
    .select(workListColumns)
    .from(work)
    .leftJoin(organization, eq(organization.id, work.primaryOrganizationId))

// 頁の作品に代表 run を付ける（作品 → run の 2 クエリ）
const withRep = async (
  db: Db,
  rows: {
    id: string
    title: string
    kind: WorkKind | null
    orgId: string | null
    orgName: string | null
    imageUrl: string | null
    imagePageUrl: string | null
    imageBlocked: number
    orgImageBlocked: number | null
  }[],
): Promise<WorkListItem[]> => {
  const runs = await runsByWork(
    db,
    rows.map((r) => r.id),
  )
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: r.kind,
    org: r.orgId && r.orgName ? { id: r.orgId, name: r.orgName } : null,
    rep: runs.get(r.id)?.[0] ?? null,
    image: {
      url: r.imageUrl,
      pageUrl: r.imagePageUrl,
      blocked: r.imageBlocked,
      orgBlocked: r.orgImageBlocked,
    },
  }))
}

// kind は UI の値（online = line / web、all = 条件なし）
const kindCondition = (kind: string): SQL | undefined => {
  if (kind === 'all') return undefined
  if (kind === 'online') return inArray(work.kind, ['line', 'web'])
  return eq(work.kind, kind as WorkKind)
}

// LIKE の本体。\ % _ をエスケープし、UTF-8 で LIKE_BODY_MAX_BYTES 以内に切り詰める（文字・エスケープの途中では切らない）
const likeBody = (s: string): string => {
  const enc = new TextEncoder()
  let out = ''
  let bytes = 0
  for (const ch of s) {
    const piece = ch === '\\' || ch === '%' || ch === '_' ? `\\${ch}` : ch
    const n = enc.encode(piece).length
    if (bytes + n > LIKE_BODY_MAX_BYTES) break
    out += piece
    bytes += n
  }
  return out
}

const likeEscaped = (col: SQLiteColumn, pat: string): SQL => sql`${col} LIKE ${pat} ESCAPE '\\'`

// 作品題・作品別名・団体名（primary）・団体別名の 4 つを norm() 後の値で部分一致
const searchCondition = (q: string): SQL | undefined => {
  const body = likeBody(norm(q))
  if (body === '') return undefined
  const pat = `%${body}%`
  return or(
    likeEscaped(work.titleNorm, pat),
    exists(
      sql`(SELECT 1 FROM ${workAlias} WHERE ${workAlias.workId} = ${work.id} AND ${likeEscaped(workAlias.titleNorm, pat)})`,
    ),
    likeEscaped(organization.nameNorm, pat),
    exists(
      sql`(SELECT 1 FROM ${organizationAlias} WHERE ${organizationAlias.organizationId} = ${work.primaryOrganizationId} AND ${likeEscaped(organizationAlias.nameNorm, pat)})`,
    ),
  )
}

// 作品一覧。LIMIT 51 で次頁の有無を見る（COUNT はしない）
export const listWorks = async (
  db: Db,
  { q = '', kind = 'all', page = 1 }: { q?: string; kind?: string; page?: number },
): Promise<{ items: WorkListItem[]; hasNext: boolean }> => {
  const rows = await selectWorkList(db)
    .where(and(isNull(work.mergedIntoId), kindCondition(kind), searchCondition(q)))
    .orderBy(desc(work.createdAt), desc(work.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  const hasNext = rows.length > PAGE_SIZE
  return { items: await withRep(db, rows.slice(0, PAGE_SIZE)), hasNext }
}

export type Resolved<T> = { found: T } | { redirect: string } | null

// 統合済み（merged_into_id あり）なら統合先の id を返す。鎖は MERGE_HOPS 段まで、超えたら・先が無ければ null
const resolveMerged = async <T extends { mergedIntoId: string | null }>(
  fetch: (id: string) => Promise<T | undefined>,
  id: string,
): Promise<Resolved<T>> => {
  let row = await fetch(id)
  if (!row) return null
  if (row.mergedIntoId === null) return { found: row }
  for (let i = 0; i < MERGE_HOPS; i++) {
    const nextId: string = row.mergedIntoId as string
    row = await fetch(nextId)
    if (!row) return null
    if (row.mergedIntoId === null) return { redirect: nextId }
  }
  return null
}

export type WorkDetailData = {
  id: string
  title: string
  kind: WorkKind | null
  description: string | null
  playerMin: number | null
  playerMax: number | null
  estimatedMinutes: number | null
  timeLimitMinutes: number | null
  firstReleasedOn: string | null
  officialUrl: string | null
  org: { id: string; name: string } | null
  image: ImageSource
  aliases: { title: string; kind: (typeof workAliasKinds)[number] }[]
  runs: RunRow[]
}

export const getWork = async (db: Db, id: string): Promise<Resolved<WorkDetailData>> => {
  const resolved = await resolveMerged(
    (wid) =>
      db
        .select({
          id: work.id,
          title: work.title,
          kind: work.kind,
          description: work.description,
          playerMin: work.playerMin,
          playerMax: work.playerMax,
          estimatedMinutes: work.estimatedMinutes,
          timeLimitMinutes: work.timeLimitMinutes,
          firstReleasedOn: work.firstReleasedOn,
          officialUrl: work.officialUrl,
          imageUrl: work.imageUrl,
          imagePageUrl: work.imagePageUrl,
          imageBlocked: work.imageBlocked,
          mergedIntoId: work.mergedIntoId,
          orgId: organization.id,
          orgName: organization.name,
          orgImageBlocked: organization.imageBlocked,
        })
        .from(work)
        .leftJoin(organization, eq(organization.id, work.primaryOrganizationId))
        .where(eq(work.id, wid))
        .get(),
    id,
  )
  if (!resolved || 'redirect' in resolved) return resolved
  const {
    mergedIntoId: _,
    orgId,
    orgName,
    imageUrl,
    imagePageUrl,
    imageBlocked,
    orgImageBlocked,
    ...w
  } = resolved.found
  const [aliases, runs] = await Promise.all([
    db
      .select({ title: workAlias.title, kind: workAlias.kind })
      .from(workAlias)
      .where(eq(workAlias.workId, w.id))
      .orderBy(workAlias.id),
    runsByWork(db, [w.id]),
  ])
  return {
    found: {
      ...w,
      org: orgId && orgName ? { id: orgId, name: orgName } : null,
      image: {
        url: imageUrl,
        pageUrl: imagePageUrl,
        blocked: imageBlocked,
        orgBlocked: orgImageBlocked,
      },
      aliases,
      runs: runs.get(w.id) ?? [],
    },
  }
}

export type OrgDetailData = {
  id: string
  name: string
  siteUrl: string | null
  escapeIdUrl: string | null
  logo: ImageSource
  aliases: {
    name: string
    kind: (typeof organizationAliasKinds)[number]
    since: string | null
    until: string | null
  }[]
  venues: { id: string; name: string; prefecture: string | null }[]
  works: WorkListItem[]
}

export const getOrg = async (db: Db, id: string): Promise<Resolved<OrgDetailData>> => {
  const resolved = await resolveMerged(
    (oid) =>
      db
        .select({
          id: organization.id,
          name: organization.name,
          siteUrl: organization.siteUrl,
          escapeIdUrl: organization.escapeIdUrl,
          logoUrl: organization.logoUrl,
          logoPageUrl: organization.logoPageUrl,
          imageBlocked: organization.imageBlocked,
          mergedIntoId: organization.mergedIntoId,
        })
        .from(organization)
        .where(eq(organization.id, oid))
        .get(),
    id,
  )
  if (!resolved || 'redirect' in resolved) return resolved
  const { mergedIntoId: _, logoUrl, logoPageUrl, imageBlocked, ...o } = resolved.found
  const logo = { url: logoUrl, pageUrl: logoPageUrl, blocked: imageBlocked, orgBlocked: null }
  const [aliases, venues, workRows] = await Promise.all([
    db
      .select({
        name: organizationAlias.name,
        kind: organizationAlias.kind,
        since: organizationAlias.since,
        until: organizationAlias.until,
      })
      .from(organizationAlias)
      .where(eq(organizationAlias.organizationId, o.id))
      .orderBy(organizationAlias.id),
    db
      .select({ id: venue.id, name: venue.name, prefecture: venue.prefecture })
      .from(venue)
      .where(and(eq(venue.organizationId, o.id), isNull(venue.mergedIntoId)))
      .orderBy(venue.name, venue.id),
    // primary がこの団体か、この団体名義の run を持つ作品
    selectWorkList(db)
      .where(
        and(
          isNull(work.mergedIntoId),
          or(
            eq(work.primaryOrganizationId, o.id),
            inArray(
              work.id,
              db.select({ id: run.workId }).from(run).where(eq(run.organizationId, o.id)),
            ),
          ),
        ),
      )
      .orderBy(desc(work.createdAt), desc(work.id))
      .limit(ORG_WORKS_LIMIT),
  ])
  return { found: { ...o, logo, aliases, venues, works: await withRep(db, workRows) } }
}

export type VenueDetailData = {
  id: string
  name: string
  prefecture: string | null
  address: string | null
  org: { id: string; name: string } | null
  runs: (RunRow & { work: { id: string; title: string; kind: WorkKind | null } })[]
}

export const getVenue = async (db: Db, id: string): Promise<Resolved<VenueDetailData>> => {
  const resolved = await resolveMerged(
    (vid) =>
      db
        .select({
          id: venue.id,
          name: venue.name,
          prefecture: venue.prefecture,
          address: venue.address,
          mergedIntoId: venue.mergedIntoId,
          orgId: organization.id,
          orgName: organization.name,
        })
        .from(venue)
        .leftJoin(organization, eq(organization.id, venue.organizationId))
        .where(eq(venue.id, vid))
        .get(),
    id,
  )
  if (!resolved || 'redirect' in resolved) return resolved
  const { mergedIntoId: _, orgId, orgName, ...v } = resolved.found
  const rows = await db
    .select({ ...runColumns, workTitle: work.title, workKind: work.kind })
    .from(run)
    .innerJoin(work, eq(work.id, run.workId))
    .leftJoin(runOrg, eq(runOrg.id, run.organizationId))
    .leftJoin(venue, eq(venue.id, run.venueId))
    .leftJoin(shop, eq(shop.id, run.shopId))
    .where(and(eq(run.venueId, v.id), isNull(work.mergedIntoId)))
  const runs = rows
    .map((r) => ({ ...toRunRow(r), work: { id: r.workId, title: r.workTitle, kind: r.workKind } }))
    .sort(compareRuns)
  return {
    found: {
      ...v,
      org: orgId && orgName ? { id: orgId, name: orgName } : null,
      runs,
    },
  }
}

// ルーム型の店舗一覧（/rooms）の上限。超えたら切って truncated: true
export const ROOM_VENUES_LIMIT = 300

export type RoomVenue = { id: string; name: string; prefecture: string | null; works: number }

// いま遊べるルーム型の作品がある会場（= 店舗）。公演の回で、終了日が無いか今日（JST）以降。
// 常設かどうかは問わない。works は作品の数（同じ作品の回が複数あっても 1）。ビュー v_room_by_venue の代わり
export const listRoomVenues = async (
  db: Db,
  today: string,
): Promise<{ items: RoomVenue[]; truncated: boolean }> => {
  const rows = await db
    .select({
      id: venue.id,
      name: venue.name,
      prefecture: venue.prefecture,
      works: sql<number>`COUNT(DISTINCT ${work.id})`,
    })
    .from(run)
    .innerJoin(work, eq(work.id, run.workId))
    .innerJoin(venue, eq(venue.id, run.venueId))
    .where(
      and(
        eq(run.channel, 'performance'),
        eq(work.kind, 'room'),
        isNull(work.mergedIntoId),
        isNull(venue.mergedIntoId),
        or(isNull(run.endOn), gte(run.endOn, today)),
      ),
    )
    .groupBy(venue.id)
    .orderBy(asc(venue.nameNorm), asc(venue.id))
    .limit(ROOM_VENUES_LIMIT + 1)
  return { items: rows.slice(0, ROOM_VENUES_LIMIT), truncated: rows.length > ROOM_VENUES_LIMIT }
}

export type GenreRow = { id: string; label: string }

// ジャンルの選択肢。archived = 0 と、includeIds（記録に付いている分）は archived でも出す。sort_order 順
export const listGenres = (
  db: Db,
  { includeIds = [] }: { includeIds?: readonly string[] } = {},
): Promise<GenreRow[]> =>
  db
    .select({ id: genre.id, label: genre.label })
    .from(genre)
    .where(
      includeIds.length
        ? or(eq(genre.archived, 0), inArray(genre.id, [...includeIds]))
        : eq(genre.archived, 0),
    )
    .orderBy(genre.sortOrder, genre.id)

// ---------------------------------------------------------------------------
// オーナー画面（/admin/*）用の読み取り。統合済みの行も返す
// ---------------------------------------------------------------------------

export type AdminListItem = {
  id: string
  name: string
  note: string | null
  mergedInto: { id: string; name: string } | null
}

type AdminPage = { q?: string; page?: number }

const mergedOrg = alias(organization, 'merged_org')
const mergedWork = alias(work, 'merged_work')
const mergedVenue = alias(venue, 'merged_venue')

const pageOf = <T>(rows: T[]): { items: T[]; hasNext: boolean } => ({
  items: rows.slice(0, PAGE_SIZE),
  hasNext: rows.length > PAGE_SIZE,
})

const mergedRef = (id: string | null, name: string | null) => (id && name ? { id, name } : null)

// 団体。q は団体名・団体別名を norm() 後の値で部分一致
export const listAdminOrgs = async (db: Db, { q = '', page = 1 }: AdminPage) => {
  const body = likeBody(norm(q))
  const pat = `%${body}%`
  const rows = await db
    .select({
      id: organization.id,
      name: organization.name,
      mergedId: mergedOrg.id,
      mergedName: mergedOrg.name,
    })
    .from(organization)
    .leftJoin(mergedOrg, eq(mergedOrg.id, organization.mergedIntoId))
    .where(
      body === ''
        ? undefined
        : or(
            likeEscaped(organization.nameNorm, pat),
            exists(
              sql`(SELECT 1 FROM ${organizationAlias} WHERE ${organizationAlias.organizationId} = ${organization.id} AND ${likeEscaped(organizationAlias.nameNorm, pat)})`,
            ),
          ),
    )
    .orderBy(desc(organization.createdAt), desc(organization.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  return pageOf<AdminListItem>(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      note: null,
      mergedInto: mergedRef(r.mergedId, r.mergedName),
    })),
  )
}

// 会場。venue に created_at が無いので id（ULID）の降順 = 登録が新しい順
export const listAdminVenues = async (db: Db, { q = '', page = 1 }: AdminPage) => {
  const body = likeBody(norm(q))
  const rows = await db
    .select({
      id: venue.id,
      name: venue.name,
      prefecture: venue.prefecture,
      mergedId: mergedVenue.id,
      mergedName: mergedVenue.name,
    })
    .from(venue)
    .leftJoin(mergedVenue, eq(mergedVenue.id, venue.mergedIntoId))
    .where(body === '' ? undefined : likeEscaped(venue.nameNorm, `%${body}%`))
    .orderBy(desc(venue.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  return pageOf<AdminListItem>(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      note: r.prefecture,
      mergedInto: mergedRef(r.mergedId, r.mergedName),
    })),
  )
}

// 販売先。name_norm 列が無いので LOWER(name) で部分一致。統合は無い。並びは会場と同じ
export const listAdminShops = async (db: Db, { q = '', page = 1 }: AdminPage) => {
  const body = likeBody(q.trim().toLowerCase())
  const rows = await db
    .select({ id: shop.id, name: shop.name, kind: shop.kind })
    .from(shop)
    .where(body === '' ? undefined : sql`LOWER(${shop.name}) LIKE ${`%${body}%`} ESCAPE '\\'`)
    .orderBy(desc(shop.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  return pageOf(rows)
}

// 作品。q は閲覧の作品一覧と同じ 4 つ（統合済みも含める）
export const listAdminWorks = async (db: Db, { q = '', page = 1 }: AdminPage) => {
  const rows = await db
    .select({
      id: work.id,
      title: work.title,
      kind: work.kind,
      orgName: organization.name,
      mergedId: mergedWork.id,
      mergedName: mergedWork.title,
    })
    .from(work)
    .leftJoin(organization, eq(organization.id, work.primaryOrganizationId))
    .leftJoin(mergedWork, eq(mergedWork.id, work.mergedIntoId))
    .where(searchCondition(q))
    .orderBy(desc(work.createdAt), desc(work.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  return pageOf(
    rows.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      orgName: r.orgName,
      mergedInto: mergedRef(r.mergedId, r.mergedName),
    })),
  )
}

export type OrgRow = typeof organization.$inferSelect
export type OrgAliasRow = typeof organizationAlias.$inferSelect
export type VenueRow = typeof venue.$inferSelect
export type ShopRow = typeof shop.$inferSelect

// 編集画面用の行全体。統合済みなら統合先の名前も付ける
export const getAdminOrg = async (db: Db, id: string) => {
  const row = await db.select().from(organization).where(eq(organization.id, id)).get()
  if (!row) return null
  const [into, aliases] = await Promise.all([
    row.mergedIntoId
      ? db
          .select({ id: organization.id, name: organization.name })
          .from(organization)
          .where(eq(organization.id, row.mergedIntoId))
          .get()
      : undefined,
    db
      .select()
      .from(organizationAlias)
      .where(eq(organizationAlias.organizationId, id))
      .orderBy(organizationAlias.id),
  ])
  return { row, mergedInto: into ?? null, aliases }
}

export const getOrgAliasRow = (db: Db, id: string) =>
  db.select().from(organizationAlias).where(eq(organizationAlias.id, id)).get()

export const getAdminVenue = async (db: Db, id: string) => {
  const row = await db.select().from(venue).where(eq(venue.id, id)).get()
  if (!row) return null
  const into = row.mergedIntoId
    ? await db
        .select({ id: venue.id, name: venue.name })
        .from(venue)
        .where(eq(venue.id, row.mergedIntoId))
        .get()
    : undefined
  return { row, mergedInto: into ?? null }
}

export const getShopRow = (db: Db, id: string) =>
  db.select().from(shop).where(eq(shop.id, id)).get()

// 選択肢用。未統合の団体を name_norm 順に
export const orgOptions = (db: Db) =>
  db
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .where(isNull(organization.mergedIntoId))
    .orderBy(organization.nameNorm, organization.id)

// id の団体が存在し、統合済みでないか
export const isLiveOrg = async (db: Db, id: string): Promise<boolean> =>
  !!(await db
    .select({ id: organization.id })
    .from(organization)
    .where(and(eq(organization.id, id), isNull(organization.mergedIntoId)))
    .get())

// 未統合の団体なら「画像を載せない」か（isLiveOrg と同じ 1 クエリ）。無いか統合済みなら null
export const liveOrgImageBlocked = async (db: Db, id: string): Promise<boolean | null> => {
  const r = await db
    .select({ imageBlocked: organization.imageBlocked })
    .from(organization)
    .where(and(eq(organization.id, id), isNull(organization.mergedIntoId)))
    .get()
  return r ? r.imageBlocked === 1 : null
}

// escape_id_url か slug が同じ団体（exceptId 以外。統合済みも含む）があるか
export const orgUniqueTaken = async (
  db: Db,
  { escapeIdUrl, slug }: { escapeIdUrl: string | null; slug: string | null },
  exceptId?: string,
): Promise<boolean> => {
  const conds: SQL[] = []
  if (escapeIdUrl) conds.push(eq(organization.escapeIdUrl, escapeIdUrl))
  if (slug) conds.push(eq(organization.slug, slug))
  if (conds.length === 0) return false
  const row = await db
    .select({ id: organization.id })
    .from(organization)
    .where(and(or(...conds), exceptId ? ne(organization.id, exceptId) : undefined))
    .get()
  return !!row
}

// url が同じ販売先（exceptId 以外）があるか
export const shopUrlTaken = async (db: Db, url: string, exceptId?: string): Promise<boolean> =>
  !!(await db
    .select({ id: shop.id })
    .from(shop)
    .where(and(eq(shop.url, url), exceptId ? ne(shop.id, exceptId) : undefined))
    .get())

export type WorkRow = typeof work.$inferSelect
export type WorkAliasRow = typeof workAlias.$inferSelect
export type RunDbRow = typeof run.$inferSelect

// 作品の編集画面用。行全体・統合先・別名・回（表示用、compareRuns の順）
export const getAdminWork = async (db: Db, id: string) => {
  const row = await db.select().from(work).where(eq(work.id, id)).get()
  if (!row) return null
  const [into, aliases, runs] = await Promise.all([
    row.mergedIntoId
      ? db
          .select({ id: work.id, name: work.title })
          .from(work)
          .where(eq(work.id, row.mergedIntoId))
          .get()
      : undefined,
    db.select().from(workAlias).where(eq(workAlias.workId, id)).orderBy(workAlias.id),
    runsByWork(db, [id]),
  ])
  return { row, mergedInto: into ?? null, aliases, runs: runs.get(id) ?? [] }
}

export const getWorkAliasRow = (db: Db, id: string) =>
  db.select().from(workAlias).where(eq(workAlias.id, id)).get()

export const getRunRow = (db: Db, id: string) => db.select().from(run).where(eq(run.id, id)).get()

// 選択肢用。未統合の会場を name_norm 順に
export const venueOptions = (db: Db) =>
  db
    .select({ id: venue.id, name: venue.name, prefecture: venue.prefecture })
    .from(venue)
    .where(isNull(venue.mergedIntoId))
    .orderBy(venue.nameNorm, venue.id)

// 選択肢用。販売先を名前順に（統合は無い）
export const shopOptions = (db: Db) =>
  db.select({ id: shop.id, name: shop.name }).from(shop).orderBy(shop.name, shop.id)

export const isLiveVenue = async (db: Db, id: string): Promise<boolean> =>
  !!(await db
    .select({ id: venue.id })
    .from(venue)
    .where(and(eq(venue.id, id), isNull(venue.mergedIntoId)))
    .get())

// name_norm が同じ未統合の会場（exceptId 以外）。エラー文と agent の 409 で使うので id と名前を返す
export const venueNameNormTaken = async (
  db: Db,
  nameNorm: string,
  exceptId?: string,
): Promise<{ id: string; name: string } | undefined> =>
  db
    .select({ id: venue.id, name: venue.name })
    .from(venue)
    .where(
      and(
        eq(venue.nameNorm, nameNorm),
        isNull(venue.mergedIntoId),
        exceptId ? ne(venue.id, exceptId) : undefined,
      ),
    )
    .orderBy(venue.id)
    .get()

export const shopExists = async (db: Db, id: string): Promise<boolean> =>
  !!(await db.select({ id: shop.id }).from(shop).where(eq(shop.id, id)).get())

// official_url が同じ作品（exceptId 以外。統合済みも含む）があるか
export const workOfficialUrlTaken = async (
  db: Db,
  url: string,
  exceptId?: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: work.id })
    .from(work)
    .where(and(eq(work.officialUrl, url), exceptId ? ne(work.id, exceptId) : undefined))
    .get())

// escape_id_url が同じ回（exceptId 以外）があるか
export const runEscapeUrlTaken = async (db: Db, url: string, exceptId?: string): Promise<boolean> =>
  !!(await db
    .select({ id: run.id })
    .from(run)
    .where(and(eq(run.escapeIdUrl, url), exceptId ? ne(run.id, exceptId) : undefined))
    .get())

// ---- 出店（market / market_edition）。統合は無い

export type MarketRow = typeof market.$inferSelect
export type MarketEditionRow = typeof marketEdition.$inferSelect

// マーケット。q は名前を norm() 後の値で部分一致。created_at が無いので id（ULID）の降順
export const listAdminMarkets = async (db: Db, { q = '', page = 1 }: AdminPage) => {
  const body = likeBody(norm(q))
  const rows = await db
    .select({ id: market.id, name: market.name })
    .from(market)
    .where(body === '' ? undefined : likeEscaped(market.nameNorm, `%${body}%`))
    .orderBy(desc(market.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE)
  return pageOf(rows)
}

export type AdminEditionItem = {
  id: string
  label: string
  startOn: string | null
  endOn: string | null
  venueName: string | null
}

// マーケットの編集画面用。行全体と開催回（start_on の新しい順、NULL は最後）
export const getAdminMarket = async (db: Db, id: string) => {
  const row = await db.select().from(market).where(eq(market.id, id)).get()
  if (!row) return null
  const editions: AdminEditionItem[] = await db
    .select({
      id: marketEdition.id,
      label: marketEdition.label,
      startOn: marketEdition.startOn,
      endOn: marketEdition.endOn,
      venueName: venue.name,
    })
    .from(marketEdition)
    .leftJoin(venue, eq(venue.id, marketEdition.venueId))
    .where(eq(marketEdition.marketId, id))
    .orderBy(
      sql`${marketEdition.startOn} IS NULL`,
      desc(marketEdition.startOn),
      desc(marketEdition.id),
    )
  return { row, editions }
}

export const getEditionRow = (db: Db, id: string) =>
  db.select().from(marketEdition).where(eq(marketEdition.id, id)).get()

// name_norm が同じマーケット（exceptId 以外）の名前。無ければ null
export const marketNameNormTaken = async (
  db: Db,
  nameNorm: string,
  exceptId?: string,
): Promise<string | null> =>
  (
    await db
      .select({ name: market.name })
      .from(market)
      .where(and(eq(market.nameNorm, nameNorm), exceptId ? ne(market.id, exceptId) : undefined))
      .get()
  )?.name ?? null

// 同じマーケットに label が同じ（完全一致）開催回（exceptId 以外）があるか
export const editionLabelTaken = async (
  db: Db,
  marketId: string,
  label: string,
  exceptId?: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: marketEdition.id })
    .from(marketEdition)
    .where(
      and(
        eq(marketEdition.marketId, marketId),
        eq(marketEdition.label, label),
        exceptId ? ne(marketEdition.id, exceptId) : undefined,
      ),
    )
    .get())

// escape_id_url が同じ開催回（exceptId 以外。マーケットを問わない）があるか
export const editionEscapeUrlTaken = async (
  db: Db,
  url: string,
  exceptId?: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: marketEdition.id })
    .from(marketEdition)
    .where(
      and(
        eq(marketEdition.escapeIdUrl, url),
        exceptId ? ne(marketEdition.id, exceptId) : undefined,
      ),
    )
    .get())

// 同じマーケットに external_key が同じ開催回（exceptId 以外）があるか
export const editionExternalKeyTaken = async (
  db: Db,
  marketId: string,
  key: string,
  exceptId?: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: marketEdition.id })
    .from(marketEdition)
    .where(
      and(
        eq(marketEdition.marketId, marketId),
        eq(marketEdition.externalKey, key),
        exceptId ? ne(marketEdition.id, exceptId) : undefined,
      ),
    )
    .get())

// ---- 出店（booth / booth_item）。統合は無い。ブースは物理削除できる（頒布物ごと）

export type BoothRow = typeof booth.$inferSelect
export type BoothItemRow = typeof boothItem.$inferSelect

export type AdminBoothItem = {
  id: string
  boothNo: string | null
  nameAsListed: string
  days: string | null
}

// ブースの並び（管理画面の開催回のページ・公開の開催回のページで共用）。
// booth_no の文字列の昇順（NULL は最後）、同じなら name_as_listed の昇順
export const boothOrder = [
  sql`${booth.boothNo} IS NULL`,
  asc(booth.boothNo),
  asc(booth.nameAsListed),
  asc(booth.id),
] as const

// 開催回の編集ページのブース一覧。並びは boothOrder
export const editionBooths = (db: Db, editionId: string): Promise<AdminBoothItem[]> =>
  db
    .select({
      id: booth.id,
      boothNo: booth.boothNo,
      nameAsListed: booth.nameAsListed,
      days: booth.days,
    })
    .from(booth)
    .where(eq(booth.marketEditionId, editionId))
    .orderBy(...boothOrder)

// 開催回の id・名前と親マーケットの名前（ブースの画面の見出し用）
export const getEditionRef = (db: Db, id: string) =>
  db
    .select({ id: marketEdition.id, label: marketEdition.label, marketName: market.name })
    .from(marketEdition)
    .innerJoin(market, eq(market.id, marketEdition.marketId))
    .where(eq(marketEdition.id, id))
    .get()

export type AdminBoothItemRow = BoothItemRow & { workTitle: string | null }

// ブースの編集画面用。行全体・開催回と親マーケットの名前・頒布物（追加順、作品の題名付き）
export const getAdminBooth = async (db: Db, id: string) => {
  const r = await db
    .select({ row: booth, editionLabel: marketEdition.label, marketName: market.name })
    .from(booth)
    .innerJoin(marketEdition, eq(marketEdition.id, booth.marketEditionId))
    .innerJoin(market, eq(market.id, marketEdition.marketId))
    .where(eq(booth.id, id))
    .get()
  if (!r) return null
  const items: AdminBoothItemRow[] = await db
    .select({
      id: boothItem.id,
      boothId: boothItem.boothId,
      workId: boothItem.workId,
      titleAsListed: boothItem.titleAsListed,
      priceYen: boothItem.priceYen,
      workTitle: work.title,
    })
    .from(boothItem)
    .leftJoin(work, eq(work.id, boothItem.workId))
    .where(eq(boothItem.boothId, id))
    .orderBy(boothItem.id)
  return {
    row: r.row,
    edition: { id: r.row.marketEditionId, label: r.editionLabel, marketName: r.marketName },
    items,
  }
}

export const getBoothItemRow = (db: Db, id: string) =>
  db.select().from(boothItem).where(eq(boothItem.id, id)).get()

// 同じ開催回に detail_url が同じブース（exceptId 以外）があるか
export const boothDetailUrlTaken = async (
  db: Db,
  editionId: string,
  url: string,
  exceptId?: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: booth.id })
    .from(booth)
    .where(
      and(
        eq(booth.marketEditionId, editionId),
        eq(booth.detailUrl, url),
        exceptId ? ne(booth.id, exceptId) : undefined,
      ),
    )
    .get())

// 選択肢用。未統合の作品を title_norm 順に（団体名付き）
export const workOptions = (db: Db) =>
  db
    .select({ id: work.id, title: work.title, orgName: organization.name })
    .from(work)
    .leftJoin(organization, eq(organization.id, work.primaryOrganizationId))
    .where(isNull(work.mergedIntoId))
    .orderBy(work.titleNorm, work.id)

export const isLiveWork = async (db: Db, id: string): Promise<boolean> =>
  !!(await db
    .select({ id: work.id })
    .from(work)
    .where(and(eq(work.id, id), isNull(work.mergedIntoId)))
    .get())

// ---- 出店の公開ページ（/markets・/markets/:editionId・作品ページの「頒布・販売」・団体ページの「出店」）
// 統合済みの団体・作品・会場へのリンクは統合先（merged_into_id）の id にする（1 段。先が統合済みなら詳細ページが 302 でたどる）

const linkId = (col: SQLiteColumn, merged: SQLiteColumn) =>
  sql<string | null>`COALESCE(${merged}, ${col})`

// 開催回の並び: start_on の新しい順（NULL は最後）
const editionOrder = [
  sql`${marketEdition.startOn} IS NULL`,
  desc(marketEdition.startOn),
  desc(marketEdition.id),
] as const

export type MarketEditionListItem = {
  id: string
  label: string
  startOn: string | null
  endOn: string | null
  venueName: string | null
  boothCount: number
}

export type MarketListGroup = {
  id: string
  name: string
  siteUrl: string | null
  editions: MarketEditionListItem[]
}

// /markets。開催回のあるマーケットを名前（name_norm）の順に、各マーケットの開催回は editionOrder
export const listMarkets = async (db: Db): Promise<MarketListGroup[]> => {
  const rows = await db
    .select({
      marketId: market.id,
      marketName: market.name,
      siteUrl: market.siteUrl,
      id: marketEdition.id,
      label: marketEdition.label,
      startOn: marketEdition.startOn,
      endOn: marketEdition.endOn,
      venueName: venue.name,
      boothCount: sql<number>`(SELECT COUNT(*) FROM ${booth} WHERE ${booth.marketEditionId} = ${marketEdition.id})`,
    })
    .from(marketEdition)
    .innerJoin(market, eq(market.id, marketEdition.marketId))
    .leftJoin(venue, eq(venue.id, marketEdition.venueId))
    .orderBy(asc(market.nameNorm), asc(market.id), ...editionOrder)
  const out: MarketListGroup[] = []
  for (const { marketId, marketName, siteUrl, ...e } of rows) {
    let g = out[out.length - 1]
    if (g?.id !== marketId) {
      g = { id: marketId, name: marketName, siteUrl, editions: [] }
      out.push(g)
    }
    g.editions.push(e)
  }
  return out
}

// 開催回のページのブース一覧の 1 頁の件数
export const EDITION_BOOTHS_PAGE = 100

export type MarketBooth = {
  id: string
  nameAsListed: string
  boothNo: string | null
  days: string | null
  detailUrl: string | null
  // 団体のページの id（統合済みなら統合先）
  orgId: string | null
  // workId は作品のページの id（統合済みなら統合先）
  items: { id: string; titleAsListed: string; priceYen: number | null; workId: string | null }[]
}

export type EditionDetailData = {
  id: string
  label: string
  startOn: string | null
  endOn: string | null
  escapeIdUrl: string | null
  sourceUrl: string | null
  market: { id: string; name: string; siteUrl: string | null }
  venue: { id: string; name: string; prefecture: string | null } | null
  booths: MarketBooth[]
  hasNext: boolean
}

// /markets/:editionId。ブースは boothOrder で EDITION_BOOTHS_PAGE 件ずつ（LIMIT +1 で次頁の有無を見る。COUNT はしない）。
// 開催回・ブース・頒布物（その頁のブースの分、追加順）の 3 文を並行に。無い id は null
export const getEditionDetail = async (
  db: Db,
  id: string,
  page = 1,
): Promise<EditionDetailData | null> => {
  const offset = (page - 1) * EDITION_BOOTHS_PAGE
  const [e, rows, itemRows] = await Promise.all([
    db
      .select({
        id: marketEdition.id,
        label: marketEdition.label,
        startOn: marketEdition.startOn,
        endOn: marketEdition.endOn,
        escapeIdUrl: marketEdition.escapeIdUrl,
        sourceUrl: marketEdition.sourceUrl,
        marketId: market.id,
        marketName: market.name,
        siteUrl: market.siteUrl,
        venueId: linkId(venue.id, venue.mergedIntoId),
        venueName: venue.name,
        venuePrefecture: venue.prefecture,
      })
      .from(marketEdition)
      .innerJoin(market, eq(market.id, marketEdition.marketId))
      .leftJoin(venue, eq(venue.id, marketEdition.venueId))
      .where(eq(marketEdition.id, id))
      .get(),
    db
      .select({
        id: booth.id,
        nameAsListed: booth.nameAsListed,
        boothNo: booth.boothNo,
        days: booth.days,
        detailUrl: booth.detailUrl,
        orgId: linkId(organization.id, organization.mergedIntoId),
      })
      .from(booth)
      .leftJoin(organization, eq(organization.id, booth.organizationId))
      .where(eq(booth.marketEditionId, id))
      .orderBy(...boothOrder)
      .limit(EDITION_BOOTHS_PAGE + 1)
      .offset(offset),
    db
      .select({
        id: boothItem.id,
        boothId: boothItem.boothId,
        titleAsListed: boothItem.titleAsListed,
        priceYen: boothItem.priceYen,
        workId: linkId(work.id, work.mergedIntoId),
      })
      .from(boothItem)
      .leftJoin(work, eq(work.id, boothItem.workId))
      .where(
        inArray(
          boothItem.boothId,
          db
            .select({ id: booth.id })
            .from(booth)
            .where(eq(booth.marketEditionId, id))
            .orderBy(...boothOrder)
            .limit(EDITION_BOOTHS_PAGE)
            .offset(offset),
        ),
      )
      .orderBy(boothItem.id),
  ])
  if (!e) return null
  const hasNext = rows.length > EDITION_BOOTHS_PAGE
  const items = new Map<string, MarketBooth['items']>()
  for (const { boothId, ...it } of itemRows) {
    const list = items.get(boothId) ?? []
    list.push(it)
    items.set(boothId, list)
  }
  return {
    id: e.id,
    label: e.label,
    startOn: e.startOn,
    endOn: e.endOn,
    escapeIdUrl: e.escapeIdUrl,
    sourceUrl: e.sourceUrl,
    market: { id: e.marketId, name: e.marketName, siteUrl: e.siteUrl },
    venue:
      e.venueId && e.venueName
        ? { id: e.venueId, name: e.venueName, prefecture: e.venuePrefecture }
        : null,
    booths: rows.slice(0, EDITION_BOOTHS_PAGE).map((b) => ({ ...b, items: items.get(b.id) ?? [] })),
    hasNext,
  }
}

export type EditionRef = { id: string; label: string; marketName: string }

// 作品ページの「頒布・販売」の 1 行。sale は販売の回（RunRow そのまま）、booth は booth_item（期間は開催回の期間）
export type WorkChannel =
  | ({ kind: 'sale' } & RunRow)
  | {
      kind: 'booth'
      id: string
      startOn: string | null
      endOn: string | null
      edition: EditionRef
      boothNo: string | null
      boothName: string
    }

// 作品の販路（data-model.md の v_work_channels。D1 ビューにはせずクエリ関数にした）。
// 販売の回は getWork の runs（shop を JOIN 済み）から渡してもらい、ここで引くのは頒布物（booth_item ⋈ booth ⋈ market_edition）の 1 文だけ。
// 頒布物が 1 件も無ければ空（販売の回だけなら「公演・配信・販売」と同じ行の重複になるので節を出さない）。
// 並びは「公演・配信・販売」と同じ compareRuns（終了日なし = 継続中が先、次に end_on の新しい順）
export const workChannels = async (
  db: Db,
  workId: string,
  runs: readonly RunRow[],
): Promise<WorkChannel[]> => {
  const items = await db
    .select({
      id: boothItem.id,
      startOn: marketEdition.startOn,
      endOn: marketEdition.endOn,
      editionId: marketEdition.id,
      editionLabel: marketEdition.label,
      marketName: market.name,
      boothNo: booth.boothNo,
      boothName: booth.nameAsListed,
    })
    .from(boothItem)
    .innerJoin(booth, eq(booth.id, boothItem.boothId))
    .innerJoin(marketEdition, eq(marketEdition.id, booth.marketEditionId))
    .innerJoin(market, eq(market.id, marketEdition.marketId))
    .where(eq(boothItem.workId, workId))
  if (items.length === 0) return []
  const out: WorkChannel[] = [
    ...runs.filter((r) => r.channel === 'sale').map((r): WorkChannel => ({ ...r, kind: 'sale' })),
    ...items.map(
      (i): WorkChannel => ({
        kind: 'booth',
        id: i.id,
        startOn: i.startOn,
        endOn: i.endOn,
        edition: { id: i.editionId, label: i.editionLabel, marketName: i.marketName },
        boothNo: i.boothNo,
        boothName: i.boothName,
      }),
    ),
  ]
  return out.sort(compareRuns)
}

// 団体ページの「出店」の件数の上限
export const ORG_BOOTHS_LIMIT = 20

export type OrgBooth = { id: string; boothNo: string | null; edition: EditionRef }

// 団体のブースを開催回の新しい順（editionOrder、同じ開催回なら boothOrder）に ORG_BOOTHS_LIMIT 件
export const orgBooths = async (db: Db, orgId: string): Promise<OrgBooth[]> => {
  const rows = await db
    .select({
      id: booth.id,
      boothNo: booth.boothNo,
      editionId: marketEdition.id,
      editionLabel: marketEdition.label,
      marketName: market.name,
    })
    .from(booth)
    .innerJoin(marketEdition, eq(marketEdition.id, booth.marketEditionId))
    .innerJoin(market, eq(market.id, marketEdition.marketId))
    .where(eq(booth.organizationId, orgId))
    .orderBy(...editionOrder, ...boothOrder)
    .limit(ORG_BOOTHS_LIMIT)
  return rows.map((r) => ({
    id: r.id,
    boothNo: r.boothNo,
    edition: { id: r.editionId, label: r.editionLabel, marketName: r.marketName },
  }))
}

// ---------------------------------------------------------------------------
// 統合（/admin/*/:id/merge）の確認画面と事前検査。マスタ表の件数だけ（記録・マイリストは数えない）
// ---------------------------------------------------------------------------

export const workMergeCounts = async (db: Db, id: string) => {
  const [runs, aliases, boothItems] = await Promise.all([
    db.$count(run, eq(run.workId, id)),
    db.$count(workAlias, eq(workAlias.workId, id)),
    db.$count(boothItem, eq(boothItem.workId, id)),
  ])
  return { runs, aliases, boothItems }
}

export const orgMergeCounts = async (db: Db, id: string) => {
  const [works, runs, venues, shops, booths, aliases] = await Promise.all([
    db.$count(work, eq(work.primaryOrganizationId, id)),
    db.$count(run, eq(run.organizationId, id)),
    db.$count(venue, eq(venue.organizationId, id)),
    db.$count(shop, eq(shop.organizationId, id)),
    db.$count(booth, eq(booth.organizationId, id)),
    db.$count(organizationAlias, eq(organizationAlias.organizationId, id)),
  ])
  return { works, runs, venues, shops, booths, aliases }
}

export const venueMergeCounts = async (db: Db, id: string) => {
  const [runs, marketEditions] = await Promise.all([
    db.$count(run, eq(run.venueId, id)),
    db.$count(marketEdition, eq(marketEdition.venueId, id)),
  ])
  return { runs, marketEditions }
}

// 統合後の B（B 本体の題名・B の別名・B へ移る A の別名）に titleNorm があるか。あれば旧題の別名を足さない
export const workTitleNormTaken = async (
  db: Db,
  { fromId, intoId }: { fromId: string; intoId: string },
  titleNorm: string,
): Promise<boolean> => {
  const [w, a] = await Promise.all([
    db
      .select({ id: work.id })
      .from(work)
      .where(and(eq(work.id, intoId), eq(work.titleNorm, titleNorm)))
      .get(),
    db
      .select({ id: workAlias.id })
      .from(workAlias)
      .where(and(inArray(workAlias.workId, [fromId, intoId]), eq(workAlias.titleNorm, titleNorm)))
      .get(),
  ])
  return !!(w || a)
}

// 団体版。nameNorm が統合後の B の名前・別名にあるか
export const orgNameNormTaken = async (
  db: Db,
  { fromId, intoId }: { fromId: string; intoId: string },
  nameNorm: string,
): Promise<boolean> => {
  const [o, a] = await Promise.all([
    db
      .select({ id: organization.id })
      .from(organization)
      .where(and(eq(organization.id, intoId), eq(organization.nameNorm, nameNorm)))
      .get(),
    db
      .select({ id: organizationAlias.id })
      .from(organizationAlias)
      .where(
        and(
          inArray(organizationAlias.organizationId, [fromId, intoId]),
          eq(organizationAlias.nameNorm, nameNorm),
        ),
      )
      .get(),
  ])
  return !!(o || a)
}

// 作品 workId に同じ title_norm の別名があるか（UNIQUE(work_id, title_norm)）
export const workAliasNormTaken = async (
  db: Db,
  workId: string,
  titleNorm: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: workAlias.id })
    .from(workAlias)
    .where(and(eq(workAlias.workId, workId), eq(workAlias.titleNorm, titleNorm)))
    .get())

// 団体版（UNIQUE(organization_id, name_norm)）
export const orgAliasNormTaken = async (
  db: Db,
  organizationId: string,
  nameNorm: string,
): Promise<boolean> =>
  !!(await db
    .select({ id: organizationAlias.id })
    .from(organizationAlias)
    .where(
      and(
        eq(organizationAlias.organizationId, organizationId),
        eq(organizationAlias.nameNorm, nameNorm),
      ),
    )
    .get())

// ---- agent 用（/api/agent/rows・/api/agent/index）。マスタだけを DB 列名（snake_case）のキーで返す

export const agentRowTables = ['work', 'run', 'organization', 'venue', 'shop'] as const
export type AgentRowTable = (typeof agentRowTables)[number]

const rowTables = { work, run, organization, venue, shop }

// note（オーナーのメモ）は agent に渡さない
const withoutNote = (row: Record<string, unknown>) => {
  const { note: _, ...rest } = row
  return rest
}

// work の行に付ける別名・回の上限（各）。超えたら切って truncated: true を付ける
export const AGENT_ROW_CHILDREN_MAX = 200

// 行 1 つ。統合済みも返す（merged_into_id 入り）。work には別名と回（DB の行）を付ける
export const getAgentRow = async (
  db: Db,
  table: AgentRowTable,
  id: string,
): Promise<Record<string, unknown> | null> => {
  const t = rowTables[table]
  const row = await db.select().from(t).where(eq(t.id, id)).get()
  if (!row) return null
  const out = withoutNote(columnRow(t, row))
  if (table !== 'work') return out
  // 1 件多く読んで、上限を超えたかを見る
  const [aliases, runs] = await Promise.all([
    db
      .select()
      .from(workAlias)
      .where(eq(workAlias.workId, id))
      .orderBy(workAlias.id)
      .limit(AGENT_ROW_CHILDREN_MAX + 1),
    db
      .select()
      .from(run)
      .where(eq(run.workId, id))
      .orderBy(run.id)
      .limit(AGENT_ROW_CHILDREN_MAX + 1),
  ])
  const truncated = aliases.length > AGENT_ROW_CHILDREN_MAX || runs.length > AGENT_ROW_CHILDREN_MAX
  return {
    ...out,
    aliases: aliases.slice(0, AGENT_ROW_CHILDREN_MAX).map((a) => columnRow(workAlias, a)),
    runs: runs.slice(0, AGENT_ROW_CHILDREN_MAX).map((r) => withoutNote(columnRow(run, r))),
    ...(truncated ? { truncated: true } : {}),
  }
}

export const agentIndexTables = ['work', 'organization', 'venue'] as const
export type AgentIndexTable = (typeof agentIndexTables)[number]
export type AgentIndexPart = 'name' | 'alias'

// 名寄せ用の軽い一覧（ローカル MCP の search_master が手元で近い名前を探す）。未統合だけ、id 昇順で after より後を limit 件。
// next は続きがあるときの最後の id。alias は未統合の作品・団体に付いた別名
export const listAgentIndex = async (
  db: Db,
  table: AgentIndexTable,
  part: AgentIndexPart,
  after: string | null,
  limit: number,
): Promise<{ items: Record<string, unknown>[]; next: string | null }> => {
  const n = limit + 1
  let rows: { id: string }[]
  if (table === 'work' && part === 'name') {
    rows = await db
      .select({
        id: work.id,
        work_id: work.id,
        title: work.title,
        title_norm: work.titleNorm,
        org_id: work.primaryOrganizationId,
      })
      .from(work)
      .where(and(isNull(work.mergedIntoId), after ? gt(work.id, after) : undefined))
      .orderBy(asc(work.id))
      .limit(n)
  } else if (table === 'work') {
    rows = await db
      .select({
        id: workAlias.id,
        work_id: workAlias.workId,
        title: workAlias.title,
        title_norm: workAlias.titleNorm,
        org_id: work.primaryOrganizationId,
      })
      .from(workAlias)
      .innerJoin(work, eq(work.id, workAlias.workId))
      .where(and(isNull(work.mergedIntoId), after ? gt(workAlias.id, after) : undefined))
      .orderBy(asc(workAlias.id))
      .limit(n)
  } else if (table === 'organization' && part === 'name') {
    rows = await db
      .select({
        id: organization.id,
        organization_id: organization.id,
        name: organization.name,
        name_norm: organization.nameNorm,
      })
      .from(organization)
      .where(and(isNull(organization.mergedIntoId), after ? gt(organization.id, after) : undefined))
      .orderBy(asc(organization.id))
      .limit(n)
  } else if (table === 'organization') {
    rows = await db
      .select({
        id: organizationAlias.id,
        organization_id: organizationAlias.organizationId,
        name: organizationAlias.name,
        name_norm: organizationAlias.nameNorm,
      })
      .from(organizationAlias)
      .innerJoin(organization, eq(organization.id, organizationAlias.organizationId))
      .where(
        and(isNull(organization.mergedIntoId), after ? gt(organizationAlias.id, after) : undefined),
      )
      .orderBy(asc(organizationAlias.id))
      .limit(n)
  } else {
    rows = await db
      .select({
        id: venue.id,
        name: venue.name,
        name_norm: venue.nameNorm,
        prefecture: venue.prefecture,
      })
      .from(venue)
      .where(and(isNull(venue.mergedIntoId), after ? gt(venue.id, after) : undefined))
      .orderBy(asc(venue.id))
      .limit(n)
  }
  const items = rows.slice(0, limit)
  return { items, next: rows.length > limit ? (items.at(-1)?.id ?? null) : null }
}
