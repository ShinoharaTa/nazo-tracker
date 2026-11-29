import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../src/db/client'
import { createToken } from '../src/db/tokens'
import app from '../src/index'
import { ulid } from '../src/lib/id'
import { loginAs, ORIGIN } from './helpers/auth'
import {
  insertBooth,
  insertBoothItem,
  insertEdition,
  insertMarket,
  insertOrg,
  insertRun,
  insertShop,
  insertVenue,
  insertWork,
} from './helpers/master'

// 未ログインで GET する（出店のページは公開）
const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers }, env)
const html = async (path: string) => (await get(path)).text()

// 描画された HTML の href（自サイトの相対パスだけ）
const hrefs = (h: string): string[] =>
  [...h.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll('&amp;', '&'))
const hrefsTo = (h: string, prefix: string) => hrefs(h).filter((u) => u.startsWith(prefix))

// 見出しの節（<h2>見出し</h2> から次の .sect まで）
const section = (h: string, title: string): string | null => {
  const i = h.indexOf(`<h2>${title}</h2>`)
  if (i < 0) return null
  const j = h.indexOf('<div class="sect">', i)
  return h.slice(i, j < 0 ? undefined : j)
}

const cardsOf = (h: string) => h.split('<h2>ブース</h2>')[1] ?? ''

const ids: Record<string, string> = {}

beforeAll(async () => {
  ids.venue = await insertVenue(env, { name: 'ビッグサイト', prefecture: '東京都' })
  ids.gm = await insertMarket(env, { name: 'ゲームマーケット', siteUrl: 'https://gamemarket.jp/' })
  ids.nm = await insertMarket(env, { name: 'ナゾトキマーケット' })
  // 開催回の無いマーケットは /markets に出ない
  ids.empty = await insertMarket(env, { name: '開催回なしマーケット' })
  ids.gmOld = await insertEdition(env, {
    marketId: ids.gm,
    label: '2025秋',
    startOn: '2025-11-15',
    endOn: '2025-11-16',
  })
  ids.gmNew = await insertEdition(env, {
    marketId: ids.gm,
    label: '2026春',
    startOn: '2026-05-16',
    endOn: '2026-05-17',
    venueId: ids.venue,
    escapeIdUrl: 'https://escape.id/gm-org/e-gm2026s/',
    sourceUrl: 'https://gamemarket.jp/booth?target_gm=2026a',
    externalKey: '2026a',
  })
  ids.gmUndated = await insertEdition(env, { marketId: ids.gm, label: '日付未定回' })
  ids.nmEd = await insertEdition(env, { marketId: ids.nm, label: '第3回', startOn: '2026-03-01' })

  ids.org = await insertOrg(env, { name: '出店する団体' })
  ids.orgA = await insertOrg(env, { name: '統合される団体' })
  ids.orgB = await insertOrg(env, { name: '統合先の団体' })
  ids.orgMergedDirect = await insertOrg(env, { name: '統合済み団体', mergedIntoId: ids.orgB })
  ids.work = await insertWork(env, { title: '頒布される謎', kind: 'takeaway', orgId: ids.org })
  ids.workB = await insertWork(env, { title: '統合先の作品' })
  ids.workMerged = await insertWork(env, { title: '統合済み作品', mergedIntoId: ids.workB })

  // 2026春のブース。並びは booth_no 昇順（NULL は最後）、同じ番号は名前の昇順
  ids.bNoNum = await insertBooth(env, { editionId: ids.gmNew, nameAsListed: 'あ番号なし' })
  ids.bA10 = await insertBooth(env, {
    editionId: ids.gmNew,
    nameAsListed: 'かブース',
    boothNo: 'A-10',
  })
  ids.bA02b = await insertBooth(env, {
    editionId: ids.gmNew,
    nameAsListed: 'さブース',
    boothNo: 'A-02',
  })
  ids.bA02a = await insertBooth(env, {
    editionId: ids.gmNew,
    nameAsListed: 'いブース',
    boothNo: 'A-02',
    organizationId: ids.org,
    detailUrl: 'https://gamemarket.jp/booth/101',
    days: '両日',
  })
  ids.bMergedOrg = await insertBooth(env, {
    editionId: ids.gmNew,
    nameAsListed: '統合済み団体のブース',
    boothNo: 'B-01',
    organizationId: ids.orgMergedDirect,
  })
  ids.bBadUrl = await insertBooth(env, {
    editionId: ids.gmNew,
    nameAsListed: 'URL が変なブース',
    boothNo: 'B-02',
    detailUrl: 'javascript:alert(1)',
  })
  await insertBoothItem(env, {
    boothId: ids.bA02a,
    titleAsListed: '頒布される謎（掲載名）',
    workId: ids.work,
    priceYen: 2500,
  })
  await insertBoothItem(env, { boothId: ids.bA02a, titleAsListed: '作品未登録の頒布物' })
  await insertBoothItem(env, {
    boothId: ids.bMergedOrg,
    titleAsListed: '統合済み作品（掲載名）',
    workId: ids.workMerged,
  })

  // 作品の販路: 販売の回 2 件と頒布物 2 件（2025秋・ナゾトキ第3回）
  ids.shop = await insertShop(env, {
    name: 'オンライン通販',
    kind: 'official_store',
    url: 'https://shop.example/',
  })
  ids.shopBad = await insertShop(env, { name: '変なURLの店', kind: 'other', url: 'ftp://x' })
  ids.sale2026 = await insertRun(env, {
    workId: ids.work,
    channel: 'sale',
    shopId: ids.shop,
    startOn: '2026-06-01',
  })
  ids.sale2024 = await insertRun(env, {
    workId: ids.work,
    channel: 'sale',
    shopId: ids.shopBad,
    startOn: '2024-12-01',
    endOn: '2025-01-31',
  })
  ids.bOld = await insertBooth(env, {
    editionId: ids.gmOld,
    nameAsListed: '出店する団体（秋）',
    boothNo: 'C-03',
    organizationId: ids.org,
  })
  await insertBoothItem(env, { boothId: ids.bOld, titleAsListed: '秋の頒布', workId: ids.work })
  ids.bNm = await insertBooth(env, {
    editionId: ids.nmEd,
    nameAsListed: 'ナゾトキの出店',
    boothNo: 'N-1',
    organizationId: ids.org,
  })
  await insertBoothItem(env, { boothId: ids.bNm, titleAsListed: '第3回の頒布', workId: ids.work })
})

