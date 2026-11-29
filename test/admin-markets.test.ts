import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import app from '../src/index'
import { loginAs, ORIGIN } from './helpers/auth'
import { insertEdition, insertMarket, insertVenue } from './helpers/master'

const get = (path: string, cookie?: string) =>
  app.request(path, { headers: cookie ? { Cookie: cookie } : {} }, env)

const post = (
  path: string,
  form: Record<string, string>,
  cookie?: string,
  origin: string | null = ORIGIN,
) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        ...(origin ? { Origin: origin } : {}),
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: new URLSearchParams(form).toString(),
    },
    env,
  )

// /admin/markets/<id>?saved=1 や /admin/editions/<id>?saved=1 の id
const idFromLocation = (res: Response, base: string) => {
  const loc = res.headers.get('location') ?? ''
  const m = new RegExp(`^${base}/([^/?]+)\\?saved=1$`).exec(loc)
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
let venue: string
let mergedVenue: string

beforeAll(async () => {
  owner = await loginAs(env, { subject: 'am-owner', owner: true })
  member = await loginAs(env, { subject: 'am-member' })
  venue = await insertVenue(env, { name: '出店の会場', prefecture: '東京都' })
  mergedVenue = await insertVenue(env, { name: '統合済みの出店会場', mergedIntoId: venue })
})

describe('migration 0010', () => {
  it('CREATE INDEX の 3 文だけ（表の作り直し・列追加なし）', () => {
    const m = env.TEST_MIGRATIONS.find((x) => x.name.startsWith('0010_'))
    expect(m).toBeDefined()
    const stmts = (m?.queries ?? [])
      .flatMap((q) => q.split('--> statement-breakpoint'))
      // 先頭のコメント行を除く
      .map((q) =>
        q
          .split('\n')
          .filter((l) => !l.startsWith('--'))
          .join('\n')
          .trim(),
      )
      .filter((q) => q !== '')
    expect(stmts).toHaveLength(3)
    for (const q of stmts) expect(q).toMatch(/^CREATE (UNIQUE )?INDEX /)
  })

  it('索引 3 つが D1 にある', async () => {
    const names = (
      await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('booth_organization_idx', 'booth_item_booth_idx', 'market_visit_user_edition_day_unique') ORDER BY name",
      ).all<{ name: string }>()
    ).results.map((r) => r.name)
    expect(names).toEqual([
      'booth_item_booth_idx',
      'booth_organization_idx',
      'market_visit_user_edition_day_unique',
    ])
  })

  it('market_visit の同じ日の重複は UNIQUE で失敗する', async () => {
    const marketId = await insertMarket(env, { name: '索引確認マーケット' })
    const editionId = await insertEdition(env, { marketId, label: '索引確認回' })
    const visit = (id: string) =>
      env.DB.prepare(
        "INSERT INTO market_visit (id, user_id, market_edition_id, visited_on) VALUES (?1, ?2, ?3, '2026-11-01')",
      ).bind(id, owner.userId, editionId)
    await visit('mv_1').run()
    await expect(visit('mv_2').run()).rejects.toThrow(/UNIQUE constraint failed/)
  })
})

