import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../src/db/client'
import { countingD1 } from '../src/db/d1-count'
import { scopedTo } from '../src/db/scoped'
import { createToken } from '../src/db/tokens'
import app from '../src/index'
import { todayJst } from '../src/lib/time'
import { loginAs, ORIGIN } from './helpers/auth'
import { insertEdition, insertMarket, insertOrg, insertWork } from './helpers/master'
import { insertAttempt } from './helpers/records'

const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers }, env)
const getAs = (path: string, cookie: string) => get(path, { Cookie: cookie })
const html = async (path: string, cookie: string) => (await getAs(path, cookie)).text()

const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...headers,
      },
      body: new URLSearchParams(body).toString(),
    },
    env,
  )
const postAs = (path: string, cookie: string, body: Record<string, string> = {}) =>
  post(path, body, { Cookie: cookie })

// 描画された HTML の <form method="post" action="…"> の action
const formActions = (h: string): string[] =>
  [...h.matchAll(/<form method="post" action="([^"]*)"/g)].map((m) => m[1].replaceAll('&amp;', '&'))

// 見出しの節（<h2>見出し</h2> から次の .sect まで）
const section = (h: string, title: string): string | null => {
  const i = h.indexOf(`<h2>${title}</h2>`)
  if (i < 0) return null
  const j = h.indexOf('<div class="sect">', i)
  return h.slice(i, j < 0 ? undefined : j)
}

const visitRows = async (userId: string) =>
  (
    await env.DB.prepare(
      'SELECT id, market_edition_id, visited_on, memo FROM market_visit WHERE user_id = ? ORDER BY visited_on',
    )
      .bind(userId)
      .all<{ id: string; market_edition_id: string; visited_on: string; memo: string | null }>()
  ).results

const addDay = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

// 開催回ページから来場フォームの action を読み、そこへ POST する
const addVisitViaForm = async (cookie: string, editionId: string, body: Record<string, string>) => {
  const h = await html(`/markets/${editionId}`, cookie)
  const action = formActions(h).find((a) => a.endsWith('/visits'))
  expect(action).toBe(`/markets/${editionId}/visits`)
  return postAs(action as string, cookie, body)
}

const ids: Record<string, string> = {}

beforeAll(async () => {
  ids.gm = await insertMarket(env, { name: '来場テストマーケット' })
  ids.ed = await insertEdition(env, {
    marketId: ids.gm,
    label: '2026春',
    startOn: '2026-05-16',
    endOn: '2026-05-17',
  })
  ids.ed2 = await insertEdition(env, { marketId: ids.gm, label: '2025秋', startOn: '2025-11-15' })
})

describe('未ログイン', () => {
  it('/markets と開催回のページに来場の節・印を出さず、Cache-Control も付けない', async () => {
    for (const path of ['/markets', `/markets/${ids.ed}`]) {
      const res = await get(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('Cache-Control'), path).toBeNull()
      const h = await res.text()
      expect(h).not.toContain('<h2>来場</h2>')
      expect(h).not.toContain('行った')
      expect(formActions(h).filter((a) => a.includes('/visits'))).toEqual([])
    }
  })

  it('クエリ数は増えない（/markets 1、開催回 3）', async () => {
    for (const [path, calls] of [
      ['/markets', 1],
      [`/markets/${ids.ed}`, 3],
    ] as const) {
      const c = countingD1(env.DB)
      const res = await app.request(path, {}, { ...env, DB: c.db })
      expect(res.status).toBe(200)
      expect(c.n.calls, path).toBe(calls)
    }
  })

  it('来場の追加・削除の POST は 401（requireUser）、行は書かない・消えない', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-anon-owner' })
    await postAs(`/markets/${ids.ed}/visits`, cookie, { visited_on: '2026-05-16' })
    const [row] = await visitRows(userId)
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM market_visit').first<{
      n: number
    }>()
    const add = await post(`/markets/${ids.ed}/visits`, { visited_on: '2026-05-17' })
    expect(add.status).toBe(401)
    const del = await post(`/markets/${ids.ed}/visits/${row.id}/delete`, {})
    expect(del.status).toBe(401)
    const after = await env.DB.prepare('SELECT COUNT(*) AS n FROM market_visit').first<{
      n: number
    }>()
    expect(after?.n).toBe(before?.n)
    expect(await visitRows(userId)).toHaveLength(1)
  })
})

