import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import app from '../src/index'
import { ulid } from '../src/lib/id'
import { loginAs, ORIGIN } from './helpers/auth'
import {
  insertOrg,
  insertOrgAlias,
  insertRun,
  insertShop,
  insertVenue,
  insertWork,
  insertWorkAlias,
} from './helpers/master'

const get = (path: string, cookie?: string) =>
  app.request(path, { headers: cookie ? { Cookie: cookie } : {} }, env)

const post = (path: string, form: Record<string, string>, cookie?: string) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: new URLSearchParams(form).toString(),
    },
    env,
  )

const NOW = '2026-01-01T00:00:00.000Z'

const exec = (sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .run()

const count = async (sql: string, ...params: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...params)
      .first<{ n: number }>()
  )?.n ?? 0

const row = <T = Record<string, unknown>>(table: string, id: string) =>
  env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<T>()

type LogRow = {
  table_name: string
  row_id: string
  action: string
  before_json: string | null
  after_json: string | null
}

const logsOf = async (rowId: string) =>
  (
    await env.DB.prepare('SELECT * FROM change_log WHERE row_id = ? ORDER BY id')
      .bind(rowId)
      .all<LogRow>()
  ).results

const logCount = () => count('SELECT COUNT(*) AS n FROM change_log')

const insertAttempt = async (userId: string, workId: string, runId?: string) => {
  const id = ulid()
  await exec(
    "INSERT INTO attempt (id, user_id, work_id, run_id, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'cleared', ?5, ?5)",
    id,
    userId,
    workId,
    runId ?? null,
    NOW,
  )
  return id
}

const insertWishlist = (userId: string, workId: string, memo?: string) =>
  exec(
    'INSERT INTO wishlist (user_id, work_id, memo, created_at) VALUES (?, ?, ?, ?)',
    userId,
    workId,
    memo ?? null,
    NOW,
  )

const insertMarketEdition = async (venueId?: string) => {
  const marketId = ulid()
  await exec('INSERT INTO market (id, name, name_norm) VALUES (?1, ?1, ?1)', marketId)
  const id = ulid()
  await exec(
    'INSERT INTO market_edition (id, market_id, label, venue_id) VALUES (?, ?, ?, ?)',
    id,
    marketId,
    '第1回',
    venueId ?? null,
  )
  return id
}

const insertBooth = async (organizationId?: string) => {
  const id = ulid()
  await exec(
    'INSERT INTO booth (id, market_edition_id, organization_id, name_as_listed) VALUES (?, ?, ?, ?)',
    id,
    await insertMarketEdition(),
    organizationId ?? null,
    '出店名',
  )
  return id
}

const insertBoothItem = async (workId: string) => {
  const id = ulid()
  await exec(
    'INSERT INTO booth_item (id, booth_id, work_id, title_as_listed) VALUES (?, ?, ?, ?)',
    id,
    await insertBooth(),
    workId,
    '頒布物',
  )
  return id
}

const IMG_A = 'https://static.escape.id/i/o/merge/a.png'
const IMG_B = 'https://static.escape.id/i/o/merge/b.png'
const PAGE_A = 'https://escape.id/e/merge-a/'
const PAGE_B = 'https://escape.id/e/merge-b/'
const IMAGE_NOTE =
  '統合元が画像を載せない設定のため、統合先も載せない設定になり、画像の URL が消えます。'
const ORG_IMAGE_NOTE = 'この団体の作品の画像も出なくなります。'

const setImage = (
  table: 'work' | 'organization',
  id: string,
  url: string | null,
  page: string | null,
  blocked: number,
) =>
  exec(
    table === 'work'
      ? 'UPDATE work SET image_url = ?, image_page_url = ?, image_blocked = ? WHERE id = ?'
      : 'UPDATE organization SET logo_url = ?, logo_page_url = ?, image_blocked = ? WHERE id = ?',
    url,
    page,
    blocked,
    id,
  )

let owner: { cookie: string; userId: string }
let member: { cookie: string; userId: string }
let other: { userId: string }

beforeAll(async () => {
  owner = await loginAs(env, { subject: 'mg-owner', owner: true })
  member = await loginAs(env, { subject: 'mg-member' })
  other = await loginAs(env, { subject: 'mg-other' })
})

