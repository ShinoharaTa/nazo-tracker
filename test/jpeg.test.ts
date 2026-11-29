import { describe, expect, it } from 'vitest'
import { cleanJpeg } from '../src/lib/jpeg'

// テスト用の JPEG はここでバイト列から組み立てる（実写真をリポジトリに置かない）。
// BASE は 8x8 のグレー 1 成分の baseline JPEG として実際にデコードできる最小の形:
// DQT は全部 1、DHT は DC / AC とも符号 1 つ（長さ 1 の「0」= DC 差分 0 / EOB）、スキャンは 2 ビット「00」+ 1 の詰め物

const bytes = (...parts: (number | string | Uint8Array | number[])[]) => {
  const out: number[] = []
  for (const p of parts) {
    if (typeof p === 'number') out.push(p)
    else if (typeof p === 'string') for (const ch of p) out.push(ch.charCodeAt(0))
    else out.push(...p)
  }
  return Uint8Array.from(out)
}
const u16 = (v: number) => [v >> 8, v & 0xff]
const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
const seg = (marker: number, payload: Uint8Array) =>
  bytes(0xff, marker, u16(payload.length + 2), payload)

const SOI = bytes(0xff, 0xd8)
const EOI = bytes(0xff, 0xd9)
const APP0_JFIF = seg(0xe0, bytes('JFIF\0', 1, 1, 0, u16(1), u16(1), 0, 0))
const DQT = seg(0xdb, bytes(0x00, new Array(64).fill(1)))
// SOF: 精度 8・高さ・幅・成分 1（id 1、サンプリング 1x1、量子化表 0）
const sof = (marker: number, width: number, height: number) =>
  seg(marker, bytes(8, u16(height), u16(width), 1, 1, 0x11, 0))
const DHT_DC = seg(0xc4, bytes(0x00, 1, new Array(15).fill(0), 0x00))
const DHT_AC = seg(0xc4, bytes(0x10, 1, new Array(15).fill(0), 0x00))
const sos = (ss = 0, se = 63) => seg(0xda, bytes(1, 1, 0x00, ss, se, 0))
const SCAN = bytes(0x3f)
const ICC = seg(0xe2, bytes('ICC_PROFILE\0', 1, 1, 'fake-icc-profile-body'))
const ADOBE = seg(0xee, bytes('Adobe', u16(100), u16(0), u16(0), 1))

// 位置情報入りの EXIF（big endian の TIFF）。IFD0 に Orientation と GPS IFD へのポインタ、IFD1 にサムネ（JPEG）
const GPS_LAT = [35, 1, 39, 1, 4242, 100] // 35°39'42.42"
const EXIF_THUMB = bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
const exifGps = () => {
  // オフセットは TIFF ヘッダの先頭から
  const ifd0 = 8
  const ifd0Size = 2 + 2 * 12 + 4
  const gps = ifd0 + ifd0Size
  const gpsSize = 2 + 2 * 12 + 4
  const latAt = gps + gpsSize
  const ifd1 = latAt + 24
  const ifd1Size = 2 + 2 * 12 + 4
  const thumbAt = ifd1 + ifd1Size
  const tiff = bytes(
    'MM',
    u16(42),
    u32(ifd0),
    // IFD0: Orientation = 6（右に 90°）、GPSInfo
    u16(2),
    u16(0x0112),
    u16(3),
    u32(1),
    u16(6),
    u16(0),
    u16(0x8825),
    u16(4),
    u32(1),
    u32(gps),
    u32(ifd1),
    // GPS IFD: GPSLatitudeRef = "N"、GPSLatitude
    u16(2),
    u16(0x0001),
    u16(2),
    u32(2),
    'N\0',
    u16(0),
    u16(0x0002),
    u16(5),
    u32(3),
    u32(latAt),
    u32(0),
    GPS_LAT.flatMap(u32),
    // IFD1: サムネの位置と長さ
    u16(2),
    u16(0x0201),
    u16(4),
    u32(1),
    u32(thumbAt),
    u16(0x0202),
    u16(4),
    u32(1),
    u32(EXIF_THUMB.length),
    u32(0),
    EXIF_THUMB,
  )
  return seg(0xe1, bytes('Exif\0\0', tiff))
}
const XMP = seg(
  0xe1,
  bytes(
    'http://ns.adobe.com/xap/1.0/\0',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><exif:GPSLatitude>35,39.707N</exif:GPSLatitude></x:xmpmeta>',
  ),
)
const IPTC = seg(0xed, bytes('Photoshop 3.0\0', '8BIM', 0x04, 0x04, 'iptc-caption'))
const COM = seg(0xfe, bytes('secret comment'))
const MPF = seg(0xe2, bytes('MPF\0', 'MM', u16(42), u32(8), 'mp-index'))