describe('来場の追加と削除（描画されたフォームの action に POST）', () => {
  it('追加 → 開催回のページに出る → /markets に「行った」→ 削除で消える', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-flow' })
    const res = await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-16', memo: '両日券' })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/markets/${ids.ed}`)
    const rows = await visitRows(userId)
    expect(rows).toEqual([
      { id: rows[0].id, market_edition_id: ids.ed, visited_on: '2026-05-16', memo: '両日券' },
    ])

    const page = await getAs(`/markets/${ids.ed}`, cookie)
    expect(page.headers.get('Cache-Control')).toBe('private, no-store')
    const visits = section(await page.text(), '来場') ?? ''
    expect(visits).toContain('2026-05-16')
    expect(visits).toContain('両日券')

    const list = await getAs('/markets', cookie)
    expect(list.headers.get('Cache-Control')).toBe('private, no-store')
    const lh = await list.text()
    const row = (id: string) => {
      const i = lh.indexOf(`href="/markets/${id}"`)
      return lh.slice(i, lh.indexOf('</a>', i))
    }
    expect(row(ids.ed)).toContain('<span class="mark">行った</span>')
    expect(row(ids.ed2)).not.toContain('行った')

    // 削除フォームの action を読んで POST
    const h = await html(`/markets/${ids.ed}`, cookie)
    const del = formActions(h).find((a) => a.endsWith('/delete'))
    expect(del).toBe(`/markets/${ids.ed}/visits/${rows[0].id}/delete`)
    const d = await postAs(del as string, cookie)
    expect(d.status).toBe(302)
    expect(d.headers.get('location')).toBe(`/markets/${ids.ed}`)
    expect(await visitRows(userId)).toEqual([])
    expect(await html('/markets', cookie)).not.toContain('行った')
  })

  it('来場日の既定は今日（JST）', async () => {
    const { cookie } = await loginAs(env, { subject: 'mv-default' })
    const h = await html(`/markets/${ids.ed}`, cookie)
    expect(h).toContain(`name="visited_on" value="${todayJst()}"`)
  })

  it('同じ日の二重登録はフォームエラー（400）、行は 1 つ。別の日・別の開催回なら可', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-dup' })
    expect((await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-16' })).status).toBe(302)
    const dup = await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-16', memo: 'x' })
    expect(dup.status).toBe(400)
    const h = await dup.text()
    expect(h).toContain('その日は記録済みです。')
    expect(h).toContain('<h2>ブース</h2>')
    expect((await visitRows(userId)).length).toBe(1)
    expect((await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-17' })).status).toBe(302)
    expect((await addVisitViaForm(cookie, ids.ed2, { visited_on: '2026-05-16' })).status).toBe(302)
    expect((await visitRows(userId)).length).toBe(3)
  })

  it('確かめた後の二重登録（UNIQUE 違反）は false で、例外にしない', async () => {
    const { userId } = await loginAs(env, { subject: 'mv-race' })
    const own = scopedTo(createDb(env.DB), userId).own()
    expect(await own.addMarketVisit(ids.ed, { visitedOn: '2026-05-16', memo: null })).toBe(true)
    expect(await own.addMarketVisit(ids.ed, { visitedOn: '2026-05-16', memo: null })).toBe(false)
    expect((await visitRows(userId)).length).toBe(1)
  })

  it.each<[string, string, Record<string, string>, string]>([
    ['空', 'empty', { visited_on: '' }, '来場日を入力してください。'],
    ['形式違い', 'format', { visited_on: '2026/05/16' }, '来場日は YYYY-MM-DD'],
    ['実在しない日', 'nodate', { visited_on: '2026-02-30' }, '来場日は YYYY-MM-DD'],
    ['未来', 'future', { visited_on: addDay(todayJst(), 1) }, '来場日に未来の日付は使えません。'],
    [
      '2000 年より前',
      'old',
      { visited_on: '1999-12-31' },
      '来場日は 2000-01-01 以降にしてください。',
    ],
    ['0001 年', 'year1', { visited_on: '0001-01-01' }, '来場日は 2000-01-01 以降にしてください。'],
    [
      'メモ 501 字',
      'memo',
      { visited_on: '2026-05-16', memo: 'あ'.repeat(501) },
      'メモは 500 文字以内',
    ],
  ])('%s は 400 で書かない', async (_, subject, body, message) => {
    const { cookie, userId } = await loginAs(env, { subject: `mv-invalid-${subject}` })
    const res = await addVisitViaForm(cookie, ids.ed, body)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain(message)
    expect(await visitRows(userId)).toEqual([])
  })

  it('今日・開催回の期間の外の日（過去）は可、メモ 500 字は可', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-valid' })
    for (const body of [
      { visited_on: todayJst(), memo: '' },
      { visited_on: '2020-01-01', memo: 'あ'.repeat(500) },
      { visited_on: '2000-01-01', memo: '' },
    ]) {
      expect((await addVisitViaForm(cookie, ids.ed, body)).status).toBe(302)
    }
    expect((await visitRows(userId)).length).toBe(3)
  })

  it('1 つの開催回に 10 件まで。11 件目はフォームエラーで書かない。別の開催回なら可', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-limit' })
    for (let i = 1; i <= 10; i++) {
      const d = `2026-01-${String(i).padStart(2, '0')}`
      expect((await postAs(`/markets/${ids.ed}/visits`, cookie, { visited_on: d })).status).toBe(
        302,
      )
    }
    const res = await postAs(`/markets/${ids.ed}/visits`, cookie, { visited_on: '2026-01-11' })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('この開催回の来場は 10 件までです。')
    expect((await visitRows(userId)).length).toBe(10)
    expect(
      (await postAs(`/markets/${ids.ed2}/visits`, cookie, { visited_on: '2026-01-11' })).status,
    ).toBe(302)
  })

  it('確かめた後の UNIQUE 違反（trigger で先に同じ日を入れる）もルート経由で 400、行は増えない', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-race-route' })
    await env.DB.prepare(
      `CREATE TRIGGER mv_race BEFORE INSERT ON market_visit WHEN NEW.memo = 'race'
       BEGIN
         INSERT INTO market_visit (id, user_id, market_edition_id, visited_on)
         VALUES (NEW.id || '-dup', NEW.user_id, NEW.market_edition_id, NEW.visited_on);
       END`,
    ).run()
    try {
      const res = await postAs(`/markets/${ids.ed}/visits`, cookie, {
        visited_on: '2026-05-16',
        memo: 'race',
      })
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('その日は記録済みです。')
    } finally {
      await env.DB.prepare('DROP TRIGGER mv_race').run()
    }
    expect(await visitRows(userId)).toEqual([])
  })

  it('メモは HTML エスケープして文字として出し、改行はそのまま（pre-wrap）', async () => {
    const { cookie } = await loginAs(env, { subject: 'mv-escape' })
    const memo = '<script>alert(1)</script>\n2 行目'
    expect(
      (await postAs(`/markets/${ids.ed}/visits`, cookie, { visited_on: '2026-05-16', memo }))
        .status,
    ).toBe(302)
    const visits = section(await html(`/markets/${ids.ed}`, cookie), '来場') ?? ''
    expect(visits).not.toContain('<script>alert(1)</script>')
    expect(visits).toContain('&lt;script&gt;alert(1)&lt;/script&gt;\n2 行目')
    expect(visits).toContain('white-space:pre-wrap')
  })

  it('無い開催回への追加は 404', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-noedition' })
    const res = await postAs('/markets/no-such-edition/visits', cookie, {
      visited_on: '2026-05-16',
    })
    expect(res.status).toBe(404)
    expect(await visitRows(userId)).toEqual([])
  })
})

