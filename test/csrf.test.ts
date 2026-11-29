// CSRF（src/auth/csrf.ts）。判定は hono/csrf と同じで、Content-Type の条件だけを外したもの。
// 非安全メソッドは Sec-Fetch-Site: same-origin か Origin が APP_ORIGIN と一致すれば通す
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { csrf as honoCsrf } from 'hono/csrf'
import { beforeAll, describe, expect, it } from 'vitest'
import { csrf } from '../src/auth/csrf'
import { createDb } from '../src/db/client'
import { createToken } from '../src/db/tokens'
import type { AppEnv } from '../src/env'
import app from '../src/index'
import { randomCode } from '../src/lib/random'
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
    method = 'POST',
  }: {
    cookie: string
    contentType: string | null
    body?: string
    headers?: Record<string, string>
    method?: string
  },
) =>
  app.request(
    path,
    {
      method,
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

const FORM = 'application/x-www-form-urlencoded'

const contentTypes: [string, string | null][] = [
  ['application/json', 'application/json'],
  ['Content-Type なし', null],
  ['text/xml', 'text/xml'],
  [FORM, FORM],
]

const subjectOf = (prefix: string, ct: string | null) =>
  `${prefix}-${(ct ?? 'none').replace(/[^a-z]/g, '-')}`.slice(0, 32)

const expectForbidden = async (res: Response) => {
  expect(res.status).toBe(403)
  expect(await res.text()).toBe('Forbidden')
}

describe('別 Origin の POST は Content-Type に関係なく 403', () => {
  it.each(contentTypes)(
    'body を読まない削除ルート（%s）は 403 で、コードは消えない',
    async (_, ct) => {
      const { cookie, userId } = await loginAs(env, { subject: subjectOf('csrf-del', ct) })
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
    const { cookie, userId } = await loginAs(env, { subject: subjectOf('csrf-form', ct) })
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

describe('Sec-Fetch-Site: same-origin か、Origin が APP_ORIGIN と一致すれば通す', () => {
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

  it('Sec-Fetch-Site: cross-site / same-site / none（Origin 無し）は 403 で、状態は変わらない', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-sfs-cross' })
    for (const site of ['cross-site', 'same-site', 'none']) {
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

  it('Sec-Fetch-Site: same-origin（Origin 無し）は通る', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-sfs-same' })
    const res = await post('/settings/friends/code', {
      cookie,
      contentType: 'application/json',
      body: '{}',
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(res.status).toBe(302)
    expect(await codeOf(userId)).toBeTruthy()
  })

  it('別 Origin でも Sec-Fetch-Site: same-origin なら通る（hono/csrf と同じ。ブラウザは Sec-Fetch-Site を偽れない）', async () => {
    const { cookie, userId } = await loginAs(env, { subject: 'csrf-both' })
    const res = await post('/settings/friends/code', {
      cookie,
      contentType: 'application/json',
      body: '{}',
      headers: { Origin: EVIL, 'Sec-Fetch-Site': 'same-origin' },
    })
    expect(res.status).toBe(302)
    expect(await codeOf(userId)).toBeTruthy()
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

  describe('/f/* からのフォーム POST（Referrer-Policy: same-origin）', () => {
    const inviter = async (subject: string) => {
      const u = await loginAs(env, { subject })
      const code = randomCode(16)
      await env.DB.prepare('UPDATE user SET friend_code = ? WHERE id = ?')
        .bind(code, u.userId)
        .run()
      return { ...u, code }
    }
    const requestsBetween = (from: string, to: string) =>
      env.DB.prepare('SELECT id FROM friend_request WHERE from_user_id = ? AND to_user_id = ?')
        .bind(from, to)
        .all()
        .then((r) => r.results)

    it('Sec-Fetch-Site: same-origin なら POST /f/:code/request が通り、申請が 1 行できる', async () => {
      const me = await loginAs(env, { subject: 'csrf-null-me' })
      const inv = await inviter('csrf-null-inv')
      const res = await post(`/f/${inv.code}/request`, {
        cookie: me.cookie,
        contentType: FORM,
        headers: { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' },
      })
      expect(res.status).toBe(302)
      expect(await requestsBetween(me.userId, inv.userId)).toHaveLength(1)
    })

    it('Sec-Fetch-Site が無い・cross-site なら 403 で、行は増えない', async () => {
      const me = await loginAs(env, { subject: 'csrf-null-me2' })
      const inv = await inviter('csrf-null-inv2')
      for (const extra of [{}, { 'Sec-Fetch-Site': 'cross-site' }] as Record<string, string>[]) {
        const res = await post(`/f/${inv.code}/request`, {
          cookie: me.cookie,
          contentType: FORM,
          headers: { Origin: 'null', ...extra },
        })
        await expectForbidden(res)
      }
      expect(await requestsBetween(me.userId, inv.userId)).toHaveLength(0)
    })

    it('Origin が APP_ORIGIN と一致すれば Sec-Fetch-Site が無くても（古いブラウザ相当）通り、申請が 1 行できる', async () => {
      const me = await loginAs(env, { subject: 'csrf-old-me' })
      const inv = await inviter('csrf-old-inv')
      const res = await post(`/f/${inv.code}/request`, {
        cookie: me.cookie,
        contentType: FORM,
        headers: { Origin: ORIGIN },
      })
      expect(res.status).toBe(302)
      expect(await requestsBetween(me.userId, inv.userId)).toHaveLength(1)
    })
  })
})

describe('APP_ORIGIN の末尾の /', () => {
  const app2 = new Hono<AppEnv>()
  app2.use('*', csrf)
  app2.all('*', (c) => c.text('ok'))
  const e = { ...env, APP_ORIGIN: `${ORIGIN}/` }
  const postWith = (origin: string) =>
    app2.request('/x', { method: 'POST', headers: { 'Content-Type': FORM, Origin: origin } }, e)

  it('末尾に / が付いていても、同一 Origin の POST は通る', async () => {
    const res = await postWith(ORIGIN)
    expect(res.status).toBe(200)
  })

  it('末尾に / が付いていても、別 Origin の POST は 403', async () => {
    await expectForbidden(await postWith(EVIL))
  })
})

describe('対象のメソッド', () => {
  it.each(['PUT', 'PATCH', 'DELETE'])(
    '%s は対象（別 Origin は 403、同一 Origin はルートが無いので 404）',
    async (method) => {
      const { cookie } = await loginAs(env, { subject: `csrf-method-${method.toLowerCase()}` })
      const evil = await post('/settings/friends/code', {
        cookie,
        method,
        contentType: 'application/json',
        body: '{}',
        headers: { Origin: EVIL },
      })
      await expectForbidden(evil)
      const same = await post('/settings/friends/code', {
        cookie,
        method,
        contentType: 'application/json',
        body: '{}',
        headers: { Origin: ORIGIN },
      })
      expect(same.status).toBe(404)
    },
  )

  it.each(['HEAD', 'OPTIONS'])('%s は対象外（別 Origin でも 403 にならない）', async (method) => {
    const { cookie } = await loginAs(env, { subject: `csrf-method-${method.toLowerCase()}` })
    const res = await app.request(
      '/settings/friends',
      { method, headers: { Cookie: cookie, Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' } },
      env,
    )
    expect(res.status).not.toBe(403)
  })
})

describe('hono/csrf との同値性', () => {
  it('フォーム系 Content-Type では、メソッド × Origin × Sec-Fetch-Site のすべてで hono/csrf と同じ結果', async () => {
    const withOld = new Hono<AppEnv>()
    withOld.use('*', honoCsrf({ origin: (origin, c) => origin === c.env.APP_ORIGIN }))
    withOld.all('*', (c) => c.text('ok'))
    const withNew = new Hono<AppEnv>()
    withNew.use('*', csrf)
    withNew.all('*', (c) => c.text('ok'))
    const e = { ...env, APP_ORIGIN: ORIGIN }

    const methods = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE']
    const origins: (string | undefined)[] = [ORIGIN, EVIL, 'null', '', undefined]
    const sites: (string | undefined)[] = [
      'same-origin',
      'same-site',
      'cross-site',
      'none',
      undefined,
    ]
    const formTypes = [FORM, 'multipart/form-data; boundary=x', 'text/plain']
    let checked = 0
    for (const method of methods)
      for (const origin of origins)
        for (const site of sites)
          for (const ct of formTypes) {
            const headers: Record<string, string> = { 'Content-Type': ct }
            if (origin !== undefined) headers.Origin = origin
            if (site !== undefined) headers['Sec-Fetch-Site'] = site
            const init = () => ({ method, headers })
            const [a, b] = [
              await withOld.request('/x', init(), e),
              await withNew.request('/x', init(), e),
            ]
            const label = JSON.stringify({ method, origin, site, ct })
            expect(b.status, label).toBe(a.status)
            expect(await b.text(), label).toBe(await a.text())
            checked++
          }
    expect(checked).toBe(7 * 5 * 5 * 3)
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
