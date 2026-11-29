import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../src/db/client'
import { createToken } from '../src/db/tokens'
import app from '../src/index'
import { ulid } from '../src/lib/id'
import { fingerprintOf } from '../src/pipeline/fields'
import { loginAs } from './helpers/auth'
import { insertOrg, insertRun, insertVenue, insertWork } from './helpers/master'

let token = ''
let tokenId = ''
let member = { userId: '', cookie: '' }

beforeAll(async () => {
  const t = await createToken(createDb(env.DB), 'agent-proposals', 90)
  token = t.token
  tokenId = t.id
  member = await loginAs(env, { subject: 'agent-proposals-member' })
})

const auth = () => ({ Authorization: `Bearer ${token}` })

type Res = { status: number; body: Record<string, unknown> }

const send = async (method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await app.request(
    path,
    {
      method,
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  )
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const post = (path: string, body: unknown) => send('POST', path, body)
const get = (path: string) => send('GET', path)

// 一覧を next で最後まで引いて id を並べる（提案が増えても 1 頁に収まる前提にしない）
const listAllIds = async (path: string, as: (p: string) => Promise<Res> = get) => {
  const out: string[] = []
  let after = ''
  for (;;) {
    const sep = path.includes('?') ? '&' : '?'
    const r = await as(`${path}${sep}limit=100${after ? `&after=${after}` : ''}`)
    expect(r.status).toBe(200)
    out.push(...(r.body.items as { id: string }[]).map((i) => i.id))
    if (!r.body.next) return out
    after = r.body.next as string
  }
}

const fetchedAt = '2026-11-11T01:02:03Z'

const okSource = {
  url: 'https://escape.id/foo-org/e-bar/',
  method: 'escape_mcp',
  fetched_at: fetchedAt,
  robots_checked: 0,
}

const f = (field: string, newValue: string | null, confidence = 0.95, sourceId?: string) => ({
  field,
  new_value: newValue,
  source_id: sourceId ?? null,
  confidence,
})

let seq = 0
const uniq = () => `${Date.now()}-${seq++}`

const insertRequest = async (status: string) => {
  const id = ulid()
  const at = new Date().toISOString()
  await env.DB.prepare(
    "INSERT INTO request (id, requester_user_id, kind, payload_json, status, created_at, updated_at) VALUES (?, ?, 'new_work', '{}', ?, ?, ?)",
  )
    .bind(id, member.userId, status, at, at)
    .run()
  return id
}

const count = async (sql: string, ...binds: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...binds)
    .first<{ n: number }>('n')) ?? 0

describe('POST /api/agent/sources', () => {
  it('escape.id の /me/ と X は 400 forbidden_source', async () => {
    for (const url of [
      'https://escape.id/me/',
      'https://www.escape.id/me/history',
      'https://x.com/someone/status/1',
      'https://mobile.twitter.com/someone',
      'https://api.x.com/2/tweets',
      'https://t.co/abc',
      'https://pbs.twimg.x.com/a',
    ]) {
      const r = await post('/api/agent/sources', {
        ...okSource,
        url,
        method: 'webfetch',
        robots_checked: 1,
      })
      expect(r, url).toEqual({ status: 400, body: { error: 'forbidden_source' } })
    }
  })

  it('escape_mcp で他ホスト・webfetch で robots 未確認・excerpt 501 字・manual は 400', async () => {
    expect(await post('/api/agent/sources', { ...okSource, url: 'https://example.com/a' })).toEqual(
      { status: 400, body: { error: 'method_host_mismatch' } },
    )
    expect(
      await post('/api/agent/sources', {
        ...okSource,
        url: 'https://example.com/a',
        method: 'webfetch',
      }),
    ).toEqual({ status: 400, body: { error: 'robots_not_checked' } })
    expect(await post('/api/agent/sources', { ...okSource, excerpt: 'あ'.repeat(501) })).toEqual({
      status: 400,
      body: { error: 'excerpt_too_long' },
    })
    expect(await post('/api/agent/sources', { ...okSource, method: 'manual' })).toEqual({
      status: 400,
      body: { error: 'invalid_method' },
    })
    expect(await post('/api/agent/sources', { ...okSource, fetched_at: '2026-11-11' })).toEqual({
      status: 400,
      body: { error: 'invalid_fetched_at' },
    })
    expect(await post('/api/agent/sources', { ...okSource, content_hash: 'abc' })).toEqual({
      status: 400,
      body: { error: 'invalid_content_hash' },
    })
  })

  it('X に似た別ドメインは X 扱いしない。userinfo 付きは 400 invalid_url', async () => {
    for (const url of ['https://notx.com/a', 'https://t.com/a', 'https://xtwitter.com/a']) {
      const r = await post('/api/agent/sources', {
        ...okSource,
        url,
        method: 'webfetch',
        robots_checked: 1,
      })
      expect(r.status, url).toBe(201)
    }
    expect(
      await post('/api/agent/sources', {
        ...okSource,
        url: 'https://u:p@escape.id/foo-org/e-bar/',
      }),
    ).toEqual({ status: 400, body: { error: 'invalid_url' } })
  })

  it('正常は 201 で domain が入る（500 字の excerpt は通る）', async () => {
    const r = await post('/api/agent/sources', {
      ...okSource,
      url: 'https://ESCAPE.id/foo-org/e-bar/',
      excerpt: 'あ'.repeat(500),
      content_hash: 'a'.repeat(64),
    })
    expect(r.status).toBe(201)
    const row = await env.DB.prepare('SELECT * FROM source WHERE id = ?')
      .bind(r.body.id)
      .first<Record<string, unknown>>()
    expect(row).toMatchObject({
      url: 'https://escape.id/foo-org/e-bar/',
      domain: 'escape.id',
      method: 'escape_mcp',
      fetched_at: '2026-11-11T01:02:03.000Z',
      robots_checked: 0,
    })
    const w = await post('/api/agent/sources', {
      url: 'https://example.com/page',
      method: 'webfetch',
      fetched_at: fetchedAt,
      robots_checked: 1,
    })
    expect(w.status).toBe(201)
  })
})

describe('POST /api/agent/proposals の形', () => {
  it('未知の field・note 列・imageUrl・image_blocked は 400 unknown_field', async () => {
    for (const field of [
      'work.nope',
      'work.note',
      'run.note',
      'organization.note',
      'imageUrl',
      'work.image_blocked',
      'organization.image_blocked',
    ]) {
      const r = await post('/api/agent/proposals', {
        kind: 'create',
        target_table: 'work',
        fields: [f('work.title', `題 ${uniq()}`), f(field, 'x')],
      })
      expect(r, field).toEqual({ status: 400, body: { error: 'unknown_field' } })
    }
  })

  it('create_attempt_import は 400 kind_not_supported', async () => {
    expect(
      await post('/api/agent/proposals', {
        kind: 'create_attempt_import',
        target_table: 'work',
        fields: [f('work.title', 'x')],
      }),
    ).toEqual({ status: 400, body: { error: 'kind_not_supported' } })
  })

  it('@venue を venue 節なしで使うと 400 invalid_placeholder', async () => {
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `題 ${uniq()}`),
        f('run.channel', 'performance'),
        f('run.venue_id', '@venue'),
      ],
    })
    expect(r).toEqual({ status: 400, body: { error: 'invalid_placeholder' } })
  })

  it('同じ field 2 回・confidence 範囲外・候補の不正は 400', async () => {
    const base = { kind: 'create', target_table: 'work' }
    expect(
      await post('/api/agent/proposals', {
        ...base,
        fields: [f('work.title', 'a'), f('work.title', 'b')],
      }),
    ).toEqual({ status: 400, body: { error: 'duplicate_field' } })
    expect(
      await post('/api/agent/proposals', { ...base, fields: [f('work.title', 'a', 1.5)] }),
    ).toEqual({ status: 400, body: { error: 'invalid_confidence' } })
    expect(
      await post('/api/agent/proposals', {
        ...base,
        fields: [f('work.title', 'a')],
        match_candidates: [{ table: 'run', id: 'x', score: 0.5, reason: 'r' }],
      }),
    ).toEqual({ status: 400, body: { error: 'invalid_candidates' } })
    expect(
      await post('/api/agent/proposals', {
        ...base,
        fields: [f('work.title', 'a')],
        match_candidates: [{ table: 'work', id: 'x'.repeat(65), score: 0.5, reason: 'r' }],
      }),
    ).toEqual({ status: 400, body: { error: 'invalid_candidates' } })
  })

  it('無い source_id は 400 source_not_found と field', async () => {
    expect(
      await post('/api/agent/proposals', {
        kind: 'create',
        target_table: 'work',
        fields: [f('work.title', `題 ${uniq()}`, 0.9, 'nope')],
      }),
    ).toEqual({ status: 400, body: { error: 'source_not_found', field: 'work.title' } })
  })

  it('work.title 無しは 400 invalid_fields に「題名を入力してください。」', async () => {
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [f('work.description', '説明')],
    })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('invalid_fields')
    expect(r.body.details).toContain('題名を入力してください。')
  })

  it('target: 無い → 404、統合済み → 409', async () => {
    const b = await insertWork(env, { title: `統合先 ${uniq()}` })
    const a = await insertWork(env, { title: `統合元 ${uniq()}`, mergedIntoId: b })
    expect(
      await post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'work',
        target_id: 'nope',
        fields: [f('work.description', 'x')],
      }),
    ).toEqual({ status: 404, body: { error: 'target_not_found' } })
    expect(
      await post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'work',
        target_id: a,
        fields: [f('work.description', 'x')],
      }),
    ).toEqual({ status: 409, body: { error: 'target_merged' } })
  })
})