describe('/markets', () => {
  it('未ログインで 200。マーケットごとに開催回を新しい順（日付なしは最後）、ブース数つき', async () => {
    const res = await get('/markets')
    expect(res.status).toBe(200)
    const h = await res.text()
    expect(h).toContain('ゲームマーケット')
    expect(h).not.toContain('開催回なしマーケット')
    const gm = section(h, 'ゲームマーケット') ?? ''
    const order = ['2026春', '2025秋', '日付未定回'].map((l) => gm.indexOf(l))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(gm).toContain('2026-05-16〜2026-05-17 · ビッグサイト · ブース 6')
    expect(gm).toContain('ブース 1')
    expect(gm).toContain('期間未定 · ブース 0')
    expect(section(h, 'ナゾトキマーケット')).toContain(`href="/markets/${ids.nmEd}"`)
  })

  it('PC は 1 カラム（右ページの表紙を出さない）、現在地は作品', async () => {
    for (const path of ['/markets', `/markets/${ids.gmNew}`]) {
      const h = await html(path)
      expect(h).toContain('class="book one"')
      expect(h).not.toContain('作品を選んでください')
      expect(h).toContain('<a class="on" href="/works" aria-current="page">')
    }
  })

  it('/works の上部に入口のリンク', async () => {
    const h = await html('/works')
    expect(h).toContain('<a href="/markets">出店イベント ›</a>')
    expect(h.indexOf('/markets')).toBeLessThan(h.indexOf('class="search"'))
  })
})

