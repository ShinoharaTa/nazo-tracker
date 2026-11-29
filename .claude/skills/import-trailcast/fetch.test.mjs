// fetch.mjs の純関数の検査（node --test）。レコードはすべて架空の合成データ

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cell,
  HEADER,
  listAll,
  listRecordsUrl,
  parseArgs,
  rowsFromRecords,
  titleLine,
  toTsv,
} from './fetch.mjs'

const DID = 'did:plc:testtesttesttest'
const THREAD_URI = `at://${DID}/net.shino3.trailcast.thread/3threadaaaa`
const SEL = 'net.shino3.trailcast.post#selectValue'

const thread = {
  title: '架空の記録',
  fields: [
    {
      id: 'k1',
      label: '種類',
      type: 'select',
      options: [
        { id: 'o-hall', label: 'ホール型' },
        { id: 'o-room', label: 'ルーム型' },
      ],
    },
    {
      id: 'r1',
      label: '成否',
      type: 'select',
      options: [
        { id: 'o-ok', label: '成功' },
        { id: 'o-ng', label: '失敗' },
      ],
    },
    {
      id: 'g1',
      label: '団体・場所',
      type: 'select',
      options: [
        { id: 'o-a', label: '架空団体A' },
        { id: 'o-b', label: '架空団体B' },
      ],
    },
  ],
}

const post = (rkey, value) => ({
  uri: `at://${DID}/net.shino3.trailcast.post/${rkey}`,
  cid: 'bafyfake',
  value: {
    $type: 'net.shino3.trailcast.post',
    thread: THREAD_URI,
    checkpointAt: '2031-04-05T06:07:08.000Z',
    createdAt: '2031-04-05T06:07:09.000Z',
    ...value,
  },
})

const SECRET_MEMO = 'ひみつの感想ネタバレ'
const posts = [
  post('3bbbb', {
    text: `架空の公演X\n${SECRET_MEMO}\n大満足`,
    fields: [
      { $type: SEL, field: 'k1', options: ['o-hall'] },
      { $type: SEL, field: 'r1', options: ['o-ok'] },
      { $type: SEL, field: 'g1', options: ['o-a'] },
    ],
    images: [{ $type: 'blob', mimeType: 'image/jpeg', ref: { $link: 'bafyimage' }, size: 100 }],
    imageUrls: ['https://cdn.example.test/photo.jpg'],
    location: { latitude: 35.1, longitude: 139.2 },
    sourceRef: 'at://did:plc:other/app.bsky.feed.post/3src',
  }),
  // 古い投稿（fields 無し、tags で選択肢を引く）
  post('3aaaa', {
    text: '架空のルームY',
    tags: ['ルーム型', '失敗', '架空団体b'],
  }),
  // 別スレッドの投稿は出さない
  {
    uri: `at://${DID}/net.shino3.trailcast.post/3zzzz`,
    value: { thread: `at://${DID}/net.shino3.trailcast.thread/other`, text: '別スレッドの作品' },
  },
]

test('列順は rkey / 題名行 / 種類ラベル / 団体ラベル で、rkey 順に並ぶ', () => {
  const rows = rowsFromRecords(THREAD_URI, thread, posts)
  assert.deepEqual(HEADER, ['rkey', 'title', 'kind_label', 'org_label'])
  assert.deepEqual(rows, [
    ['3aaaa', '架空のルームY', 'ルーム型', '架空団体B'],
    ['3bbbb', '架空の公演X', 'ホール型', '架空団体A'],
  ])
  const lines = toTsv(rows).split('\n')
  assert.equal(lines[0], 'rkey\ttitle\tkind_label\torg_label')
  assert.equal(lines.at(-1), '')
  for (const l of lines.slice(0, -1)) assert.equal(l.split('\t').length, 4)
})

test('出力に感想・成否・日付・画像・位置・出典が出ない', () => {
  const tsv = toTsv(rowsFromRecords(THREAD_URI, thread, posts))
  for (const s of [
    SECRET_MEMO,
    '大満足',
    '成功',
    '失敗',
    '2031',
    '06:07',
    'bafy',
    'image',
    'photo',
    'https://',
    '35.1',
    '139.2',
    'did:',
    'at://',
    '別スレッド',
  ]) {
    assert.ok(!tsv.includes(s), `出力に「${s}」が含まれる`)
  }
})

test('題名行は最初の空でない行。タブ・改行は空白 1 つにする', () => {
  assert.equal(titleLine('\n\n  架空\tの\t\t題名  \n感想'), '架空 の 題名')
  assert.equal(titleLine('題名A\r\n感想'), '題名A')
  assert.equal(titleLine('題名B\r感想'), '題名B')
  assert.equal(titleLine('題名C\u2028感想'), '題名C')
  assert.equal(titleLine(undefined), '')
  assert.equal(cell('団体\tの\r\n名前'), '団体 の 名前')

  const rows = rowsFromRecords(THREAD_URI, thread, [
    post('3cccc', { text: '架空\tタブ入り\n感想' }),
  ])
  assert.deepEqual(rows, [['3cccc', '架空 タブ入り', '', '']])
  const line = toTsv(rows).split('\n')[1]
  assert.equal(line.split('\t').length, 4)
})

