import { drizzle } from 'drizzle-orm/d1'

// schema を渡さない（db.query.* の relational query で scopedTo を通らずに記録を読ませない。docs/auth.md §6）
export const createDb = (d1: D1Database) => drizzle(d1)

export type Db = ReturnType<typeof createDb>
