// マーケットと開催回の作成・編集（/admin/markets/*, /admin/editions/*）。削除はしない（market_visit が参照する）。
// 開催回の編集ページにブース一覧を出す。ブースの作成・編集・削除は admin/booths.tsx。
// 一覧（/admin/markets）は admin/index.tsx。requireOwner も admin/index.tsx で掛かる。
// 開催回の親マーケットは URL の :id（作成）か market_edition.market_id（編集）から取り、body の market_id は受け取らない。

import { Hono } from 'hono'
import {
  EDITION_ESCAPE_URL_TAKEN,
  EDITION_EXTERNAL_KEY_TAKEN,
  editionFields,
  emptyForm,
  type Form,
  formOf,
  marketFields,
  validateEdition,
  validateMarket,
} from '../../admin/validate'
import { currentUser } from '../../auth/middleware'
import type { Db } from '../../db/client'
import {
  type AdminBoothItem,
  type AdminEditionItem,
  editionBooths,
  getAdminMarket,
  getEditionRow,
  type MarketEditionRow,
  type MarketRow,
  venueOptions,
} from '../../db/master'
import { createEdition, createMarket, updateEdition, updateMarket } from '../../db/master-write'
import type { AppEnv } from '../../env'
import { isUniqueViolation } from '../../lib/db-error'
import {
  AdminNotFound,
  AdminPage,
  EditionBoothsSection,
  EditionForm,
  MarketEditionsSection,
  MarketForm,
  Saved,
} from '../../ui/admin'
import { TopBar } from '../../ui/components'

const markets = new Hono<AppEnv>({ strict: false })

const marketFormOf = (r: MarketRow): Form => ({ name: r.name, site_url: r.siteUrl ?? '' })

const editionFormOf = (r: MarketEditionRow): Form => ({
  label: r.label,
  start_on: r.startOn ?? '',
  end_on: r.endOn ?? '',
  venue_id: r.venueId ?? '',
  escape_id_url: r.escapeIdUrl ?? '',
  source_url: r.sourceUrl ?? '',
  external_key: r.externalKey ?? '',
})

const notFound = () => (
  <AdminPage section="master" title="見つかりませんでした">
    <AdminNotFound back="/admin/markets" />
  </AdminPage>
)

const marketPage = (p: {
  title: string
  action: string
  values: Form
  errors?: readonly string[]
  saved?: boolean
  // 編集のときだけ。開催回の節を出す
  id?: string
  editions?: readonly AdminEditionItem[]
}) => (
  <AdminPage section="master" title={p.title}>
    <TopBar back="/admin/markets" label={p.title} />
    <div class="sect" style="margin-top:4px">
      {p.saved ? <Saved /> : null}
      <MarketForm action={p.action} values={p.values} errors={p.errors} />
    </div>
    {p.id ? <MarketEditionsSection marketId={p.id} editions={p.editions ?? []} /> : null}
  </AdminPage>
)

markets.get('/markets/new', (c) =>
  c.html(
    marketPage({
      title: 'マーケットを追加',
      action: '/admin/markets/new',
      values: emptyForm(marketFields),
    }),
  ),
)

markets.post('/markets/new', async (c) => {
  const db = c.get('db')
  const form = formOf(await c.req.parseBody(), marketFields)
  const v = await validateMarket(db, form)
  if (!v.ok) {
    return c.html(
      marketPage({
        title: 'マーケットを追加',
        action: '/admin/markets/new',
        values: form,
        errors: v.errors,
      }),
      400,
    )
  }
  const id = await createMarket(db, v.value, { actor: { userId: currentUser(c).id } })
  return c.redirect(`/admin/markets/${id}?saved=1`, 302)
})

markets.get('/markets/:id', async (c) => {
  const m = await getAdminMarket(c.get('db'), c.req.param('id'))
  if (!m) return c.html(notFound(), 404)
  return c.html(
    marketPage({
      title: 'マーケットを編集',
      action: `/admin/markets/${m.row.id}`,
      values: marketFormOf(m.row),
      saved: c.req.query('saved') === '1',
      id: m.row.id,
      editions: m.editions,
    }),
  )
})

markets.post('/markets/:id', async (c) => {
  const db = c.get('db')
  const m = await getAdminMarket(db, c.req.param('id'))
  if (!m) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), marketFields)
  const v = await validateMarket(db, form, m.row.id)
  if (!v.ok) {
    return c.html(
      marketPage({
        title: 'マーケットを編集',
        action: `/admin/markets/${m.row.id}`,
        values: form,
        errors: v.errors,
        id: m.row.id,
        editions: m.editions,
      }),
      400,
    )
  }
  await updateMarket(db, m.row, v.value, { actor: { userId: currentUser(c).id } })
  return c.redirect(`/admin/markets/${m.row.id}?saved=1`, 302)
})

