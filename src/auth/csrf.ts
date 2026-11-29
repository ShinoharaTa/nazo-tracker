// CSRF（docs/auth.md §7）。hono/csrf はフォーム系 Content-Type しか見ないので、Content-Type に関係なく検査する。
// /api/agent（Bearer、cookie を使わない）はこれより前で応答するので対象外

import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../env'

const SAFE_METHOD = /^(GET|HEAD|OPTIONS)$/

// Origin があれば APP_ORIGIN と一致するときだけ通す。無ければ Sec-Fetch-Site が same-origin / none のときだけ通す。
// どちらも無いリクエストは 403（hono/csrf のときのフォーム POST と同じ）
const isAllowed = (origin: string | undefined, site: string | undefined, appOrigin: string) => {
  if (origin !== undefined) return origin === appOrigin
  return site === 'same-origin' || site === 'none'
}

export const csrf = createMiddleware<AppEnv>(async (c, next) => {
  if (
    !SAFE_METHOD.test(c.req.method) &&
    !isAllowed(c.req.header('Origin'), c.req.header('Sec-Fetch-Site'), c.env.APP_ORIGIN)
  ) {
    // 応答は hono/csrf と同じ（本文 Forbidden の 403）
    throw new HTTPException(403, { res: new Response('Forbidden', { status: 403 }) })
  }
  await next()
})