describe('他人の来場', () => {
  const memo = '他人には見せない来場メモ'
  let a: { cookie: string; userId: string }
  let b: { cookie: string; userId: string }
  let aVisitId = ''

  beforeAll(async () => {
    a = await loginAs(env, { subject: 'mv-a' })
    b = await loginAs(env, { subject: 'mv-b' })
    // A と B はフレンド
    const [lo, hi] = a.userId < b.userId ? [a.userId, b.userId] : [b.userId, a.userId]
    await env.DB.prepare('INSERT INTO friendship (user_lo, user_hi, created_at) VALUES (?, ?, ?)')
      .bind(lo, hi, new Date().toISOString())
      .run()
    const w = await insertWork(env, { title: '来場テストの作品', kind: 'hall' })
    await insertAttempt(env, { userId: a.userId, workId: w, status: 'cleared' })
    expect(
      (await addVisitViaForm(a.cookie, ids.ed, { visited_on: '2026-05-16', memo })).status,
    ).toBe(302)
    aVisitId = (await visitRows(a.userId))[0].id
  })

  it('他人の visit id の削除は 404 で行が残る。別の開催回の URL でも 404', async () => {
    const res = await postAs(`/markets/${ids.ed}/visits/${aVisitId}/delete`, b.cookie)
    expect(res.status).toBe(404)
    const own = await postAs(`/markets/${ids.ed2}/visits/${aVisitId}/delete`, a.cookie)
    expect(own.status).toBe(404)
    expect((await postAs(`/markets/${ids.ed}/visits/no-such/delete`, a.cookie)).status).toBe(404)
    expect((await visitRows(a.userId)).map((r) => r.id)).toEqual([aVisitId])
  })

  it('B の画面（/markets・開催回・ふりかえり・フレンドのページ）に A の来場が出ない', async () => {
    const list = await html('/markets', b.cookie)
    expect(list).not.toContain('行った')
    const ed = await html(`/markets/${ids.ed}`, b.cookie)
    expect(ed).not.toContain(memo)
    expect(section(ed, '来場')).not.toContain('2026-05-16')
    expect(formActions(ed).some((x) => x.includes(aVisitId))).toBe(false)
    const friend = await html(`/friends/${a.userId}`, b.cookie)
    expect(friend).not.toContain(memo)
    expect(friend).not.toContain('来場テストマーケット')
  })

  it('ふりかえりの件数は本人の分だけ', async () => {
    expect(section(await html('/stats?view=all', a.cookie), '出店イベント')).toContain(
      '来場したイベント 1 回',
    )
    expect(section(await html('/stats?view=all', b.cookie), '出店イベント')).toContain(
      '来場したイベント 0 回',
    )
    // ふりかえり以外には出さない
    for (const v of ['visit', 'done']) {
      expect(await html(`/stats?view=${v}`, a.cookie)).not.toContain('来場したイベント')
    }
  })

  it('エクスポート（JSON / CSV）は本人の分だけ', async () => {
    const aJson = JSON.parse(await html('/settings/export/data.json?part=1', a.cookie))
    expect(aJson.market_visits).toEqual([
      {
        id: aVisitId,
        market_edition: { id: ids.ed, label: '2026春', market: '来場テストマーケット' },
        visited_on: '2026-05-16',
        memo,
      },
    ])
    const bJson = JSON.parse(await html('/settings/export/data.json?part=1', b.cookie))
    expect(bJson.market_visits).toEqual([])
    expect(JSON.stringify(bJson)).not.toContain(memo)

    const aCsv = await html('/settings/export/market-visits.csv', a.cookie)
    expect(aCsv).toContain(aVisitId)
    expect(aCsv).toContain(memo)
    const bCsv = await html('/settings/export/market-visits.csv', b.cookie)
    // res.text() は BOM を外す
    expect(bCsv).toBe('id,market_edition_id,market_name,edition_label,visited_on,memo\r\n')
    for (const path of [
      '/settings/export/attempts.csv?part=1',
      '/settings/export/sessions.csv?part=1',
    ]) {
      expect(await html(path, b.cookie)).not.toContain(memo)
    }
  })

  it('オーナーの管理画面（開催回の編集）にも出ない', async () => {
    const owner = await loginAs(env, { subject: 'mv-owner', owner: true })
    const res = await getAs(`/admin/editions/${ids.ed}`, owner.cookie)
    expect(res.status).toBe(200)
    const h = await res.text()
    expect(h).not.toContain(memo)
    expect(h).not.toContain(aVisitId)
  })

  it('agent 用 API の応答に来場が無い', async () => {
    const { token } = await createToken(createDb(env.DB), 'markets-visit', 90)
    const auth = { Authorization: `Bearer ${token}` }
    const org = await insertOrg(env, { name: '来場テストの団体' })
    for (const path of [
      `/api/agent/rows/organization/${org}`,
      '/api/agent/index/organization',
      '/api/agent/index/work',
      '/api/agent/schema',
    ]) {
      const res = await get(path, auth)
      expect(res.status, path).toBe(200)
      const body = await res.text()
      expect(body, path).not.toMatch(/visit/i)
      expect(body, path).not.toContain(memo)
    }
    expect((await get(`/api/agent/rows/market_visit/${aVisitId}`, auth)).status).not.toBe(200)
  })
})