describe('認可', () => {
  it('未ログインの GET は 302 /login、POST は 401', async () => {
    for (const path of ['/admin/markets', '/admin/markets/new']) {
      const res = await get(path)
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/login')
    }
    expect((await post('/admin/markets/new', { name: '未ログイン市' })).status).toBe(401)
    expect(await count('market', 'name = ?', '未ログイン市')).toBe(0)
  })

  it('member は 404 で書けない', async () => {
    const marketId = await insertMarket(env, { name: 'メンバー確認マーケット' })
    const editionId = await insertEdition(env, { marketId, label: 'メンバー確認回' })
    for (const path of [
      '/admin/markets',
      '/admin/markets/new',
      `/admin/markets/${marketId}`,
      `/admin/markets/${marketId}/editions/new`,
      `/admin/editions/${editionId}`,
    ]) {
      expect((await get(path, member.cookie)).status).toBe(404)
    }
    expect((await post('/admin/markets/new', { name: 'メンバー市' }, member.cookie)).status).toBe(
      404,
    )
    expect(
      (
        await post(
          `/admin/markets/${marketId}/editions/new`,
          { label: 'メンバー回' },
          member.cookie,
        )
      ).status,
    ).toBe(404)
    expect(
      (await post(`/admin/editions/${editionId}`, { label: '書き換え' }, member.cookie)).status,
    ).toBe(404)
    expect(await count('market', 'name = ?', 'メンバー市')).toBe(0)
    expect(await count('market_edition', 'label IN (?, ?)', 'メンバー回', '書き換え')).toBe(0)
  })

  it('未ログインで /admin/editions/* と開催回の作成は /login へ、POST は 401', async () => {
    const marketId = await insertMarket(env, { name: '未ログイン確認マーケット' })
    const editionId = await insertEdition(env, { marketId, label: '未ログイン確認回' })
    for (const path of [
      `/admin/editions/${editionId}`,
      `/admin/markets/${marketId}`,
      `/admin/markets/${marketId}/editions/new`,
    ]) {
      const res = await get(path)
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/login')
    }
    expect(
      (await post(`/admin/editions/${editionId}`, { label: '未ログイン書き換え' })).status,
    ).toBe(401)
    expect(
      (await post(`/admin/markets/${marketId}/editions/new`, { label: '未ログイン回' })).status,
    ).toBe(401)
    expect(
      await count('market_edition', 'label IN (?, ?)', '未ログイン書き換え', '未ログイン回'),
    ).toBe(0)
  })

  it('member のマーケット更新 POST は 404 で書かれない', async () => {
    const marketId = await insertMarket(env, { name: 'メンバー更新マーケット' })
    const res = await post(
      `/admin/markets/${marketId}`,
      { name: 'メンバーが変えた' },
      member.cookie,
    )
    expect(res.status).toBe(404)
    expect(await count('market', 'id = ? AND name = ?', marketId, 'メンバー更新マーケット')).toBe(1)
    expect(await logsOf(marketId)).toHaveLength(0)
  })

  it('Authorization 付きは owner の cookie があっても 403', async () => {
    const marketId = await insertMarket(env, { name: 'Bearer確認マーケット' })
    const editionId = await insertEdition(env, { marketId, label: 'Bearer確認回' })
    const req = (path: string, method: 'GET' | 'POST') =>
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
          body:
            method === 'POST' ? new URLSearchParams({ label: 'Bearer回' }).toString() : undefined,
        },
        env,
      )
    expect((await req('/admin/markets', 'GET')).status).toBe(403)
    expect((await req(`/admin/editions/${editionId}`, 'GET')).status).toBe(403)
    expect((await req(`/admin/markets/${marketId}/editions/new`, 'POST')).status).toBe(403)
    expect((await req(`/admin/editions/${editionId}`, 'POST')).status).toBe(403)
    expect(await count('market_edition', 'label = ?', 'Bearer回')).toBe(0)
  })

  it('CSRF: Origin が違う・無い POST は 403 で書かない', async () => {
    expect(
      (await post('/admin/markets/new', { name: 'CSRF市' }, owner.cookie, 'https://evil.example'))
        .status,
    ).toBe(403)
    expect((await post('/admin/markets/new', { name: 'CSRF市' }, owner.cookie, null)).status).toBe(
      403,
    )
    expect(await count('market', 'name = ?', 'CSRF市')).toBe(0)
  })
})