describe('作品の統合', () => {
  it('FK を全部 B に付け替え、旧題を別名に、official_url を引き継ぎ、change_log に merge 1 行', async () => {
    const a = await insertWork(env, {
      title: '統合元の謎',
      kind: 'room',
      officialUrl: 'https://example.com/merge-a',
    })
    const b = await insertWork(env, { title: '統合先の謎', kind: 'room' })
    const r1 = await insertRun(env, { workId: a, channel: 'online' })
    const r2 = await insertRun(env, { workId: a, channel: 'online' })
    const al = await insertWorkAlias(env, {
      workId: a,
      title: '統合元の別題',
      kind: 'alt_spelling',
    })
    const bi = await insertBoothItem(a)
    const att = await insertAttempt(member.userId, a, r1)
    await insertWishlist(member.userId, a, 'X の A')
    await insertWishlist(other.userId, a, 'Y の A')
    await insertWishlist(other.userId, b, 'Y の B')

    const page = await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('統合する')
    expect(html).toContain('回 2 件、別名 1 件、出店 1 件')
    expect(html).toContain('件数は表示しません')
    expect(html).toContain('マイリストで両方に入れていた人は統合先側の 1 件だけが残ります')
    expect(html).toContain('「統合元の謎」の題名は「統合先の謎」の旧題として残ります')

    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/works/${b}?merged=1`)

    // 旧 id を参照する行が各表で 0 件
    for (const [table, col] of [
      ['run', 'work_id'],
      ['work_alias', 'work_id'],
      ['attempt', 'work_id'],
      ['wishlist', 'work_id'],
      ['booth_item', 'work_id'],
      ['work', 'merged_into_id'],
    ]) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, a), table).toBe(0)
    }
    expect((await row(`run`, r1))?.work_id).toBe(b)
    expect((await row(`run`, r2))?.work_id).toBe(b)
    expect((await row('work_alias', al))?.work_id).toBe(b)
    expect((await row('booth_item', bi))?.work_id).toBe(b)
    expect(await row('attempt', att)).toMatchObject({ work_id: b, run_id: r1 })
    // X は B に移り、Y は B の 1 行だけ（A 由来は消える）
    const wl = (
      await env.DB.prepare('SELECT user_id, memo FROM wishlist WHERE work_id = ? ORDER BY memo')
        .bind(b)
        .all<{ user_id: string; memo: string }>()
    ).results
    expect(wl).toEqual([
      { user_id: member.userId, memo: 'X の A' },
      { user_id: other.userId, memo: 'Y の B' },
    ])

    const aliases = (
      await env.DB.prepare('SELECT title, kind FROM work_alias WHERE work_id = ? ORDER BY title')
        .bind(b)
        .all()
    ).results
    expect(aliases).toEqual(
      expect.arrayContaining([
        { title: '統合元の謎', kind: 'former_title' },
        { title: '統合元の別題', kind: 'alt_spelling' },
      ]),
    )
    expect(await row('work', a)).toMatchObject({ merged_into_id: b, official_url: null })
    expect(await row('work', b)).toMatchObject({
      merged_into_id: null,
      official_url: 'https://example.com/merge-a',
    })

    const logs = (await logsOf(a)).filter((l) => l.action === 'merge')
    expect(logs).toHaveLength(1)
    expect(logs[0].table_name).toBe('work')
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({ id: a, merged_into_id: null })
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({ id: a, merged_into_id: b })
    expect((await logsOf(b)).map((l) => l.action)).toEqual(['update'])

    // 公開ページは統合先へ、管理の編集ページはフォーム無し、統合先は「統合しました」
    const pub = await get(`/works/${a}`)
    expect(pub.status).toBe(302)
    expect(pub.headers.get('location')).toMatch(new RegExp(`/works/${b}$`))
    const edit = await (await get(`/admin/works/${a}`, owner.cookie)).text()
    expect(edit).toContain('統合済み')
    expect(edit).not.toContain('<form method="post"')
    expect(await (await get(`/admin/works/${b}?merged=1`, owner.cookie)).text()).toContain(
      '統合しました',
    )
  })

  it('管理画面で足した頒布物は統合後に B を指し、ブースの編集ページに B の題名が出る', async () => {
    const a = await insertWork(env, { title: '頒布の統合元' })
    const b = await insertWork(env, { title: '頒布の統合先' })
    const booth = await insertBooth()
    const add = await post(
      `/admin/booths/${booth}/items`,
      { title_as_listed: '頒布の統合元（掲載名）', work_id: a },
      owner.cookie,
    )
    expect(add.status).toBe(302)
    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    const item = await env.DB.prepare('SELECT work_id FROM booth_item WHERE booth_id = ?')
      .bind(booth)
      .first<{ work_id: string }>()
    expect(item?.work_id).toBe(b)
    const html = await (await get(`/admin/booths/${booth}`, owner.cookie)).text()
    expect(html).toContain('頒布の統合元（掲載名） · 作品: 頒布の統合先')
  })

  it('B に同じ title_norm の別名があれば旧題の別名を増やさない。official_url は B にあれば移さない', async () => {
    const a = await insertWork(env, { title: '重複題', officialUrl: 'https://example.com/dup-a' })
    const b = await insertWork(env, { title: '別の題', officialUrl: 'https://example.com/dup-b' })
    await insertWorkAlias(env, { workId: b, title: '重複題（再演）', kind: 'alt_spelling' })
    const before = await count('SELECT COUNT(*) AS n FROM work_alias WHERE work_id = ?', b)
    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await count('SELECT COUNT(*) AS n FROM work_alias WHERE work_id = ?', b)).toBe(before)
    expect(await row('work', a)).toMatchObject({ official_url: 'https://example.com/dup-a' })
    expect(await row('work', b)).toMatchObject({ official_url: 'https://example.com/dup-b' })
    expect(await logsOf(b)).toHaveLength(0)
  })

  it('画像: A が載せない指定なら B も載せない指定になり URL が消える。change_log は B の update 1 行', async () => {
    const a = await insertWork(env, {
      title: '画像止め元',
      officialUrl: 'https://example.com/img-a',
    })
    const b = await insertWork(env, { title: '画像止め先' })
    await setImage('work', a, null, null, 1)
    await setImage('work', b, IMG_B, PAGE_B, 0)
    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await row('work', b)).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
      official_url: 'https://example.com/img-a',
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      image_url: IMG_B,
      image_blocked: 0,
      official_url: null,
    })
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
      official_url: 'https://example.com/img-a',
    })
  })

  it('画像: B が空で A にあれば B に写す（A はそのまま）。change_log は B の update 1 行', async () => {
    const a = await insertWork(env, { title: '画像写し元' })
    const b = await insertWork(env, { title: '画像写し先' })
    await setImage('work', a, IMG_A, PAGE_A, 0)
    expect(
      await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text(),
    ).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', a)).toMatchObject({ image_url: IMG_A, image_page_url: PAGE_A })
    expect(await row('work', b)).toMatchObject({
      image_url: IMG_A,
      image_page_url: PAGE_A,
      image_blocked: 0,
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      image_url: IMG_A,
      image_page_url: PAGE_A,
    })
  })

  it('画像: B にあれば変えない。B が載せない指定なら A にあっても写さない', async () => {
    const a1 = await insertWork(env, { title: '画像あり元1' })
    const b1 = await insertWork(env, { title: '画像あり先1' })
    await setImage('work', a1, IMG_A, PAGE_A, 0)
    await setImage('work', b1, IMG_B, PAGE_B, 0)
    expect(
      (await post(`/admin/works/${a1}/merge`, { into: b1, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', b1)).toMatchObject({
      image_url: IMG_B,
      image_page_url: PAGE_B,
      image_blocked: 0,
    })
    expect(await logsOf(b1)).toHaveLength(0)

    const a2 = await insertWork(env, { title: '画像あり元2' })
    const b2 = await insertWork(env, { title: '画像止め先2' })
    await setImage('work', a2, IMG_A, PAGE_A, 0)
    await setImage('work', b2, null, null, 1)
    expect(
      (await post(`/admin/works/${a2}/merge`, { into: b2, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', b2)).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
    })
    expect(await logsOf(b2)).toHaveLength(0)
  })

  it('画像: A も B も載せない指定で URL も無ければ B は変わらない（change_log 0 行、updated_at 不変）。確認画面に注記なし', async () => {
    const a = await insertWork(env, { title: '画像両止め元' })
    const b = await insertWork(env, { title: '画像両止め先' })
    await setImage('work', a, null, null, 1)
    await setImage('work', b, null, null, 1)
    const before = await row('work', b)
    const page = await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', b)).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
      updated_at: before?.updated_at,
    })
    expect(await logsOf(b)).toHaveLength(0)
  })

  it('画像: URL の引き継ぎが無くても A が載せない指定なら B が止まる（update 1 行）。確認画面に注記', async () => {
    const a = await insertWork(env, { title: '画像止めだけ元' })
    const b = await insertWork(env, { title: '画像止めだけ先' })
    await setImage('work', a, null, null, 1)
    await setImage('work', b, IMG_B, PAGE_B, 0)
    const page = await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain(IMAGE_NOTE)
    expect(page).not.toContain(ORG_IMAGE_NOTE)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', b)).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
      official_url: null,
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      image_url: null,
      image_blocked: 1,
      official_url: null,
    })
  })

  it('画像: A が載せない指定で B も載せない指定だが URL が残っていれば消す。確認画面に注記なし', async () => {
    const a = await insertWork(env, { title: '画像残り元' })
    const b = await insertWork(env, { title: '画像残り先' })
    await setImage('work', a, null, null, 1)
    await setImage('work', b, IMG_B, PAGE_B, 1)
    const page = await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('work', b)).toMatchObject({
      image_url: null,
      image_page_url: null,
      image_blocked: 1,
    })
    expect((await logsOf(b)).map((l) => l.action)).toEqual(['update'])
  })

  it('A と B に同じ表記の別名があっても統合できる（UNIQUE(work_id, title_norm)）', async () => {
    const a = await insertWork(env, { title: '別名重なり元' })
    const b = await insertWork(env, { title: '別名重なり先' })
    const dup = await insertWorkAlias(env, { workId: a, title: '重なる別題', kind: 'alt_spelling' })
    const kept = await insertWorkAlias(env, { workId: b, title: '重なる別題', kind: 'subtitle' })
    const moved = await insertWorkAlias(env, { workId: a, title: '移る別題', kind: 'subtitle' })
    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await row('work', a)).toMatchObject({ merged_into_id: b })
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM work_alias WHERE work_id = ? AND title = '重なる別題'",
        b,
      ),
    ).toBe(1)
    // B 側が残り、A 側は消えて change_log に delete。重ならない別名は B に移る
    expect(await row('work_alias', kept)).not.toBeNull()
    expect(await row('work_alias', dup)).toBeNull()
    expect((await row('work_alias', moved))?.work_id).toBe(b)
    const logs = await logsOf(dup)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'work_alias', action: 'delete', after_json: null })
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({ id: dup, work_id: a })
  })

  it('確認画面の別名の件数に、統合先に同じ別名があって消える分を添える', async () => {
    const a = await insertWork(env, { title: '件数表示の元' })
    const b = await insertWork(env, { title: '件数表示の先' })
    await insertWorkAlias(env, { workId: a, title: '件数の重なる別題', kind: 'alt_spelling' })
    await insertWorkAlias(env, { workId: a, title: '件数の移る別題', kind: 'alt_spelling' })
    await insertWorkAlias(env, { workId: b, title: '件数の重なる別題', kind: 'subtitle' })
    const page = await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('別名 2 件（うち 1 件は統合先に同じ別名があるため削除）')
  })

  it('旧題の norm が B の別名と同じで A の別名も同じなら、B 側の 1 行だけ残して統合できる', async () => {
    const a = await insertWork(env, { title: '三つ巴の題' })
    const b = await insertWork(env, { title: '三つ巴の先' })
    const dup = await insertWorkAlias(env, { workId: a, title: '三つ巴の題', kind: 'alt_spelling' })
    const kept = await insertWorkAlias(env, {
      workId: b,
      title: '三つ巴の題',
      kind: 'former_title',
    })
    const res = await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    const rows = (
      await env.DB.prepare('SELECT id FROM work_alias WHERE work_id = ? AND title = ?')
        .bind(b, '三つ巴の題')
        .all<{ id: string }>()
    ).results
    expect(rows).toEqual([{ id: kept }])
    expect(await row('work_alias', dup)).toBeNull()
  })

  it('A と B の title_norm が同じなら旧題の別名を足さず、確認画面もそう書く', async () => {
    const a = await insertWork(env, { title: '同題の謎（再演）' })
    const b = await insertWork(env, { title: '同題の謎' })
    const page = await (await get(`/admin/works/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('同じ題名が統合先にあるため旧題は追加しません')
    expect(page).not.toContain('の旧題として残ります')
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await count('SELECT COUNT(*) AS n FROM work_alias WHERE work_id = ?', b)).toBe(0)
  })

  it('A == B / B が統合済み / B が無い / into 無し / confirm 無し → 400 で何も変わらない', async () => {
    const a = await insertWork(env, { title: '検証の謎A' })
    const live = await insertWork(env, { title: '検証の謎B' })
    const merged = await insertWork(env, { title: '検証の謎C', mergedIntoId: live })
    const n = await logCount()
    for (const form of [
      { into: a, confirm: 'yes' },
      { into: merged, confirm: 'yes' },
      { into: 'nope', confirm: 'yes' },
      { confirm: 'yes' },
      { into: live },
      { into: live, confirm: '1' },
    ] as Record<string, string>[]) {
      const res = await post(`/admin/works/${a}/merge`, form, owner.cookie)
      expect(res.status, JSON.stringify(form)).toBe(400)
    }
    expect((await get(`/admin/works/${a}/merge?into=${a}`, owner.cookie)).status).toBe(400)
    expect((await get(`/admin/works/${a}/merge?into=${merged}`, owner.cookie)).status).toBe(400)
    expect((await get(`/admin/works/${a}/merge`, owner.cookie)).status).toBe(400)
    expect(await logCount()).toBe(n)
    expect(await row('work', a)).toMatchObject({ merged_into_id: null })
  })

  it('A が無い → 404、A が統合済み → 400', async () => {
    const b = await insertWork(env, { title: '統合済み元の先' })
    const a = await insertWork(env, { title: '統合済み元', mergedIntoId: b })
    const c = await insertWork(env, { title: '統合済み元の別候補' })
    expect((await get(`/admin/works/nope/merge?into=${b}`, owner.cookie)).status).toBe(404)
    expect(
      (await post('/admin/works/nope/merge', { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(404)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: c, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(400)
  })

  it('member → 404、未ログイン POST → 401', async () => {
    const a = await insertWork(env, { title: '認可の謎A' })
    const b = await insertWork(env, { title: '認可の謎B' })
    expect((await get(`/admin/works/${a}/merge?into=${b}`, member.cookie)).status).toBe(404)
    expect(
      (await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' }, member.cookie)).status,
    ).toBe(404)
    expect((await post(`/admin/works/${a}/merge`, { into: b, confirm: 'yes' })).status).toBe(401)
    expect(await row('work', a)).toMatchObject({ merged_into_id: null })
  })
})

describe('統合先を選ぶ一覧（?merge_from=）', () => {
  it('A 自身と統合済みの行には「ここに統合」が無く、他の行にはある', async () => {
    const a = await insertWork(env, { title: '選ぶ一覧の謎A' })
    const b = await insertWork(env, { title: '選ぶ一覧の謎B' })
    const m = await insertWork(env, { title: '選ぶ一覧の謎M', mergedIntoId: b })
    const html = await (
      await get(
        `/admin/works?merge_from=${a}&q=${encodeURIComponent('選ぶ一覧の謎')}`,
        owner.cookie,
      )
    ).text()
    expect(html).toContain(`action="/admin/works/${a}/merge"`)
    expect(html).toContain(`name="into" value="${b}"`)
    expect(html).not.toContain(`name="into" value="${a}"`)
    expect(html).not.toContain(`name="into" value="${m}"`)
    expect(html).toContain(`name="merge_from" value="${a}"`)
    expect(html).not.toContain('href="/admin/works/new"')
  })

  it('merge_from が無い・統合済みなら 404。編集ページに統合先を選ぶリンク', async () => {
    const b = await insertWork(env, { title: '選ぶ404の先' })
    const m = await insertWork(env, { title: '選ぶ404の元', mergedIntoId: b })
    expect((await get('/admin/works?merge_from=nope', owner.cookie)).status).toBe(404)
    expect((await get(`/admin/works?merge_from=${m}`, owner.cookie)).status).toBe(404)
    expect(await (await get(`/admin/works/${b}`, owner.cookie)).text()).toContain(
      `href="/admin/works?merge_from=${b}"`,
    )
    const org = await insertOrg(env, { name: '選ぶリンク団体' })
    expect(await (await get(`/admin/orgs/${org}`, owner.cookie)).text()).toContain(
      `href="/admin/orgs?merge_from=${org}"`,
    )
    const v = await insertVenue(env, { name: '選ぶリンク会場' })
    expect(await (await get(`/admin/venues/${v}`, owner.cookie)).text()).toContain(
      `href="/admin/venues?merge_from=${v}"`,
    )
  })
})

describe('団体の統合', () => {
  it('FK を全部 B に、別名も B に、旧名を former_name に、billed_as は不変、escape_id_url / slug を引き継ぐ', async () => {
    const a = await insertOrg(env, { name: '統合元団体' })
    await exec(
      "UPDATE organization SET escape_id_url = 'https://escape.id/mergea-org/', slug = 'mergea' WHERE id = ?",
      a,
    )
    const b = await insertOrg(env, { name: '統合先団体' })
    const al = await insertOrgAlias(env, { organizationId: a, name: '統合元の旧称', kind: 'label' })
    const w = await insertWork(env, { title: '団体統合の作品', orgId: a })
    const r = await insertRun(env, {
      workId: w,
      channel: 'online',
      organizationId: a,
      billedAs: '統合元名義',
    })
    const v = await insertVenue(env, { name: '団体統合の会場', organizationId: a })
    const s = await insertShop(env, { name: '団体統合の販売先', kind: 'other', organizationId: a })
    const bo = await insertBooth(a)

    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('作品 1 件、回 1 件、会場 1 件、販売先 1 件、出店 1 件、別名 1 件')

    const res = await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/orgs/${b}?merged=1`)

    for (const [table, col] of [
      ['work', 'primary_organization_id'],
      ['run', 'organization_id'],
      ['venue', 'organization_id'],
      ['shop', 'organization_id'],
      ['booth', 'organization_id'],
      ['organization_alias', 'organization_id'],
      ['organization', 'merged_into_id'],
    ]) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, a), table).toBe(0)
    }
    expect((await row('work', w))?.primary_organization_id).toBe(b)
    expect(await row('run', r)).toMatchObject({ organization_id: b, billed_as: '統合元名義' })
    expect((await row('venue', v))?.organization_id).toBe(b)
    expect((await row('shop', s))?.organization_id).toBe(b)
    expect((await row('booth', bo))?.organization_id).toBe(b)
    expect((await row('organization_alias', al))?.organization_id).toBe(b)
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM organization_alias WHERE organization_id = ? AND name = '統合元団体' AND kind = 'former_name'",
        b,
      ),
    ).toBe(1)
    expect(await row('organization', a)).toMatchObject({
      merged_into_id: b,
      escape_id_url: null,
      slug: null,
    })
    expect(await row('organization', b)).toMatchObject({
      escape_id_url: 'https://escape.id/mergea-org/',
      slug: 'mergea',
    })
    expect((await logsOf(a)).filter((l) => l.action === 'merge')).toHaveLength(1)

    const pub = await get(`/orgs/${a}`)
    expect(pub.status).toBe(302)
    expect(pub.headers.get('location')).toMatch(new RegExp(`/orgs/${b}$`))
  })

  it('A と B に同じ表記の別名があっても統合できる（UNIQUE(organization_id, name_norm)）', async () => {
    const a = await insertOrg(env, { name: '別名重なり元団体' })
    const b = await insertOrg(env, { name: '別名重なり先団体' })
    const dup = await insertOrgAlias(env, { organizationId: a, name: '重なる旧称', kind: 'label' })
    const kept = await insertOrgAlias(env, {
      organizationId: b,
      name: '重なる旧称',
      kind: 'former_name',
    })
    const res = await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await row('organization', a)).toMatchObject({ merged_into_id: b })
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM organization_alias WHERE organization_id = ? AND name = '重なる旧称'",
        b,
      ),
    ).toBe(1)
    expect(await row('organization_alias', kept)).not.toBeNull()
    expect(await row('organization_alias', dup)).toBeNull()
    const logs = await logsOf(dup)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'organization_alias', action: 'delete' })
  })

  it('確認画面の別名の件数に、統合先に同じ別名があって消える分を添える（団体）', async () => {
    const a = await insertOrg(env, { name: '件数表示の元団体' })
    const b = await insertOrg(env, { name: '件数表示の先団体' })
    await insertOrgAlias(env, { organizationId: a, name: '件数の重なる旧称', kind: 'label' })
    await insertOrgAlias(env, { organizationId: b, name: '件数の重なる旧称', kind: 'label' })
    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('別名 1 件（うち 1 件は統合先に同じ別名があるため削除）')
  })

  it('A と B の name_norm が同じなら former_name を足さず、確認画面もそう書く', async () => {
    const a = await insertOrg(env, { name: '同名ﾀﾞﾝﾀｲ' })
    const b = await insertOrg(env, { name: '同名ダンタイ' })
    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('同じ名前が統合先にあるため旧名は追加しません')
    expect(page).not.toContain('の旧名として残ります')
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(
      await count('SELECT COUNT(*) AS n FROM organization_alias WHERE organization_id = ?', b),
    ).toBe(0)
  })

  it('B に escape_id_url があれば移さない', async () => {
    const a = await insertOrg(env, {
      name: 'URL元団体',
      escapeIdUrl: 'https://escape.id/urla-org/',
    })
    const b = await insertOrg(env, {
      name: 'URL先団体',
      escapeIdUrl: 'https://escape.id/urlb-org/',
    })
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect((await row('organization', a))?.escape_id_url).toBe('https://escape.id/urla-org/')
    expect((await row('organization', b))?.escape_id_url).toBe('https://escape.id/urlb-org/')
  })
  it('ロゴ: A が載せない指定なら B も載せない指定になり URL が消える。change_log は B の update 1 行', async () => {
    const a = await insertOrg(env, {
      name: 'ロゴ止め元',
      escapeIdUrl: 'https://escape.id/logoa-org/',
    })
    const b = await insertOrg(env, { name: 'ロゴ止め先' })
    await setImage('organization', a, null, null, 1)
    await setImage('organization', b, IMG_B, PAGE_B, 0)
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b)).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
      escape_id_url: 'https://escape.id/logoa-org/',
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      logo_url: IMG_B,
      image_blocked: 0,
      escape_id_url: null,
    })
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
      escape_id_url: 'https://escape.id/logoa-org/',
    })
  })

  it('ロゴ: B が空で A にあれば B に写す（A はそのまま）。change_log は B の update 1 行', async () => {
    const a = await insertOrg(env, { name: 'ロゴ写し元' })
    const b = await insertOrg(env, { name: 'ロゴ写し先' })
    await setImage('organization', a, IMG_A, PAGE_A, 0)
    expect(
      await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text(),
    ).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', a)).toMatchObject({ logo_url: IMG_A, logo_page_url: PAGE_A })
    expect(await row('organization', b)).toMatchObject({
      logo_url: IMG_A,
      logo_page_url: PAGE_A,
      image_blocked: 0,
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      logo_url: IMG_A,
      logo_page_url: PAGE_A,
    })
  })

  it('ロゴ: B にあれば変えない。B が載せない指定なら A にあっても写さない', async () => {
    const a1 = await insertOrg(env, { name: 'ロゴあり元1' })
    const b1 = await insertOrg(env, { name: 'ロゴあり先1' })
    await setImage('organization', a1, IMG_A, PAGE_A, 0)
    await setImage('organization', b1, IMG_B, PAGE_B, 0)
    expect(
      (await post(`/admin/orgs/${a1}/merge`, { into: b1, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b1)).toMatchObject({
      logo_url: IMG_B,
      logo_page_url: PAGE_B,
      image_blocked: 0,
    })
    expect(await logsOf(b1)).toHaveLength(0)

    const a2 = await insertOrg(env, { name: 'ロゴあり元2' })
    const b2 = await insertOrg(env, { name: 'ロゴ止め先2' })
    await setImage('organization', a2, IMG_A, PAGE_A, 0)
    await setImage('organization', b2, null, null, 1)
    expect(
      (await post(`/admin/orgs/${a2}/merge`, { into: b2, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b2)).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
    })
    expect(await logsOf(b2)).toHaveLength(0)
  })
  it('ロゴ: A も B も載せない指定で URL も無ければ B は変わらない（change_log 0 行、updated_at 不変）。確認画面に注記なし', async () => {
    const a = await insertOrg(env, { name: 'ロゴ両止め元' })
    const b = await insertOrg(env, { name: 'ロゴ両止め先' })
    await setImage('organization', a, null, null, 1)
    await setImage('organization', b, null, null, 1)
    const before = await row('organization', b)
    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b)).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
      updated_at: before?.updated_at,
    })
    expect(await logsOf(b)).toHaveLength(0)
  })

  it('ロゴ: URL の引き継ぎが無くても A が載せない指定なら B が止まる（update 1 行）。確認画面に注記', async () => {
    const a = await insertOrg(env, { name: 'ロゴ止めだけ元' })
    const b = await insertOrg(env, { name: 'ロゴ止めだけ先' })
    await setImage('organization', a, null, null, 1)
    await setImage('organization', b, IMG_B, PAGE_B, 0)
    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain(IMAGE_NOTE + ORG_IMAGE_NOTE)
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b)).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
      escape_id_url: null,
    })
    const logs = await logsOf(b)
    expect(logs.map((l) => l.action)).toEqual(['update'])
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      logo_url: null,
      image_blocked: 1,
      escape_id_url: null,
    })
  })

  it('ロゴ: A が載せない指定で B も載せない指定だが URL が残っていれば消す。確認画面に注記なし', async () => {
    const a = await insertOrg(env, { name: 'ロゴ残り元' })
    const b = await insertOrg(env, { name: 'ロゴ残り先' })
    await setImage('organization', a, null, null, 1)
    await setImage('organization', b, IMG_B, PAGE_B, 1)
    const page = await (await get(`/admin/orgs/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).not.toContain(IMAGE_NOTE)
    expect(
      (await post(`/admin/orgs/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)).status,
    ).toBe(302)
    expect(await row('organization', b)).toMatchObject({
      logo_url: null,
      logo_page_url: null,
      image_blocked: 1,
    })
    expect((await logsOf(b)).map((l) => l.action)).toEqual(['update'])
  })
})

describe('会場の統合', () => {
  it('run / session / market_edition を B に、merged_into_id を立てる', async () => {
    const a = await insertVenue(env, { name: '統合元会場' })
    const b = await insertVenue(env, { name: '統合先会場' })
    const w = await insertWork(env, { title: '会場統合の作品' })
    const r = await insertRun(env, { workId: w, channel: 'performance', venueId: a })
    const att = await insertAttempt(member.userId, w, r)
    const sid = ulid()
    await exec(
      'INSERT INTO session (id, attempt_id, user_id, played_on, venue_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      sid,
      att,
      member.userId,
      '2026-01-01',
      a,
      NOW,
    )
    const me = await insertMarketEdition(a)

    const page = await (await get(`/admin/venues/${a}/merge?into=${b}`, owner.cookie)).text()
    expect(page).toContain('回 1 件、マーケット開催 1 件')

    const res = await post(`/admin/venues/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/venues/${b}?merged=1`)
    for (const [table, col] of [
      ['run', 'venue_id'],
      ['session', 'venue_id'],
      ['market_edition', 'venue_id'],
      ['venue', 'merged_into_id'],
    ]) {
      expect(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, a), table).toBe(0)
    }
    expect((await row('run', r))?.venue_id).toBe(b)
    expect((await row('session', sid))?.venue_id).toBe(b)
    expect((await row('market_edition', me))?.venue_id).toBe(b)
    expect((await row('venue', a))?.merged_into_id).toBe(b)
    expect((await logsOf(a)).filter((l) => l.action === 'merge')).toHaveLength(1)

    const pub = await get(`/venues/${a}`)
    expect(pub.status).toBe(302)
    expect(pub.headers.get('location')).toMatch(new RegExp(`/venues/${b}$`))
  })
})

describe('統合の鎖を畳む', () => {
  it('C → A 済みで A → B を統合すると C.merged_into_id が B になる（作品・団体・会場）', async () => {
    const wb = await insertWork(env, { title: '鎖の謎B' })
    const wa = await insertWork(env, { title: '鎖の謎A' })
    const wc = await insertWork(env, { title: '鎖の謎C', mergedIntoId: wa })
    const ob = await insertOrg(env, { name: '鎖団体B' })
    const oa = await insertOrg(env, { name: '鎖団体A' })
    const oc = await insertOrg(env, { name: '鎖団体C', mergedIntoId: oa })
    const vb = await insertVenue(env, { name: '鎖会場B' })
    const va = await insertVenue(env, { name: '鎖会場A' })
    const vc = await insertVenue(env, { name: '鎖会場C', mergedIntoId: va })
    for (const [base, a, b] of [
      ['works', wa, wb],
      ['orgs', oa, ob],
      ['venues', va, vb],
    ]) {
      const res = await post(`/admin/${base}/${a}/merge`, { into: b, confirm: 'yes' }, owner.cookie)
      expect(res.status, base).toBe(302)
    }
    expect((await row('work', wc))?.merged_into_id).toBe(wb)
    expect((await row('organization', oc))?.merged_into_id).toBe(ob)
    expect((await row('venue', vc))?.merged_into_id).toBe(vb)
    // C の行は change_log に出さない
    expect(await logsOf(wc)).toHaveLength(0)
    expect(await logsOf(oc)).toHaveLength(0)
    expect(await logsOf(vc)).toHaveLength(0)
  })
})
