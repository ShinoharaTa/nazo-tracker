// 写真の JPEG の検査とメタデータの除去（P9。計画 §4「サーバの JPEG 検査と除去」）。
// 受け入れる形は、スマホのブラウザの canvas（toBlob('image/jpeg')）が出す JPEG の形に絞る。迷う物は残さず、通さない。
// 画素はデコードしない。SOI から最初の EOI までを 1 回だけ歩き（セグメントは長さで飛び、スキャンのデータは 0xFF だけを探す）、
// 残す範囲を連結して 1 回コピーする。計画では「SOS より後ろは読まない」だったが、EOI の後ろに付いた 2 枚目の画像（MPF・連結）や
// スキャンの間の APPn に位置情報が残るので、最初の EOI で切り、スキャンの間も同じ規則で落とす（PR #197 のレビュー）。
//
// 保証: 出力に残るのは SOI・標準形（長さ 16・サムネなし）の JFIF APP0・DQT・SOF0/1/2・DHT・DRI・SOS とスキャンのデータ・
// RSTn・EOI だけ。JFIF 以外の APPn（Exif・XMP・ICC・MPF・IPTC など）と COM は残らない。
// DQT / DHT の表の値とスキャンのデータの中身は検査しない（画素をデコードしないため）。そこに任意のバイト列を埋めた細工ファイルは通るが、
// EXIF・XMP・MPF などのメタデータとして読める形では残らない。
// 向き（Orientation）は EXIF ごと落ちる。クライアントが canvas に描くときに画素へ焼き込む前提（createImageBitmap の既定）。

// 検査に落ちた理由。応答の文言は呼び出し側が決める（理由は利用者に見せない）
export type JpegReject =
  // 先頭が FF D8 FF でない（空・PNG・GIF・WebP・SVG・HTML）
  | 'not_jpeg'
  // セグメントの並び・中身の形が壊れている（EOI に着く前に切れた・長さが 2 未満・長さが実サイズを超える・
  // セグメントの位置に RSTn / SOI・SOS の前に EOI・SOF / SOS / DRI / DQT / DHT の長さや値が合わない・
  // SOS の前に DQT / DHT が無い・スキャンのデータが空・セグメントやスキャンが多すぎる・
  // fill が 16 個を超える・スキャンのデータ中の FF 00 / RSTn が多すぎる）
  | 'bad_segment'
  // 受け入れない種類のマーカー（SOF0/1/2 以外の SOF・Adobe の APP14・DAC・DNL・DHP・EXP・JPGn など）
  | 'unsupported_marker'
  // SOS の前に SOF が無い
  | 'no_frame'
  // SOF が 2 つ以上（SOS の後ろの SOF も含む）
  | 'multiple_frames'
  // 幅か高さが 0
  | 'bad_size'
  // 長辺が maxEdge を超える（maxEdge が 1 以上の整数でないときも）
  | 'too_large'

export type CleanJpeg =
  | { ok: true; bytes: Uint8Array<ArrayBuffer>; width: number; height: number }
  | { ok: false; reason: JpegReject }

const reject = (reason: JpegReject): CleanJpeg => ({ ok: false, reason })

const ascii = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0))
const JFIF = ascii('JFIF\0')
const ADOBE = ascii('Adobe')

// SOI から EOI までのマーカーの数の上限（スキャンのデータ中の RSTn は数えない）。
// 実ファイルは多くても数十（progressive でスキャン約 10 + 表）。小さいセグメントを大量に並べた入力を早く落とす
const MAX_SEGMENTS = 512
// スキャン（SOS）の数の上限。progressive でも 10 前後
const MAX_SCANS = 64
// 連続する 0xFF の詰め物（fill）の上限。エンコーダは普通出さない（JPEG の仕様上は何個でも置けるが、通さない）
const MAX_FILL = 16
// スキャンのデータ中の「0xFF で始まる並び」（FF 00・RSTn・fill を合わせた数）の上限は SCAN_FF_BASE + データのバイト数 / SCAN_FF_RATIO。
// 実データでは FF 00 は約 1/256 バイト、RSTn は MCU 行ごと程度なので、正当なファイルはこの上限の 1 割にも届かない。
// FF 00 や RSTn だけを詰めた作為的な入力は、走査の途中で超えた時点で落とす（1 回ごとの探索が重く、2MB で 10ms を超えるため）
const SCAN_FF_BASE = 1024
const SCAN_FF_RATIO = 16

// JFIF の APP0 のうち、サムネを除いた先頭（識別子 5・版 2・単位 1・密度 4）の長さ。標準形はこれ + サムネの縦横 2 = 長さ 16
const JFIF_HEAD = 12

