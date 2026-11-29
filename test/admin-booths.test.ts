import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import app from '../src/index'
import { loginAs, ORIGIN } from './helpers/auth'
import {
  insertBooth,
  insertBoothItem,
  insertEdition,
  insertMarket,
  insertOrg,
  insertWork,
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

// /admin/booths/<id>?saved=1 の id
const boothIdOf = (res: Response) => {
  const loc = res.headers.get('location') ?? ''
  const m = /^\/admin\/booths\/([^/?]+)\?saved=1$/.exec(loc)
  if (!m) throw new Error(`unexpected location: ${loc}`)
  return m[1]
}

const logsOf = async (rowId: string) =>
  (
    await env.DB.prepare('SELECT * FROM change_log WHERE row_id = ? ORDER BY id').bind(rowId).all<{
      table_name: string
      action: string
      before_json: string | null
      after_json: string | null
      actor_user_id: string | null
    }>()
  ).results

const count = async (table: string, where: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
      .bind(...binds)
      .first<{ n: number }>()
  )?.n

let owner: { cookie: string; userId: string }
let member: { cookie: string }
let marketId: string
let editionId: string
let otherEditionId: string
let org: string
let mergedOrg: string
let work: string
let mergedWork: string

beforeAll(async () => {
  owner = await loginAs(env, { subject: 'ab-owner', owner: true })
  member = await loginAs(env, { subject: 'ab-member' })
  marketId = await insertMarket(env, { name: 'ブースのマーケット' })
  editionId = await insertEdition(env, { marketId, label: 'ブースの回' })
  otherEditionId = await insertEdition(env, { marketId, label: '別のブースの回' })
  org = await insertOrg(env, { name: '出展する団体' })
  mergedOrg = await insertOrg(env, { name: '統合済みの出展団体', mergedIntoId: org })
  work = await insertWork(env, { title: '頒布する謎', orgId: org })
  mergedWork = await insertWork(env, { title: '統合済みの頒布謎', mergedIntoId: work })
})

describe('認可', () => {
  it('未ログインの GET は 302 /login、POST は 401 で書かない', async () => {
    const booth = await insertBooth(env, { editionId, nameAsListed: '未ログイン確認ブース' })
    const item = await insertBoothItem(env, { boothId: booth, titleAsListed: '未ログイン頒布物' })
    for (const path of [
      `/admin/editions/${editionId}/booths/new`,
      `/admin/booths/${booth}`,
      `/admin/booths/${booth}/delete`,
    ]) {
      const res = await get(path)
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/login')
    }
    for (const [path, form] of [
      [`/admin/editions/${editionId}/booths/new`, { name_as_listed: '未ログインブース' }],
      [`/admin/booths/${booth}`, { name_as_listed: '未ログインブース' }],
      [`/admin/booths/${booth}/items`, { title_as_listed: '未ログイン追加' }],
      [`/admin/booth-items/${item}/delete`, {}],
      [`/admin/booths/${booth}/delete`, { confirm: 'yes' }],
    ] as const) {
      expect((await post(path, form)).status).toBe(401)
    }
    expect(await count('booth', 'name_as_listed = ?', '未ログインブース')).toBe(0)
    expect(await count('booth', 'id = ?', booth)).toBe(1)
    expect(await count('booth_item', 'id = ?', item)).toBe(1)
    expect(await count('booth_item', 'title_as_listed = ?', '未ログイン追加')).toBe(0)
  })

  it('member は 404 で書けない', async () => {
    const booth = await insertBooth(env, { editionId, nameAsListed: 'メンバー確認ブース' })
    const item = await insertBoothItem(env, { boothId: booth, titleAsListed: 'メンバー頒布物' })
    for (const path of [
      `/admin/editions/${editionId}/booths/new`,
      `/admin/booths/${booth}`,
      `/admin/booths/${booth}/delete`,
    ]) {
      expect((await get(path, member.cookie)).status).toBe(404)
    }
    for (const [path, form] of [
      [`/admin/editions/${editionId}/booths/new`, { name_as_listed: 'メンバーブース' }],
      [`/admin/booths/${booth}`, { name_as_listed: 'メンバーブース' }],
      [`/admin/booths/${booth}/items`, { title_as_listed: 'メンバー追加' }],
      [`/admin/booth-items/${item}/delete`, {}],
      [`/admin/booths/${booth}/delete`, { confirm: 'yes' }],
    ] as const) {
      expect((await post(path, form, member.cookie)).status).toBe(404)
    }
    expect(await count('booth', 'name_as_listed = ?', 'メンバーブース')).toBe(0)
    expect(await count('booth', 'id = ?', booth)).toBe(1)
    expect(await count('booth_item', 'id = ?', item)).toBe(1)
    expect(await count('booth_item', 'title_as_listed = ?', 'メンバー追加')).toBe(0)
    expect(await logsOf(booth)).toHaveLength(0)
  })

  it('Authorization 付きは owner の cookie があっても 403', async () => {
    const booth = await insertBooth(env, { editionId, nameAsListed: 'Bearer確認ブース' })
    const item = await insertBoothItem(env, { boothId: booth, titleAsListed: 'Bearer頒布物' })
    const req = (path: string, method: 'GET' | 'POST', form: Record<string, string> = {}) =>
      app.request(
        path,
        {
          method,
          headers: {
            Authorization: 'Bearer nazo_x',
            Cookie: owner.cookie,
            Origin: ORIGIN,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: method === 'POST' ? new URLSearchParams(form).toString() : undefined,
        },
        env,
      )
    expect((await req(`/admin/booths/${booth}`, 'GET')).status).toBe(403)
    expect((await req(`/admin/editions/${editionId}/booths/new`, 'GET')).status).toBe(403)
    expect(
      (
        await req(`/admin/editions/${editionId}/booths/new`, 'POST', {
          name_as_listed: 'Bearerブース',
        })
      ).status,
    ).toBe(403)
    expect(
      (await req(`/admin/booths/${booth}/items`, 'POST', { title_as_listed: 'Bearer追加' })).status,
    ).toBe(403)
    expect((await req(`/admin/booth-items/${item}/delete`, 'POST')).status).toBe(403)
    expect((await req(`/admin/booths/${booth}/delete`, 'POST', { confirm: 'yes' })).status).toBe(
      403,
    )
    expect(await count('booth', 'name_as_listed = ?', 'Bearerブース')).toBe(0)
    expect(await count('booth', 'id = ?', booth)).toBe(1)
    expect(await count('booth_item', 'id = ?', item)).toBe(1)
  })

  it('存在しない id は 404', async () => {
    expect((await get('/admin/editions/nope/booths/new', owner.cookie)).status).toBe(404)
    expect(
      (await post('/admin/editions/nope/booths/new', { name_as_listed: 'x' }, owner.cookie)).status,
    ).toBe(404)
    expect((await get('/admin/booths/nope', owner.cookie)).status).toBe(404)
    expect((await post('/admin/booths/nope', { name_as_listed: 'x' }, owner.cookie)).status).toBe(
      404,
    )
    expect(
      (await post('/admin/booths/nope/items', { title_as_listed: 'x' }, owner.cookie)).status,
    ).toBe(404)
    expect((await get('/admin/booths/nope/delete', owner.cookie)).status).toBe(404)
    expect((await post('/admin/booths/nope/delete', { confirm: 'yes' }, owner.cookie)).status).toBe(
      404,
    )
    expect((await post('/admin/booth-items/nope/delete', {}, owner.cookie)).status).toBe(404)
  })
})

describe('ブース', () => {
  it('作成すると change_log に create。開催回の編集ページに出て、マスタ管理が現在地', async () => {
    const res = await post(
      `/admin/editions/${editionId}/booths/new`,
      {
        name_as_listed: '謎解きサークルA',
        organization_id: org,
        booth_no: 'A-01',
        detail_url: 'https://gamemarket.example/booth/1',
        days: '両日',
        // body の market_edition_id は受け取らない
        market_edition_id: otherEditionId,
      },
      owner.cookie,
    )
    expect(res.status).toBe(302)
    const id = boothIdOf(res)
    const row = await env.DB.prepare('SELECT * FROM booth WHERE id = ?').bind(id).first()
    expect(row).toMatchObject({
      market_edition_id: editionId,
      organization_id: org,
      name_as_listed: '謎解きサークルA',
      booth_no: 'A-01',
      detail_url: 'https://gamemarket.example/booth/1',
      days: '両日',
    })
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      table_name: 'booth',
      action: 'create',
      before_json: null,
      actor_user_id: owner.userId,
    })

    const page = await (await get(`/admin/booths/${id}?saved=1`, owner.cookie)).text()
    expect(page).toContain('保存しました')
    expect(page).toContain('ブースのマーケット · ブースの回')
    expect(page).toContain(`<option value="${org}" selected="">`)
    expect(page).toContain(`href="/admin/editions/${editionId}"`)
    expect(page).toContain('頒布物はまだありません。')
    expect(page).toContain(`href="/admin/booths/${id}/delete"`)
    expect(page).toContain('<a class="on" href="/admin" aria-current="page">マスタ管理</a>')

    const edition = await (await get(`/admin/editions/${editionId}`, owner.cookie)).text()
    expect(edition).toContain(`href="/admin/booths/${id}"`)
    expect(edition).toContain('A-01 · 謎解きサークルA · 両日')
    expect(edition).toContain(`href="/admin/editions/${editionId}/booths/new"`)
    expect(edition).toContain('<a class="on" href="/admin" aria-current="page">マスタ管理</a>')
  })

  it('ブースの無い開催回は「ブースはまだありません。」', async () => {
    const e = await insertEdition(env, { marketId, label: 'ブース無しの回' })
    const html = await (await get(`/admin/editions/${e}`, owner.cookie)).text()
    expect(html).toContain('ブースはまだありません。')
    expect(html).toContain(`href="/admin/editions/${e}/booths/new"`)
  })

  it('開催回の編集ページのブースはブース番号の昇順、同じなら出展者名の昇順、番号なしは最後', async () => {
    const e = await insertEdition(env, { marketId, label: '並びの回' })
    const none = await insertBooth(env, { editionId: e, nameAsListed: 'ああ（番号なし）' })
    const b2 = await insertBooth(env, { editionId: e, nameAsListed: 'い', boothNo: 'B-02' })
    const b1 = await insertBooth(env, { editionId: e, nameAsListed: 'う', boothNo: 'A-01' })
    const b0 = await insertBooth(env, { editionId: e, nameAsListed: 'あ', boothNo: 'A-01' })
    const html = await (await get(`/admin/editions/${e}`, owner.cookie)).text()
    const pos = [b0, b1, b2, none].map((id) => html.indexOf(`/admin/booths/${id}"`))
    expect(pos.every((p) => p > 0)).toBe(true)
    expect([...pos].sort((a, b) => a - b)).toEqual(pos)
  })

  it('同じ開催回で同じ詳細ページの URL → 400。別の開催回なら通り、空は何件でも通る', async () => {
    const e = await insertEdition(env, { marketId, label: 'URL 重複の回' })
    const url = 'https://gamemarket.example/booth/dup'
    await insertBooth(env, { editionId: e, nameAsListed: '先のブース', detailUrl: url })
    const res = await post(
      `/admin/editions/${e}/booths/new`,
      { name_as_listed: '後のブース', detail_url: url },
      owner.cookie,
    )
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('role="alert"')
    expect(html).toContain('この開催回に同じ詳細ページの URL のブースがあります。')
    expect(await count('booth', 'name_as_listed = ?', '後のブース')).toBe(0)

    const other = await post(
      `/admin/editions/${otherEditionId}/booths/new`,
      { name_as_listed: '別の回のブース', detail_url: url },
      owner.cookie,
    )
    expect(other.status).toBe(302)

    for (const _ of [1, 2]) {
      const blank = await post(
        `/admin/editions/${e}/booths/new`,
        { name_as_listed: 'URL 無しのブース', detail_url: '' },
        owner.cookie,
      )
      expect(blank.status).toBe(302)
    }
    expect(
      await count(
        'booth',
        'market_edition_id = ? AND name_as_listed = ? AND detail_url IS NULL',
        e,
        'URL 無しのブース',
      ),
    ).toBe(2)
  })

  it('編集で自分と同じ URL は通り、別のブースと同じ URL にするのは 400', async () => {
    const e = await insertEdition(env, { marketId, label: 'URL 編集の回' })
    const a = await insertBooth(env, {
      editionId: e,
      nameAsListed: '編集A',
      detailUrl: 'https://gamemarket.example/booth/ea',
    })
    await insertBooth(env, {
      editionId: e,
      nameAsListed: '編集B',
      detailUrl: 'https://gamemarket.example/booth/eb',
    })
    const self = await post(
      `/admin/booths/${a}`,
      { name_as_listed: '編集A（改）', detail_url: 'https://gamemarket.example/booth/ea' },
      owner.cookie,
    )
    expect(self.status).toBe(302)
    expect(self.headers.get('location')).toBe(`/admin/booths/${a}?saved=1`)
    const dup = await post(
      `/admin/booths/${a}`,
      { name_as_listed: '編集A', detail_url: 'https://gamemarket.example/booth/eb' },
      owner.cookie,
    )
    expect(dup.status).toBe(400)
    expect(await dup.text()).toContain('この開催回に同じ詳細ページの URL のブースがあります。')
  })

  // 検証の SELECT の後、書き込みの直前に同じ (開催回, detail_url) の行を入れて競合（二度押しなど）を再現する。
  // trigger の行も同じ batch で巻き戻るので、応答の後に行は増えていない
  it('検証の後に同じ詳細ページの URL が入っても、作成の UNIQUE 違反を 400 にする', async () => {
    await env.DB.prepare(
      `CREATE TRIGGER race_booth BEFORE INSERT ON booth WHEN NEW.id NOT LIKE 'race-%'
       BEGIN INSERT INTO booth (id, market_edition_id, name_as_listed, detail_url)
       VALUES ('race-' || NEW.id, NEW.market_edition_id, 'race', NEW.detail_url); END`,
    ).run()
    try {
      const res = await post(
        `/admin/editions/${editionId}/booths/new`,
        { name_as_listed: '競合ブース', detail_url: 'https://gamemarket.example/booth/race' },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('この開催回に同じ詳細ページの URL のブースがあります。')
    } finally {
      await env.DB.prepare('DROP TRIGGER race_booth').run()
    }
    expect(await count('booth', "name_as_listed IN ('競合ブース', 'race')")).toBe(0)
  })

  it('検証の後に同じ詳細ページの URL が入っても、更新の UNIQUE 違反を 400 にする', async () => {
    const id = await insertBooth(env, { editionId, nameAsListed: '競合更新ブース' })
    await env.DB.prepare(
      `CREATE TRIGGER race_booth_update BEFORE UPDATE ON booth WHEN NEW.id = '${id}'
       BEGIN INSERT INTO booth (id, market_edition_id, name_as_listed, detail_url)
       VALUES ('race-u-' || NEW.id, NEW.market_edition_id, 'race', NEW.detail_url); END`,
    ).run()
    try {
      const res = await post(
        `/admin/booths/${id}`,
        { name_as_listed: '競合更新ブース', detail_url: 'https://gamemarket.example/booth/raceu' },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('この開催回に同じ詳細ページの URL のブースがあります。')
    } finally {
      await env.DB.prepare('DROP TRIGGER race_booth_update').run()
    }
    const row = await env.DB.prepare('SELECT detail_url FROM booth WHERE id = ?')
      .bind(id)
      .first<{ detail_url: string | null }>()
    expect(row?.detail_url).toBeNull()
    expect(await logsOf(id)).toHaveLength(0)
  })

  it('統合済み・存在しない団体 → 400。選択肢に統合済みの団体は出ない', async () => {
    const form = await (await get(`/admin/editions/${editionId}/booths/new`, owner.cookie)).text()
    expect(form).toContain(`value="${org}"`)
    expect(form).not.toContain(`value="${mergedOrg}"`)
    for (const organizationId of [mergedOrg, 'nope']) {
      const res = await post(
        `/admin/editions/${editionId}/booths/new`,
        { name_as_listed: '団体エラーブース', organization_id: organizationId },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('団体が見つからないか、統合済みです。')
    }
    expect(await count('booth', 'name_as_listed = ?', '団体エラーブース')).toBe(0)
  })

  it.each<[string, Record<string, string>, string]>([
    ['出展者名が空', { name_as_listed: '' }, '出展者名を入力してください。'],
    ['出展者名が 201 文字', { name_as_listed: 'あ'.repeat(201) }, '出展者名は 200 文字以内'],
    [
      'ブース番号が 41 文字',
      { name_as_listed: '項目エラーブース', booth_no: 'a'.repeat(41) },
      'ブース番号は 40 文字以内',
    ],
    [
      '出展日が 41 文字',
      { name_as_listed: '項目エラーブース', days: 'あ'.repeat(41) },
      '出展日は 40 文字以内',
    ],
    [
      '詳細ページの URL が javascript:',
      { name_as_listed: '項目エラーブース', detail_url: 'javascript:alert(1)' },
      '詳細ページの URLは http:// か https:// で始まる URL',
    ],
  ])('%s → 400', async (_, form, message) => {
    const res = await post(`/admin/editions/${editionId}/booths/new`, form, owner.cookie)
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('role="alert"')
    expect(html).toContain(message)
    expect(await count('booth', 'name_as_listed = ?', '項目エラーブース')).toBe(0)
  })

  it('編集で change_log に update。無変更なら増えない。GET は値が埋まる', async () => {
    const id = await insertBooth(env, {
      editionId,
      nameAsListed: '編集ブース',
      boothNo: 'C-03',
      days: '土',
    })
    const html = await (await get(`/admin/booths/${id}`, owner.cookie)).text()
    expect(html).toContain('value="編集ブース"')
    expect(html).toContain('value="C-03"')
    expect(html).toContain('value="土"')
    const body = { name_as_listed: '編集ブース（改）', booth_no: 'C-04', days: '日' }
    const res = await post(`/admin/booths/${id}`, body, owner.cookie)
    expect(res.status).toBe(302)
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'booth', action: 'update' })
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      name_as_listed: '編集ブース',
      booth_no: 'C-03',
    })
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      name_as_listed: '編集ブース（改）',
      booth_no: 'C-04',
      days: '日',
      market_edition_id: editionId,
    })
    await post(`/admin/booths/${id}`, body, owner.cookie)
    expect(await logsOf(id)).toHaveLength(1)
  })
})

