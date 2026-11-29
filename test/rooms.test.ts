import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import app from '../src/index'
import { todayJst } from '../src/lib/time'
import { RoomVenueList } from '../src/ui/master'
import { loginAs } from './helpers/auth'
import { insertOrg, insertRun, insertShop, insertVenue, insertWork } from './helpers/master'

const get = (path: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers }, env)
const html = async (path: string, headers: Record<string, string> = {}) =>
  (await get(path, headers)).text()

// 今日・昨日（JST）。run の end_on と同じ YYYY-MM-DD。行を入れたときの今日で、0 時またぎは各テストで吸収する
const today = todayJst()
const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)

// 店舗の行（MenuItem）から店舗名と「n 作品」を順に取り出す
const rows = (h: string) =>
  [
    ...h.matchAll(
      /href="\/venues\/[^"]+"><span>([^<]+)<\/span><span class="note">([^<]+)<\/span>/g,
    ),
  ].map((m) => `${m[1]}:${m[2]}`)
const headings = (h: string) => [...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])

// 0 件の確認を先に済ませる（下の describe の beforeAll で行が入る）
describe('GET /rooms（店舗 0 件）', () => {
  it('未ログインは 0 件の文言だけで、リクエストのリンクは出ない', async () => {
    const res = await get('/rooms')
    expect(res.status).toBe(200)
    const h = await res.text()
    expect(h).toContain('ルーム型の店舗はまだ登録されていません。')
    expect(h).not.toContain('/requests/new?kind=new_room_venue')
  })

  it('ログイン中は店舗の追加をリクエストするリンクが出る', async () => {
    const { cookie } = await loginAs(env, { subject: 'rooms-empty' })
    const h = await html('/rooms', { Cookie: cookie })
    expect(h).toContain('ルーム型の店舗はまだ登録されていません。')
    expect(h).toContain('href="/requests/new?kind=new_room_venue"')
    expect(h).toContain('店舗の追加をリクエスト ›')
  })
})

