// 写真（記録に貼る画像）の上限。値はここ 1 か所に置く（docs/design.md §3.4.1）

// 本体 1 枚の上限
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024
// サムネ 1 枚の上限
export const THUMB_MAX_BYTES = 200 * 1024
// 1 つの記録に付けられる枚数
export const PHOTOS_PER_ATTEMPT = 4
// 1 人の合計（image.bytes の SUM）
export const USER_MAX_BYTES = 300 * 1024 * 1024
// 全ユーザーの合計。R2 の無料枠 10GB の 8 割で追加を止める（設計書に無い追加）
export const TOTAL_MAX_BYTES = 8 * 1024 ** 3