describe('頒布物', () => {
  let booth: string

  beforeAll(async () => {
    booth = await insertBooth(env, { editionId, nameAsListed: '頒布物のブース' })
  })

  it('追加すると change_log に create。ブースの編集ページに価格と作品が出る', async () => {
    const res = await post(
      `/admin/booths/${booth}/items`,
      { title_as_listed: '新作の謎', work_id: work, price_yen: '2500' },
      owner.cookie,
    )
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/booths/${booth}#items`)
    const row = await env.DB.prepare(
      'SELECT * FROM booth_item WHERE booth_id = ? AND title_as_listed = ?',
    )
      .bind(booth, '新作の謎')
      .first<{ id: string; work_id: string; price_yen: number }>()
    expect(row).toMatchObject({ work_id: work, price_yen: 2500 })
    const logs = await logsOf(row?.id ?? '')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      table_name: 'booth_item',
      action: 'create',
      actor_user_id: owner.userId,
    })
    const html = await (await get(`/admin/booths/${booth}`, owner.cookie)).text()
    expect(html).toContain('新作の謎 · ¥2,500 · 作品: 頒布する謎')
    expect(html).toContain(`action="/admin/booth-items/${row?.id}/delete"`)
  })

  it('価格は 0 と 1,000,000 が通り、-1・1,000,001・小数・文字は 400。空は NULL', async () => {
    for (const [price, expected] of [
      ['0', 0],
      ['1000000', 1000000],
      ['', null],
    ] as const) {
      const title = `価格境界 ${price || '空'}`
      const res = await post(
        `/admin/booths/${booth}/items`,
        { title_as_listed: title, price_yen: price },
        owner.cookie,
      )
      expect(res.status).toBe(302)
      const row = await env.DB.prepare('SELECT price_yen FROM booth_item WHERE title_as_listed = ?')
        .bind(title)
        .first<{ price_yen: number | null }>()
      expect(row?.price_yen).toBe(expected)
    }
    for (const [price, message] of [
      ['-1', '価格（円）は 0〜1000000 にしてください。'],
      ['1000001', '価格（円）は 0〜1000000 にしてください。'],
      ['1.5', '価格（円）は整数で入力してください。'],
      ['abc', '価格（円）は整数で入力してください。'],
    ]) {
      const res = await post(
        `/admin/booths/${booth}/items`,
        { title_as_listed: '価格エラー', price_yen: price },
        owner.cookie,
      )
      expect(res.status, price).toBe(400)
      const html = await res.text()
      expect(html).toContain('role="alert"')
      expect(html).toContain(message)
    }
    expect(await count('booth_item', 'title_as_listed = ?', '価格エラー')).toBe(0)
  })

  it('統合済み・存在しない作品 → 400。選択肢に統合済みの作品は出ない', async () => {
    const html = await (await get(`/admin/booths/${booth}`, owner.cookie)).text()
    expect(html).toContain(`value="${work}"`)
    expect(html).toContain('頒布する謎 · 出展する団体')
    expect(html).not.toContain(`value="${mergedWork}"`)
    for (const workId of [mergedWork, 'nope']) {
      const res = await post(
        `/admin/booths/${booth}/items`,
        { title_as_listed: '作品エラー', work_id: workId },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('作品が見つからないか、統合済みです。')
    }
    expect(await count('booth_item', 'title_as_listed = ?', '作品エラー')).toBe(0)
  })

  it('頒布物の名前が空・201 文字 → 400', async () => {
    const empty = await post(`/admin/booths/${booth}/items`, { title_as_listed: '' }, owner.cookie)
    expect(empty.status).toBe(400)
    expect(await empty.text()).toContain('頒布物の名前を入力してください。')
    const long = await post(
      `/admin/booths/${booth}/items`,
      { title_as_listed: 'あ'.repeat(201) },
      owner.cookie,
    )
    expect(long.status).toBe(400)
    expect(await long.text()).toContain('頒布物の名前は 200 文字以内')
  })

  it('削除すると行が消え change_log に delete', async () => {
    const item = await insertBoothItem(env, { boothId: booth, titleAsListed: '消す頒布物' })
    const res = await post(`/admin/booth-items/${item}/delete`, {}, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/booths/${booth}#items`)
    expect(await count('booth_item', 'id = ?', item)).toBe(0)
    const logs = await logsOf(item)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'booth_item', action: 'delete', after_json: null })
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      title_as_listed: '消す頒布物',
      booth_id: booth,
    })
  })
})