describe('/markets/:editionId', () => {
  it('未ログインで 200。期間・会場・公式 URL・出典', async () => {
    const res = await get(`/markets/${ids.gmNew}`)
    expect(res.status).toBe(200)
    const h = await res.text()
    expect(h).toContain('2026-05-16〜2026-05-17')
    expect(h).toContain(`href="/venues/${ids.venue}"`)
    expect(h).toContain('href="https://gamemarket.jp/"')
    expect(h).toContain('href="https://escape.id/gm-org/e-gm2026s/"')
    expect(h).toContain('href="https://gamemarket.jp/booth?target_gm=2026a"')
  })

  it('無い id は 404', async () => {
    const res = await get('/markets/nope')
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('見つかりませんでした。')
  })

  it('ブースは番号の昇順、同じ番号は名前の昇順、番号なしは最後', async () => {
    const cards = cardsOf(await html(`/markets/${ids.gmNew}`))
    const order = [
      'いブース',
      'さブース',
      'かブース',
      '統合済み団体のブース',
      'URL が変なブース',
      'あ番号なし',
    ].map((n) => cards.indexOf(n))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('ブースの行: 団体・頒布物（作品・価格）・出展日・詳細リンク。http(s) 以外はリンクにしない', async () => {
    const cards = cardsOf(await html(`/markets/${ids.gmNew}`))
    expect(cards).toContain(`<a href="/orgs/${ids.org}">いブース</a>`)
    expect(cards).toContain(`<a href="/works/${ids.work}">頒布される謎（掲載名）</a> · ¥2,500`)
    expect(cards).toContain('<span>作品未登録の頒布物</span>')
    expect(cards).toContain('出展日: 両日')
    expect(cards).toContain('href="https://gamemarket.jp/booth/101"')
    expect(cards).not.toContain('javascript:')
    expect(cards).toContain('<span>さブース</span>')
  })

  it('統合済みの団体・作品へのリンクは統合先', async () => {
    const cards = cardsOf(await html(`/markets/${ids.gmNew}`))
    expect(cards).toContain(`<a href="/orgs/${ids.orgB}">統合済み団体のブース</a>`)
    expect(cards).toContain(`<a href="/works/${ids.workB}">統合済み作品（掲載名）</a>`)
    expect(cards).not.toContain(ids.orgMergedDirect)
    expect(cards).not.toContain(ids.workMerged)
  })

  it('管理画面で団体を統合すると、ブースのリンクが統合先になる', async () => {
    const owner = await loginAs(env, { subject: 'mb-owner', owner: true })
    const ed = await insertEdition(env, { marketId: ids.nm, label: '統合確認回' })
    await insertBooth(env, {
      editionId: ed,
      nameAsListed: '統合前ブース',
      organizationId: ids.orgA,
    })
    const res = await app.request(
      `/admin/orgs/${ids.orgA}/merge`,
      {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: owner.cookie,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ into: ids.orgB, confirm: 'yes' }).toString(),
      },
      env,
    )
    expect(res.status).toBe(302)
    const h = await html(`/markets/${ed}`)
    expect(h).toContain(`<a href="/orgs/${ids.orgB}">統合前ブース</a>`)
  })

  it('100 件ずつ。2 頁目に残り、範囲外の頁は空', async () => {
    const ed = await insertEdition(env, { marketId: ids.nm, label: 'ページ送り回' })
    const stmts = Array.from({ length: 101 }, (_, i) =>
      env.DB.prepare(
        'INSERT INTO booth (id, market_edition_id, name_as_listed, booth_no) VALUES (?, ?, ?, ?)',
      ).bind(
        ulid(),
        ed,
        `頁ブース${String(i).padStart(3, '0')}`,
        `P-${String(i).padStart(3, '0')}`,
      ),
    )
    await env.DB.batch(stmts)
    const p1 = cardsOf(await html(`/markets/${ed}`))
    expect(p1.match(/<div class="card">/g)?.length).toBe(100)
    expect(p1).toContain('頁ブース099')
    expect(p1).not.toContain('頁ブース100')
    expect(p1).toContain(`href="/markets/${ed}?page=2"`)
    expect(p1).toContain('次の 100 件')
    const p2 = cardsOf(await html(`/markets/${ed}?page=2`))
    expect(p2.match(/<div class="card">/g)?.length).toBe(1)
    expect(p2).toContain('頁ブース100')
    expect(p2).toContain('前の 100 件')
    expect(p2).not.toContain('次の 100 件')
    const p3 = await get(`/markets/${ed}?page=3`)
    expect(p3.status).toBe(200)
    expect(await p3.text()).toContain('ブースはまだ登録されていません。')
  })
})

describe('作品ページの「頒布・販売」', () => {
  it('販売の回と頒布物を 1 つの一覧に日付の新しい順', async () => {
    const sect = section(await html(`/works/${ids.work}`), '頒布・販売') ?? ''
    expect(sect).not.toBe('')
    const order = [
      'href="https://shop.example/"', // 2026-06-01
      `href="/markets/${ids.gmNew}"`, // 2026-05-16
      `href="/markets/${ids.nmEd}"`, // 2026-03-01
      `href="/markets/${ids.gmOld}"`, // 2025-11-15
      '変なURLの店', // 2024-12-01
    ].map((s) => sect.indexOf(s))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(sect).toContain('ゲームマーケット 2025秋</a> · 出店する団体（秋） C-03')
    expect(sect).toContain('<span>変なURLの店</span> · 2024-12-01〜2025-01-31')
    expect(sect).not.toContain('ftp://')
  })

  it('販売の回も頒布物も無ければ節を出さない', async () => {
    const w = await insertWork(env, { title: '販路なしの謎' })
    await insertRun(env, { workId: w, channel: 'online' })
    expect(await html(`/works/${w}`)).not.toContain('<h2>頒布・販売</h2>')
  })

  it('頒布物だけでも節を出す', async () => {
    const w = await insertWork(env, { title: '頒布だけの謎' })
    const b = await insertBooth(env, { editionId: ids.gmOld, nameAsListed: '頒布だけのブース' })
    await insertBoothItem(env, { boothId: b, titleAsListed: '頒布だけ', workId: w })
    expect(section(await html(`/works/${w}`), '頒布・販売')).toContain(
      `href="/markets/${ids.gmOld}"`,
    )
  })
})

