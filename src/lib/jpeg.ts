// 写真の JPEG の検査とメタデータの除去（P9。計画 §4「サーバの JPEG 検査と除去」）。
// 画素はデコードしない。SOI から最初の EOI までを 1 回だけ歩き（セグメントは長さで飛び、スキャンのデータは 0xFF だけを探す）、
// 残す範囲を 1 回でコピーする。計画では「SOS より後ろは読まない」だったが、EOI の後ろに付いた 2 枚目の画像（MPF・連結）や
// スキャンの間の APPn に位置情報が残るので、最初の EOI で切り、スキャンの間も同じ規則で落とす（PR #197 のレビュー）。

// 検査に落ちた理由。応答の文言は呼び出し側が決める（理由は利用者に見せない）
export type JpegReject =
  // 先頭が FF D8 FF でない（空・PNG・GIF・WebP・SVG・HTML）
  | 'not_jpeg'
  // セグメントの並びが壊れている（EOI に着く前に切れた・長さが 2 未満・長さが実サイズを超える・
  // セグメントの位置に RSTn / SOI・SOS の前に EOI）
  | 'bad_segment'
  // 残す・落とすを決めていないマーカー（DAC・DNL・DHP・EXP・JPGn など）
  | 'unsupported_marker'
  // SOF が無い
  | 'no_frame'
  // SOF が 2 つ以上（SOS の後ろの SOF も含む）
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

