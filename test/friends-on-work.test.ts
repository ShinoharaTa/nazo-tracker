import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { deleteAccount } from '../src/auth/account'
import { createDb } from '../src/db/client'
import { scopedTo } from '../src/db/scoped'
import app from '../src/index'
import { ulid } from '../src/lib/id'
import { nowIso } from '../src/lib/time'
import { loginAs } from './helpers/auth'
import { insertWork } from './helpers/master'
import { insertAttempt } from './helpers/records'

const db = createDb(env.DB)

const get = (path: string, cookie?: string) =>
  app.request(path, { headers: cookie ? { Cookie: cookie } : {} }, env)

const member = async (subject: string, name: string) => {
  const u = await loginAs(env, { subject })
  await env.DB.prepare('UPDATE user SET display_name = ? WHERE id = ?').bind(name, u.userId).run()
  return { ...u, name }
}

// ログインしないフレンド（人数を数えるだけ）
const insertUser = async (name: string) => {
  const id = ulid()
  await env.DB.prepare('INSERT INTO user (id, display_name, created_at) VALUES (?, ?, ?)')
    .bind(id, name, nowIso())
    .run()
  return id
}

const makeFriends = (a: string, b: string) =>
  env.DB.prepare('INSERT INTO friendship (user_lo, user_hi, created_at) VALUES (?, ?, ?)')
    .bind(a < b ? a : b, a < b ? b : a, nowIso())
    .run()

const blockUser = (from: string, to: string) =>
  env.DB.prepare('INSERT INTO block (user_id, blocked_user_id, created_at) VALUES (?, ?, ?)')
    .bind(from, to, nowIso())
    .run()

// フレンドを作り、その作品に status の記録を 1 件ずつ入れる
const friendWith = async (me: string, name: string, workId: string, ...statuses: string[]) => {
  const id = await insertUser(name)
  await makeFriends(me, id)
  for (const [i, status] of statuses.entries()) {
    await insertAttempt(env, { userId: id, workId, status, attemptNo: i + 1 })
  }
  return id
}

const friendsLine = (html: string) => html.match(/うちフレンド \d+ 人/g) ?? []

// 名前の一覧（「表示名 — クリア / 失敗」）を [userId, 表示名, 結果] で
const listOf = (html: string) =>
  [...html.matchAll(/<li><a href="\/friends\/([^"]+)">([^<]*)<\/a> — (クリア|失敗)<\/li>/g)].map(
    (m) => [m[1], m[2], m[3]],
  )