describe('POST /api/agent/proposals の書き込み', () => {
  it('create work + run の束が pending で入り、confidence は最小値、old_value は NULL', async () => {
    const src = (await post('/api/agent/sources', okSource)).body.id as string
    const title = `束の作品 ${uniq()}`
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', title, 0.95, src),
        f('work.kind', 'hall', 0.5, src),
        f('run.channel', 'performance', 0.95, src),
        f('run.venue_id', '@venue', 0.9, src),
        f('venue.name', `会場 ${uniq()}`, 0.8, src),
      ],
    })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({
      status: 'pending',
      revert_until: null,
      follow_ups: [],
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    const p = await env.DB.prepare('SELECT * FROM proposal WHERE id = ?')
      .bind(r.body.id)
      .first<Record<string, unknown>>()
    expect(p).toMatchObject({
      status: 'pending',
      kind: 'create',
      target_table: 'work',
      target_id: null,
      confidence: 0.5,
      created_by_token_id: tokenId,
    })
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM proposal_field WHERE proposal_id = ? AND old_value IS NULL AND source_id = ?',
        r.body.id,
        src,
      ),
    ).toBe(5)
    // マスタには何も書かない。change_log は提案の作成だけ（actor = トークン、proposal_id）
    expect(await count('SELECT COUNT(*) AS n FROM work WHERE title = ?', title)).toBe(0)
    const logs = await env.DB.prepare(
      'SELECT table_name, action, actor_user_id, actor_token_id FROM change_log WHERE proposal_id = ?',
    )
      .bind(r.body.id)
      .all()
    expect(logs.results).toEqual([
      { table_name: 'proposal', action: 'create', actor_user_id: null, actor_token_id: tokenId },
    ])

    // GET 1 件は項目込み
    const one = await get(`/api/agent/proposals/${r.body.id}`)
    expect(one.status).toBe(200)
    expect(one.body).toMatchObject({ id: r.body.id, status: 'pending', kind: 'create' })
    expect((one.body.fields as unknown[]).length).toBe(5)
    expect((await get('/api/agent/proposals/nope')).status).toBe(404)
  })

  it('既存の escape_id_url の create は 409 と run_id・work_id', async () => {
    const workId = await insertWork(env, { title: `既存 ${uniq()}` })
    const url = `https://escape.id/a-org/e-${uniq()}/`
    const runId = await insertRun(env, { workId, channel: 'performance', escapeIdUrl: url })
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `別の題 ${uniq()}`),
        f('run.channel', 'performance'),
        f('run.escape_id_url', url.slice(0, -1)),
      ],
    })
    expect(r).toEqual({
      status: 409,
      body: { error: 'duplicate_escape_id_url', run_id: runId, work_id: workId },
    })
  })

  it('同名の会場の create は 409 duplicate_venue と venue_id（束の @venue も）', async () => {
    const u = uniq()
    const venueId = await insertVenue(env, { name: `謎ハウス 池袋店 ${u}` })
    // 統合済みの同名は返さない
    await insertVenue(env, { name: `謎ハウス 池袋店 ${u}`, mergedIntoId: venueId })
    expect(
      await post('/api/agent/proposals', {
        kind: 'create',
        target_table: 'venue',
        fields: [f('venue.name', `謎ハウス　池袋店${u}`), f('venue.prefecture', '東京都')],
      }),
    ).toEqual({ status: 409, body: { error: 'duplicate_venue', venue_id: venueId } })
    expect(
      await post('/api/agent/proposals', {
        kind: 'create',
        target_table: 'work',
        fields: [
          f('work.title', `店舗の作品 ${uniq()}`),
          f('run.channel', 'performance'),
          f('run.venue_id', '@venue'),
          f('venue.name', `謎ハウス 池袋店 ${u}`),
        ],
      }),
    ).toEqual({ status: 409, body: { error: 'duplicate_venue', venue_id: venueId } })
  })

  it('同名の会場ができた後の同じ提案は duplicate_pending より duplicate_venue が先', async () => {
    const name = `先に提案した店舗 ${uniq()}`
    const body = { kind: 'create', target_table: 'venue', fields: [f('venue.name', name)] }
    expect((await post('/api/agent/proposals', body)).status).toBe(201)
    const venueId = await insertVenue(env, { name })
    expect(await post('/api/agent/proposals', body)).toEqual({
      status: 409,
      body: { error: 'duplicate_venue', venue_id: venueId },
    })
  })

  it('会場の update: 名前を変えなければ同名が他にあっても通り、既存と同じ名前に変えると 400', async () => {
    const name = `同名の店舗 ${uniq()}`
    await insertVenue(env, { name })
    const self = await insertVenue(env, { name, prefecture: '大阪府' })
    const keep = await post('/api/agent/proposals', {
      kind: 'update',
      target_table: 'venue',
      target_id: self,
      fields: [f('venue.prefecture', '京都府')],
    })
    expect(keep.status).toBe(201)
    const other = await insertVenue(env, { name: `別の店舗 ${uniq()}` })
    expect(
      await post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'venue',
        target_id: other,
        fields: [f('venue.name', name)],
      }),
    ).toEqual({
      status: 400,
      body: { error: 'invalid_fields', details: [`同じ名前の会場があります（${name}）。`] },
    })
  })

  it('update の old_value は Worker が今の行から入れる（agent の値は無視）。同じ値だけなら 400 no_change', async () => {
    const workId = await insertWork(env, { title: `更新 ${uniq()}`, description: '前の説明' })
    expect(
      await post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'work',
        target_id: workId,
        fields: [{ ...f('work.description', '前の説明'), old_value: 'うそ' }],
      }),
    ).toEqual({ status: 400, body: { error: 'no_change' } })
    const r = await post('/api/agent/proposals', {
      kind: 'update',
      target_table: 'work',
      target_id: workId,
      fields: [{ ...f('work.description', '新しい説明'), old_value: 'うそ' }],
    })
    expect(r.status).toBe(201)
    const pf = await env.DB.prepare(
      'SELECT old_value, new_value FROM proposal_field WHERE proposal_id = ?',
    )
      .bind(r.body.id)
      .first()
    expect(pf).toEqual({ old_value: '前の説明', new_value: '新しい説明' })
  })

  it('同じ提案 2 回は 409 duplicate_pending', async () => {
    const body = {
      kind: 'create',
      target_table: 'organization',
      fields: [f('organization.name', `団体 ${uniq()}`)],
    }
    const a = await post('/api/agent/proposals', body)
    expect(a.status).toBe(201)
    // confidence と source が違っても同じ fingerprint
    const b = await post('/api/agent/proposals', {
      ...body,
      fields: [{ ...body.fields[0], confidence: 0.4 }],
    })
    expect(b).toEqual({ status: 409, body: { error: 'duplicate_pending', proposal_id: a.body.id } })
  })

  it('rejection_memory に入れた fingerprint は 409 suppressed で行が増えない', async () => {
    const body = {
      kind: 'create',
      target_table: 'organization',
      fields: [f('organization.name', `却下 ${uniq()}`)],
    }
    const fp = await fingerprintOf({
      kind: 'create',
      targetTable: 'organization',
      targetId: null,
      items: [{ field: 'organization.name', newValue: body.fields[0].new_value }],
    })
    await env.DB.prepare(
      "INSERT INTO rejection_memory (fingerprint, reason, created_at) VALUES (?, '重複', ?)",
    )
      .bind(fp, new Date().toISOString())
      .run()
    const before = await count('SELECT COUNT(*) AS n FROM proposal')
    expect(await post('/api/agent/proposals', body)).toEqual({
      status: 409,
      body: { error: 'suppressed', reason: '重複' },
    })
    expect(await count('SELECT COUNT(*) AS n FROM proposal')).toBe(before)
  })

  it('同じ target の update 2 本目で 1 本目が superseded', async () => {
    const workId = await insertWork(env, { title: `置き換え ${uniq()}` })
    const up = (d: string) =>
      post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'work',
        target_id: workId,
        fields: [f('work.description', d)],
      })
    const a = await up('一つ目')
    const b = await up('二つ目')
    expect(a.status).toBe(201)
    expect(b.status).toBe(201)
    const st = (id: unknown) =>
      env.DB.prepare('SELECT status FROM proposal WHERE id = ?').bind(id).first('status')
    expect(await st(a.body.id)).toBe('superseded')
    expect(await st(b.body.id)).toBe('pending')
    expect(
      await count(
        "SELECT COUNT(*) AS n FROM change_log WHERE row_id = ? AND action = 'update' AND proposal_id = ?",
        a.body.id,
        b.body.id,
      ),
    ).toBe(1)
  })

  it('別のリクエスト・別の kind の pending は置き換えない', async () => {
    const workId = await insertWork(env, { title: `置き換えない ${uniq()}` })
    const into = await insertWork(env, { title: `統合先候補 ${uniq()}` })
    const reqA = await insertRequest('processing')
    const reqB = await insertRequest('processing')
    const up = (d: string, requestId?: string) =>
      post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'work',
        target_id: workId,
        request_id: requestId,
        fields: [f('work.description', d)],
      })
    const merge = await post('/api/agent/proposals', {
      kind: 'merge',
      target_table: 'work',
      target_id: workId,
      fields: [f('work.merged_into_id', into)],
    })
    const a = await up('A の説明', reqA)
    const b = await up('B の説明', reqB)
    const none = await up('依頼なしの説明')
    for (const r of [merge, a, b, none]) expect(r.status).toBe(201)
    const st = (id: unknown) =>
      env.DB.prepare('SELECT status FROM proposal WHERE id = ?').bind(id).first('status')
    for (const r of [merge, a, b, none]) expect(await st(r.body.id)).toBe('pending')
    // 同じリクエスト・同じ kind なら置き換える
    const a2 = await up('A の説明 2', reqA)
    expect(a2.status).toBe(201)
    expect(await st(a.body.id)).toBe('superseded')
    expect(await st(b.body.id)).toBe('pending')
    expect(await st(merge.body.id)).toBe('pending')
  })

  it('最大の束（作品 10 + 回 12 + 団体 3 + 会場 4 + 販売先 4 = 33 項目）が 201', async () => {
    const u = uniq()
    const fields = [
      f('work.title', `最大の束 ${u}`),
      f('work.kind', 'room'),
      f('work.primary_organization_id', '@organization'),
      f('work.official_url', `https://max-${u}.example/`),
      f('work.description', '説明'),
      f('work.player_min', '2'),
      f('work.player_max', '6'),
      f('work.estimated_minutes', '90'),
      f('work.time_limit_minutes', '60'),
      f('work.first_released_on', '2026-01-01'),
      f('run.channel', 'performance'),
      f('run.organization_id', '@organization'),
      f('run.billed_as', '名義'),
      f('run.venue_id', '@venue'),
      f('run.shop_id', null),
      f('run.start_on', '2026-01-01'),
      f('run.end_on', null),
      f('run.is_permanent', '1'),
      f('run.escape_id_url', `https://escape.id/max-org/e-${u}/`),
      f('run.ticket_url', `https://ticket-${u}.example/`),
      f('run.price_yen', '3000'),
      f('run.escape_type_raw', 'room'),
      f('organization.name', `最大の団体 ${u}`),
      f('organization.site_url', `https://org-${u}.example/`),
      f('organization.escape_id_url', `https://escape.id/max${seq}-org/`),
      f('venue.name', `最大の会場 ${u}`),
      f('venue.prefecture', '東京都'),
      f('venue.address', '住所'),
      f('venue.organization_id', '@organization'),
      f('shop.name', `最大の販売先 ${u}`),
      f('shop.kind', 'official_store'),
      f('shop.url', `https://shop-${u}.example/`),
      f('shop.organization_id', null),
    ]
    expect(fields).toHaveLength(33)
    const r = await post('/api/agent/proposals', { kind: 'create', target_table: 'work', fields })
    expect(r.status).toBe(201)
    expect(
      await count('SELECT COUNT(*) AS n FROM proposal_field WHERE proposal_id = ?', r.body.id),
    ).toBe(33)
  })

  it('販売の回で販売先を @shop にした束は 201、参照はそのまま・他の値は正規化して保存', async () => {
    const u = uniq()
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `販売の作品 ${u}`),
        f('run.channel', 'sale'),
        f('run.shop_id', '@shop'),
        f('run.price_yen', '03000'),
        f('run.ticket_url', `https://sale-${u}.example`),
        f('shop.name', `束の販売先 ${u}`),
        f('shop.kind', 'official_store'),
        f('shop.url', `https://shop-sale-${u}.example`),
      ],
    })
    expect(r.status).toBe(201)
    const vals = await env.DB.prepare(
      'SELECT field, new_value FROM proposal_field WHERE proposal_id = ? ORDER BY field',
    )
      .bind(r.body.id)
      .all()
    expect(vals.results).toEqual([
      { field: 'run.channel', new_value: 'sale' },
      { field: 'run.price_yen', new_value: '3000' },
      { field: 'run.shop_id', new_value: '@shop' },
      { field: 'run.ticket_url', new_value: `https://sale-${u}.example/` },
      { field: 'shop.kind', new_value: 'official_store' },
      { field: 'shop.name', new_value: `束の販売先 ${u}` },
      { field: 'shop.url', new_value: `https://shop-sale-${u}.example/` },
      { field: 'work.title', new_value: `販売の作品 ${u}` },
    ])
  })

  it('@shop なのに channel が sale でなければ 400 invalid_fields', async () => {
    const u = uniq()
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `公演の作品 ${u}`),
        f('run.channel', 'performance'),
        f('run.shop_id', '@shop'),
        f('shop.name', `使えない販売先 ${u}`),
        f('shop.kind', 'booth'),
      ],
    })
    expect(r).toEqual({
      status: 400,
      body: { error: 'invalid_fields', details: ['販売先は販売のときだけ選べます。'] },
    })
  })

  it('fingerprint と保存値は正規化後（URL の末尾スラッシュ・"08" と "8" が同じ）', async () => {
    const u = uniq()
    const body = (url: string, min: string) => ({
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `正規化 ${u}`),
        f('work.official_url', url),
        f('work.player_min', min),
      ],
    })
    const a = await post('/api/agent/proposals', body(`https://norm-${u}.example`, '08'))
    expect(a.status).toBe(201)
    const vals = await env.DB.prepare(
      'SELECT field, new_value FROM proposal_field WHERE proposal_id = ? ORDER BY field',
    )
      .bind(a.body.id)
      .all()
    expect(vals.results).toEqual([
      { field: 'work.official_url', new_value: `https://norm-${u}.example/` },
      { field: 'work.player_min', new_value: '8' },
      { field: 'work.title', new_value: `正規化 ${u}` },
    ])
    const b = await post('/api/agent/proposals', body(`https://norm-${u}.example/`, '8'))
    expect(b).toEqual({ status: 409, body: { error: 'duplicate_pending', proposal_id: a.body.id } })
  })

  it('link と merge の old_value・検証', async () => {
    const w1 = await insertWork(env, { title: `紐付け元 ${uniq()}` })
    const w2 = await insertWork(env, { title: `紐付け先 ${uniq()}` })
    const runId = await insertRun(env, { workId: w1, channel: 'online' })
    const l = await post('/api/agent/proposals', {
      kind: 'link',
      target_table: 'run',
      target_id: runId,
      fields: [f('run.work_id', w2)],
    })
    expect(l.status).toBe(201)
    expect(
      await env.DB.prepare('SELECT old_value FROM proposal_field WHERE proposal_id = ?')
        .bind(l.body.id)
        .first('old_value'),
    ).toBe(w1)
    expect(
      await post('/api/agent/proposals', {
        kind: 'link',
        target_table: 'run',
        target_id: runId,
        fields: [f('run.work_id', w1)],
      }),
    ).toEqual({ status: 400, body: { error: 'no_change' } })
    const m = await post('/api/agent/proposals', {
      kind: 'merge',
      target_table: 'work',
      target_id: w1,
      fields: [f('work.merged_into_id', 'nope')],
    })
    expect(m.status).toBe(400)
    expect(m.body.details).toEqual(['統合先が見つからないか、統合済みです。'])
    // update で run.work_id は書けない
    expect(
      await post('/api/agent/proposals', {
        kind: 'update',
        target_table: 'run',
        target_id: runId,
        fields: [f('run.work_id', w2)],
      }),
    ).toEqual({ status: 400, body: { error: 'unknown_field' } })
  })

  it('request が processing でない → 409、無い → 404', async () => {
    const open = await insertRequest('open')
    const body = (requestId: string) => ({
      kind: 'create',
      target_table: 'organization',
      request_id: requestId,
      fields: [f('organization.name', `依頼の団体 ${uniq()}`)],
    })
    expect(await post('/api/agent/proposals', body(open))).toEqual({
      status: 409,
      body: { error: 'request_not_processing' },
    })
    expect(await post('/api/agent/proposals', body('nope'))).toEqual({
      status: 404,
      body: { error: 'request_not_found' },
    })
  })

  it('Worker の完全一致候補が worker:title で保存される（agent の候補もそのまま）', async () => {
    const title = `候補の作品 ${uniq()}`
    const existing = await insertWork(env, { title })
    const agentWork = await insertWork(env, { title: `似た作品 ${uniq()}` })
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [f('work.title', title)],
      match_candidates: [{ table: 'work', id: agentWork, score: 0.82, reason: 'similar' }],
    })
    expect(r.status).toBe(201)
    const json = await env.DB.prepare(
      'SELECT match_candidates_json AS j FROM proposal WHERE id = ?',
    )
      .bind(r.body.id)
      .first<string>('j')
    expect(JSON.parse(json ?? '[]')).toEqual([
      { table: 'work', id: agentWork, score: 0.82, reason: 'similar' },
      { table: 'work', id: existing, score: 0.85, reason: 'worker:title' },
    ])
  })

  it('束の団体名で Worker の団体候補も入る', async () => {
    const name = `既存の団体 ${uniq()}`
    const orgId = await insertOrg(env, { name })
    const r = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'work',
      fields: [
        f('work.title', `新しい作品 ${uniq()}`),
        f('work.primary_organization_id', '@organization'),
        f('organization.name', name),
      ],
    })
    expect(r.status).toBe(201)
    const json = await env.DB.prepare(
      'SELECT match_candidates_json AS j FROM proposal WHERE id = ?',
    )
      .bind(r.body.id)
      .first<string>('j')
    expect(JSON.parse(json ?? '[]')).toContainEqual({
      table: 'organization',
      id: orgId,
      score: 1,
      reason: 'worker:name',
    })
  })
})