test('選択肢の名前にタブや改行があっても列がずれない', () => {
  const t = {
    fields: [
      {
        id: 'g1',
        label: '団体・場所',
        type: 'select',
        options: [{ id: 'x', label: '架空\t団体\nZ' }],
      },
    ],
  }
  const rows = rowsFromRecords(THREAD_URI, t, [
    post('3dddd', { text: '題名', fields: [{ $type: SEL, field: 'g1', options: ['x'] }] }),
  ])
  assert.deepEqual(rows, [['3dddd', '題名', '', '架空 団体 Z']])
})

test('項目の名前は差し替えられる。無い項目は空', () => {
  const t = {
    fields: [{ id: 'k', label: '形式', type: 'select', options: [{ id: 'a', label: '周遊' }] }],
  }
  const p = [post('3eeee', { text: '題名', fields: [{ $type: SEL, field: 'k', options: ['a'] }] })]
  assert.deepEqual(rowsFromRecords(THREAD_URI, t, p), [['3eeee', '題名', '', '']])
  assert.deepEqual(rowsFromRecords(THREAD_URI, t, p, { kindField: '形式' }), [
    ['3eeee', '題名', '周遊', ''],
  ])
})

test('listAll は cursor をたどって全頁をつなぐ', async () => {
  const pages = {
    '': { records: [{ uri: 'a' }, { uri: 'b' }], cursor: 'c1' },
    c1: { records: [{ uri: 'c' }], cursor: 'c2' },
    c2: { records: [{ uri: 'd' }] },
  }
  const seen = []
  const all = await listAll(async (cursor) => {
    seen.push(cursor)
    return pages[cursor ?? '']
  })
  assert.deepEqual(
    all.map((r) => r.uri),
    ['a', 'b', 'c', 'd'],
  )
  assert.deepEqual(seen, [undefined, 'c1', 'c2'])
})

test('listAll は空の頁・同じ cursor で止まり、頁数の上限で失敗する', async () => {
  let n = 0
  const empty = await listAll(async () => {
    n++
    return { records: [], cursor: 'again' }
  })
  assert.deepEqual(empty, [])
  assert.equal(n, 1)

  n = 0
  await listAll(async () => {
    n++
    return { records: [{ uri: 'x' }], cursor: 'same' }
  })
  assert.equal(n, 2)

  let i = 0
  await assert.rejects(
    listAll(async () => ({ records: [{ uri: 'x' }], cursor: `c${i++}` }), 3),
    /3 を超えました/,
  )
})

test('listRecordsUrl は repo / collection / limit / cursor を付ける', () => {
  const u = listRecordsUrl('https://pds.example.test', DID, 'net.shino3.trailcast.post', 'cur')
  assert.equal(u.pathname, '/xrpc/com.atproto.repo.listRecords')
  assert.equal(u.searchParams.get('repo'), DID)
  assert.equal(u.searchParams.get('collection'), 'net.shino3.trailcast.post')
  assert.equal(u.searchParams.get('limit'), '100')
  assert.equal(u.searchParams.get('cursor'), 'cur')
  assert.equal(
    listRecordsUrl('https://pds.example.test', DID, 'c').searchParams.has('cursor'),
    false,
  )
})

test('parseArgs は 4 つの引数と https を求める', () => {
  const a = parseArgs([
    'https://pds.example.test/',
    DID,
    '3threadaaaa',
    '/tmp/x.tsv',
    '--org-field=団体',
  ])
  assert.equal(a.pds, 'https://pds.example.test')
  assert.equal(a.orgField, '団体')
  assert.throws(() => parseArgs(['https://pds.example.test', DID, '3t']), /使い方/)
  assert.throws(() => parseArgs(['http://pds.example.test', DID, '3t', '/tmp/x.tsv']), /https/)
  assert.doesNotThrow(() => parseArgs(['http://127.0.0.1:2583', DID, '3t', '/tmp/x.tsv']))
  assert.throws(() => parseArgs(['https://pds.example.test', 'nodid', '3t', '/tmp/x.tsv']), /DID/)
  assert.throws(() => parseArgs(['https://pds.example.test', DID, 'a/b', '/tmp/x.tsv']), /rkey/)
  assert.throws(
    () => parseArgs(['https://pds.example.test', DID, '3t', '/tmp/x.tsv', '--x=1']),
    /不明/,
  )
})