// 残す APPn は識別子で選ぶ: APP0 の JFIF（サムネは落とす）、APP2 の ICC プロファイル、APP14 の Adobe（色変換の指定）
const JFIF = ascii('JFIF\0')
const KEEP_APP: ReadonlyMap<number, Uint8Array> = new Map([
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

// JFIF の APP0 のうち、サムネを除いた先頭（識別子 5・版 2・単位 1・密度 4）の長さ。標準形はこれ + サムネの縦横 2 = 長さ 16
const JFIF_HEAD = 12

// JPEG であること・長辺が maxEdge 以下であることを検査し、メタデータのセグメントを落とした JPEG を返す。
// 残す: SOI、APP0（JFIF。サムネは落として長さ 16 の標準形にする）、APP2（ICC_PROFILE）、APP14（Adobe）、
// DQT・DHT・SOF・DRI・SOS とスキャンのデータ、最初の EOI。
// 落とす: それ以外の APPn（APP1 の Exif・XMP、APP2 の MPF、APP13 の IPTC など）と COM（スキャンの間に出る物も）、
// マーカー前の 0xFF の詰め物、最初の EOI より後ろ全部（MPF の 2 枚目・連結した JPEG・末尾のゴミ）。
// EXIF ごと落とすので Orientation も残らない（向きはクライアントの縮小時に画素へ反映する前提）。
// 入力は書き換えない。返す bytes は新しく確保した配列。幅・高さは SOF から読んだ値
export const cleanJpeg = (bytes: Uint8Array, maxEdge: number): CleanJpeg => {
  const n = bytes.length
  if (n < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return reject('not_jpeg')
  }

  // 出力の部品。入力の連続した範囲はまとめて 1 つの view（subarray）にし、書き換えた JFIF だけ別の配列
  const parts: Uint8Array[] = []
  let size = 0
  let runStart = 0
  let runEnd = 2 // SOI
  const flush = () => {
    if (runEnd > runStart) {
      parts.push(bytes.subarray(runStart, runEnd))
      size += runEnd - runStart
    }
  }
  const keep = (start: number, end: number) => {
    if (start !== runEnd) {
      flush()
      runStart = start
    }
    runEnd = end
  }

  let width = 0
  let height = 0
  let frames = 0
  let scans = 0
  let p = 2
  for (;;) {
    if (p >= n || bytes[p] !== 0xff) return reject('bad_segment')
    // マーカーの前の 0xFF は詰め物（何個でも置ける）。最後の 0xFF からを 1 つのマーカーとして残す
    while (p < n && bytes[p] === 0xff) p++
    if (p >= n) return reject('bad_segment')
    const start = p - 1
    const m = bytes[p]
    if (m === 0xd9) {
      // EOI。スキャンが 1 つも無ければ画像ではない。ここで出力を終え、後ろは読まない
      if (scans === 0) return reject('bad_segment')
      keep(start, p + 1)
      break
    }
    // 長さを持たないマーカー（FF00・TEM・RSTn・SOI）はセグメントの位置に現れない（RSTn はスキャンのデータの中で読む）
    if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd8)) return reject('bad_segment')
    if (p + 3 > n) return reject('bad_segment')
    // 長さは長さフィールド自身の 2 バイトを含む。2 未満だと前に進まない
    const len = (bytes[p + 1] << 8) | bytes[p + 2]
    const body = p + 3
    const end = p + 1 + len
    if (len < 2 || end > n) return reject('bad_segment')

    if (m === 0xda) {
      if (frames === 0) return reject('no_frame')
      scans++
      // スキャンのデータ: 0xFF の後ろが 00（詰め物）・RSTn・0xFF（fill）ならデータの続き、それ以外のマーカーで終わる
      let q = end
      for (;;) {
        // 次の 0xFF を探す。近く（32 バイト）は自前で見て、無ければ indexOf で飛ぶ
        // （indexOf だけだと FF 00 / RSTn が詰まった入力で呼び出しが 100 万回を超えて遅い。2MB で 25ms → 6ms）
        let ff = q
        const near = Math.min(n, q + 32)
        while (ff < near && bytes[ff] !== 0xff) ff++
        if (ff === near) ff = bytes.indexOf(0xff, near)
        if (ff === -1 || ff >= n) return reject('bad_segment')
        let k = ff + 1
        while (k < n && bytes[k] === 0xff) k++
        if (k >= n) return reject('bad_segment')
        const next = bytes[k]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          q = k + 1
          continue
        }
        // データの終わりは最初の 0xFF の手前（続く 0xFF はマーカー前の詰め物として次で読み飛ばす）
        keep(start, ff)
        p = ff
        break
      }
      continue
    }

    if (isSof(m)) {
      frames++
      if (frames > 1) return reject('multiple_frames')
      // 精度 1・高さ 2・幅 2・成分数 1
      if (len < 8) return reject('bad_segment')
      height = (bytes[body + 1] << 8) | bytes[body + 2]
      width = (bytes[body + 3] << 8) | bytes[body + 4]
      keep(start, end)
    } else if (m === 0xdb || m === 0xc4 || m === 0xdd) {
      // DQT・DHT・DRI
      keep(start, end)
    } else if (m === 0xe0) {
      // JFIF: サムネ（縦横が 0 以外・長さが 16 を超える）があれば、先頭の値だけ残した長さ 16 に書き換える。16 未満は落とす
      if (startsWith(bytes, body, end, JFIF) && len >= 16) {
        if (len === 16 && bytes[body + JFIF_HEAD] === 0 && bytes[body + JFIF_HEAD + 1] === 0) {
          keep(start, end)
        } else {
          flush()
          const app0 = new Uint8Array(18)
          app0.set([0xff, 0xe0, 0x00, 0x10])
          app0.set(bytes.subarray(body, body + JFIF_HEAD), 4)
          parts.push(app0)
          size += app0.length
          runStart = runEnd = end
        }
      }
    } else if (m >= 0xe1 && m <= 0xef) {
      const id = KEEP_APP.get(m)
      if (id !== undefined && startsWith(bytes, body, end, id)) keep(start, end)
    } else if (m !== 0xfe) {
      // COM は落とす。それ以外は未対応
      return reject('unsupported_marker')
    }
    p = end
  }
  flush()

  if (width === 0 || height === 0) return reject('bad_size')
  if (Math.max(width, height) > maxEdge) return reject('too_large')

  const out = new Uint8Array(size)
  let o = 0
  for (const part of parts) {
    out.set(part, o)
    o += part.length
  }
  return { ok: true, bytes: out, width, height }
}