describe('ブースの削除', () => {
  it('確認ページに頒布物の件数。チェックが無ければ 400 で消えない', async () => {
    const booth = await insertBooth(env, { editionId, nameAsListed: '確認するブース' })
    await insertBoothItem(env, { boothId: booth, titleAsListed: '確認する頒布物' })
    const page = await get(`/admin/booths/${booth}/delete`, owner.cookie)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('確認するブース')
    expect(html).toContain('消えるもの: ブース、頒布物 1 件')
    expect(html).toContain('元に戻せません。')
    const res = await post(`/admin/booths/${booth}/delete`, {}, owner.cookie)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('「確認しました」にチェックしてください。')
    expect(await count('booth', 'id = ?', booth)).toBe(1)
    expect(await count('booth_item', 'booth_id = ?', booth)).toBe(1)
  })

  it('頒布物ごと消え、ブースと頒布物ごとに change_log の delete。開催回の一覧からも消える', async () => {
    const booth = await insertBooth(env, {
      editionId,
      nameAsListed: '消すブース',
      detailUrl: 'https://gamemarket.example/booth/del',
    })
    const i1 = await insertBoothItem(env, { boothId: booth, titleAsListed: '消す1', workId: work })
    const i2 = await insertBoothItem(env, { boothId: booth, titleAsListed: '消す2' })
    const res = await post(`/admin/booths/${booth}/delete`, { confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/editions/${editionId}`)
    expect(await count('booth', 'id = ?', booth)).toBe(0)
    expect(await count('booth_item', 'booth_id = ?', booth)).toBe(0)
    const logs = await logsOf(booth)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'booth', action: 'delete', after_json: null })
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      name_as_listed: '消すブース',
      detail_url: 'https://gamemarket.example/booth/del',
    })
    for (const i of [i1, i2]) {
      const l = await logsOf(i)
      expect(l).toHaveLength(1)
      expect(l[0]).toMatchObject({ table_name: 'booth_item', action: 'delete' })
    }
    const edition = await (await get(`/admin/editions/${editionId}`, owner.cookie)).text()
    expect(edition).not.toContain(`/admin/booths/${booth}"`)
    // 同じ URL のブースを作り直せる
    const again = await post(
      `/admin/editions/${editionId}/booths/new`,
      { name_as_listed: '作り直したブース', detail_url: 'https://gamemarket.example/booth/del' },
      owner.cookie,
    )
    expect(again.status).toBe(302)
  })
})

describe('ブースが消えた後の頒布物の追加', () => {
  it('確かめた後にブースが消えて外部キー違反になったら 404 で書かない', async () => {
    const booth = await insertBooth(env, { editionId, nameAsListed: '消えるブース' })
    // 頒布物の INSERT の直前にブースを消して競合を再現する（batch ごと巻き戻る）
    await env.DB.prepare(
      `CREATE TRIGGER race_booth_item BEFORE INSERT ON booth_item WHEN NEW.booth_id = '${booth}'
       BEGIN DELETE FROM booth WHERE id = NEW.booth_id; END`,
    ).run()
    try {
      const res = await post(
        `/admin/booths/${booth}/items`,
        { title_as_listed: '行き場の無い頒布物' },
        owner.cookie,
      )
      expect(res.status).toBe(404)
    } finally {
      await env.DB.prepare('DROP TRIGGER race_booth_item').run()
    }
    expect(await count('booth_item', 'title_as_listed = ?', '行き場の無い頒布物')).toBe(0)
  })
})

// 描画されたフォームの送信先に POST する（ルートの文字列を直接書かず、画面から送れることを確かめる）
describe('フォームの送信先', () => {
  // ページの POST フォーム（送信先と中身）
  const formsOf = (html: string) =>
    [...html.matchAll(/<form method="post" action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)].map(
      (m) => ({ action: m[1], body: m[2] }),
    )

  // name の入力を持つ POST フォームがちょうど 1 つ。その action
  const actionWith = (html: string, name: string): string => {
    const found = formsOf(html).filter((f) => f.body.includes(`name="${name}"`))
    expect(found).toHaveLength(1)
    return found[0].action
  }

  const pageOf = async (path: string) => {
    const res = await get(path, owner.cookie)
    expect(res.status).toBe(200)
    return res.text()
  }

  it('ブースの作成フォームから作れる（最初の表示・検証エラー後の再表示の両方）', async () => {
    const e = await insertEdition(env, { marketId, label: '送信先ブースの回' })
    // 開催回の編集ページの「＋ ブースを追加」から作成フォームを開く
    const link = /href="([^"]*\/booths\/new)"/.exec(await pageOf(`/admin/editions/${e}`))
    expect(link?.[1]).toBe(`/admin/editions/${e}/booths/new`)
    const action = actionWith(await pageOf(link?.[1] ?? ''), 'name_as_listed')
    const first = await post(action, { name_as_listed: '送信先ブース 1' }, owner.cookie)
    expect(first.status).toBe(302)
    expect(
      await count('booth', 'market_edition_id = ? AND name_as_listed = ?', e, '送信先ブース 1'),
    ).toBe(1)

    const invalid = await post(action, { name_as_listed: '' }, owner.cookie)
    expect(invalid.status).toBe(400)
    const retry = actionWith(await invalid.text(), 'name_as_listed')
    const second = await post(retry, { name_as_listed: '送信先ブース 2' }, owner.cookie)
    expect(second.status).toBe(302)
    expect(
      await count('booth', 'market_edition_id = ? AND name_as_listed = ?', e, '送信先ブース 2'),
    ).toBe(1)
  })

  it('ブースの編集フォームから更新できる', async () => {
    const id = await insertBooth(env, { editionId, nameAsListed: '送信先の更新ブース' })
    await insertBoothItem(env, { boothId: id, titleAsListed: '送信先の既存頒布物' })
    const action = actionWith(await pageOf(`/admin/booths/${id}`), 'name_as_listed')
    const res = await post(action, { name_as_listed: '送信先の更新ブース（改）' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/booths/${id}?saved=1`)
    expect(
      await count('booth', 'id = ? AND name_as_listed = ?', id, '送信先の更新ブース（改）'),
    ).toBe(1)
  })

  it('ブースの編集を 400 で再表示したあとのフォームから更新できる', async () => {
    const id = await insertBooth(env, { editionId, nameAsListed: '送信先の再送ブース' })
    const action = actionWith(await pageOf(`/admin/booths/${id}`), 'name_as_listed')
    const invalid = await post(action, { name_as_listed: '' }, owner.cookie)
    expect(invalid.status).toBe(400)
    const retry = actionWith(await invalid.text(), 'name_as_listed')
    const res = await post(retry, { name_as_listed: '送信先の再送ブース（改）' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(
      await count('booth', 'id = ? AND name_as_listed = ?', id, '送信先の再送ブース（改）'),
    ).toBe(1)
  })

  it('頒布物の追加フォームから足せて、その削除ボタンから消せる', async () => {
    const id = await insertBooth(env, { editionId, nameAsListed: '送信先の頒布物ブース' })
    const action = actionWith(await pageOf(`/admin/booths/${id}`), 'title_as_listed')
    const res = await post(action, { title_as_listed: '送信先の頒布物' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/booths/${id}#items`)
    expect(
      await count('booth_item', 'booth_id = ? AND title_as_listed = ?', id, '送信先の頒布物'),
    ).toBe(1)
    const del = formsOf(await pageOf(`/admin/booths/${id}`)).filter((f) =>
      f.action.includes('/booth-items/'),
    )
    expect(del).toHaveLength(1)
    const res2 = await post(del[0].action, {}, owner.cookie)
    expect(res2.status).toBe(302)
    expect(res2.headers.get('location')).toBe(`/admin/booths/${id}#items`)
    expect(await count('booth_item', 'booth_id = ?', id)).toBe(0)
  })

  it('ブースの削除の確認フォームから消せる', async () => {
    const id = await insertBooth(env, { editionId, nameAsListed: '送信先の削除ブース' })
    // 編集ページの「削除へ進む」から確認ページを開く
    const link = /href="([^"]*\/delete)"/.exec(await pageOf(`/admin/booths/${id}`))
    expect(link?.[1]).toBe(`/admin/booths/${id}/delete`)
    const action = actionWith(await pageOf(link?.[1] ?? ''), 'confirm')
    const res = await post(action, { confirm: 'yes' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await count('booth', 'id = ?', id)).toBe(0)
  })
})