const BASE = bytes(SOI, APP0_JFIF, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
// メタデータ入り。SOS 以降は BASE と同じ
const WITH_META = bytes(
  SOI,
  APP0_JFIF,
  exifGps(),
  XMP,
  ICC,
  IPTC,
  COM,
  MPF,
  ADOBE,
  DQT,
  sof(0xc0, 8, 8),
  DHT_DC,
  DHT_AC,
  sos(),
  SCAN,
  EOI,
)

const indexOf = (hay: Uint8Array, needle: Uint8Array) => {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return i
  }
  return -1
}
const has = (hay: Uint8Array, needle: string | Uint8Array | number[]) =>
  indexOf(hay, bytes(needle)) !== -1

const cleaned = (input: Uint8Array, maxEdge = 1600) => {
  const r = cleanJpeg(input, maxEdge)
  if (!r.ok) throw new Error(`不合格: ${r.reason}`)
  return r
}

// JPEG として構造が正しいか: SOI で始まり EOI で終わり、SOF と SOS がある
const expectJpegShape = (out: Uint8Array) => {
  expect([...out.subarray(0, 2)]).toEqual([0xff, 0xd8])
  expect([...out.subarray(-2)]).toEqual([0xff, 0xd9])
  expect(has(out, [0xff, 0xc0]) || has(out, [0xff, 0xc2])).toBe(true)
  expect(has(out, [0xff, 0xda])).toBe(true)
}