const editionPage = async (
  db: Db,
  p: {
    title: string
    action: string
    market: { id: string; name: string }
    values: Form
    errors?: readonly string[]
    saved?: boolean
    // 編集のときだけ。ブースの節を出す
    id?: string
    booths?: readonly AdminBoothItem[]
  },
) => (
  <AdminPage section="master" title={p.title}>
    <TopBar back={`/admin/markets/${p.market.id}`} label={p.title} />
    <div class="sect" style="margin-top:4px">
      <p class="note">{p.market.name}</p>
      {p.saved ? <Saved /> : null}
      <EditionForm
        action={p.action}
        values={p.values}
        errors={p.errors}
        venues={await venueOptions(db)}
      />
    </div>
    {p.id ? <EditionBoothsSection editionId={p.id} booths={p.booths ?? []} /> : null}
  </AdminPage>
)

const marketOf = (m: { row: MarketRow }) => ({ id: m.row.id, name: m.row.name })

// 開催回の作成フォームの送信先（GET の表示・検証エラーの再表示・競合の再表示で共有）
const newEditionAction = (marketId: string) => `/admin/markets/${marketId}/editions/new`

// 検証から書き込みまでの間に同じ escape_id_url / external_key の開催回が入った（二度押しなど）ときのエラー文。
// UNIQUE 違反でなければ null。どちらの UNIQUE かは SQLite のエラー文の列名で見分ける
const editionConflict = (e: unknown): string | null => {
  if (!isUniqueViolation(e)) return null
  const msg = String((e as { cause?: unknown })?.cause ?? e)
  return msg.includes('escape_id_url') ? EDITION_ESCAPE_URL_TAKEN : EDITION_EXTERNAL_KEY_TAKEN
}

markets.get('/markets/:id/editions/new', async (c) => {
  const db = c.get('db')
  const m = await getAdminMarket(db, c.req.param('id'))
  if (!m) return c.html(notFound(), 404)
  return c.html(
    await editionPage(db, {
      title: '開催回を追加',
      action: newEditionAction(m.row.id),
      market: marketOf(m),
      values: emptyForm(editionFields),
    }),
  )
})

markets.post('/markets/:id/editions/new', async (c) => {
  const db = c.get('db')
  const m = await getAdminMarket(db, c.req.param('id'))
  if (!m) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), editionFields)
  const v = await validateEdition(db, form, m.row.id)
  if (!v.ok) {
    return c.html(
      await editionPage(db, {
        title: '開催回を追加',
        action: newEditionAction(m.row.id),
        market: marketOf(m),
        values: form,
        errors: v.errors,
      }),
      400,
    )
  }
  let id: string
  try {
    id = await createEdition(db, m.row.id, v.value, { actor: { userId: currentUser(c).id } })
  } catch (e) {
    const conflict = editionConflict(e)
    if (!conflict) throw e
    return c.html(
      await editionPage(db, {
        title: '開催回を追加',
        action: newEditionAction(m.row.id),
        market: marketOf(m),
        values: form,
        errors: [conflict],
      }),
      400,
    )
  }
  return c.redirect(`/admin/editions/${id}?saved=1`, 302)
})

// 開催回と親マーケット
const editionWithMarket = async (db: Db, id: string) => {
  const row = await getEditionRow(db, id)
  if (!row) return null
  const m = await getAdminMarket(db, row.marketId)
  return m ? { row, m } : null
}

markets.get('/editions/:id', async (c) => {
  const db = c.get('db')
  const e = await editionWithMarket(db, c.req.param('id'))
  if (!e) return c.html(notFound(), 404)
  return c.html(
    await editionPage(db, {
      title: '開催回を編集',
      action: `/admin/editions/${e.row.id}`,
      market: marketOf(e.m),
      values: editionFormOf(e.row),
      saved: c.req.query('saved') === '1',
      id: e.row.id,
      booths: await editionBooths(db, e.row.id),
    }),
  )
})

markets.post('/editions/:id', async (c) => {
  const db = c.get('db')
  const e = await editionWithMarket(db, c.req.param('id'))
  if (!e) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), editionFields)
  const v = await validateEdition(db, form, e.row.marketId, e.row.id)
  if (!v.ok) {
    return c.html(
      await editionPage(db, {
        title: '開催回を編集',
        action: `/admin/editions/${e.row.id}`,
        market: marketOf(e.m),
        values: form,
        errors: v.errors,
        id: e.row.id,
        booths: await editionBooths(db, e.row.id),
      }),
      400,
    )
  }
  try {
    await updateEdition(db, e.row, v.value, { actor: { userId: currentUser(c).id } })
  } catch (err) {
    const conflict = editionConflict(err)
    if (!conflict) throw err
    return c.html(
      await editionPage(db, {
        title: '開催回を編集',
        action: `/admin/editions/${e.row.id}`,
        market: marketOf(e.m),
        values: form,
        errors: [conflict],
        id: e.row.id,
        booths: await editionBooths(db, e.row.id),
      }),
      400,
    )
  }
  return c.redirect(`/admin/editions/${e.row.id}?saved=1`, 302)
})

export default markets