describe('団体ページの「出店」', () => {
  it('開催回の新しい順、番号つき', async () => {
    const sect = section(await html(`/orgs/${ids.org}`), '出店') ?? ''
    const order = [ids.gmNew, ids.nmEd, ids.gmOld].map((id) => sect.indexOf(`/markets/${id}"`))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(sect).toContain('ゲームマーケット 2026春</a> · A-02')
  })

  it('20 件まで', async () => {
    const o = await insertOrg(env, { name: '多く出店する団体' })
    const stmts = Array.from({ length: 21 }, (_, i) =>
      env.DB.prepare(
        'INSERT INTO booth (id, market_edition_id, organization_id, name_as_listed, booth_no) VALUES (?, ?, ?, ?, ?)',
      ).bind(ulid(), ids.gmUndated, o, `多ブース${i}`, `M-${String(i).padStart(2, '0')}`),
    )
    await env.DB.batch(stmts)
    const sect = section(await html(`/orgs/${o}`), '出店') ?? ''
    expect(sect.match(/<li>/g)?.length).toBe(20)
    expect(sect).toContain('M-19')
    expect(sect).not.toContain('M-20')
  })

  it('ブースが無ければ節を出さない', async () => {
    const o = await insertOrg(env, { name: '出店しない団体' })
    expect(await html(`/orgs/${o}`)).not.toContain('<h2>出店</h2>')
  })
})

describe('リンクをたどる（描画された href を GET して 200）', () => {
  const ok = async (path: string) => {
    const res = await get(path)
    expect(res.status, path).toBe(200)
    return res.text()
  }

  it('/works → /markets → 開催回 → 団体・作品', async () => {
    const works = await ok('/works')
    const [markets] = hrefsTo(works, '/markets')
    expect(markets).toBe('/markets')
    const list = await ok(markets)
    const editionHref = hrefsTo(list, '/markets/').find((u) => u === `/markets/${ids.gmNew}`)
    expect(editionHref).toBeDefined()
    const ed = await ok(editionHref as string)
    const cards = cardsOf(ed)
    const orgLinks = hrefsTo(cards, '/orgs/')
    const workLinks = hrefsTo(cards, '/works/')
    expect(orgLinks).toContain(`/orgs/${ids.org}`)
    expect(orgLinks).toContain(`/orgs/${ids.orgB}`)
    expect(workLinks).toContain(`/works/${ids.work}`)
    expect(workLinks).toContain(`/works/${ids.workB}`)
    for (const u of [...orgLinks, ...workLinks, ...hrefsTo(ed, '/venues/')]) await ok(u)
  })

  it('作品ページ → 開催回、団体ページ → 開催回', async () => {
    const w = section(await ok(`/works/${ids.work}`), '頒布・販売') ?? ''
    const fromWork = hrefsTo(w, '/markets/')
    expect(fromWork.length).toBe(3)
    for (const u of fromWork) await ok(u)
    const o = section(await ok(`/orgs/${ids.org}`), '出店') ?? ''
    const fromOrg = hrefsTo(o, '/markets/')
    expect(fromOrg.length).toBe(3)
    for (const u of fromOrg) await ok(u)
  })
})

describe('認可', () => {
  it('Authorization: Bearer 付きは 403', async () => {
    const auth = { Authorization: 'Bearer nazo_x' }
    expect((await get('/markets', auth)).status).toBe(403)
    expect((await get(`/markets/${ids.gmNew}`, auth)).status).toBe(403)
  })

  it('agent 用 API に出店の情報を足していない', async () => {
    const { token } = await createToken(createDb(env.DB), 'markets-browse', 90)
    const auth = { Authorization: `Bearer ${token}` }
    for (const path of [
      `/api/agent/rows/work/${ids.work}`,
      `/api/agent/rows/organization/${ids.org}`,
    ]) {
      const res = await get(path, auth)
      expect(res.status, path).toBe(200)
      const body = await res.text()
      expect(body).not.toMatch(/booth|market|visit/)
    }
    expect((await get(`/api/agent/rows/booth/${ids.bA02a}`, auth)).status).not.toBe(200)
    expect((await get(`/api/agent/rows/market_edition/${ids.gmNew}`, auth)).status).not.toBe(200)
  })
})