describe('scopedTo(viewer).friendsPlayed(workId)', () => {
  it('cleared / failed のフレンドだけ数える（purchased・in_progress・dropped は数えない）', async () => {
    const me = await member('fow-status-me', 'わたし')
    const work = await insertWork(env, { title: 'ステータスの作品' })
    const c = await friendWith(me.userId, 'クリアした', work, 'cleared')
    const f = await friendWith(me.userId, '失敗した', work, 'failed')
    await friendWith(me.userId, '買った', work, 'purchased')
    await friendWith(me.userId, '進行中', work, 'in_progress')
    await friendWith(me.userId, '断念', work, 'dropped')
    const rows = await scopedTo(db, me.userId).friendsPlayed(work)
    expect(rows.map((r) => r.userId).sort()).toEqual([c, f].sort())
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['displayName', 'result', 'userId'])
  })

  it('同じフレンドの複数の記録は 1 人。cleared が 1 つでもあれば cleared、無ければ failed', async () => {
    const me = await member('fow-multi-me', 'わたし')
    const work = await insertWork(env, { title: '複数回の作品' })
    const both = await friendWith(me.userId, 'あ', work, 'failed', 'cleared', 'failed')
    const fails = await friendWith(me.userId, 'い', work, 'failed', 'failed')
    const rows = await scopedTo(db, me.userId).friendsPlayed(work)
    expect(rows).toEqual([
      { userId: both, displayName: 'あ', result: 'cleared' },
      { userId: fails, displayName: 'い', result: 'failed' },
    ])
  })

  it('フレンドでない人・ブロックした人・ブロックされた人・退会した人は数えない。他の作品の記録も数えない', async () => {
    const me = await member('fow-auth-me', 'わたし')
    const work = await insertWork(env, { title: '認可の作品' })
    const other = await insertWork(env, { title: '別の作品' })
    const ok = await friendWith(me.userId, 'のこる', work, 'cleared')
    await friendWith(me.userId, '別の作品だけ', other, 'cleared')
    const stranger = await insertUser('しらないひと')
    await insertAttempt(env, { userId: stranger, workId: work, status: 'cleared' })
    // friendship が残っていても block があれば数えない（両方向）
    const blockedByMe = await friendWith(me.userId, 'ぶろっくした', work, 'cleared')
    await blockUser(me.userId, blockedByMe)
    const blockedMe = await friendWith(me.userId, 'ぶろっくされた', work, 'cleared')
    await blockUser(blockedMe, me.userId)
    // friendship が残っていても deleted_at があれば数えない
    const gone = await friendWith(me.userId, 'たいかい', work, 'cleared')
    await env.DB.prepare('UPDATE user SET deleted_at = ? WHERE id = ?').bind(nowIso(), gone).run()
    // 退会の処理を通した人
    const deleted = await member('fow-auth-deleted', 'たいかいずみ')
    await makeFriends(me.userId, deleted.userId)
    await insertAttempt(env, { userId: deleted.userId, workId: work, status: 'cleared' })
    await deleteAccount(db, deleted.userId)
    // 自分の記録も数えない
    await insertAttempt(env, { userId: me.userId, workId: work, status: 'cleared' })

    const rows = await scopedTo(db, me.userId).friendsPlayed(work)
    expect(rows.map((r) => r.userId)).toEqual([ok])
  })

  it('share_override = hidden の記録と、default_share_level = none のフレンドは数えない', async () => {
    const me = await member('fow-share-me', 'わたし')
    const work = await insertWork(env, { title: '共有範囲の作品' })
    const hidden = await friendWith(me.userId, 'かくした', work, 'cleared')
    const none = await friendWith(me.userId, 'みせない', work, 'cleared')
    const ok = await friendWith(me.userId, 'みせる', work, 'cleared')
    await env.DB.prepare("UPDATE attempt SET share_override = 'hidden' WHERE user_id = ?")
      .bind(hidden)
      .run()
    await env.DB.prepare("UPDATE user SET default_share_level = 'none' WHERE id = ?")
      .bind(none)
      .run()
    const rows = await scopedTo(db, me.userId).friendsPlayed(work)
    expect(rows.map((r) => r.userId)).toEqual([ok])
  })
})

