// CSRF（src/auth/csrf.ts）。Content-Type に関係なく、非安全メソッドは Origin（無ければ Sec-Fetch-Site）を見る
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../src/db/client'
import { createToken } from '../src/db/tokens'
import app from '../src/index'
import { loginAs, ORIGIN } from './helpers/auth'

const EVIL = 'https://evil.example'

// Content-Type を付けないときは null
const post = (
  path: string,
  {
    cookie,
    contentType,
    body = '',
    headers = {},
  }: {
    cookie: string
    contentType: string | null
    body?: string
    headers?: Record<string, string>
  },
) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: {
        Cookie: cookie,
        ...(contentType ? { 'Content-Type': contentType } : {}),
        ...headers,
      },
      body,
    },
    env,
  )

const codeOf = (userId: string) =>
  env.DB.prepare('SELECT friend_code AS v FROM user WHERE id = ?')
    .bind(userId)
    .first<{ v: string | null }>()
    .then((r) => r?.v)

const displayNameOf = (userId: string) =>
  env.DB.prepare('SELECT display_name AS v FROM user WHERE id = ?')
    .bind(userId)
    .first<{ v: string }>()
    .then((r) => r?.v)

const contentTypes: [string, string | null][] = [
  ['application/json', 'application/json'],
  ['Content-Type なし', null],
  ['text/xml', 'text/xml'],
]

const expectForbidden = async (res: Response) => {
  expect(res.status).toBe(403)
  expect(await res.text()).toBe('Forbidden')
}

describe('別 Origin の POST は Content-Type に関係なく 403', () => {
  it.each(contentTypes)(
    'body を読まない削除ルート（%s）は 403 で、コードは消えない',
    async (_, ct) => {
      const { cookie, userId } = await loginAs(env, {
        subject: `csrf-del-${(ct ?? 'none').replace('/', '-')}`,
      })
      await post('/settings/friends/code', {
        cookie,
        contentType: null,
        headers: { Origin: ORIGIN },
      })
      const code = await codeOf(userId)
      expect(code).toBeTruthy()
      const res = await post('/settings/friends/code/delete', {
        cookie,
        contentType: ct,
        body: ct === 'application/json' ? '{}' : '',
        headers: { Origin: EVIL },
      })
      await expectForbidden(res)
      expect(await codeOf(userId)).toBe(code)
    },
  )

  it.each(contentTypes)('フォームのルート（%s）は 403 で、表示名は変わらない', async (_, ct) => {
    const { cookie, userId } = await loginAs(env, {
      subject: `csrf-form-${(ct ?? 'none').replace('/', '-')}`,
    })
    const before = await displayNameOf(userId)
    const res = await post('/settings/name', {
      cookie,
      contentType: ct,
      body: ct === 'application/json' ? JSON.stringify({ displayName: 'x' }) : 'displayName=x',
      headers: { Origin: EVIL },
    })
    await expectForbidden(res)
    expect(await displayNameOf(userId)).toBe(before)
  })
})

describe('Origin が無いときは Sec-Fetch-Site を見る', () => {
  it('同一 Origin の application/json の POST は今までどおり処理される', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-json-same' })
    const res = await post('/settings/friends/code', {
      cookie,
      contentType: 'application/json',
      body: '{}',
      headers: { Origin: ORIGIN },
    })
    expect(res.status).toBe(302)
    expect(await codeOf(userId)).toBeTruthy()
  })

  it('Sec-Fetch-Site: cross-site / same-site（Origin 無し）は 403 で、状態は変わらない', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-sfs-cross' })
    for (const site of ['cross-site', 'same-site']) {
      const res = await post('/settings/friends/code', {
        cookie,
        contentType: 'application/json',
        body: '{}',
        headers: { 'Sec-Fetch-Site': site },
      })
      await expectForbidden(res)
    }
    expect(await codeOf(userId)).toBeNull()
  })

  it('Sec-Fetch-Site: same-origin / none（Origin 無し）は通る', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-sfs-same' })
    const res = await post('/settings/friends/code', {
      cookie,
      contentType: 'application/json',
      body: '{}',
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(res.status).toBe(302)
    const code = await codeOf(userId)
    expect(code).toBeTruthy()
    const del = await post('/settings/friends/code/delete', {
      cookie,
      contentType: null,
      headers: { 'Sec-Fetch-Site': 'none' },
    })
    expect(del.status).toBe(302)
    expect(await codeOf(userId)).toBeNull()
  })

  it('Origin も Sec-Fetch-Site も無いと、Content-Type に関係なく 403', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-none' })
    for (const [, ct] of contentTypes) {
      const res = await post('/settings/friends/code', {
        cookie,
        contentType: ct,
        body: ct === 'application/json' ? '{}' : '',
      })
      await expectForbidden(res)
    }
    expect(await codeOf(userId)).toBeNull()
  })

  it('Origin があれば Sec-Fetch-Site: same-origin でも Origin の照合で決まる', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-both' })
    const res = await post('/settings/friends/code', {
      cookie,
      contentType: 'application/json',
      body: '{}',
      headers: { Origin: EVIL, 'Sec-Fetch-Site': 'same-origin' },
    })
    await expectForbidden(res)
    expect(await codeOf(userId)).toBeNull()
  })
})

describe('影響しないもの', () => {
  it('GET は Origin・Sec-Fetch-Site に関係なく通る', async () => {
    const { cookie } = await loginAs(env, { subject: 'csrf-get' })
    const res = await app.request(
      '/settings/friends',
      { headers: { Cookie: cookie, Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' } },
      env,
    )
    expect(res.status).toBe(200)
  })

  describe('/api/agent/*（Bearer）の POST', () => {
    let token = ''
    beforeAll(async () => {
      token = (await createToken(createDb(env.DB), 'csrf-agent', 90)).token
    })

    const okSource = {
      url: 'https://escape.id/foo-org/e-bar/',
      method: 'escape_mcp',
      fetched_at: '2026-11-11T01:02:03Z',
      robots_checked: 0,
    }

    it.each([
      ['Origin 無し', {}],
      ['別 Origin', { Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' }],
    ])('%s でも今までどおり通る', async (_, headers: Record<string, string>) => {
      const res = await app.request(
        '/api/agent/sources',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...headers,
          },
          body: JSON.stringify(okSource),
        },
        env,
      )
      expect(res.status).toBe(201)
    })
  })
})