describe('cleanJpeg: 正常な JPEG', () => {
  it('baseline: 幅・高さを SOF から読み、何も落とす物が無ければ元と同じバイト列', () => {
    const r = cleaned(BASE)
    expect(r.width).toBe(8)
    expect(r.height).toBe(8)
    expect(r.bytes).toEqual(BASE)
    expectJpegShape(r.bytes)
  })

  it('返すのは新しい配列で、入力を書き換えない', () => {
    const input = WITH_META.slice()
    const r = cleaned(input)
    expect(input).toEqual(WITH_META)
    expect(r.bytes.buffer).not.toBe(input.buffer)
    r.bytes[0] = 0
    expect(input[0]).toBe(0xff)
  })

  it('幅と高さの違う向き（高さは SOF の先、幅は後）', () => {
    const input = bytes(SOI, DQT, sof(0xc0, 1200, 900), DHT_DC, DHT_AC, sos(), SCAN, EOI)
    const r = cleaned(input)
    expect([r.width, r.height]).toEqual([1200, 900])
  })

  it('progressive（SOF2・複数スキャン・スキャンの間の DHT）: 幅・高さが合い、最初の SOS 以降はそのまま', () => {
    const tail = bytes(sos(0, 0), SCAN, DHT_AC, COM, sos(1, 63), SCAN, EOI)
    const input = bytes(SOI, APP0_JFIF, exifGps(), DQT, sof(0xc2, 640, 480), DHT_DC, tail)
    const r = cleaned(input)
    expect([r.width, r.height]).toEqual([640, 480])
    expect(r.bytes).toEqual(bytes(SOI, APP0_JFIF, DQT, sof(0xc2, 640, 480), DHT_DC, tail))
    expectJpegShape(r.bytes)
  })

  it('DRI とスキャン中の RSTn は残す（RSTn を見るのは SOS より前だけ）', () => {
    const dri = seg(0xdd, bytes(u16(1)))
    const input = bytes(
      SOI,
      DQT,
      dri,
      sof(0xc0, 16, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      0xff,
      0xd0,
      SCAN,
      EOI,
    )
    expect(cleaned(input).bytes).toEqual(input)
  })
})

describe('cleanJpeg: メタデータを落とす', () => {
  it('Exif（GPS・Orientation・サムネ）・XMP・IPTC・COM・MPF を落とし、JFIF・ICC・Adobe・DQT 以降は元のまま', () => {
    const r = cleaned(WITH_META)
    expect(r.bytes).toEqual(
      bytes(SOI, APP0_JFIF, ICC, ADOBE, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI),
    )
    expectJpegShape(r.bytes)
  })

  it('出力のバイト列に Exif・GPS のタグと値・XMP・IPTC・コメント・MPF が無い', () => {
    const input = WITH_META
    // 入力には入っていることを先に確かめる（検索が空振りしていないこと）
    const needles: (string | number[])[] = [
      'Exif',
      // GPSInfo のエントリ（タグ 0x8825・型 LONG）、GPSLatitude のエントリと値
      [0x88, 0x25, 0x00, 0x04],
      [0x00, 0x02, 0x00, 0x05, 0x00, 0x00, 0x00, 0x03],
      GPS_LAT.flatMap(u32),
      // Orientation のエントリ（タグ 0x0112・型 SHORT）
      [0x01, 0x12, 0x00, 0x03],
      'ns.adobe.com/xap',
      'xmpmeta',
      'GPSLatitude',
      'Photoshop 3.0',
      '8BIM',
      'secret comment',
      'MPF\0',
      'mp-index',
    ]
    const out = cleaned(input).bytes
    for (const n of needles) {
      expect(has(input, n), String(n)).toBe(true)
      expect(has(out, n), String(n)).toBe(false)
    }
    // EXIF のサムネ（入れ子の JPEG）も残らない: 出力の SOI は先頭の 1 つだけ
    expect(indexOf(out.subarray(2), SOI)).toBe(-1)
  })

  it('JFIF と EXIF の両方: JFIF だけ残す', () => {
    const input = bytes(
      SOI,
      APP0_JFIF,
      exifGps(),
      DQT,
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      EOI,
    )
    expect(cleaned(input).bytes).toEqual(BASE)
  })

  it('識別子の合わない APP0 / APP2 / APP14 は落とす（JFXX・ICC でない APP2・Adobe でない APP14）', () => {
    const input = bytes(
      SOI,
      seg(0xe0, bytes('JFXX\0', 0x10, 'thumb')),
      seg(0xe2, bytes('FPXR\0', 'x')),
      seg(0xee, bytes('Other')),
      // 識別子より短い
      seg(0xe2, bytes('ICC')),
      DQT,
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      EOI,
    )
    expect(cleaned(input).bytes).toEqual(
      bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI),
    )
  })

  it('APP1〜APP15（残す 3 種以外）はすべて落とす', () => {
    for (let m = 0xe1; m <= 0xef; m++) {
      const app = seg(m, bytes('payload-', m))
      const input = bytes(
        SOI,
        APP0_JFIF,
        app,
        DQT,
        sof(0xc0, 8, 8),
        DHT_DC,
        DHT_AC,
        sos(),
        SCAN,
        EOI,
      )
      expect(cleaned(input).bytes, m.toString(16)).toEqual(BASE)
    }
  })

  it('マーカー前の 0xFF の詰め物は落とし、マーカーは 1 つの 0xFF で書く', () => {
    const input = bytes(
      SOI,
      0xff,
      0xff,
      0xff,
      APP0_JFIF,
      0xff,
      0xff,
      exifGps(),
      0xff,
      DQT,
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      EOI,
    )
    expect(cleaned(input).bytes).toEqual(BASE)
  })
})

