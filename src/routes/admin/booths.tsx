// ブースの作成・編集・削除と頒布物の追加・削除（/admin/editions/:id/booths/new, /admin/booths/*, /admin/booth-items/*）。
// 一覧は開催回の編集ページ（admin/markets.tsx）。requireOwner は admin/index.tsx で掛かる。
// ブースの開催回は URL の :id（作成）か booth.market_edition_id（編集）から取り、body の market_edition_id は受け取らない。
// 削除は確認ページ → confirm=yes の POST で、頒布物ごと物理削除する（ユーザーの行からは参照されない）。

import { Hono } from 'hono'
import {
  BOOTH_DETAIL_URL_TAKEN,
  boothFields,
  boothItemFields,
  emptyForm,
  type Form,
  formOf,
  validateBooth,
  validateBoothItem,
} from '../../admin/validate'
import { currentUser } from '../../auth/middleware'
import type { Db } from '../../db/client'
import {
  type AdminBoothItemRow,
  type BoothRow,
  getAdminBooth,
  getBoothItemRow,
  getEditionRef,
  orgOptions,
  workOptions,
} from '../../db/master'
import {
  createBooth,
  createBoothItem,
  deleteBooth,
  deleteBoothItem,
  updateBooth,
} from '../../db/master-write'
import type { AppEnv } from '../../env'
import { isForeignKeyViolation, isUniqueViolation } from '../../lib/db-error'
import {
  AdminNotFound,
  AdminPage,
  BoothDeleteConfirm,
  BoothDeleteSection,
  BoothForm,
  BoothItemsSection,
  Saved,
} from '../../ui/admin'
import { TopBar } from '../../ui/components'

const booths = new Hono<AppEnv>({ strict: false })

const boothFormOf = (r: BoothRow): Form => ({
  name_as_listed: r.nameAsListed,
  organization_id: r.organizationId ?? '',
  booth_no: r.boothNo ?? '',
  detail_url: r.detailUrl ?? '',
  days: r.days ?? '',
})

const notFound = () => (
  <AdminPage section="master" title="見つかりませんでした">
    <AdminNotFound back="/admin/markets" />
  </AdminPage>
)

type EditionRef = NonNullable<Awaited<ReturnType<typeof getEditionRef>>>

const boothPage = async (
  db: Db,
  p: {
    title: string
    action: string
    edition: EditionRef
    values: Form
    errors?: readonly string[]
    saved?: boolean
    // 編集のときだけ。頒布物の節と削除の節を出す
    id?: string
    items?: readonly AdminBoothItemRow[]
    itemValues?: Form
    itemErrors?: readonly string[]
  },
) => (
  <AdminPage section="master" title={p.title}>
    <TopBar back={`/admin/editions/${p.edition.id}`} label={p.title} />
    <div class="sect" style="margin-top:4px">
      <p class="note">
        {p.edition.marketName} · {p.edition.label}
      </p>
      {p.saved ? <Saved /> : null}
      <BoothForm
        action={p.action}
        values={p.values}
        errors={p.errors}
        orgs={await orgOptions(db)}
      />
    </div>
    {p.id ? (
      <>
        <BoothItemsSection
          boothId={p.id}
          items={p.items ?? []}
          works={await workOptions(db)}
          values={p.itemValues ?? emptyForm(boothItemFields)}
          errors={p.itemErrors}
        />
        <BoothDeleteSection boothId={p.id} />
      </>
    ) : null}
  </AdminPage>
)

// 検証から書き込みまでの間に同じ detail_url のブースが入った（二度押しなど）とき。UNIQUE は detail_url の 1 つだけ
const boothConflict = (e: unknown): string | null =>
  isUniqueViolation(e) ? BOOTH_DETAIL_URL_TAKEN : null

booths.get('/editions/:id/booths/new', async (c) => {
  const db = c.get('db')
  const edition = await getEditionRef(db, c.req.param('id'))
  if (!edition) return c.html(notFound(), 404)
  return c.html(
    await boothPage(db, {
      title: 'ブースを追加',
      action: `/admin/editions/${edition.id}/booths/new`,
      edition,
      values: emptyForm(boothFields),
    }),
  )
})

