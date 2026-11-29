// 写真の JPEG の検査とメタデータの除去（P9。計画 §4「サーバの JPEG 検査と除去」）。
// 画素はデコードしない。SOI から SOS までのセグメントを長さで飛びながら 1 回だけ歩き、残す範囲を 1 回でコピーする。
// SOS より後ろ（エントロピー符号化データ・後続のスキャン・EOI）は読まずにそのまま残す。

// 検査に落ちた理由。応答の文言は呼び出し側が決める（理由は利用者に見せない）
export type JpegReject =
  // 先頭が FF D8 FF でない・末尾が FF D9 でない（空・PNG・GIF・WebP・SVG・HTML・EOI の後ろに FF D9 で終わらないデータ）
  | 'not_jpeg'
  // セグメントの並びが壊れている（途中で切れた・長さが 2 未満・長さが実サイズを超える・SOS の前に RSTn / SOI / EOI）
  | 'bad_segment'
  // SOS の前に、残す・落とすを決めていないマーカー（DAC・DNL・DHP・EXP・JPGn など）
  | 'unsupported_marker'
  // SOF が無い
  | 'no_frame'
  // SOF が 2 つ以上
  | 'multiple_frames'
  // 幅か高さが 0
  | 'bad_size'
  // 長辺が maxEdge を超える
  | 'too_large'

export type CleanJpeg =
  | { ok: true; bytes: Uint8Array<ArrayBuffer>; width: number; height: number }
  | { ok: false; reason: JpegReject }

const reject = (reason: JpegReject): CleanJpeg => ({ ok: false, reason })

const ascii = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0))

// 残す APPn は識別子で選ぶ: APP0 の JFIF、APP2 の ICC プロファイル、APP14 の Adobe（色変換の指定）
const KEEP_APP: ReadonlyMap<number, Uint8Array> = new Map([
  [0xe0, ascii('JFIF\0')],
  [0xe2, ascii('ICC_PROFILE\0')],
  [0xee, ascii('Adobe')],
])

// SOF0〜SOF15。C4（DHT）・C8（JPG、予約）・CC（DAC）は SOF ではない
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc

// bytes[from..to) が id で始まるか
const startsWith = (bytes: Uint8Array, from: number, to: number, id: Uint8Array) => {
  if (to - from < id.length) return false
  for (let i = 0; i < id.length; i++) if (bytes[from + i] !== id[i]) return false
  return true
}

// JPEG であること・長辺が maxEdge 以下であることを検査し、メタデータのセグメントを落とした JPEG を返す。
// 残す: SOI、APP0（JFIF）、APP2（ICC_PROFILE）、APP14（Adobe）、DQT・DHT・SOF・DRI、SOS 以降すべて。
// 落とす: それ以外の APPn（APP1 の Exif・XMP、APP2 の MPF、APP13 の IPTC など）と COM、マーカー前の 0xFF の詰め物。
// EXIF ごと落とすので Orientation も残らない（向きはクライアントの縮小時に画素へ反映する前提）。
// 入力は書き換えない。返す bytes は新しく確保した配列。幅・高さは SOF から読んだ値
export const cleanJpeg = (bytes: Uint8Array, maxEdge: number): CleanJpeg => {
  const n = bytes.length
  if (
    n < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[2] !== 0xff ||
    bytes[n - 2] !== 0xff ||
    bytes[n - 1] !== 0xd9
  ) {
    return reject('not_jpeg')
  }

  // 残す範囲 [start, end) を順に並べる（SOI は別に書く）
  const ranges: number[] = []
  let size = 2
  let width = 0
  let height = 0
  let frames = 0
  let p = 2
  for (;;) {
    if (p >= n || bytes[p] !== 0xff) return reject('bad_segment')
    // マーカーの前の 0xFF は詰め物（何個でも置ける）。最後の 0xFF からを 1 つのマーカーとして残す
    while (p < n && bytes[p] === 0xff) p++
    if (p >= n) return reject('bad_segment')
    const start = p - 1
    const m = bytes[p]
    // 長さを持たないマーカー（FF00・TEM・RSTn・SOI・EOI）は SOS より前に現れない
    if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd9)) return reject('bad_segment')
    if (p + 3 > n) return reject('bad_segment')
    // 長さは長さフィールド自身の 2 バイトを含む。2 未満だと前に進まない
    const len = (bytes[p + 1] << 8) | bytes[p + 2]
    const body = p + 3
    const end = p + 1 + len
    if (len < 2 || end > n) return reject('bad_segment')

    if (m === 0xda) {
      if (frames === 0) return reject('no_frame')
      // SOS のヘッダが末尾の EOI に食い込んでいれば壊れている
      if (end > n - 2) return reject('bad_segment')
      ranges.push(start, n)
      size += n - start
      break
    }

    let keep: boolean
    if (isSof(m)) {
      frames++
      if (frames > 1) return reject('multiple_frames')
      // 精度 1・高さ 2・幅 2・成分数 1
      if (len < 8) return reject('bad_segment')
      height = (bytes[body + 1] << 8) | bytes[body + 2]
      width = (bytes[body + 3] << 8) | bytes[body + 4]
      keep = true
    } else if (m === 0xdb || m === 0xc4 || m === 0xdd) {
      // DQT・DHT・DRI
      keep = true
    } else if (m >= 0xe0 && m <= 0xef) {
      const id = KEEP_APP.get(m)
      keep = id !== undefined && startsWith(bytes, body, end, id)
    } else if (m === 0xfe) {
      keep = false
    } else {
      return reject('unsupported_marker')
    }
    if (keep) {
      ranges.push(start, end)
      size += end - start
    }
    p = end
  }

  if (width === 0 || height === 0) return reject('bad_size')
  if (Math.max(width, height) > maxEdge) return reject('too_large')

  const out = new Uint8Array(size)
  out[0] = 0xff
  out[1] = 0xd8
  let o = 2
  for (let i = 0; i < ranges.length; i += 2) {
    out.set(bytes.subarray(ranges[i], ranges[i + 1]), o)
    o += ranges[i + 1] - ranges[i]
  }
  return { ok: true, bytes: out, width, height }
}