describe('エクスポート', () => {
  it('market-visits.csv: BOM・列・数式対策・ヘッダ。エクスポート画面のリンクからたどれる', async () => {
    const { cookie } = await loginAs(env, { subject: 'mv-export' })
    expect(
      (await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-17', memo: '=1+1' })).status,
    ).toBe(302)
    expect(
      (await addVisitViaForm(cookie, ids.ed2, { visited_on: '2025-11-15', memo: 'a,"b"' })).status,
    ).toBe(302)
    const page = await html('/settings/export', cookie)
    const href = [...page.matchAll(/href="([^"]*market-visits[^"]*)"/g)].map((m) => m[1])
    expect(href).toEqual(['/settings/export/market-visits.csv'])
    const res = await getAs(href[0], cookie)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex')
    expect(res.headers.get('Content-Disposition')).toBe(
      `attachment; filename="nazo-market-visits-${todayJst().replaceAll('-', '')}-p1.csv"`,
    )
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    // TextDecoder は BOM を外す
    const lines = new TextDecoder().decode(bytes).split('\r\n')
    expect(lines[0]).toBe('id,market_edition_id,market_name,edition_label,visited_on,memo')
    // visited_on の古い順
    expect(lines[1]).toMatch(
      new RegExp(`^[0-9A-Z]+,${ids.ed2},来場テストマーケット,2025秋,2025-11-15,"a,""b"""$`),
    )
    expect(lines[2]).toMatch(
      new RegExp(`^[0-9A-Z]+,${ids.ed},来場テストマーケット,2026春,2026-05-17,'=1\\+1$`),
    )
    expect(lines[3]).toBe('')
  })

  it('JSON の market_visits は part 1 だけ', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-export-parts' })
    const w = await insertWork(env, { title: '来場テストの分割' })
    const stmts = Array.from({ length: 501 }, (_, i) =>
      env.DB.prepare(
        "INSERT INTO attempt (id, user_id, work_id, status, attempt_no, created_at, updated_at) VALUES (?1, ?2, ?3, 'cleared', ?4, ?5, ?5)",
      ).bind(`mvp-${String(i).padStart(4, '0')}`, userId, w, i + 1, new Date().toISOString()),
    )
    await env.DB.batch(stmts)
    expect((await addVisitViaForm(cookie, ids.ed, { visited_on: '2026-05-16' })).status).toBe(302)
    const p1 = JSON.parse(await html('/settings/export/data.json?part=1', cookie))
    expect(p1.parts).toBe(2)
    expect(p1.market_visits).toHaveLength(1)
    const p2 = JSON.parse(await html('/settings/export/data.json?part=2', cookie))
    expect('market_visits' in p2).toBe(false)
  })
})