describe('マーケット', () => {
  it('管理トップに一覧と追加へのリンク', async () => {
    const html = await (await get('/admin', owner.cookie)).text()
    expect(html).toContain('href="/admin/markets"')
    expect(html).toContain('href="/admin/markets/new"')
  })

  it('作成すると name_norm を計算し change_log に create', async () => {
    const res = await post(
      '/admin/markets/new',
      { name: 'ゲームマーケット　ＴＥＳＴ', site_url: 'https://gamemarket.example/' },
      owner.cookie,
    )
    expect(res.status).toBe(302)
    const id = idFromLocation(res, '/admin/markets')
    const row = await env.DB.prepare('SELECT * FROM market WHERE id = ?')
      .bind(id)
      .first<{ name_norm: string; site_url: string }>()
    expect(row).toMatchObject({
      name_norm: 'ゲームマーケットtest',
      site_url: 'https://gamemarket.example/',
    })
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      table_name: 'market',
      action: 'create',
      before_json: null,
      actor_user_id: owner.userId,
    })

    const page = await (await get(`/admin/markets/${id}?saved=1`, owner.cookie)).text()
    expect(page).toContain('保存しました')
    expect(page).toContain('value="ゲームマーケット　ＴＥＳＴ"')
    expect(page).toContain('開催回はまだありません。')
    expect(page).toContain(`href="/admin/markets/${id}/editions/new"`)
  })

  it('同じ名前（norm() 後に一致）はフォームエラー。編集で自分と同じ名前は通る', async () => {
    const id = await insertMarket(env, { name: 'ナゾトキマーケット' })
    const res = await post('/admin/markets/new', { name: 'ﾅｿﾞﾄｷﾏｰｹｯﾄ' }, owner.cookie)
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('role="alert"')
    expect(html).toContain(
      '同じ名前のマーケットがあります（ナゾトキマーケット）。年や回は開催回に入れてください。',
    )
    expect(await count('market', 'name_norm = ?', 'ナゾトキマーケット')).toBe(1)
    const edit = await post(
      `/admin/markets/${id}`,
      { name: 'ナゾトキマーケット', site_url: 'https://nazo.example/' },
      owner.cookie,
    )
    expect(edit.status).toBe(302)
    expect(edit.headers.get('location')).toBe(`/admin/markets/${id}?saved=1`)
  })

  it.each<[string, Record<string, string>]>([
    ['名前が空', { name: '' }],
    ['名前が 101 文字', { name: 'あ'.repeat(101) }],
    ['site_url が javascript:', { name: 'エラー市', site_url: 'javascript:alert(1)' }],
  ])('%s → 400', async (_, form) => {
    const res = await post('/admin/markets/new', form, owner.cookie)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('role="alert"')
    expect(await count('market', 'name = ?', 'エラー市')).toBe(0)
  })

  it('編集で change_log に update。無変更なら増えない', async () => {
    const id = await insertMarket(env, { name: '編集マーケット' })
    const body = { name: '編集マーケット（改）', site_url: 'https://edit.example/' }
    const res = await post(`/admin/markets/${id}`, body, owner.cookie)
    expect(res.status).toBe(302)
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'market', action: 'update' })
    expect(JSON.parse(logs[0].before_json ?? '{}').name).toBe('編集マーケット')
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      name: '編集マーケット（改）',
      name_norm: '編集マーケット改',
      site_url: 'https://edit.example/',
    })
    await post(`/admin/markets/${id}`, body, owner.cookie)
    expect(await logsOf(id)).toHaveLength(1)
  })

  it('管理一覧は名前の部分一致で、行は編集ページへ', async () => {
    const id = await insertMarket(env, { name: 'イチラン謎マーケット' })
    const html = await (await get('/admin/markets?q=ｲﾁﾗﾝ', owner.cookie)).text()
    expect(html).toContain(`href="/admin/markets/${id}"`)
    expect(html).toContain('イチラン謎マーケット')
    expect(html).toContain('href="/admin/markets/new"')
  })

  it('存在しない id は 404', async () => {
    expect((await get('/admin/markets/nope', owner.cookie)).status).toBe(404)
    expect((await post('/admin/markets/nope', { name: 'x' }, owner.cookie)).status).toBe(404)
    expect((await get('/admin/markets/nope/editions/new', owner.cookie)).status).toBe(404)
    expect(
      (await post('/admin/markets/nope/editions/new', { label: 'x' }, owner.cookie)).status,
    ).toBe(404)
  })
})

