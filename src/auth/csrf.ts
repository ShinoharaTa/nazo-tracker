// CSRF（docs/auth.md §7）。hono/csrf はフォーム系 Content-Type しか見ないので、Content-Type に関係なく検査する。
// 判定は hono/csrf と同じ（Content-Type の条件だけを外したもの）。/api/agent（Bearer、cookie を使わない）は
// これより前で応答するので対象外

import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../env'
import { trimOrigin } from '../lib/url'

const SAFE_METHOD = /^(GET|HEAD|OPTIONS)$/

// Sec-Fetch-Site: same-origin か、Origin が APP_ORIGIN（末尾の / は落とす）と一致すれば通す。
// /f/* は Referrer-Policy: same-origin なので、そこからのフォーム POST も Origin は null にならない
const isAllowed = (origin: string | undefined, site: string | undefined, appOrigin: string) =>
  site === 'same-origin' || (origin !== undefined && origin === appOrigin)

export const csrf = createMiddleware<AppEnv>(async (c, next) => {
  if (
    !SAFE_METHOD.test(c.req.method) &&
    !isAllowed(c.req.header('Origin'), c.req.header('Sec-Fetch-Site'), trimOrigin(c.env.APP_ORIGIN))
  ) {
    // 応答は hono/csrf と同じ（本文 Forbidden の 403）
    throw new HTTPException(403, { res: new Response('Forbidden', { status: 403 }) })
  }
  await next()
})