describe('認可', () => {
  it('Authorization: Bearer 付きは 403（来場の追加・削除・CSV）', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-bearer' })
    const auth = { Authorization: 'Bearer nazo_x', Cookie: cookie }
    expect(
      (await post(`/markets/${ids.ed}/visits`, { visited_on: '2026-05-16' }, auth)).status,
    ).toBe(403)
    expect((await post(`/markets/${ids.ed}/visits/x/delete`, {}, auth)).status).toBe(403)
    expect((await get('/settings/export/market-visits.csv', auth)).status).toBe(403)
    expect(await visitRows(userId)).toEqual([])
  })
})

describe('数え方・クエリ数・CSRF', () => {
  it('「来場したイベント n 回」は来場のある開催回の数（同じ開催回に 2 日でも 1 回）', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-count' })
    for (const [ed, d] of [
      [ids.ed, '2026-05-16'],
      [ids.ed, '2026-05-17'],
      [ids.ed2, '2025-11-15'],
    ]) {
      expect((await postAs(`/markets/${ed}/visits`, cookie, { visited_on: d })).status).toBe(302)
    }
    expect((await visitRows(userId)).length).toBe(3)
    expect(await scopedTo(createDb(env.DB), userId).own().marketVisitCount()).toBe(2)
    expect(section(await html('/stats?view=all', cookie), '出店イベント')).toContain(
      '来場したイベント 2 回',
    )
  })

  it('ログイン中のクエリ数（/markets・開催回のページ・来場の追加の成功）', async () => {
    const { cookie } = await loginAs(env, { subject: 'mv-calls' })
    const count = async (path: string, init: RequestInit = {}) => {
      const c = countingD1(env.DB)
      const res = await app.request(path, init, { ...env, DB: c.db })
      return { status: res.status, calls: c.n.calls }
    }
    expect(await count('/markets', { headers: { Cookie: cookie } })).toEqual({
      status: 200,
      calls: 3,
    })
    expect(await count(`/markets/${ids.ed}`, { headers: { Cookie: cookie } })).toEqual({
      status: 200,
      calls: 5,
    })
    expect(
      await count(`/markets/${ids.ed}/visits`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: cookie,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ visited_on: '2026-05-16' }).toString(),
      }),
    ).toEqual({ status: 302, calls: 4 })
  })

  it('Origin 無し・別 Origin の POST は 403 で、行は増えない・消えない', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'mv-csrf' })
    expect(
      (await postAs(`/markets/${ids.ed}/visits`, cookie, { visited_on: '2026-05-16' })).status,
    ).toBe(302)
    const [row] = await visitRows(userId)
    const raw = (path: string, origin: string | null, body: Record<string, string>) =>
      app.request(
        path,
        {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/x-www-form-urlencoded',
            ...(origin ? { Origin: origin } : {}),
          },
          body: new URLSearchParams(body).toString(),
        },
        env,
      )
    for (const origin of [null, 'https://evil.example']) {
      const add = await raw(`/markets/${ids.ed}/visits`, origin, { visited_on: '2026-05-17' })
      expect(add.status, String(origin)).toBe(403)
      const del = await raw(`/markets/${ids.ed}/visits/${row.id}/delete`, origin, {})
      expect(del.status, String(origin)).toBe(403)
    }
    expect((await visitRows(userId)).map((r) => r.id)).toEqual([row.id])
  })
})