describe('開催回', () => {
  let marketId: string
  let otherMarketId: string

  beforeAll(async () => {
    marketId = await insertMarket(env, { name: '開催回のマーケット' })
    otherMarketId = await insertMarket(env, { name: '別のマーケット' })
  })

  it('作成フォームの会場の選択肢に統合済みは出ない', async () => {
    const html = await (await get(`/admin/markets/${marketId}/editions/new`, owner.cookie)).text()
    expect(html).toContain('開催回のマーケット')
    expect(html).toContain(`value="${venue}"`)
    expect(html).not.toContain(`value="${mergedVenue}"`)
  })

  it('作成すると change_log に create。マーケットの編集ページに出る', async () => {
    const res = await post(
      `/admin/markets/${marketId}/editions/new`,
      {
        label: '2026 秋',
        start_on: '2026-11-14',
        end_on: '2026-11-15',
        venue_id: venue,
        escape_id_url: 'https://escape.id/gm-org/e-2026a?x=1',
        source_url: 'https://gamemarket.example/booth?target_gm=2026a',
        external_key: '2026a',
        // body の market_id は受け取らない
        market_id: otherMarketId,
      },
      owner.cookie,
    )
    expect(res.status).toBe(302)
    const id = idFromLocation(res, '/admin/editions')
    const row = await env.DB.prepare('SELECT * FROM market_edition WHERE id = ?').bind(id).first()
    expect(row).toMatchObject({
      market_id: marketId,
      label: '2026 秋',
      start_on: '2026-11-14',
      end_on: '2026-11-15',
      venue_id: venue,
      // escapeRunUrl で正規化（query 除去・末尾 /）
      escape_id_url: 'https://escape.id/gm-org/e-2026a/',
      source_url: 'https://gamemarket.example/booth?target_gm=2026a',
      external_key: '2026a',
    })
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      table_name: 'market_edition',
      action: 'create',
      actor_user_id: owner.userId,
    })

    const page = await (await get(`/admin/editions/${id}?saved=1`, owner.cookie)).text()
    expect(page).toContain('保存しました')
    expect(page).toContain(`<option value="${venue}" selected="">`)
    expect(page).toContain(`href="/admin/markets/${marketId}"`)

    const marketPage = await (await get(`/admin/markets/${marketId}`, owner.cookie)).text()
    expect(marketPage).toContain(`href="/admin/editions/${id}"`)
    expect(marketPage).toContain('2026 秋 · 2026-11-14〜2026-11-15 · 出店の会場')
  })

  it('開催回の名前の項目名と placeholder', async () => {
    const form = await (await get(`/admin/markets/${marketId}/editions/new`, owner.cookie)).text()
    expect(form).toContain('開催回の名前')
    expect(form).toContain('placeholder="2026春"')
    const res = await post(`/admin/markets/${marketId}/editions/new`, { label: '' }, owner.cookie)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('開催回の名前を入力してください。')
  })

  it('開始日が終了日より後 → 400', async () => {
    const res = await post(
      `/admin/markets/${marketId}/editions/new`,
      { label: '逆順回', start_on: '2026-11-15', end_on: '2026-11-14' },
      owner.cookie,
    )
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('開始日は終了日より前にしてください')
    expect(await count('market_edition', 'label = ?', '逆順回')).toBe(0)
  })

  it('統合済み・存在しない会場 → 400', async () => {
    for (const venueId of [mergedVenue, 'nope']) {
      const res = await post(
        `/admin/markets/${marketId}/editions/new`,
        { label: '会場エラー回', venue_id: venueId },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('会場が見つからないか、統合済みです')
    }
    expect(await count('market_edition', 'label = ?', '会場エラー回')).toBe(0)
  })

  it('同じマーケットで同じ external_key → 400。別のマーケットなら通る', async () => {
    await insertEdition(env, { marketId, label: '先の回', externalKey: 'dupkey' })
    const res = await post(
      `/admin/markets/${marketId}/editions/new`,
      { label: '後の回', external_key: 'dupkey' },
      owner.cookie,
    )
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('このマーケットに同じ外部キーの開催回があります')
    const other = await post(
      `/admin/markets/${otherMarketId}/editions/new`,
      { label: '別マーケットの回', external_key: 'dupkey' },
      owner.cookie,
    )
    expect(other.status).toBe(302)
  })

  it('同じマーケットで同じ名前（trim 後の完全一致）→ 400。別のマーケット・表記違い・自分自身は通る', async () => {
    const id = await insertEdition(env, { marketId, label: '2026春' })
    const res = await post(
      `/admin/markets/${marketId}/editions/new`,
      { label: '  2026春 ' },
      owner.cookie,
    )
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('このマーケットに同じ名前の開催回があります。')
    expect(await count('market_edition', 'market_id = ? AND label = ?', marketId, '2026春')).toBe(1)
    // norm() では比べない（全角は別の名前）
    expect(
      (await post(`/admin/markets/${marketId}/editions/new`, { label: '２０２６春' }, owner.cookie))
        .status,
    ).toBe(302)
    expect(
      (
        await post(
          `/admin/markets/${otherMarketId}/editions/new`,
          { label: '2026春' },
          owner.cookie,
        )
      ).status,
    ).toBe(302)
    expect(
      (
        await post(
          `/admin/editions/${id}`,
          { label: '2026春', start_on: '2026-04-01' },
          owner.cookie,
        )
      ).status,
    ).toBe(302)
    // 更新で別の開催回と同じ名前にするのは 400
    const other = await insertEdition(env, { marketId, label: '2026夏' })
    const dup = await post(`/admin/editions/${other}`, { label: '2026春' }, owner.cookie)
    expect(dup.status).toBe(400)
    expect(await dup.text()).toContain('このマーケットに同じ名前の開催回があります。')
  })

  // 検証の SELECT の後、書き込みの直前に同じ値の行を入れて競合（二度押しなど）を再現する。
  // trigger の行も同じ batch で巻き戻るので、応答の後に行は増えていない
  const withRaceTrigger = async (when: string, fn: () => Promise<void>) => {
    await env.DB.prepare(
      `CREATE TRIGGER race_market_edition BEFORE INSERT ON market_edition WHEN ${when}
       BEGIN INSERT INTO market_edition (id, market_id, label, escape_id_url, external_key)
       VALUES ('race-' || NEW.id, NEW.market_id, 'race', NEW.escape_id_url, NEW.external_key); END`,
    ).run()
    try {
      await fn()
    } finally {
      await env.DB.prepare('DROP TRIGGER race_market_edition').run()
    }
  }

  it('検証の後に同じ escape_id_url / external_key が入っても、作成の UNIQUE 違反を 400 にする', async () => {
    await withRaceTrigger("NEW.id NOT LIKE 'race-%'", async () => {
      const url = await post(
        `/admin/markets/${marketId}/editions/new`,
        { label: '競合URL回', escape_id_url: 'https://escape.id/race-org/e-race/' },
        owner.cookie,
      )
      expect(url.status).toBe(400)
      expect(await url.text()).toContain('同じ escape.id URL の開催回があります。')
      const key = await post(
        `/admin/markets/${marketId}/editions/new`,
        { label: '競合キー回', external_key: 'racekey' },
        owner.cookie,
      )
      expect(key.status).toBe(400)
      expect(await key.text()).toContain('このマーケットに同じ外部キーの開催回があります。')
    })
    expect(await count('market_edition', "label IN ('競合URL回', '競合キー回', 'race')")).toBe(0)
  })

  it('検証の後に同じ external_key が入っても、更新の UNIQUE 違反を 400 にする', async () => {
    const id = await insertEdition(env, { marketId, label: '競合更新回' })
    // 更新の UPDATE の前に、同じマーケット・同じ external_key の行を別に入れる
    await env.DB.prepare(
      `CREATE TRIGGER race_market_edition_update BEFORE UPDATE ON market_edition WHEN NEW.id = '${id}'
       BEGIN INSERT INTO market_edition (id, market_id, label, external_key)
       VALUES ('race-u-' || NEW.id, NEW.market_id, 'race', NEW.external_key); END`,
    ).run()
    try {
      const res = await post(
        `/admin/editions/${id}`,
        { label: '競合更新回', external_key: 'raceupd' },
        owner.cookie,
      )
      expect(res.status).toBe(400)
      expect(await res.text()).toContain('このマーケットに同じ外部キーの開催回があります。')
    } finally {
      await env.DB.prepare('DROP TRIGGER race_market_edition_update').run()
    }
    const row = await env.DB.prepare('SELECT external_key FROM market_edition WHERE id = ?')
      .bind(id)
      .first<{ external_key: string | null }>()
    expect(row?.external_key).toBeNull()
    expect(await logsOf(id)).toHaveLength(0)
    expect(await count('market_edition', 'id = ?', `race-u-${id}`)).toBe(0)
  })

  it('同じ escape_id_url → 400（別のマーケットでも）', async () => {
    await insertEdition(env, {
      marketId: otherMarketId,
      label: 'URL 先の回',
      escapeIdUrl: 'https://escape.id/dup-org/e-dup/',
    })
    const res = await post(
      `/admin/markets/${marketId}/editions/new`,
      { label: 'URL 後の回', escape_id_url: 'https://escape.id/dup-org/e-dup' },
      owner.cookie,
    )
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('同じ escape.id URL の開催回があります')
    expect(await count('market_edition', 'label = ?', 'URL 後の回')).toBe(0)
  })

  it.each<[string, Record<string, string>]>([
    ['開催回の名前が空', { label: '' }],
    ['開催回の名前が 61 文字', { label: 'あ'.repeat(61) }],
    ['開始日が実在しない', { label: '項目エラー回', start_on: '2026-02-30' }],
    [
      'escape_id_url が団体 URL',
      { label: '項目エラー回', escape_id_url: 'https://escape.id/a-org/' },
    ],
    ['source_url が javascript:', { label: '項目エラー回', source_url: 'javascript:alert(1)' }],
    ['external_key に大文字', { label: '項目エラー回', external_key: '2026A' }],
    ['external_key が 41 文字', { label: '項目エラー回', external_key: 'a'.repeat(41) }],
  ])('%s → 400', async (_, form) => {
    const res = await post(`/admin/markets/${marketId}/editions/new`, form, owner.cookie)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('role="alert"')
    expect(await count('market_edition', 'label = ?', '項目エラー回')).toBe(0)
  })

  it('編集で change_log に update。自分と同じ external_key・URL は通り、無変更なら増えない', async () => {
    const id = await insertEdition(env, {
      marketId,
      label: '編集回',
      externalKey: 'editkey',
      escapeIdUrl: 'https://escape.id/edit-org/e-edit/',
    })
    const body = {
      label: '編集回（改）',
      start_on: '2026-05-01',
      external_key: 'editkey',
      escape_id_url: 'https://escape.id/edit-org/e-edit/',
    }
    const res = await post(`/admin/editions/${id}`, body, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/editions/${id}?saved=1`)
    const logs = await logsOf(id)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ table_name: 'market_edition', action: 'update' })
    expect(JSON.parse(logs[0].before_json ?? '{}')).toMatchObject({
      label: '編集回',
      start_on: null,
    })
    expect(JSON.parse(logs[0].after_json ?? '{}')).toMatchObject({
      label: '編集回（改）',
      start_on: '2026-05-01',
      market_id: marketId,
    })
    await post(`/admin/editions/${id}`, body, owner.cookie)
    expect(await logsOf(id)).toHaveLength(1)
  })

  it('編集の GET は値が埋まり、存在しない id は 404', async () => {
    const id = await insertEdition(env, {
      marketId,
      label: '埋め戻し回',
      startOn: '2026-04-01',
      sourceUrl: 'https://fill.example/',
      externalKey: 'fillkey',
    })
    const res = await get(`/admin/editions/${id}`, owner.cookie)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('value="埋め戻し回"')
    expect(html).toContain('value="2026-04-01"')
    expect(html).toContain('value="https://fill.example/"')
    expect(html).toContain('value="fillkey"')
    expect((await get('/admin/editions/nope', owner.cookie)).status).toBe(404)
    expect((await post('/admin/editions/nope', { label: 'x' }, owner.cookie)).status).toBe(404)
  })

  it('マーケットの編集ページの開催回は start_on の新しい順で、未定は最後', async () => {
    const m = await insertMarket(env, { name: '並びのマーケット' })
    const none = await insertEdition(env, { marketId: m, label: '未定の回' })
    const old = await insertEdition(env, { marketId: m, label: '古い回', startOn: '2025-05-01' })
    const neu = await insertEdition(env, { marketId: m, label: '新しい回', startOn: '2026-05-01' })
    const html = await (await get(`/admin/markets/${m}`, owner.cookie)).text()
    const pos = [neu, old, none].map((id) => html.indexOf(`/admin/editions/${id}"`))
    expect(pos.every((p) => p > 0)).toBe(true)
    expect([...pos].sort((a, b) => a - b)).toEqual(pos)
  })
})