describe('cleanJpeg: 長辺の上限', () => {
  const at = (w: number, h: number, maxEdge = 1600) =>
    cleanJpeg(bytes(SOI, DQT, sof(0xc0, w, h), DHT_DC, DHT_AC, sos(), SCAN, EOI), maxEdge)

  it.each([
    [1600, 1200, true],
    [1200, 1600, true],
    [1601, 1200, false],
    [1200, 1601, false],
    [65535, 65535, false],
  ])('%i x %i（上限 1600）→ %s', (w, h, pass) => {
    const r = at(w, h)
    expect(r.ok).toBe(pass)
    if (!r.ok) expect(r.reason).toBe('too_large')
  })

  it('サムネの上限 320', () => {
    expect(at(320, 240, 320).ok).toBe(true)
    expect(at(321, 240, 320)).toEqual({ ok: false, reason: 'too_large' })
  })

  it.each([
    [0, 8],
    [8, 0],
  ])('%i x %i → bad_size', (w, h) => {
    expect(at(w, h)).toEqual({ ok: false, reason: 'bad_size' })
  })
})

describe('cleanJpeg: 不合格', () => {
  const reason = (input: Uint8Array) => {
    const r = cleanJpeg(input, 1600)
    return r.ok ? 'ok' : r.reason
  }

  it.each([
    ['空', bytes()],
    ['SOI だけ', bytes(SOI)],
    ['PNG', bytes(0x89, 'PNG\r\n', 0x1a, '\n', 0, 0, 0, 13, 'IHDR')],
    ['GIF', bytes('GIF89a', 1, 0, 1, 0, 0x80, 0, 0, ';')],
    ['WebP', bytes('RIFF', u32(0), 'WEBPVP8 ')],
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['HTML', bytes('<!doctype html><html><body>x</body></html>')],
    ['SOI が無い（APP0 から始まる）', BASE.subarray(2)],
    ['先頭が FF D8 で 3 バイト目が FF でない', bytes(0xff, 0xd8, 0x00, BASE.subarray(3))],
    ['先頭だけ JPEG で末尾が違う', bytes(BASE.subarray(0, -2), 'tail')],
    // ポリグロット: EOI の後ろに ZIP などが続く物は末尾で落ちる
    ['EOI の後ろに別のデータ', bytes(BASE, 'PK', 3, 4, 'zip-body')],
  ])('%s → not_jpeg', (_, input) => {
    expect(reason(input)).toBe('not_jpeg')
  })

  it('途中で切れたファイル: どこで切れても例外を投げず不合格', () => {
    for (let i = 0; i < WITH_META.length; i++) {
      expect(cleanJpeg(WITH_META.subarray(0, i), 1600).ok, String(i)).toBe(false)
    }
  })

  it('途中で切れて末尾に EOI を足した物（SOS の前で切れた）→ bad_segment', () => {
    const sosAt = indexOf(WITH_META, bytes(0xff, 0xda))
    for (let i = 3; i < sosAt; i++) {
      const r = cleanJpeg(bytes(WITH_META.subarray(0, i), EOI), 1600)
      expect(r.ok, String(i)).toBe(false)
    }
  })

  it.each([
    ['長さ 0', [0xff, 0xe1, 0x00, 0x00]],
    ['長さ 1', [0xff, 0xe1, 0x00, 0x01]],
    ['長さが実サイズを超える', [0xff, 0xe1, 0xff, 0xff, 1, 2, 3]],
  ])('%s → bad_segment', (_, broken) => {
    expect(reason(bytes(SOI, broken, DQT, sof(0xc0, 8, 8), sos(), SCAN, EOI))).toBe('bad_segment')
  })

  it('長さ 2 の空セグメントが大量に続いても止まる', () => {
    const empties = new Array(10_000).fill([0xff, 0xfe, 0x00, 0x02]).flat()
    const input = bytes(SOI, empties, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
    expect(cleaned(input).bytes).toEqual(
      bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI),
    )
  })

  it('0xFF の詰め物だけが末尾まで続く → bad_segment', () => {
    expect(reason(bytes(SOI, new Array(1000).fill(0xff), 0xd9))).toBe('bad_segment')
  })

  it.each([
    ['RST0', 0xd0],
    ['RST7', 0xd7],
    ['SOI の二重', 0xd8],
    ['FF00', 0x00],
    ['TEM', 0x01],
  ])('SOS の前に長さを持たないマーカー（%s）→ bad_segment', (_, m) => {
    expect(reason(bytes(SOI, 0xff, m, DQT, sof(0xc0, 8, 8), sos(), SCAN, EOI))).toBe('bad_segment')
  })

  it('SOS の前の EOI → bad_segment（SOS に届かない）', () => {
    expect(reason(bytes(SOI, DQT, sof(0xc0, 8, 8), EOI, sos(), SCAN, EOI))).toBe('bad_segment')
    expect(reason(bytes(SOI, EOI))).toBe('bad_segment')
  })

  it('セグメントの間にマーカーでないバイト → bad_segment', () => {
    expect(reason(bytes(SOI, DQT, 0x00, sof(0xc0, 8, 8), sos(), SCAN, EOI))).toBe('bad_segment')
  })

  it('SOS のヘッダが末尾の EOI に食い込む → bad_segment', () => {
    expect(reason(bytes(SOI, DQT, sof(0xc0, 8, 8), 0xff, 0xda, 0x00, 0x04, 0xff, 0xd9))).toBe(
      'bad_segment',
    )
  })

  it('SOF の長さが足りない → bad_segment', () => {
    expect(reason(bytes(SOI, seg(0xc0, bytes(8, u16(8), u16(8))), sos(), SCAN, EOI))).toBe(
      'bad_segment',
    )
  })

  it('SOF が無い → no_frame', () => {
    expect(reason(bytes(SOI, APP0_JFIF, DQT, DHT_DC, DHT_AC, sos(), SCAN, EOI))).toBe('no_frame')
  })

  it('SOF が 2 つ → multiple_frames（小さい SOF で大きい SOF を隠せない）', () => {
    expect(reason(bytes(SOI, DQT, sof(0xc0, 8, 8), sof(0xc0, 4000, 3000), sos(), SCAN, EOI))).toBe(
      'multiple_frames',
    )
    expect(reason(bytes(SOI, DQT, sof(0xc0, 8, 8), sof(0xc2, 8, 8), sos(), SCAN, EOI))).toBe(
      'multiple_frames',
    )
  })

  it.each([
    ['DAC', 0xcc],
    ['JPG', 0xc8],
    ['DNL', 0xdc],
    ['DHP', 0xde],
    ['EXP', 0xdf],
    ['JPG0', 0xf0],
    ['JPG13', 0xfd],
  ])('SOS の前の未対応マーカー（%s）→ unsupported_marker', (_, m) => {
    expect(reason(bytes(SOI, seg(m, bytes(0, 0)), DQT, sof(0xc0, 8, 8), sos(), SCAN, EOI))).toBe(
      'unsupported_marker',
    )
  })
})

describe('cleanJpeg: 計画書の範囲で残る物', () => {
  // SOS 以降は読まずにそのまま残す（計画 §4）。EOI の後ろに FF D9 で終わる別の JPEG が付いた物
  // （MPF の 2 枚目、ポリグロット）は末尾の検査を通り、後ろの部分も残る
  it('EOI の後ろに FF D9 で終わる別の JPEG が付いた物: 先頭の MPF の APP2 は落ちるが、後ろの部分は残る', () => {
    const second = bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
    const input = bytes(
      SOI,
      APP0_JFIF,
      MPF,
      DQT,
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      EOI,
      second,
    )
    const r = cleaned(input)
    expect(has(r.bytes, 'MPF\0')).toBe(false)
    expect(r.bytes).toEqual(bytes(BASE, second))
  })
})