// bytes[from..to) が id で始まるか
const startsWith = (bytes: Uint8Array, from: number, to: number, id: Uint8Array) => {
  if (to - from < id.length) return false
  for (let i = 0; i < id.length; i++) if (bytes[from + i] !== id[i]) return false
  return true
}

// DQT の中身 [from, to) が「Pq/Tq 1 バイト + 64（Pq=0）か 128（Pq=1）バイト」の並びでちょうど割り切れるか。Tq は 0〜3
const validDqt = (bytes: Uint8Array, from: number, to: number) => {
  if (from >= to) return false
  let q = from
  while (q < to) {
    const pq = bytes[q] >> 4
    if (pq > 1 || (bytes[q] & 0x0f) > 3) return false
    q += 1 + (pq === 0 ? 64 : 128)
  }
  return q === to
}

// DHT の中身 [from, to) が「Tc/Th 1 バイト + 個数 16 バイト + 個数の合計ぶんの値」の並びでちょうど割り切れるか。
// Tc は 0〜1、Th は 0〜3、個数の合計は 256 以下
const validDht = (bytes: Uint8Array, from: number, to: number) => {
  if (from >= to) return false
  let q = from
  while (q < to) {
    if (bytes[q] >> 4 > 1 || (bytes[q] & 0x0f) > 3 || q + 17 > to) return false
    let total = 0
    for (let i = 1; i <= 16; i++) total += bytes[q + i]
    if (total > 256) return false
    q += 17 + total
  }
  return q === to
}