describe('GET /api/agent/proposals と PATCH proposed', () => {
  it('request_id で一覧。pending が 0 件のうちは proposed にできない', async () => {
    const req = await insertRequest('processing')
    expect(await send('PATCH', `/api/agent/requests/${req}`, { status: 'proposed' })).toEqual({
      status: 409,
      body: { error: 'no_pending_proposal' },
    })
    const p = await post('/api/agent/proposals', {
      kind: 'create',
      target_table: 'organization',
      request_id: req,
      fields: [f('organization.name', `一覧の団体 ${uniq()}`)],
    })
    expect(p.status).toBe(201)
    const list = await get(`/api/agent/proposals?request_id=${req}`)
    expect(list.body.items).toEqual([
      {
        id: p.body.id,
        kind: 'create',
        target_table: 'organization',
        target_id: null,
        status: 'pending',
        created_at: expect.any(String),
      },
    ])
    // request_id 無しはこのトークンが作った提案
    expect(await listAllIds('/api/agent/proposals?status=pending')).toContain(p.body.id)
    expect(await send('PATCH', `/api/agent/requests/${req}`, { status: 'proposed' })).toEqual({
      status: 200,
      body: { id: req, status: 'proposed' },
    })
  })
})

describe('GET /api/agent/proposals のページング', () => {
  it('古い順に limit 件、next と after で続き。limit は 1〜100 に収める', async () => {
    const req = await insertRequest('processing')
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      const id = ulid()
      ids.push(id)
      await env.DB.prepare(
        "INSERT INTO proposal (id, request_id, kind, target_table, status, fingerprint, created_at) VALUES (?, ?, 'create', 'work', 'pending', ?, ?)",
      )
        .bind(id, req, ulid(), new Date(Date.UTC(2026, 0, 1, 0, 0, 3 - i)).toISOString())
        .run()
    }
    // created_at の古い順（id の順とは逆）
    const order = [...ids].reverse()
    const p1 = await get(`/api/agent/proposals?request_id=${req}&limit=2`)
    expect((p1.body.items as { id: string }[]).map((i) => i.id)).toEqual(order.slice(0, 2))
    expect(p1.body.next).toBe(order[1])
    const p2 = await get(`/api/agent/proposals?request_id=${req}&limit=2&after=${p1.body.next}`)
    expect((p2.body.items as { id: string }[]).map((i) => i.id)).toEqual(order.slice(2))
    expect(p2.body.next).toBeNull()
    expect(
      ((await get(`/api/agent/proposals?request_id=${req}&limit=0`)).body.items as unknown[])
        .length,
    ).toBe(1)
    // そのリクエストに無い id の after は 400
    expect(await get(`/api/agent/proposals?request_id=${req}&after=nope`)).toEqual({
      status: 400,
      body: { error: 'invalid_after' },
    })
    const all = await get(`/api/agent/proposals?request_id=${req}&limit=999`)
    expect((all.body.items as unknown[]).length).toBe(3)
    expect(all.body.next).toBeNull()
  })
})