// 描画されたフォームの送信先に POST する（ルートの文字列を直接書かず、画面から送れることを確かめる）
describe('フォームの送信先', () => {
  // ページの POST フォームはちょうど 1 つ。その action
  const actionOf = (html: string): string => {
    const actions = [...html.matchAll(/<form method="post" action="([^"]+)"/g)].map((m) => m[1])
    expect(actions).toHaveLength(1)
    return actions[0]
  }

  const pageOf = async (path: string) => {
    const res = await get(path, owner.cookie)
    expect(res.status).toBe(200)
    return res.text()
  }

  it('マーケットの作成フォームから作れる', async () => {
    const action = actionOf(await pageOf('/admin/markets/new'))
    const res = await post(action, { name: '送信先マーケット作成' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(await count('market', 'name = ?', '送信先マーケット作成')).toBe(1)
  })

  it('マーケットの編集フォームから更新できる', async () => {
    const id = await insertMarket(env, { name: '送信先マーケット更新' })
    const action = actionOf(await pageOf(`/admin/markets/${id}`))
    const res = await post(action, { name: '送信先マーケット更新（改）' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/markets/${id}?saved=1`)
    expect(await count('market', 'id = ? AND name = ?', id, '送信先マーケット更新（改）')).toBe(1)
  })

  it('開催回の作成フォームから作れる（最初の表示・検証エラー後の再表示の両方）', async () => {
    const marketId = await insertMarket(env, { name: '送信先開催回マーケット' })
    // マーケットの編集ページの「＋ 開催回を追加」から作成フォームを開く
    const link = /href="([^"]*\/editions\/new)"/.exec(await pageOf(`/admin/markets/${marketId}`))
    expect(link?.[1]).toBe(`/admin/markets/${marketId}/editions/new`)
    const action = actionOf(await pageOf(link?.[1] ?? ''))
    const first = await post(action, { label: '送信先の回 1' }, owner.cookie)
    expect(first.status).toBe(302)
    expect(
      await count('market_edition', 'market_id = ? AND label = ?', marketId, '送信先の回 1'),
    ).toBe(1)

    const invalid = await post(action, { label: '' }, owner.cookie)
    expect(invalid.status).toBe(400)
    const retry = actionOf(await invalid.text())
    const second = await post(retry, { label: '送信先の回 2' }, owner.cookie)
    expect(second.status).toBe(302)
    expect(
      await count('market_edition', 'market_id = ? AND label = ?', marketId, '送信先の回 2'),
    ).toBe(1)
  })

  it('開催回の編集フォームから更新できる', async () => {
    const marketId = await insertMarket(env, { name: '送信先開催回更新マーケット' })
    const id = await insertEdition(env, { marketId, label: '送信先の更新回' })
    const action = actionOf(await pageOf(`/admin/editions/${id}`))
    const res = await post(action, { label: '送信先の更新回（改）' }, owner.cookie)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`/admin/editions/${id}?saved=1`)
    expect(await count('market_edition', 'id = ? AND label = ?', id, '送信先の更新回（改）')).toBe(
      1,
    )
  })
})