// JPEG であること・長辺が maxEdge 以下であることを検査し、メタデータのセグメントを落とした JPEG を返す。
// 残す物・落とす物は冒頭の「保証」のとおり。JFIF の APP0 は SOI の直後の 1 つだけを長さ 16 の標準形にして残す（サムネは落とす）。
// Adobe の APP14 は落とすと色変換の指定が消えて色が変わるので、通さない。最初の EOI より後ろは全部捨てる。
// 入力は書き換えない。返す bytes は新しく確保した配列。幅・高さは SOF から読んだ値
export const cleanJpeg = (bytes: Uint8Array, maxEdge: number): CleanJpeg => {
  const n = bytes.length
  if (n < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return reject('not_jpeg')
  }
  if (!Number.isInteger(maxEdge) || maxEdge < 1) return reject('too_large')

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
  let components = 0
  let progressive = false
  // SOF の成分 id（SOS の Cs と突き合わせる）
  const componentIds: number[] = []
  let dqts = 0
  let dhts = 0
  let scans = 0
  let segments = 0
  let p = 2
  for (;;) {
    if (++segments > MAX_SEGMENTS) return reject('bad_segment')
    if (p >= n || bytes[p] !== 0xff) return reject('bad_segment')
    // マーカーの前の 0xFF は詰め物（MAX_FILL 個まで）。最後の 0xFF からを 1 つのマーカーとして残す
    const fillFrom = p
    while (p < n && bytes[p] === 0xff) {
      if (++p - fillFrom > MAX_FILL + 1) return reject('bad_segment')
    }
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
      if (components === 0) return reject('no_frame')
      if (++scans > MAX_SCANS) return reject('bad_segment')
      // 最初のスキャンまでに量子化表とハフマン表が要る
      if (dqts === 0 || dhts === 0) return reject('bad_segment')
      // 成分数 Ns は 1〜SOF の成分数、長さ = 6 + 2 × Ns
      const ns = len >= 3 ? bytes[body] : 0
      if (ns < 1 || ns > components || len !== 6 + 2 * ns) return reject('bad_segment')
      // 成分ごと: Cs は SOF の成分 id のどれかで、同じ SOS の中で重複しない。Td / Ta（ハフマン表の番号）は 0〜3
      for (let i = 0; i < ns; i++) {
        const c = body + 1 + 2 * i
        const cs = bytes[c]
        if (!componentIds.includes(cs)) return reject('bad_segment')
        for (let j = 0; j < i; j++) if (bytes[body + 1 + 2 * j] === cs) return reject('bad_segment')
        if (bytes[c + 1] >> 4 > 3 || (bytes[c + 1] & 0x0f) > 3) return reject('bad_segment')
      }
      // Ss・Se は 0〜63 で Ss ≤ Se、Ah・Al は 0〜13。baseline（SOF0 / SOF1）は Ss = 0・Se = 63・Ah = Al = 0
      const ss = bytes[end - 3]
      const se = bytes[end - 2]
      const ah = bytes[end - 1] >> 4
      const al = bytes[end - 1] & 0x0f
      if (se > 63 || ss > se || ah > 13 || al > 13) return reject('bad_segment')
      if (!progressive && (ss !== 0 || se !== 63 || ah !== 0 || al !== 0))
        return reject('bad_segment')
      // スキャンのデータ: 0xFF の後ろが 00（詰め物）・RSTn・0xFF（fill）ならデータの続き、それ以外のマーカーで終わる
      let q = end
      // データ中の 0xFF で始まる並びの数（SCAN_FF_BASE + 読んだバイト数 / SCAN_FF_RATIO を超えたら落とす）
      let ffs = 0
      for (;;) {
        // 次の 0xFF を探す。近く（32 バイト）は自前で見て、無ければ indexOf で飛ぶ
        // （indexOf だけだと FF 00 / RSTn が詰まった入力で呼び出しが 100 万回を超えて遅い。2MB で 25ms → 6ms）
        let ff = q
        const near = Math.min(n, q + 32)
        while (ff < near && bytes[ff] !== 0xff) ff++
        if (ff === near) ff = bytes.indexOf(0xff, near)
        if (ff === -1 || ff >= n) return reject('bad_segment')
        let k = ff + 1
        while (k < n && bytes[k] === 0xff) {
          if (++k - ff > MAX_FILL + 1) return reject('bad_segment')
        }
        if (k >= n) return reject('bad_segment')
        const next = bytes[k]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          if (++ffs > SCAN_FF_BASE + (k - end) / SCAN_FF_RATIO) return reject('bad_segment')
          q = k + 1
          continue
        }
        // SOS の直後に次のマーカー（データが空）は壊れている
        if (ff === end) return reject('bad_segment')
        // データの終わりは最初の 0xFF の手前（続く 0xFF はマーカー前の詰め物として次で読み飛ばす）
        keep(start, ff)
        p = ff
        break
      }
      continue
    }

    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      // SOF0（baseline）・SOF1（extended）・SOF2（progressive）だけ。精度 8、成分 1（グレー）か 3、長さ = 8 + 3 × 成分数
      if (components !== 0) return reject('multiple_frames')
      if (len < 8) return reject('bad_segment')
      const nf = bytes[body + 5]
      if (bytes[body] !== 8 || (nf !== 1 && nf !== 3) || len !== 8 + 3 * nf) {
        return reject('bad_segment')
      }
      // 成分ごと: id・サンプリング（縦横とも 1〜4）・量子化表の番号（0〜3）
      for (let c = body + 6; c < end; c += 3) {
        const h = bytes[c + 1] >> 4
        const v = bytes[c + 1] & 0x0f
        if (h < 1 || h > 4 || v < 1 || v > 4 || bytes[c + 2] > 3) return reject('bad_segment')
        componentIds.push(bytes[c])
      }
      height = (bytes[body + 1] << 8) | bytes[body + 2]
      width = (bytes[body + 3] << 8) | bytes[body + 4]
      if (width === 0 || height === 0) return reject('bad_size')
      // 寸法は SOF を読んだ時点で判定し、超えていれば最後まで歩かない
      if (!(Math.max(width, height) <= maxEdge)) return reject('too_large')
      components = nf
      progressive = m === 0xc2
      keep(start, end)
    } else if (m >= 0xc3 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      // SOF3（lossless）・SOF5〜7（hierarchical）・SOF9〜15（算術符号）は受け入れない
      if (components !== 0) return reject('multiple_frames')
      return reject('unsupported_marker')
    } else if (m === 0xdb) {
      if (!validDqt(bytes, body, end)) return reject('bad_segment')
      dqts++
      keep(start, end)
    } else if (m === 0xc4) {
      if (!validDht(bytes, body, end)) return reject('bad_segment')
      dhts++
      keep(start, end)
    } else if (m === 0xdd) {
      // DRI は長さ 4（リスタート間隔 2 バイト）
      if (len !== 4) return reject('bad_segment')
      keep(start, end)
    } else if (m === 0xe0) {
      // JFIF は SOI の直後の 1 つだけ残す。サムネ（縦横が 0 以外・長さが 16 を超える）があれば、先頭の値だけ残した長さ 16 に書き換える。
      // 16 未満・SOI の直後でない物（2 つ目以降）・JFIF でない APP0 は落とす
      if (segments === 1 && len >= 16 && startsWith(bytes, body, end, JFIF)) {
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
    } else if (m === 0xee && startsWith(bytes, body, end, ADOBE)) {
      // Adobe の APP14 は色変換（YCCK / CMYK など）の指定。落とすと色が変わるので通さない
      return reject('unsupported_marker')
    } else if (!((m >= 0xe1 && m <= 0xef) || m === 0xfe)) {
      // JFIF 以外の APPn と COM は落とす。それ以外（DAC・DNL・DHP・EXP・JPGn など）は受け入れない
      return reject('unsupported_marker')
    }
    p = end
  }
  flush()

  const out = new Uint8Array(size)
  let o = 0
  for (const part of parts) {
    out.set(part, o)
    o += part.length
  }
  return { ok: true, bytes: out, width, height }
}