describe('GET /works/:id の「うちフレンド n 人」', () => {
  it('匿名人数の下に人数と「表示名 — クリア / 失敗」を表示名の昇順で出す。表示名は /friends/:userId へ', async () => {
    const me = await member('fow-page-me', 'わたし')
    const work = await insertWork(env, { title: '一覧の作品' })
    const u = await friendWith(me.userId, 'うみ', work, 'failed')
    const a = await friendWith(me.userId, 'あおい', work, 'failed', 'cleared')
    const i = await friendWith(me.userId, 'いろは', work, 'failed')
    const res = await get(`/works/${work}`, me.cookie)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const html = await res.text()
    expect(friendsLine(html)).toEqual(['うちフレンド 3 人'])
    expect(listOf(html)).toEqual([
      [a, 'あおい', 'クリア'],
      [i, 'いろは', '失敗'],
      [u, 'うみ', '失敗'],
    ])
    // 匿名人数（.work-nums）の後ろに別行で出る
    expect(html.indexOf('class="work-nums"')).toBeGreaterThan(-1)
    expect(html.indexOf('class="work-friends"')).toBeGreaterThan(html.indexOf('class="work-nums"'))
    expect(html).not.toContain('ほか')
  })

  it('exclude_from_counts = 1 のフレンドも数える（匿名人数からは外れる）', async () => {
    const me = await member('fow-excl-me', 'わたし')
    const work = await insertWork(env, { title: 'オプトアウトの作品' })
    const ex = await friendWith(me.userId, 'はずした', work, 'cleared')
    await env.DB.prepare('UPDATE user SET exclude_from_counts = 1 WHERE id = ?').bind(ex).run()
    const html = await (await get(`/works/${work}`, me.cookie)).text()
    expect(html).not.toContain('<p class="work-nums">')
    expect(html).toContain('<p class="note">まだ記録はありません</p>')
    expect(friendsLine(html)).toEqual(['うちフレンド 1 人'])
    expect(listOf(html)).toEqual([[ex, 'はずした', 'クリア']])
  })

  it('20 人まで並べ、超えた分は「ほか n 人」', async () => {
    const me = await member('fow-many-me', 'わたし')
    const work = await insertWork(env, { title: '大人数の作品' })
    const ids: string[] = []
    for (let n = 1; n <= 22; n++) {
      ids.push(await friendWith(me.userId, `f${String(n).padStart(2, '0')}`, work, 'cleared'))
    }
    const html = await (await get(`/works/${work}`, me.cookie)).text()
    expect(friendsLine(html)).toEqual(['うちフレンド 22 人'])
    const list = listOf(html)
    expect(list.map((r) => r[1])).toEqual(
      Array.from({ length: 20 }, (_, k) => `f${String(k + 1).padStart(2, '0')}`),
    )
    expect(html).toContain('<li>ほか 2 人</li>')
    expect(html).not.toContain(`/friends/${ids[20]}`)
  })

  it('フレンドが 0 人なら何も出さない', async () => {
    const me = await member('fow-zero-me', 'わたし')
    const work = await insertWork(env, { title: '0 人の作品' })
    const other = await insertUser('しらないひと')
    await insertAttempt(env, { userId: other, workId: work, status: 'cleared' })
    const html = await (await get(`/works/${work}`, me.cookie)).text()
    expect(html).toContain('<p class="work-nums">プレイ済み 1 人</p>')
    expect(html).not.toContain('うちフレンド')
    expect(html).not.toContain('work-friends')
  })

  it('未ログインは何も出さず、応答（本文・Cache-Control）はフレンドの有無で変わらない', async () => {
    const me = await member('fow-anon-me', 'わたし')
    const work = await insertWork(env, { title: '未ログインの作品' })
    const before = await get(`/works/${work}`)
    const beforeHtml = await before.text()
    // 匿名人数が動かないよう、オプトアウトしたフレンドで確かめる
    const fr = await friendWith(me.userId, 'ともだち', work, 'cleared')
    await env.DB.prepare('UPDATE user SET exclude_from_counts = 1 WHERE id = ?').bind(fr).run()
    expect(await scopedTo(db, me.userId).friendsPlayed(work)).toHaveLength(1)
    const after = await get(`/works/${work}`)
    expect(after.status).toBe(200)
    // 共有キャッシュに載せられるまま（private / no-store を付けない）
    expect(after.headers.get('cache-control')).toBe(before.headers.get('cache-control'))
    expect(after.headers.get('cache-control') ?? '').not.toMatch(/private|no-store/)
    const afterHtml = await after.text()
    expect(afterHtml).not.toContain('うちフレンド')
    expect(afterHtml).not.toContain('work-friends')
    expect(afterHtml).not.toContain('/friends/')
    expect(afterHtml).toBe(beforeHtml)
  })
})

describe('記録詳細の「うちフレンド n 人」', () => {
  it('人数の 1 行だけ出し、作品ページへリンクする（名前は並べない）', async () => {
    const me = await member('fow-rec-me', 'わたし')
    const work = await insertWork(env, { title: '記録詳細の作品' })
    const fr = await friendWith(me.userId, 'ともだち', work, 'cleared')
    const a = await insertAttempt(env, { userId: me.userId, workId: work, status: 'cleared' })
    const html = await (await get(`/records/${a}`, me.cookie)).text()
    expect(html).toContain(`<p><a href="/works/${work}">うちフレンド 1 人</a></p>`)
    expect(html).not.toContain(`/friends/${fr}`)
    expect(html).not.toContain('ともだち')
  })

  it('フレンドが 0 人なら何も出さない', async () => {
    const me = await member('fow-rec-zero-me', 'わたし')
    const work = await insertWork(env, { title: '記録詳細 0 人の作品' })
    const a = await insertAttempt(env, { userId: me.userId, workId: work, status: 'cleared' })
    const html = await (await get(`/records/${a}`, me.cookie)).text()
    expect(html).not.toContain('うちフレンド')
    expect(html).not.toContain('work-friends')
  })
})