describe('GET /api/agent/proposals の request_id 無し・status', () => {
  // ほかのテストの提案が混ざらないよう、この節だけのトークンで引く
  let mine = { id: '', token: '' }
  let other = ''
  beforeAll(async () => {
    mine = await createToken(createDb(env.DB), 'agent-proposals-list', 90)
    other = (await createToken(createDb(env.DB), 'agent-proposals-other', 90)).id
  })
  const getMine = async (path: string): Promise<Res> => {
    const res = await app.request(path, { headers: { Authorization: `Bearer ${mine.token}` } }, env)
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  const insertProposal = async (
    by: string,
    status: string,
    at: number,
    requestId: string | null = null,
  ) => {
    const id = ulid()
    await env.DB.prepare(
      "INSERT INTO proposal (id, request_id, kind, target_table, status, fingerprint, created_by_token_id, created_at) VALUES (?, ?, 'create', 'organization', ?, ?, ?, ?)",
    )
      .bind(
        id,
        requestId,
        status,
        ulid(),
        by,
        new Date(Date.UTC(2030, 0, 1, 0, 0, at)).toISOString(),
      )
      .run()
    return id
  }
  const ids = (r: Res) => (r.body.items as { id: string }[]).map((i) => i.id)

  it('request_id 無しはこのトークンが作った提案だけ（他トークンの提案は出ない）', async () => {
    const a1 = await insertProposal(mine.id, 'pending', 1)
    const b1 = await insertProposal(other, 'pending', 2)
    const a2 = await insertProposal(mine.id, 'applied', 3)
    expect(await listAllIds('/api/agent/proposals', getMine)).toEqual([a1, a2])
    // 他トークンの提案を after にしても続きは引けない
    expect(await getMine(`/api/agent/proposals?after=${b1}`)).toEqual({
      status: 400,
      body: { error: 'invalid_after' },
    })
  })

  it('request_id 無しの頁送り（古い順、next と after）', async () => {
    const before = await listAllIds('/api/agent/proposals', getMine)
    // ほかのテストの提案より新しい時刻で入れる
    const x = [
      await insertProposal(mine.id, 'pending', 30),
      await insertProposal(mine.id, 'pending', 31),
      await insertProposal(mine.id, 'pending', 32),
    ]
    await insertProposal(other, 'pending', 33)
    let after = ''
    const seen: string[] = []
    for (;;) {
      const r = await getMine(`/api/agent/proposals?limit=2${after ? `&after=${after}` : ''}`)
      expect(r.status).toBe(200)
      expect((r.body.items as unknown[]).length).toBeLessThanOrEqual(2)
      seen.push(...ids(r))
      if (!r.body.next) break
      after = r.body.next as string
    }
    expect(seen).toEqual([...before, ...x])
  })

  it('status で絞れる（カンマ区切り）。不正値は 400 invalid_status', async () => {
    const pending = await insertProposal(mine.id, 'pending', 10)
    const rejected = await insertProposal(mine.id, 'rejected', 11)
    const onlyPending = await listAllIds('/api/agent/proposals?status=pending', getMine)
    expect(onlyPending).toContain(pending)
    expect(onlyPending).not.toContain(rejected)
    const statuses = await env.DB.prepare(
      `SELECT DISTINCT status FROM proposal WHERE id IN (${onlyPending.map(() => '?').join(',')})`,
    )
      .bind(...onlyPending)
      .all<{ status: string }>()
    expect(statuses.results.map((r) => r.status)).toEqual(['pending'])
    const both = await listAllIds('/api/agent/proposals?status=pending,rejected', getMine)
    expect(both).toEqual(expect.arrayContaining([pending, rejected]))
    for (const q of [
      'status=nope',
      'status=',
      'status=pending,nope',
      'status=create_attempt_import',
    ]) {
      expect(await getMine(`/api/agent/proposals?${q}`), q).toEqual({
        status: 400,
        body: { error: 'invalid_status' },
      })
    }
    expect((await getMine('/api/agent/proposals?request_id=x&status=nope')).status).toBe(400)
  })

  it('request_id が空・空白だけは 400 invalid_request_id（キーが無いときだけ自分の一覧）', async () => {
    for (const q of ['request_id=', 'request_id=%20%20']) {
      expect(await getMine(`/api/agent/proposals?${q}`), q).toEqual({
        status: 400,
        body: { error: 'invalid_request_id' },
      })
    }
  })

  it('request_id ありは作ったトークンを問わず、status も効く', async () => {
    const req = await insertRequest('processing')
    const a = await insertProposal(tokenId, 'pending', 20, req)
    const b = await insertProposal(other, 'rejected', 21, req)
    expect(ids(await get(`/api/agent/proposals?request_id=${req}`))).toEqual([a, b])
    expect(ids(await get(`/api/agent/proposals?request_id=${req}&status=rejected`))).toEqual([b])
    // request_id ありの after はそのリクエストの提案なら他トークンのものでもよい
    expect(ids(await get(`/api/agent/proposals?request_id=${req}&after=${a}`))).toEqual([b])
  })
})

describe('fingerprint', () => {
  const base = { kind: 'create' as const, targetTable: 'work' as const, targetId: null }
  const items = [
    { field: 'work.title', newValue: '題' },
    { field: 'run.channel', newValue: 'performance' },
  ]
  it('項目の順序が違っても同じ、値が変われば違う', async () => {
    const a = await fingerprintOf({ ...base, items })
    expect(await fingerprintOf({ ...base, items: [...items].reverse() })).toBe(a)
    expect(
      await fingerprintOf({
        ...base,
        items: [items[0], { field: 'run.channel', newValue: 'online' }],
      }),
    ).not.toBe(a)
  })

  it('confidence・source を変えても同じ', async () => {
    const withMeta = items.map((i, n) => ({ ...i, confidence: n / 3, sourceId: `s${n}` }))
    const other = items.map((i) => ({ ...i, confidence: 1, sourceId: null }))
    expect(await fingerprintOf({ ...base, items: withMeta })).toBe(
      await fingerprintOf({ ...base, items: other }),
    )
  })
})