booths.post('/editions/:id/booths/new', async (c) => {
  const db = c.get('db')
  const edition = await getEditionRef(db, c.req.param('id'))
  if (!edition) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), boothFields)
  const page = (errors: readonly string[]) =>
    boothPage(db, {
      title: 'ブースを追加',
      action: `/admin/editions/${edition.id}/booths/new`,
      edition,
      values: form,
      errors,
    })
  const v = await validateBooth(db, form, edition.id)
  if (!v.ok) return c.html(await page(v.errors), 400)
  let id: string
  try {
    id = await createBooth(db, edition.id, v.value, { actor: { userId: currentUser(c).id } })
  } catch (e) {
    const conflict = boothConflict(e)
    if (!conflict) throw e
    return c.html(await page([conflict]), 400)
  }
  return c.redirect(`/admin/booths/${id}?saved=1`, 302)
})

type AdminBooth = NonNullable<Awaited<ReturnType<typeof getAdminBooth>>>

const editPage = (
  db: Db,
  b: AdminBooth,
  p: {
    values?: Form
    errors?: readonly string[]
    saved?: boolean
    itemValues?: Form
    itemErrors?: readonly string[]
  } = {},
) =>
  boothPage(db, {
    title: 'ブースを編集',
    action: `/admin/booths/${b.row.id}`,
    edition: b.edition,
    values: p.values ?? boothFormOf(b.row),
    errors: p.errors,
    saved: p.saved,
    id: b.row.id,
    items: b.items,
    itemValues: p.itemValues,
    itemErrors: p.itemErrors,
  })

booths.get('/booths/:id', async (c) => {
  const db = c.get('db')
  const b = await getAdminBooth(db, c.req.param('id'))
  if (!b) return c.html(notFound(), 404)
  return c.html(await editPage(db, b, { saved: c.req.query('saved') === '1' }))
})

booths.post('/booths/:id', async (c) => {
  const db = c.get('db')
  const b = await getAdminBooth(db, c.req.param('id'))
  if (!b) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), boothFields)
  const v = await validateBooth(db, form, b.row.marketEditionId, b.row.id)
  if (!v.ok) return c.html(await editPage(db, b, { values: form, errors: v.errors }), 400)
  try {
    await updateBooth(db, b.row, v.value, { actor: { userId: currentUser(c).id } })
  } catch (e) {
    const conflict = boothConflict(e)
    if (!conflict) throw e
    return c.html(await editPage(db, b, { values: form, errors: [conflict] }), 400)
  }
  return c.redirect(`/admin/booths/${b.row.id}?saved=1`, 302)
})

booths.post('/booths/:id/items', async (c) => {
  const db = c.get('db')
  const b = await getAdminBooth(db, c.req.param('id'))
  if (!b) return c.html(notFound(), 404)
  const form = formOf(await c.req.parseBody(), boothItemFields)
  const v = await validateBoothItem(db, form)
  if (!v.ok) {
    return c.html(await editPage(db, b, { itemValues: form, itemErrors: v.errors }), 400)
  }
  try {
    await createBoothItem(db, b.row.id, v.value, { actor: { userId: currentUser(c).id } })
  } catch (e) {
    // 確かめた後にブースが消えた（別のタブで削除など）
    if (!isForeignKeyViolation(e)) throw e
    return c.html(notFound(), 404)
  }
  return c.redirect(`/admin/booths/${b.row.id}#items`, 302)
})

booths.post('/booth-items/:id/delete', async (c) => {
  const db = c.get('db')
  const i = await getBoothItemRow(db, c.req.param('id'))
  if (!i) return c.html(notFound(), 404)
  await deleteBoothItem(db, i, { actor: { userId: currentUser(c).id } })
  return c.redirect(`/admin/booths/${i.boothId}#items`, 302)
})

const deletePage = (b: AdminBooth, errors?: readonly string[]) => (
  <AdminPage section="master" title="ブースを削除">
    <TopBar back={`/admin/booths/${b.row.id}`} label="ブースを削除" />
    <BoothDeleteConfirm
      boothId={b.row.id}
      name={b.row.nameAsListed}
      itemCount={b.items.length}
      errors={errors}
    />
  </AdminPage>
)

booths.get('/booths/:id/delete', async (c) => {
  const b = await getAdminBooth(c.get('db'), c.req.param('id'))
  if (!b) return c.html(notFound(), 404)
  return c.html(deletePage(b))
})

booths.post('/booths/:id/delete', async (c) => {
  const db = c.get('db')
  const b = await getAdminBooth(db, c.req.param('id'))
  if (!b) return c.html(notFound(), 404)
  const body = await c.req.parseBody()
  if (body.confirm !== 'yes') {
    return c.html(deletePage(b, ['「確認しました」にチェックしてください。']), 400)
  }
  await deleteBooth(db, b.row, b.items, { actor: { userId: currentUser(c).id } })
  return c.redirect(`/admin/editions/${b.row.marketEditionId}`, 302)
})

export default booths