describe('GET /rooms', () => {
  beforeAll(async () => {
    const org = await insertOrg(env, { name: '謎ハウス' })
    const room = (title: string, extra: { mergedIntoId?: string } = {}) =>
      insertWork(env, { title, kind: 'room', orgId: org, ...extra })

    // 東京都に 2 店。名前順は 池袋店 → 秋葉原店
    const ikebukuro = await insertVenue(env, {
      name: '謎ハウス 池袋店',
      prefecture: '東京都',
      organizationId: org,
    })
    const akiba = await insertVenue(env, { name: '謎ハウス 秋葉原店', prefecture: '東京都' })
    // 名前は先でも都道府県の順で大阪府は東京都の後、北海道は前。未設定は最後
    const osaka = await insertVenue(env, { name: 'あいう店', prefecture: '大阪府' })
    const hokkaido = await insertVenue(env, { name: 'ん店', prefecture: '北海道' })
    const noPref = await insertVenue(env, { name: 'あ店' })
    // 開始前の回だけの店・日付が空で常設でない回だけの店も出る
    const notStarted = await insertVenue(env, { name: '開始前の店', prefecture: '神奈川県' })
    const undated = await insertVenue(env, { name: '日付なしの店', prefecture: '埼玉県' })

    // 池袋店: 同じ作品の回が 2 つ（常設 + 今日まで）と、常設でない今日までの回 → 2 作品
    const a = await room('常設の部屋')
    await insertRun(env, {
      workId: a,
      channel: 'performance',
      venueId: ikebukuro,
      isPermanent: true,
    })
    await insertRun(env, { workId: a, channel: 'performance', venueId: ikebukuro, endOn: today })
    const b = await room('期間限定の部屋')
    await insertRun(env, {
      workId: b,
      channel: 'performance',
      venueId: ikebukuro,
      startOn: '2026-01-01',
      endOn: today,
    })
    // 池袋店の終了した回の作品は数えない
    const ended = await room('終わった部屋')
    await insertRun(env, {
      workId: ended,
      channel: 'performance',
      venueId: ikebukuro,
      endOn: yesterday,
    })

    const future = await room('これから始まる部屋')
    await insertRun(env, {
      workId: future,
      channel: 'performance',
      venueId: notStarted,
      startOn: '2099-01-01',
    })
    const noDate = await room('日付のない部屋')
    await insertRun(env, { workId: noDate, channel: 'performance', venueId: undated })

    for (const v of [akiba, osaka, hokkaido, noPref]) {
      const w = await room(`部屋 ${v}`)
      await insertRun(env, { workId: w, channel: 'performance', venueId: v, endOn: '2099-12-31' })
    }

    // 出ない店舗: 終了した回だけ / room 以外・kind NULL の作品だけ / 統合済みの作品だけ / 統合済みの店舗
    const endedOnly = await insertVenue(env, { name: '終了だけの店', prefecture: '東京都' })
    const e = await room('昨日終わった部屋')
    await insertRun(env, {
      workId: e,
      channel: 'performance',
      venueId: endedOnly,
      endOn: yesterday,
    })

    const hallOnly = await insertVenue(env, { name: 'ホールだけの会場', prefecture: '東京都' })
    const hall = await insertWork(env, { title: 'ホールの謎', kind: 'hall' })
    await insertRun(env, { workId: hall, channel: 'performance', venueId: hallOnly })
    const noKind = await insertWork(env, { title: '形式なしの謎' })
    await insertRun(env, { workId: noKind, channel: 'performance', venueId: hallOnly })

    const mergedOnly = await insertVenue(env, { name: '統合作品だけの店', prefecture: '東京都' })
    const merged = await room('統合された部屋', { mergedIntoId: a })
    await insertRun(env, { workId: merged, channel: 'performance', venueId: mergedOnly })

    // 統合済みの会場に開催中のルーム型の回がある（統合で付け替え忘れた行の想定）
    const mergedVenue = await insertVenue(env, {
      name: '統合済みの店',
      prefecture: '東京都',
      mergedIntoId: ikebukuro,
    })
    const inMerged = await room('統合済みの店の部屋')
    await insertRun(env, {
      workId: inMerged,
      channel: 'performance',
      venueId: mergedVenue,
      endOn: '2099-12-31',
    })

    // 販売・配信の回（venue_id は CHECK で持てない）のルーム型作品は、どの店舗の件数にも入らない
    const shop = await insertShop(env, { name: '通販', kind: 'official_store' })
    const sold = await room('売っている部屋')
    await insertRun(env, { workId: sold, channel: 'sale', shopId: shop })
    await insertRun(env, { workId: sold, channel: 'online' })
  })

  it('未ログインで 200。戻り先は /works?kind=room', async () => {
    const res = await get('/rooms')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const h = await res.text()
    expect(h).toContain('ルーム型の店舗')
    expect(h).toContain('href="/works?kind=room"')
    expect(h).not.toContain('ルーム型の店舗はまだ登録されていません。')
  })

  it('PC では見開きにせず 1 カラム（表紙を出さない）。戻るは左ページの TopBar', async () => {
    const h = await html('/rooms')
    expect(h).toContain('<main class="book one">')
    expect(h).not.toContain('class="page pane-r"')
    expect(h).toMatch(
      /<section class="page pane-l"><div class="top"><a class="back" href="\/works\?kind=room"/,
    )
  })

  it('Authorization 付き（agent のトークン）は 403', async () => {
    const res = await get('/rooms', { Authorization: 'Bearer whatever' })
    expect(res.status).toBe(403)
  })

  it('都道府県は prefectures の順・未設定は最後、同じ都道府県の中は名前順。件数は作品数', async () => {
    const h = await html('/rooms')
    // 行を入れた後に 0 時（JST）をまたいだら、今日までの回（期間限定の部屋）は終了扱いになる
    const crossed = todayJst() !== today
    expect(headings(h)).toEqual([
      '北海道',
      '埼玉県',
      '東京都',
      '神奈川県',
      '大阪府',
      '都道府県未設定',
    ])
    const got = rows(h)
    // 池袋店は 2 作品（常設の部屋・今日までの期間限定の部屋）。またいだときだけ 1 も許す
    expect(got[2]).toMatch(
      crossed ? /^謎ハウス 池袋店:[12]\u00a0作品$/ : /^謎ハウス 池袋店:2\u00a0作品$/,
    )
    expect([...got.slice(0, 2), ...got.slice(3)]).toEqual([
      'ん店:1\u00a0作品',
      '日付なしの店:1\u00a0作品',
      '謎ハウス 秋葉原店:1\u00a0作品',
      '開始前の店:1\u00a0作品',
      'あいう店:1\u00a0作品',
      'あ店:1\u00a0作品',
    ])
  })

  it('店舗の行は会場ページへのリンク', async () => {
    const h = await html('/rooms')
    expect(h).toMatch(/href="\/venues\/[0-9A-Z]+"><span>謎ハウス 池袋店<\/span>/)
  })

  it.each(['終了だけの店', 'ホールだけの会場', '統合作品だけの店', '統合済みの店'])(
    '%s は出ない',
    async (name) => {
      expect(await html('/rooms')).not.toContain(name)
    },
  )

  it('クエリパラメータは無視する', async () => {
    expect(rows(await html('/rooms?prefecture=東京都&page=2'))).toEqual(rows(await html('/rooms')))
  })
})

describe('RoomVenueList', () => {
  const items = [{ id: 'V1', name: '店', prefecture: '東京都', works: 1 }]

  it('truncated なら一部だけ表示している旨を出す', () => {
    expect(String(RoomVenueList({ items, truncated: true, loggedIn: false }))).toContain(
      '店舗が多いため一部だけ表示しています。',
    )
  })

  it('truncated でなければ出さない', () => {
    expect(String(RoomVenueList({ items, truncated: false, loggedIn: false }))).not.toContain(
      '店舗が多いため',
    )
  })
})

describe('GET /works?kind=room', () => {
  it('/rooms へのリンクがあり、「準備中」は出ない', async () => {
    const h = await html('/works?kind=room')
    expect(h).toContain('<a href="/rooms">店舗から探す ›</a>')
    expect(h).not.toContain('準備中')
  })
})
