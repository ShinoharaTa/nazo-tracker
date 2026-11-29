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
    else for (const x of p) out.push(x)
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
    const tail = bytes(sos(0, 0), SCAN, DHT_AC, sos(1, 63), SCAN, EOI)
    const input = bytes(SOI, APP0_JFIF, exifGps(), DQT, sof(0xc2, 640, 480), DHT_DC, tail)
    const r = cleaned(input)
    expect([r.width, r.height]).toEqual([640, 480])
    expect(r.bytes).toEqual(bytes(SOI, APP0_JFIF, DQT, sof(0xc2, 640, 480), DHT_DC, tail))
    expectJpegShape(r.bytes)
  })

  it('DRI とスキャンのデータ中の RSTn は残す', () => {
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
  it('Exif（GPS・Orientation・サムネ）・XMP・ICC・IPTC・COM・MPF を落とし、JFIF・DQT 以降は元のまま', () => {
    const r = cleaned(WITH_META)
    expect(r.bytes).toEqual(BASE)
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

  it('APP1〜APP15（Adobe の APP14 以外）はすべて落とす', () => {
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

  it('セグメントは EOI まで含めて 512 個まで（長さ 2 の COM を並べた物）', () => {
    const coms = (k: number) => new Array(k).fill([0xff, 0xfe, 0x00, 0x02]).flat()
    // COM 506 個 + DQT・SOF・DHT 2・SOS・EOI = 512
    const input = bytes(SOI, coms(506), DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
    expect(cleaned(input).bytes).toEqual(
      bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI),
    )
    expect(
      reason(bytes(SOI, coms(507), DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)),
    ).toBe('bad_segment')
    // 大量に並べても上限で止まる
    expect(reason(bytes(SOI, coms(100_000), EOI))).toBe('bad_segment')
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

  it('SOS のヘッダが EOI に食い込む（スキャンのデータが無いまま終わる）→ bad_segment', () => {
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

describe('cleanJpeg: 最初の EOI で切る', () => {
  const second = bytes(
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
  const noLeak = (out: Uint8Array) => {
    expect(has(out, 'Exif')).toBe(false)
    expect(has(out, [0x88, 0x25, 0x00, 0x04])).toBe(false)
    expect(has(out, GPS_LAT.flatMap(u32))).toBe(false)
    // 2 枚目の SOI が無い: 出力の SOI は先頭の 1 つだけ
    expect(indexOf(out.subarray(2), SOI)).toBe(-1)
  }

  it('連結した 2 つの JPEG（2 枚目に GPS 入りの EXIF）→ 1 枚目だけ', () => {
    expect(has(second, 'Exif')).toBe(true)
    const r = cleaned(bytes(BASE, second))
    expect(r.bytes).toEqual(BASE)
    noLeak(r.bytes)
  })

  it('MPF（APP2 の MPF + EOI の後ろに 2 枚目）→ MPF の APP2 も 2 枚目も落ちる', () => {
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
    expect(r.bytes).toEqual(BASE)
    expect(has(r.bytes, 'MPF\0')).toBe(false)
    noLeak(r.bytes)
  })

  it.each([
    ['HTML の断片', bytes('<script>alert(1)</script>')],
    ['ZIP', bytes('PK', 3, 4, 'zip-body')],
    ['FF D9 で終わらないゴミ', bytes(0xff, 0x00, 0x12, 0xff)],
    ['もう 1 つの EOI', bytes(EOI)],
  ])('EOI の後ろの %s は出力に残らない', (_, trailer) => {
    const r = cleaned(bytes(BASE, trailer))
    expect(r.bytes).toEqual(BASE)
    expect(has(r.bytes, '<script>')).toBe(false)
  })

  it('progressive のスキャンの間の COM / APP1 / APP2 は落とし、スキャンと DHT は残す（スキャンの数は同じ）', () => {
    const input = bytes(
      SOI,
      APP0_JFIF,
      DQT,
      sof(0xc2, 640, 480),
      DHT_DC,
      sos(0, 0),
      SCAN,
      COM,
      exifGps(),
      DHT_AC,
      XMP,
      sos(1, 63),
      SCAN,
      seg(0xe2, bytes('MPF\0', 'x')),
      ICC,
      EOI,
    )
    const r = cleaned(input)
    expect(r.bytes).toEqual(
      bytes(
        SOI,
        APP0_JFIF,
        DQT,
        sof(0xc2, 640, 480),
        DHT_DC,
        sos(0, 0),
        SCAN,
        DHT_AC,
        sos(1, 63),
        SCAN,
        EOI,
      ),
    )
    const count = (b: Uint8Array) => {
      let c = 0
      for (let i = indexOf(b, bytes(0xff, 0xda)); i !== -1; ) {
        c++
        const j = indexOf(b.subarray(i + 2), bytes(0xff, 0xda))
        i = j === -1 ? -1 : i + 2 + j
      }
      return c
    }
    // 入力のスキャンは sos(0, 0) と sos(1, 63) の 2 つ（入力の FF DA は EXIF のサムネの中にもあるので数えない）
    expect(count(r.bytes)).toBe(2)
    expect(has(r.bytes, 'Exif')).toBe(false)
    expect(has(r.bytes, 'xmpmeta')).toBe(false)
    expect(has(r.bytes, 'secret comment')).toBe(false)
  })

  it('スキャンのデータ中の FF 00・RSTn・fill はデータとして読み飛ばし、本当の EOI で切る', () => {
    // FF D9 はデータ中には現れない（0xFF の値は FF 00 で書く）。FF 00 の直後の D9 はただのデータ
    const data = bytes(
      0x12,
      0xff,
      0x00,
      0xd9,
      0x34,
      0xff,
      0xd0,
      0x56,
      0xff,
      0xff,
      0xd1,
      0xff,
      0x00,
      0xff,
      0x00,
      0xd9,
      0xff,
      0xd7,
    )
    const input = bytes(
      SOI,
      DQT,
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      data,
      0xff,
      0xff,
      EOI,
      second,
    )
    const r = cleaned(input)
    // EOI の前の fill は落とす
    expect(r.bytes).toEqual(bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), data, EOI))
    noLeak(r.bytes)
  })

  it.each([
    ['EOI が無い', BASE.subarray(0, -2)],
    ['EOI の代わりにゴミ', bytes(BASE.subarray(0, -2), 'tail')],
    ['データが FF で終わる', bytes(BASE.subarray(0, -2), 0xff)],
    ['データが FF FF で終わる', bytes(BASE.subarray(0, -2), 0xff, 0xff)],
    ['2 つ目のスキャンの途中で終わる', bytes(BASE.subarray(0, -2), sos(), SCAN)],
  ])('%s → bad_segment', (_, input) => {
    expect(cleanJpeg(input, 1600)).toEqual({ ok: false, reason: 'bad_segment' })
  })

  it('SOS の後ろの SOF → multiple_frames、SOI → bad_segment', () => {
    const before = bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN)
    expect(cleanJpeg(bytes(before, sof(0xc0, 8, 8), sos(), SCAN, EOI), 1600)).toEqual({
      ok: false,
      reason: 'multiple_frames',
    })
    expect(cleanJpeg(bytes(before, SOI, sos(), SCAN, EOI), 1600)).toEqual({
      ok: false,
      reason: 'bad_segment',
    })
  })
})

describe('cleanJpeg: JFIF のサムネ', () => {
  const rest = bytes(DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
  // 版 1.02・単位 dpi・密度 72x96
  const head = bytes('JFIF\0', 1, 2, 1, u16(72), u16(96))
  const standard = bytes(0xff, 0xe0, u16(16), head, 0, 0)

  it('サムネ入り（2x1、RGB 6 バイト）→ サムネを落とし、先頭の値はそのままの長さ 16', () => {
    const input = bytes(SOI, seg(0xe0, bytes(head, 2, 1, 'THUMB!')), rest)
    const r = cleaned(input)
    expect(has(input, 'THUMB!')).toBe(true)
    expect(has(r.bytes, 'THUMB!')).toBe(false)
    expect(r.bytes).toEqual(bytes(SOI, standard, rest))
    expect([...r.bytes.subarray(4, 6)]).toEqual([0, 16])
  })

  it('長さ 16 でサムネの縦横だけ 0 以外 → 0 に書き換える', () => {
    expect(cleaned(bytes(SOI, seg(0xe0, bytes(head, 3, 3)), rest)).bytes).toEqual(
      bytes(SOI, standard, rest),
    )
  })

  it('縦横 0 で後ろに余分なバイト → 長さ 16 に切る', () => {
    expect(cleaned(bytes(SOI, seg(0xe0, bytes(head, 0, 0, 'extra')), rest)).bytes).toEqual(
      bytes(SOI, standard, rest),
    )
  })

  it('標準形はそのまま、長さ 16 未満の JFIF は落とす', () => {
    expect(cleaned(bytes(SOI, standard, rest)).bytes).toEqual(bytes(SOI, standard, rest))
    expect(cleaned(bytes(SOI, seg(0xe0, bytes('JFIF\0', 1, 2)), rest)).bytes).toEqual(
      bytes(SOI, rest),
    )
  })

  it('入力を書き換えない（書き換えた APP0 は別の配列）', () => {
    const input = bytes(SOI, seg(0xe0, bytes(head, 2, 1, 'THUMB!')), rest)
    const copy = input.slice()
    cleaned(input)
    expect(input).toEqual(copy)
  })
})

// 出力のマーカーを順に並べる（スキャンのデータは FF 00・RSTn・fill を読み飛ばす）。RSTn は 'rst' として数える
const markersOf = (b: Uint8Array) => {
  const out: string[] = []
  let p = 2
  for (;;) {
    const m = b[p + 1]
    out.push(m.toString(16))
    if (m === 0xd9) return out
    p += 2 + ((b[p + 2] << 8) | b[p + 3])
    if (m !== 0xda) continue
    for (;;) {
      if (b[p] !== 0xff) {
        p++
        continue
      }
      let k = p + 1
      while (b[k] === 0xff) k++
      if (b[k] === 0x00) p = k + 1
      else if (b[k] >= 0xd0 && b[k] <= 0xd7) {
        out.push('rst')
        p = k + 1
      } else {
        p = k - 1
        break
      }
    }
  }
}
// SOI の後ろに残ってよいマーカー: JFIF の APP0・DQT・SOF0/1/2・DHT・DRI・SOS・RSTn・EOI
const ALLOWED = new Set(['e0', 'db', 'c0', 'c1', 'c2', 'c4', 'dd', 'da', 'rst', 'd9'])
const expectOnlyAllowed = (out: Uint8Array) => {
  const ms = markersOf(out)
  expect(ms.filter((m) => !ALLOWED.has(m))).toEqual([])
  // JFIF の APP0 は先頭の 1 つだけで、長さ 16
  expect(ms.filter((m) => m === 'e0').length).toBeLessThanOrEqual(1)
  if (ms[0] === 'e0') expect([...out.subarray(4, 6)]).toEqual([0, 16])
}

const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16))

// sharp（libjpeg-turbo / mozjpeg）で作った 16x16 のグラデーション。EXIF（Make・Orientation・GPS）入り。個人の写真ではない
// baseline 4:2:0: APP1(Exif) DQT DQT SOF0 DHT x4 SOS EOI
const SHARP_BASELINE = fromHex(
  [
    'ffd8ffe1011245786966000049492a000800000008000f010200080000007e0000001201030001000000010000',
    '001a010500010000006e0000001b01050001000000760000002801030001000000020000001302030001000000',
    '010000006987040001000000860000002588040001000000d40000000000000038630000e803000038630000e8',
    '0300005465737443616d00060000900700040000003032313001910700040000000102030000a0070004000000',
    '3031303001a0030001000000ffff000002a00400010000001000000003a0040001000000100000000000000002',
    '0001000200020000004e0000000200050003000000f20000000000000023000000010000002700000001000000',
    '9210000064000000ffdb004300100b0c0e0c0a100e0d0e1211101318281a181616183123251d283a333d3c3933',
    '383740485c4e404457453738506d51575f626768673e4d71797064785c656763ffdb0043011112121815182f1a',
    '1a2f63423842636363636363636363636363636363636363636363636363636363636363636363636363636363',
    '6363636363636363636363ffc00011080010001003012200021101031101ffc400150001010000000000000000',
    '0000000000000506ffc4001810000203000000000000000000000000000004052131ffc4001401010000000000',
    '0000000000000000000000ffc4001811000301010000000000000000000000000002042131ffda000c03010002',
    '110311003f009b5a3f285d68fca125a3f285d68fca08e20bf9a7ffd9',
  ].join(''),
)
// progressive（mozjpeg）: APP1(Exif) DQT DQT SOF2 DHT DHT SOS DHT SOS DHT SOS DHT SOS EOI（スキャンの間に DHT）
const SHARP_PROGRESSIVE = fromHex(
  [
    'ffd8ffe1011245786966000049492a000800000008000f010200080000007e0000001201030001000000010000',
    '001a010500010000006e0000001b01050001000000760000002801030001000000020000001302030001000000',
    '010000006987040001000000860000002588040001000000d40000000000000038630000e803000038630000e8',
    '0300005465737443616d00060000900700040000003032313001910700040000000102030000a0070004000000',
    '3031303001a0030001000000ffff000002a00400010000001000000003a0040001000000100000000000000002',
    '0001000200020000004e0000000200050003000000f20000000000000023000000010000002700000001000000',
    '9210000064000000ffdb00430010101010111012141412191b181b1925221f1f222538282b282b283855353e35',
    '353e35554b5b4a454a5b4b876a5e5e6a879c837c839cbda9a9bdeee2eeffffffffdb0043011010101011101214',
    '1412191b181b1925221f1f222538282b282b283855353e35353e35554b5b4a454a5b4b876a5e5e6a879c837c83',
    '9cbda9a9bdeee2eeffffffffc20011080010001003012200021101031101ffc400150001010000000000000000',
    '0000000000000506ffc40014010100000000000000000000000000000000ffda000c030100021003100000009b',
    '5d25cfffc40017100003010000000000000000000000000000030461ffda0008010100013f004c78223c111e09',
    '8f0fffc4001511010100000000000000000000000000000200ffda0008010201013f000effc400171101000300',
    '00000000000000000000000005002232ffda0008010301013f00391cda7fffd9',
  ].join(''),
)

// 3 成分 4:2:0 の baseline（DQT 2 つ・DHT 4 つ）。16x16 の 1 MCU（Y 4 ブロック + Cb + Cr、全部 DC 差分 0 / EOB）
const DQT1 = seg(0xdb, bytes(0x01, new Array(64).fill(1)))
const SOF_420 = seg(0xc0, bytes(8, u16(16), u16(16), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1))
const DHT_DC1 = seg(0xc4, bytes(0x01, 1, new Array(15).fill(0), 0x00))
const DHT_AC1 = seg(0xc4, bytes(0x11, 1, new Array(15).fill(0), 0x00))
const SOS_420 = seg(0xda, bytes(3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0))
const YUV420 = bytes(
  SOI,
  APP0_JFIF,
  DQT,
  DQT1,
  SOF_420,
  DHT_DC,
  DHT_AC,
  DHT_DC1,
  DHT_AC1,
  SOS_420,
  0x00,
  0x0f,
  EOI,
)

describe('cleanJpeg: APPn は JFIF だけ残す', () => {
  const rest = bytes(DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)

  it('ICC の APP2 は落とす', () => {
    expect(cleaned(bytes(SOI, APP0_JFIF, ICC, rest)).bytes).toEqual(BASE)
  })

  it('Adobe の APP14 は不合格（SOS の前でも後ろでも）', () => {
    expect(cleanJpeg(bytes(SOI, APP0_JFIF, ADOBE, rest), 1600)).toEqual({
      ok: false,
      reason: 'unsupported_marker',
    })
    expect(cleanJpeg(bytes(BASE.subarray(0, -2), ADOBE, sos(), SCAN, EOI), 1600)).toEqual({
      ok: false,
      reason: 'unsupported_marker',
    })
  })

  // 長さフィールドが後ろの APP1（Exif）まで覆う ICC / Adobe / JFIF
  it('長さが後ろの Exif を覆う ICC → まとめて落ち、Exif は残らない', () => {
    const exif = exifGps()
    const id = bytes('ICC_PROFILE\0', 1, 1)
    const icc = bytes(0xff, 0xe2, u16(2 + id.length + exif.length), id)
    const r = cleaned(bytes(SOI, APP0_JFIF, icc, exif, rest))
    expect(r.bytes).toEqual(BASE)
    expect(has(r.bytes, 'Exif')).toBe(false)
    expect(has(r.bytes, GPS_LAT.flatMap(u32))).toBe(false)
  })

  it('長さが後ろの Exif を覆う Adobe → 不合格', () => {
    const exif = exifGps()
    const id = bytes('Adobe', u16(100), u16(0), u16(0), 1)
    const adobe = bytes(0xff, 0xee, u16(2 + id.length + exif.length), id)
    expect(cleanJpeg(bytes(SOI, APP0_JFIF, adobe, exif, rest), 1600)).toEqual({
      ok: false,
      reason: 'unsupported_marker',
    })
  })

  it('長さが後ろの Exif を覆う JFIF → 長さ 16 に書き換わり、Exif は残らない', () => {
    const exif = exifGps()
    const id = bytes('JFIF\0', 1, 1, 0, u16(1), u16(1), 0, 0)
    const app0 = bytes(0xff, 0xe0, u16(2 + id.length + exif.length), id)
    const r = cleaned(bytes(SOI, app0, exif, rest))
    expect(r.bytes).toEqual(BASE)
    expect(has(r.bytes, 'Exif')).toBe(false)
  })

  it('2 つ目の JFIF・SOI の直後でない JFIF は落とす', () => {
    expect(cleaned(bytes(SOI, APP0_JFIF, APP0_JFIF, rest)).bytes).toEqual(BASE)
    expect(cleaned(bytes(SOI, COM, APP0_JFIF, rest)).bytes).toEqual(bytes(SOI, rest))
    expect(cleaned(bytes(BASE.subarray(0, -2), APP0_JFIF, sos(), SCAN, EOI)).bytes).toEqual(
      bytes(BASE.subarray(0, -2), sos(), SCAN, EOI),
    )
  })
})

describe('cleanJpeg: 上限と早く返る', () => {
  it('スキャンは 64 個まで', () => {
    const scans = (k: number) => new Array(k).fill(bytes(sos(), SCAN))
    const head = bytes(SOI, DQT, sof(0xc2, 8, 8), DHT_DC, DHT_AC)
    expect(cleanJpeg(bytes(head, ...scans(64), EOI), 1600).ok).toBe(true)
    expect(cleanJpeg(bytes(head, ...scans(65), EOI), 1600)).toEqual({
      ok: false,
      reason: 'bad_segment',
    })
  })

  it('寸法の超過は SOF で返す（後ろが壊れていても too_large）', () => {
    const junk = new Uint8Array(1024 * 1024).fill(0x41)
    expect(cleanJpeg(bytes(SOI, DQT, sof(0xc0, 4000, 3000), junk), 1600)).toEqual({
      ok: false,
      reason: 'too_large',
    })
  })

  it.each([Number.NaN, 0, -1, 1600.5, Number.POSITIVE_INFINITY])(
    'maxEdge = %s → 例外ではなく too_large',
    (maxEdge) => {
      expect(cleanJpeg(BASE, maxEdge)).toEqual({ ok: false, reason: 'too_large' })
    },
  )
})

describe('cleanJpeg: 残すセグメントの形', () => {
  const reason = (input: Uint8Array) => {
    const r = cleanJpeg(input, 1600)
    return r.ok ? 'ok' : r.reason
  }
  // SOF の中身を差し替えた入力。成分は id・サンプリング 1x1・量子化表 0
  const withSof = (marker: number, payload: Uint8Array) =>
    bytes(SOI, DQT, seg(marker, payload), DHT_DC, DHT_AC, sos(), SCAN, EOI)
  const comps = (nf: number) => new Array(nf).fill(0).flatMap((_, i) => [i + 1, 0x11, 0])

  it.each([
    ['SOF1', 0xc1, bytes(8, u16(8), u16(8), 1, comps(1)), 'ok'],
    ['精度 12', 0xc0, bytes(12, u16(8), u16(8), 1, comps(1)), 'bad_segment'],
    ['成分 0', 0xc0, bytes(8, u16(8), u16(8), 0), 'bad_segment'],
    ['成分 2', 0xc0, bytes(8, u16(8), u16(8), 2, comps(2)), 'bad_segment'],
    ['成分 4（CMYK）', 0xc0, bytes(8, u16(8), u16(8), 4, comps(4)), 'bad_segment'],
    ['成分 200', 0xc0, bytes(8, u16(8), u16(8), 200, comps(200)), 'bad_segment'],
    ['長さが 1 多い', 0xc0, bytes(8, u16(8), u16(8), 1, comps(1), 0), 'bad_segment'],
    ['長さが 1 足りない', 0xc0, bytes(8, u16(8), u16(8), 1, 1, 0x11), 'bad_segment'],
    ['サンプリング 0', 0xc0, bytes(8, u16(8), u16(8), 1, 1, 0x01, 0), 'bad_segment'],
    ['サンプリング 5', 0xc0, bytes(8, u16(8), u16(8), 1, 1, 0x51, 0), 'bad_segment'],
    ['量子化表 4', 0xc0, bytes(8, u16(8), u16(8), 1, 1, 0x11, 4), 'bad_segment'],
    ['SOF3（lossless）', 0xc3, bytes(8, u16(8), u16(8), 1, comps(1)), 'unsupported_marker'],
    ['SOF9（算術符号）', 0xc9, bytes(8, u16(8), u16(8), 1, comps(1)), 'unsupported_marker'],
    ['SOF15', 0xcf, bytes(8, u16(8), u16(8), 1, comps(1)), 'unsupported_marker'],
  ])('SOF: %s → %s', (_, marker, payload, want) => {
    expect(reason(withSof(marker, payload))).toBe(want)
  })

  const withSos = (payload: Uint8Array) =>
    bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, seg(0xda, payload), SCAN, EOI)
  it.each([
    ['Ns 0', bytes(0, 0, 63, 0)],
    ['Ns 2（SOF は 1 成分）', bytes(2, 1, 0, 2, 0, 0, 63, 0)],
    ['長さが 1 多い', bytes(1, 1, 0, 0, 63, 0, 0)],
    ['長さが 1 足りない', bytes(1, 1, 0, 0, 63)],
    ['中身なし', bytes()],
  ])('SOS: %s → bad_segment', (_, payload) => {
    expect(reason(withSos(payload))).toBe('bad_segment')
  })

  it('SOS: 3 成分の SOF なら Ns 3 まで', () => {
    expect(cleaned(YUV420).bytes).toEqual(YUV420)
  })

  it.each([
    ['長さ 3', bytes(0)],
    ['長さ 5', bytes(0, 1, 0)],
  ])('DRI: %s → bad_segment', (_, payload) => {
    const input = bytes(
      SOI,
      DQT,
      seg(0xdd, payload),
      sof(0xc0, 8, 8),
      DHT_DC,
      DHT_AC,
      sos(),
      SCAN,
      EOI,
    )
    expect(reason(input)).toBe('bad_segment')
  })

  const withDqt = (payload: Uint8Array) =>
    bytes(SOI, seg(0xdb, payload), sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
  it.each([
    ['Pq=0 で 64 バイト', bytes(0x00, new Array(64).fill(1)), 'ok'],
    ['Pq=1 で 128 バイト', bytes(0x10, new Array(128).fill(1)), 'ok'],
    ['表 2 つ', bytes(0x00, new Array(64).fill(1), 0x01, new Array(64).fill(1)), 'ok'],
    ['63 バイト', bytes(0x00, new Array(63).fill(1)), 'bad_segment'],
    ['65 バイト', bytes(0x00, new Array(65).fill(1)), 'bad_segment'],
    ['Pq=1 で 64 バイト', bytes(0x10, new Array(64).fill(1)), 'bad_segment'],
    ['Pq=2', bytes(0x20, new Array(64).fill(1)), 'bad_segment'],
    ['Tq=4', bytes(0x04, new Array(64).fill(1)), 'bad_segment'],
    ['中身なし', bytes(), 'bad_segment'],
  ])('DQT: %s → %s', (_, payload, want) => {
    expect(reason(withDqt(payload))).toBe(want)
  })

  const withDht = (payload: Uint8Array) =>
    bytes(SOI, DQT, sof(0xc0, 8, 8), seg(0xc4, payload), sos(), SCAN, EOI)
  const counts = (first: number) => [first, ...new Array(15).fill(0)]
  it.each([
    ['値 1 つ', bytes(0x00, counts(1), 0), 'ok'],
    ['表 2 つ', bytes(0x00, counts(1), 0, 0x13, counts(2), 1, 2), 'ok'],
    ['値が足りない', bytes(0x00, counts(2), 0), 'bad_segment'],
    ['値が 1 多い', bytes(0x00, counts(1), 0, 0), 'bad_segment'],
    ['個数の途中で終わる', bytes(0x00, 1, 0, 0), 'bad_segment'],
    ['Tc=2', bytes(0x20, counts(1), 0), 'bad_segment'],
    ['Th=4', bytes(0x04, counts(1), 0), 'bad_segment'],
    [
      '個数の合計 257',
      bytes(0x00, [255, 2, ...new Array(14).fill(0)], new Array(257).fill(0)),
      'bad_segment',
    ],
    ['中身なし', bytes(), 'bad_segment'],
  ])('DHT: %s → %s', (_, payload, want) => {
    expect(reason(withDht(payload))).toBe(want)
  })

  it('SOS の前に DQT か DHT が無い → bad_segment', () => {
    expect(reason(bytes(SOI, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI))).toBe(
      'bad_segment',
    )
    expect(reason(bytes(SOI, DQT, sof(0xc0, 8, 8), sos(), SCAN, EOI))).toBe('bad_segment')
  })

  it('スキャンのデータが空 → bad_segment', () => {
    const head = bytes(SOI, DQT, sof(0xc2, 8, 8), DHT_DC, DHT_AC)
    expect(reason(bytes(head, sos(), EOI))).toBe('bad_segment')
    expect(reason(bytes(head, sos(), DHT_AC, sos(), SCAN, EOI))).toBe('bad_segment')
    expect(reason(bytes(head, sos(), 0xff, 0xff, EOI))).toBe('bad_segment')
  })
})

describe('cleanJpeg: 現実の形', () => {
  it('3 成分 4:2:0 の baseline（DQT 2・DHT 4）はそのまま通る', () => {
    const r = cleaned(YUV420)
    expect([r.width, r.height]).toEqual([16, 16])
    expectOnlyAllowed(r.bytes)
  })

  it.each([
    ['baseline 4:2:0', SHARP_BASELINE, 'c0'],
    ['progressive（mozjpeg）', SHARP_PROGRESSIVE, 'c2'],
  ])('sharp の %s: EXIF を落とし、残りのセグメントは元の並びのまま', (_, input, sofMarker) => {
    expect(has(input, 'Exif')).toBe(true)
    expect(has(input, 'TestCam')).toBe(true)
    const r = cleaned(input)
    expect([r.width, r.height]).toEqual([16, 16])
    expect(has(r.bytes, 'Exif')).toBe(false)
    expect(has(r.bytes, 'TestCam')).toBe(false)
    expectOnlyAllowed(r.bytes)
    // 入力から APP1 だけを抜いた並び（DHT・SOS の数と順序が同じ）
    expect(markersOf(r.bytes)).toEqual(markersOf(input).filter((m) => m !== 'e1'))
    expect(markersOf(r.bytes)).toContain(sofMarker)
    // APP1 の後ろは元のバイト列のまま
    const app1End = 4 + ((input[4] << 8) | input[5])
    expect(r.bytes).toEqual(bytes(SOI, input.subarray(app1End)))
  })

  it('progressive（mozjpeg）はスキャン 4 つ・DHT 5 つ（うち 3 つはスキャンの間）', () => {
    const ms = markersOf(cleaned(SHARP_PROGRESSIVE).bytes)
    expect(ms.filter((m) => m === 'da').length).toBe(4)
    expect(ms.filter((m) => m === 'c4').length).toBe(5)
  })
})

describe('cleanJpeg: 冪等', () => {
  const thumbJfif = seg(0xe0, bytes('JFIF\0', 1, 2, 1, u16(72), u16(72), 1, 1, 'RGB'))
  it.each([
    ['BASE', BASE],
    ['メタデータ入り', WITH_META],
    ['4:2:0', YUV420],
    ['sharp baseline', SHARP_BASELINE],
    ['sharp progressive', SHARP_PROGRESSIVE],
    [
      'JFIF のサムネ入り + EOI の後ろ',
      bytes(SOI, thumbJfif, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI, 'trail'),
    ],
  ])('%s: 出力をもう一度通すと同じバイト列', (_, input) => {
    const once = cleaned(input).bytes
    expect(cleaned(once).bytes).toEqual(once)
    expectOnlyAllowed(once)
  })
})

describe('cleanJpeg: SOS ヘッダの値', () => {
  const reason = (input: Uint8Array) => {
    const r = cleanJpeg(input, 1600)
    return r.ok ? 'ok' : r.reason
  }
  // SOF0（baseline）か SOF2（progressive）、成分 id 1 の 1 成分
  const withSos = (sofMarker: number, payload: Uint8Array) =>
    bytes(SOI, DQT, sof(sofMarker, 8, 8), DHT_DC, DHT_AC, seg(0xda, payload), SCAN, EOI)
  // Ns 1・Cs・Td/Ta・Ss・Se・Ah/Al
  const one = (cs: number, tdta: number, ss: number, se: number, ahal: number) =>
    bytes(1, cs, tdta, ss, se, ahal)

  it.each([
    ['baseline の標準', 0xc0, one(1, 0x00, 0, 63, 0), 'ok'],
    ['SOF1 も baseline と同じ', 0xc1, one(1, 0x33, 0, 63, 0), 'ok'],
    ['Cs が SOF に無い', 0xc0, one(2, 0x00, 0, 63, 0), 'bad_segment'],
    ['Td 4', 0xc0, one(1, 0x40, 0, 63, 0), 'bad_segment'],
    ['Ta 4', 0xc0, one(1, 0x04, 0, 63, 0), 'bad_segment'],
    ['baseline で Ss 1', 0xc0, one(1, 0x00, 1, 63, 0), 'bad_segment'],
    ['baseline で Se 62', 0xc0, one(1, 0x00, 0, 62, 0), 'bad_segment'],
    ['baseline で Ah 1', 0xc0, one(1, 0x00, 0, 63, 0x10), 'bad_segment'],
    ['baseline で Al 1', 0xc0, one(1, 0x00, 0, 63, 0x01), 'bad_segment'],
    ['progressive の DC', 0xc2, one(1, 0x00, 0, 0, 0x01), 'ok'],
    ['progressive の AC', 0xc2, one(1, 0x00, 1, 63, 0x21), 'ok'],
    ['progressive で Ah / Al 13', 0xc2, one(1, 0x00, 1, 5, 0xdd), 'ok'],
    ['progressive で Ah 14', 0xc2, one(1, 0x00, 1, 5, 0xe0), 'bad_segment'],
    ['progressive で Al 14', 0xc2, one(1, 0x00, 1, 5, 0x0e), 'bad_segment'],
    ['progressive で Se 64', 0xc2, one(1, 0x00, 1, 64, 0), 'bad_segment'],
    ['progressive で Ss 64', 0xc2, one(1, 0x00, 64, 64, 0), 'bad_segment'],
    ['progressive で Ss > Se', 0xc2, one(1, 0x00, 6, 5, 0), 'bad_segment'],
  ])('%s → %s', (_, sofMarker, payload, want) => {
    expect(reason(withSos(sofMarker, payload))).toBe(want)
  })

  it('3 成分: Cs は SOF の id のどれかで、同じ SOS の中で重複しない', () => {
    const sos3 = (a: number, b: number, c: number) =>
      seg(0xda, bytes(3, a, 0x00, b, 0x11, c, 0x11, 0, 63, 0))
    // YUV420 の SOS より前
    const head = YUV420.subarray(0, YUV420.length - SOS_420.length - 4)
    expect(reason(bytes(head, sos3(1, 2, 3), 0x00, 0x0f, EOI))).toBe('ok')
    expect(reason(bytes(head, sos3(3, 1, 2), 0x00, 0x0f, EOI))).toBe('ok')
    expect(reason(bytes(head, sos3(1, 2, 2), 0x00, 0x0f, EOI))).toBe('bad_segment')
    expect(reason(bytes(head, sos3(1, 1, 3), 0x00, 0x0f, EOI))).toBe('bad_segment')
    expect(reason(bytes(head, sos3(1, 2, 4), 0x00, 0x0f, EOI))).toBe('bad_segment')
  })
})

describe('cleanJpeg: fill と 0xFF の密度の上限', () => {
  const reason = (input: Uint8Array) => {
    const r = cleanJpeg(input, 1600)
    return r.ok ? 'ok' : r.reason
  }
  const ffs = (k: number) => new Array(k).fill(0xff)
  const head = bytes(SOI, DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos())
  const repeat = (unit: number[], size: number) => {
    const out = new Uint8Array(size - (size % unit.length))
    for (let i = 0; i < out.length; i += unit.length) out.set(unit, i)
    return out
  }

  it('セグメントの前の fill は 16 個まで', () => {
    const at = (k: number) =>
      bytes(SOI, ffs(k), DQT, sof(0xc0, 8, 8), DHT_DC, DHT_AC, sos(), SCAN, EOI)
    expect(reason(at(16))).toBe('ok')
    expect(reason(at(17))).toBe('bad_segment')
  })

  it('スキャンのデータ中の fill（RSTn の前・EOI の前）も 16 個まで', () => {
    expect(reason(bytes(head, SCAN, ffs(16), 0xff, 0xd0, SCAN, EOI))).toBe('ok')
    expect(reason(bytes(head, SCAN, ffs(17), 0xff, 0xd0, SCAN, EOI))).toBe('bad_segment')
    expect(reason(bytes(head, SCAN, ffs(16), EOI))).toBe('ok')
    expect(reason(bytes(head, SCAN, ffs(17), EOI))).toBe('bad_segment')
    // 2MB の fill は 17 個目で落ちる
    expect(reason(bytes(head, SCAN, new Uint8Array(2 * 1024 * 1024).fill(0xff), EOI))).toBe(
      'bad_segment',
    )
  })

  // データが FF 00（か RSTn）だけのとき、c 個目の時点で読んだバイト数は 2c - 1。
  // 上限 1024 + (2c - 1) / 16 を満たす最大の c は 1170
  it.each([
    ['FF 00', [0xff, 0x00]],
    ['RSTn', [0xff, 0xd0]],
  ])('データが %s だけ: 1170 個は通り、1171 個は不合格', (_, unit) => {
    expect(reason(bytes(head, repeat(unit, 2 * 1170), EOI))).toBe('ok')
    expect(reason(bytes(head, repeat(unit, 2 * 1171), EOI))).toBe('bad_segment')
  })

  it('17 バイトに 1 つの FF 00 なら 2MB でも通る', () => {
    const unit = [...new Array(15).fill(0x12), 0xff, 0x00]
    expect(reason(bytes(head, repeat(unit, 2 * 1024 * 1024), EOI))).toBe('ok')
  })

  it.each([
    ['全部 FF 00', [0xff, 0x00]],
    ['全部 RSTn', [0xff, 0xd3]],
    ['4 バイトごとに RSTn', [0x01, 0x02, 0xff, 0xd0]],
    [
      '15 バイトごとに FF 00（比 1/16 をわずかに超える）',
      [...new Array(13).fill(0x12), 0xff, 0x00],
    ],
  ])('2MB の%s → bad_segment', (_, unit) => {
    expect(reason(bytes(head, repeat(unit, 2 * 1024 * 1024), EOI))).toBe('bad_segment')
  })
})
