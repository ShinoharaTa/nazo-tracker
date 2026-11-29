// ネタバレ本文を UI に渡せないことの負のテスト（#66）。vitest は走らせず tsc だけが見る（tsconfig の include: test）。
// 各行の @ts-expect-error が不要になる（穴が開き直る）と tsc が "Unused '@ts-expect-error' directive" で落ちる。

import type { Context } from 'hono'
import type { Db } from '../../src/db/client'
import type { FriendAttemptStatus, OwnAttempt } from '../../src/db/scoped'
import { spoilerResponse } from '../../src/ui/spoiler'

// OwnAttempt は本文を持たない
// @ts-expect-error
export const g1 = (a: OwnAttempt) => a.spoilerMemo

// spoilerResponse は OwnAttempt を受けない
export const g2 = (c: Context, a: OwnAttempt) =>
  // @ts-expect-error
  spoilerResponse(c, a, { back: '/', tab: 'records' })

// brand が無いので手で組んだ値も受けない
export const g3 = (c: Context) =>
  spoilerResponse(
    c,
    // @ts-expect-error
    { attemptId: 'x', workTitle: 'x', spoilerMemo: 'x' },
    { back: '/', tab: 'records' },
  )

// フレンドの射影は本文を持たない
// @ts-expect-error
export const g4 = (r: FriendAttemptStatus) => r.spoilerMemo

// createDb は schema を渡さないので relational query（db.query.*）は使えない（#60）
// @ts-expect-error
export const g5 = (db: Db) => db.query.attempt
