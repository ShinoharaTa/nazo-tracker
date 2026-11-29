// マスタ（作品・団体・会場・出店）の閲覧画面。データは src/db/master.ts から受け取る。
// 外部リンクの href には DB の値を出す。http(s) で始まらない値はリンクにしない（Ext）。

import type { Child } from 'hono/jsx'
import type { WorkCounts } from '../db/counts'
import type {
  EditionDetailData,
  EditionRef,
  MarketListGroup,
  OrgBooth,
  OrgDetailData,
  RoomVenue,
  RunRow,
  VenueDetailData,
  WorkChannel,
  WorkDetailData,
  WorkListItem,
} from '../db/master'
import type { FriendPlayed, OwnMarketVisit } from '../db/scoped'
import type { Form } from '../lib/form'
import { type ShownImage, shownImage } from '../lib/image-url'
import { prefectures } from '../lib/prefectures'
import { Empty, Field, FormErrors, Menu, MenuItem, Pager, Ticket, TopBar } from './components'
import {
  type AttemptStatus,
  countLabel,
  organizationAliasKindLabels,
  runChannelLabels,
  statusLabel,
  type WorkKind,
  workAliasKindLabels,
  workKindLabels,
} from './labels'

type Period = Pick<RunRow, 'startOn' | 'endOn' | 'isPermanent'>

// 日付は YYYY-MM-DD のまま
export const formatPeriod = (r: Period): string => {
  if (r.isPermanent === 1) return r.endOn ? `常設 · 〜${r.endOn}` : '常設'
  if (r.startOn && r.endOn) return `${r.startOn}〜${r.endOn}`
  if (r.startOn) return `${r.startOn}〜`
  if (r.endOn) return `〜${r.endOn}`
  return '期間未定'
}

export const formatPlayers = (min: number | null, max: number | null): string | null => {
  if (min !== null && max !== null) return min === max ? `${min} 人` : `${min}〜${max} 人`
  if (min !== null) return `${min} 人〜`
  if (max !== null) return `〜${max} 人`
  return null
}

export const formatYen = (n: number): string =>
  `¥${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

// today は todayJst()（YYYY-MM-DD）
export const runStatus = (
  r: Pick<RunRow, 'channel' | 'startOn' | 'endOn'>,
  today: string,
): string => {
  if (r.endOn && r.endOn < today) return '終了'
  if (r.startOn && r.startOn > today) return '予定'
  return r.channel === 'performance' ? '開催中' : r.channel === 'online' ? '配信中' : '販売中'
}

const kindLabel = (kind: WorkListItem['kind']) => (kind ? workKindLabels[kind] : null)

// 一覧の stub に出すエリア
const area = (rep: RunRow | null): string => {
  if (!rep) return ''
  if (rep.channel === 'performance') return rep.venue?.prefecture ?? '会場未定'
  return rep.channel === 'online' ? 'オンライン' : '通販'
}

// http(s) 以外のスキームはリンクにしない
const Ext = ({ href, children }: { href: string; children?: Child }) =>
  /^https?:\/\//i.test(href) ? (
    <a href={href} rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  )

// マスタの画像の <img>（共通の属性）。width / height は箱の寸法。切り抜かない（object-fit: contain は app.css の .mimg）。
// 読み込みに失敗したら public/app.js が data-mimg の箱ごと隠す。loading は一覧 lazy、詳細・ロゴ eager
const MasterImg = (p: {
  img: ShownImage
  alt: string
  width: number
  height: number
  loading: 'lazy' | 'eager'
}) => (
  <img
    src={p.img.src}
    alt={p.alt}
    width={p.width}
    height={p.height}
    loading={p.loading}
    decoding="async"
    referrerpolicy="no-referrer"
  />
)

// 作品詳細・団体詳細の出典行。左は取得元（host）、右は掲載についての説明（/about の画像の段落）
const McapRow = ({ label, img }: { label: string; img: ShownImage }) => (
  <div class="mcap-row">
    <a class="mcap" href={img.pageUrl} rel="noopener noreferrer">
      {label}: {img.pageHost} ›
    </a>
    <a class="mcap" href="/about#images">
      掲載について ›
    </a>
  </div>
)

// 作品一覧の 1 行。hrefBase の後ろに作品 id を付けてリンクにする（記録の作品選択では /records/new?work=）。
// counts があればプレイ済み人数の chip を出す（none は出さない。マイリスト人数は一覧には出さない）
// chip / extra はマイリスト用（extra を渡すと期間の代わりに出す。chip を渡すと人数の chip より優先）
// images は MASTER_IMAGES === '1'。画像が出るときだけ stub の上段に箱を足す（出ないときの HTML は変えない）
export const WorkTicket = ({
  w,
  selected,
  hrefBase = '/works/',
  counts,
  chip,
  extra,
  images,
}: {
  w: WorkListItem
  selected?: boolean
  hrefBase?: string
  counts?: WorkCounts
  chip?: Child
  extra?: string
  images: boolean
}) => {
  const k = kindLabel(w.kind)
  const played = counts ? countLabel(counts.played) : null
  const img = shownImage(images, w.image, 'list')
  const nd = (
    <span class="nd">
      {k}
      {k ? <br /> : null}
      {area(w.rep)}
    </span>
  )
  return (
    <Ticket
      href={`${hrefBase}${w.id}`}
      selected={selected}
      stub={
        img ? (
          <>
            <span class="mimg thumb" data-mimg="">
              <MasterImg img={img} alt="" width={61} height={36} loading="lazy" />
            </span>
            {nd}
          </>
        ) : (
          nd
        )
      }
      meta={[k, w.org?.name].filter(Boolean).join(' · ')}
      title={w.title}
      chip={chip ?? (played ? <span class="chip">プレイ済み {played}</span> : undefined)}
      extra={extra ?? (w.rep ? formatPeriod(w.rep) : undefined)}
    />
  )
}

// 会場・販売先・オンラインの行
const RunPlace = ({ r }: { r: RunRow }) => {
  if (r.channel === 'performance') {
    if (!r.venue) return <span>会場未定</span>
    return (
      <a href={`/venues/${r.venue.id}`}>
        {[r.venue.prefecture, r.venue.name].filter(Boolean).join(' · ')}
      </a>
    )
  }
  if (r.channel === 'sale') {
    if (!r.shop) return null
    return r.shop.url ? <Ext href={r.shop.url}>{r.shop.name}</Ext> : <span>{r.shop.name}</span>
  }
  return <span>オンライン</span>
}

// 回 1 件。primaryOrg は作品の団体（名義・団体リンクを出すか決めるのに使う）。editHref はオーナーのときだけ
export const RunCard = (props: {
  r: RunRow
  today: string
  primaryOrg: { id: string; name: string } | null
  editHref?: string
}) => {
  const { r, primaryOrg } = props
  const orgName = r.org?.name ?? primaryOrg?.name
  const billed = r.billedAs && r.billedAs !== orgName ? r.billedAs : null
  const otherOrg = r.org && r.org.id !== primaryOrg?.id ? r.org : null
  const links = [
    r.escapeIdUrl ? <Ext href={r.escapeIdUrl}>escape.id</Ext> : null,
    r.ticketUrl ? <Ext href={r.ticketUrl}>チケット</Ext> : null,
  ].filter(Boolean)
  return (
    <div class="card">
      <div class="row" style="justify-content:flex-start">
        <span>{runChannelLabels[r.channel]} · </span>
        <span class="badge">{runStatus(r, props.today)}</span>
        {props.editHref ? (
          <a href={props.editHref} style="margin-left:auto">
            編集
          </a>
        ) : null}
      </div>
      <div>
        <RunPlace r={r} />
      </div>
      <div class="note">{formatPeriod(r)}</div>
      {billed || otherOrg ? (
        <div class="note">
          {billed ? `名義: ${billed}` : null}
          {billed && otherOrg ? ' · ' : null}
          {otherOrg ? <a href={`/orgs/${otherOrg.id}`}>{otherOrg.name}</a> : null}
        </div>
      ) : null}
      {r.priceYen !== null ? <div>{formatYen(r.priceYen)}</div> : null}
      {links.length ? (
        <div class="row" style="justify-content:flex-start">
          {links}
        </div>
      ) : null}
    </div>
  )
}

const KvRow = ({ label, children }: { label: string; children?: Child }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
)

// 作品ページに出す本人の記録とマイリスト登録の有無。null は未ログイン
export type WorkMine = {
  wished: boolean
  attempts: { id: string; status: AttemptStatus; displayOn: string | null; attemptNo: number }[]
} | null

// 作品ページの匿名人数。0 の .num は出さず、両方 0 なら「まだ記録はありません」
// （プレイ済みのフレンドがいれば、その行と矛盾するので出さない）
const WorkNums = ({ counts, hasFriends }: { counts: WorkCounts; hasFriends: boolean }) => {
  const nums = [
    { label: 'プレイ済み', value: countLabel(counts.played) },
    { label: 'マイリスト', value: countLabel(counts.wish) },
  ].filter((n) => n.value !== null)
  if (!nums.length) return hasFriends ? null : <p class="note">まだ記録はありません</p>
  return <p class="work-nums">{nums.map((n) => `${n.label} ${n.value}`).join(' · ')}</p>
}

// 作品ページに並べるフレンドの上限。超えた分は「ほか n 人」
export const FRIENDS_SHOWN = 20

// 「うちフレンド n 人」（匿名人数の下の別行）。null（未ログイン）と 0 人は何も出さない。
// 匿名人数 played（オプトアウトした人を数えない）を超えるときは「うち」と書けないので「フレンド n 人がプレイ済み」。
// list のときは「表示名 — 結果」を最大 FRIENDS_SHOWN 人（結果の語は作品の形式で statusLabel と同じ）。
// href は作品ページへのリンク（記録詳細は人数だけ）
export const WorkFriends = ({
  friends,
  played,
  kind,
  list,
  href,
}: {
  friends: FriendPlayed[] | null
  played: number
  kind: WorkKind | null
  list?: boolean
  href?: string
}) => {
  if (!friends?.length) return null
  const label =
    friends.length <= played
      ? `うちフレンド ${friends.length} 人`
      : `フレンド ${friends.length} 人がプレイ済み`
  const rest = friends.length - FRIENDS_SHOWN
  return (
    <div class="work-friends">
      <p>{href ? <a href={href}>{label}</a> : label}</p>
      {list ? (
        <ul>
          {friends.slice(0, FRIENDS_SHOWN).map((f) => (
            <li>
              <a href={`/friends/${f.userId}`}>{f.displayName}</a> — {statusLabel(f.result, kind)}
            </li>
          ))}
          {rest > 0 ? <li>ほか {rest} 人</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

// editHref / runEditHref はオーナーのときだけ（作品と各回の「編集」）。images は MASTER_IMAGES === '1'。
// channels は「頒布・販売」の節（workChannels）
export const WorkDetail = ({
  w,
  today,
  mine,
  counts,
  friends,
  channels,
  editHref,
  runEditHref,
  images,
}: {
  w: WorkDetailData
  today: string
  mine: WorkMine
  counts: WorkCounts
  // その作品をプレイ済みのフレンド。null は未ログイン
  friends: FriendPlayed[] | null
  channels: readonly WorkChannel[]
  editHref?: string
  runEditHref?: (runId: string) => string
  images: boolean
}) => {
  const k = kindLabel(w.kind)
  const players = formatPlayers(w.playerMin, w.playerMax)
  const img = shownImage(images, w.image, 'detail')
  return (
    <>
      <TopBar back="/works" label="作品" action={EditLink({ href: editHref })} />
      <div class="card">
        {/* 箱ごと取得元のページへのリンク。下に取得元の host */}
        {img ? (
          <div class="mimg-wrap" data-mimg="">
            <a class="mimg wide" href={img.pageUrl} rel="noopener noreferrer">
              <MasterImg
                img={img}
                alt={`${w.title} の画像`}
                width={640}
                height={360}
                loading="eager"
              />
            </a>
            <McapRow label="画像" img={img} />
          </div>
        ) : null}
        <div style="display:flex;flex-direction:column;gap:6px">
          <span class="meta">
            {k}
            {k && w.org ? ' · ' : null}
            {w.org ? <a href={`/orgs/${w.org.id}`}>{w.org.name}</a> : null}
          </span>
          <span class="title" style="font-size:22px">
            {w.title}
          </span>
        </div>
        <WorkNums counts={counts} hasFriends={!!friends?.length} />
        <WorkFriends friends={friends} played={counts.played} kind={w.kind} list />
      </div>
      <div class="sect">
        {/* 未ログインは /login へ（next は作らない） */}
        {mine ? (
          <div class="btns">
            <form
              method="post"
              action={mine.wished ? '/records/wishlist/delete' : '/records/wishlist'}
            >
              <input type="hidden" name="work_id" value={w.id} />
              <input type="hidden" name="back" value="work" />
              <button type="submit" class="btn">
                {mine.wished ? 'マイリストから外す' : 'マイリストに追加'}
              </button>
            </form>
            <a class="btn pri" href={`/records/new?work=${w.id}`}>
              記録する
            </a>
          </div>
        ) : (
          <div class="btns">
            <a class="btn" href="/login">
              マイリストに追加
            </a>
            <a class="btn" href="/login">
              記録する
            </a>
          </div>
        )}
      </div>
      {mine?.attempts.length ? (
        <div class="sect">
          <h2>あなたの記録</h2>
          <Menu>
            {mine.attempts.map((a) => (
              <MenuItem
                label={statusLabel(a.status, w.kind)}
                note={`${a.displayOn ?? '日付なし'}${a.attemptNo >= 2 ? ` · ${a.attemptNo}回目` : ''}`}
                href={`/records/${a.id}`}
              />
            ))}
          </Menu>
        </div>
      ) : null}
      {w.description ? (
        <div class="sect">
          <h2>説明</h2>
          <p style="margin:0;white-space:pre-wrap">{w.description}</p>
        </div>
      ) : null}
      <div class="sect">
        <h2>基本情報</h2>
        <dl class="kv">
          {w.org ? (
            <KvRow label="団体">
              <a href={`/orgs/${w.org.id}`}>{w.org.name}</a>
            </KvRow>
          ) : null}
          {k ? <KvRow label="形式">{k}</KvRow> : null}
          {players ? <KvRow label="人数">{players}</KvRow> : null}
          {w.estimatedMinutes !== null ? (
            <KvRow label="所要">{`${w.estimatedMinutes} 分`}</KvRow>
          ) : null}
          {w.timeLimitMinutes !== null ? (
            <KvRow label="制限時間">{`${w.timeLimitMinutes} 分`}</KvRow>
          ) : null}
          {w.firstReleasedOn ? <KvRow label="初演・発売日">{w.firstReleasedOn}</KvRow> : null}
          {w.officialUrl ? (
            <KvRow label="公式サイト">
              <Ext href={w.officialUrl}>{w.officialUrl}</Ext>
            </KvRow>
          ) : null}
        </dl>
      </div>
      <div class="sect">
        <h2>公演・配信・販売</h2>
        {w.runs.length ? (
          w.runs.map((r) => (
            <RunCard r={r} today={today} primaryOrg={w.org} editHref={runEditHref?.(r.id)} />
          ))
        ) : (
          <Empty>回の情報はまだありません</Empty>
        )}
      </div>
      <WorkChannelsSection channels={channels} />
      {w.aliases.length ? (
        <div class="sect">
          <h2>別名</h2>
          <ul>
            {w.aliases.map((a) => (
              <li>
                {workAliasKindLabels[a.kind]}: {a.title}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* 未ログインは /login へ（next は作らない） */}
      <div class="sect">
        <p style="margin:0">
          <a href={mine ? `/requests/new?kind=fix_work&target=${w.id}` : '/login'}>
            情報の修正をリクエスト ›
          </a>
        </p>
      </div>
    </>
  )
}

const aliasPeriod = (since: string | null, until: string | null): string =>
  since || until ? `（${since ?? ''}〜${until ?? ''}）` : ''

// オーナーのときだけ編集画面へのリンク（右上）
const EditLink = ({ href }: { href?: string }) =>
  href ? (
    <a class="btn ghost" style="min-height:40px" href={href}>
      編集
    </a>
  ) : undefined

// images は MASTER_IMAGES === '1'（ロゴと作品一覧の画像）。booths は「出店」の節（orgBooths）
export const OrgDetail = ({
  o,
  counts,
  booths,
  editHref,
  images,
}: {
  o: OrgDetailData
  counts?: Map<string, WorkCounts>
  booths: readonly OrgBooth[]
  editHref?: string
  images: boolean
}) => {
  const logo = shownImage(images, o.logo, 'detail')
  return (
    <>
      <TopBar back="/works" label="団体" action={EditLink({ href: editHref })} />
      <div class="card">
        {logo ? (
          <div class="mimg-wrap" data-mimg="">
            <span class="mimg logo">
              <MasterImg
                img={logo}
                alt={`${o.name} のロゴ`}
                width={200}
                height={48}
                loading="eager"
              />
            </span>
            <McapRow label="ロゴ" img={logo} />
          </div>
        ) : null}
        <span class="title" style="font-size:22px">
          {o.name}
        </span>
        {o.siteUrl || o.escapeIdUrl ? (
          <div class="row" style="justify-content:flex-start">
            {o.siteUrl ? <Ext href={o.siteUrl}>公式サイト</Ext> : null}
            {o.escapeIdUrl ? <Ext href={o.escapeIdUrl}>escape.id</Ext> : null}
          </div>
        ) : null}
      </div>
      {o.aliases.length ? (
        <div class="sect">
          <h2>別名</h2>
          <ul>
            {o.aliases.map((a) => (
              <li>
                {organizationAliasKindLabels[a.kind]}: {a.name}
                {aliasPeriod(a.since, a.until)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {o.venues.length ? (
        <div class="sect">
          <h2>運営する会場</h2>
          <ul>
            {o.venues.map((v) => (
              <li>
                <a href={`/venues/${v.id}`}>{[v.prefecture, v.name].filter(Boolean).join(' · ')}</a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div class="sect">
        <h2>作品</h2>
        {o.works.length ? (
          <div class="list">
            {o.works.map((w) => (
              <WorkTicket w={w} counts={counts?.get(w.id)} images={images} />
            ))}
          </div>
        ) : (
          <Empty>作品はまだ登録されていません。</Empty>
        )}
      </div>
      {booths.length ? (
        <div class="sect">
          <h2>出店</h2>
          <ul>
            {booths.map((b) => (
              <li>
                <EditionLink e={b.edition} />
                {b.boothNo ? ` · ${b.boothNo}` : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  )
}

export const VenueDetail = ({
  v,
  today,
  editHref,
}: {
  v: VenueDetailData
  today: string
  editHref?: string
}) => (
  <>
    <TopBar back="/works" label="会場" action={EditLink({ href: editHref })} />
    <div class="card">
      <span class="title" style="font-size:22px">
        {v.name}
      </span>
      <dl class="kv">
        {v.prefecture ? <KvRow label="都道府県">{v.prefecture}</KvRow> : null}
        {v.address ? <KvRow label="住所">{v.address}</KvRow> : null}
        {v.org ? (
          <KvRow label="運営団体">
            <a href={`/orgs/${v.org.id}`}>{v.org.name}</a>
          </KvRow>
        ) : null}
      </dl>
    </div>
    <div class="sect">
      <h2>この会場の公演</h2>
      {v.runs.length ? (
        <div class="list">
          {v.runs.map((r) => (
            <Ticket
              href={`/works/${r.work.id}`}
              stub={<span class="nd">{kindLabel(r.work.kind)}</span>}
              meta={runStatus(r, today)}
              title={r.work.title}
              extra={formatPeriod(r)}
            />
          ))}
        </div>
      ) : (
        <Empty>この会場の公演はまだありません。</Empty>
      )}
    </div>
  </>
)

// ---- 出店（/markets・/markets/:editionId）

// 開催回の名前は「マーケット名 開催回の名前」で出す（開催回の名前だけでは「2026春」のようにどのマーケットか分からない）
const editionName = (e: Pick<EditionRef, 'label' | 'marketName'>) => `${e.marketName} ${e.label}`

const EditionLink = ({ e }: { e: EditionRef }) => <a href={`/markets/${e.id}`}>{editionName(e)}</a>

// 開催回の期間。常設は無いので formatPeriod に isPermanent 0 で渡す
const editionPeriod = (e: { startOn: string | null; endOn: string | null }) =>
  formatPeriod({ ...e, isPermanent: 0 })

// 作品ページの「頒布・販売」。販売の回（場所は RunPlace・期間）と頒布物（開催回・番号・出展者名）を 1 つの一覧に。
// 頒布物が無ければ workChannels が空を返すので節を出さない
const WorkChannelsSection = ({ channels }: { channels: readonly WorkChannel[] }) =>
  channels.length ? (
    <div class="sect">
      <h2>頒布・販売</h2>
      <ul>
        {channels.map((ch) =>
          ch.kind === 'sale' ? (
            <li>
              <RunPlace r={ch} />
              {` · ${formatPeriod(ch)}`}
            </li>
          ) : (
            <li>
              <EditionLink e={ch.edition} />
              {` · ${[ch.boothNo, ch.boothName].filter(Boolean).join(' · ')}`}
            </li>
          ),
        )}
      </ul>
    </div>
  ) : null

// /markets。マーケットごとに開催回（新しい順）。行ごと開催回のページへ。
// visited はログイン中だけ（自分が来場を記録した開催回の id。印「行った」）
export const MarketsList = ({
  markets,
  visited,
}: {
  markets: readonly MarketListGroup[]
  visited?: ReadonlySet<string>
}) => (
  <>
    <TopBar back="/works" label="出店イベント" />
    {markets.length ? (
      markets.map((m) => (
        <div class="sect">
          <h2>{m.name}</h2>
          <Menu>
            {m.editions.map((e) => (
              <MenuItem
                label={
                  visited?.has(e.id) ? (
                    <>
                      {e.label} <span class="mark">行った</span>
                    </>
                  ) : (
                    e.label
                  )
                }
                note={[editionPeriod(e), e.venueName, `ブース ${e.boothCount}`]
                  .filter(Boolean)
                  .join(' · ')}
                href={`/markets/${e.id}`}
              />
            ))}
          </Menu>
        </div>
      ))
    ) : (
      <Empty>出店イベントはまだ登録されていません。</Empty>
    )}
  </>
)

// 開催回ページの自分の来場（ログイン中だけ）。visits は visited_on DESC、values / errors は 400 の再描画のとき
export type EditionVisits = {
  visits: readonly OwnMarketVisit[]
  values: Form
  errors?: readonly string[]
}

// 来場の一覧と追加フォーム。削除は進行ログと同じく <details> を開いてから押す 2 段（JS なし）
const VisitsSection = ({ editionId, mine }: { editionId: string; mine: EditionVisits }) => (
  <div class="sect">
    <h2>来場</h2>
    {mine.visits.length ? (
      <ul>
        {mine.visits.map((v) => (
          <li>
            {v.visitedOn}
            {v.memo ? (
              <span class="note" style="display:block;white-space:pre-wrap">
                {v.memo}
              </span>
            ) : null}
            <details>
              <summary class="note">削除</summary>
              <form method="post" action={`/markets/${editionId}/visits/${v.id}/delete`}>
                <button type="submit" class="btn danger">
                  {v.visitedOn.slice(5).replace('-', '/')} の来場を削除
                </button>
              </form>
            </details>
          </li>
        ))}
      </ul>
    ) : null}
    <form method="post" action={`/markets/${editionId}/visits`} class="list">
      <FormErrors errors={mine.errors ?? []} />
      <Field label="来場日" name="visited_on" type="date" value={mine.values.visited_on} required />
      <Field label="メモ" name="memo" multiline value={mine.values.memo} />
      <button type="submit" class="btn pri">
        来場を記録
      </button>
    </form>
    <p class="note">来場の記録は自分だけに表示されます。</p>
  </div>
)

// /markets/:editionId。ブースの並びは boothOrder（getEditionDetail）。
// ブース名は団体に紐付いていれば団体ページへ、頒布物は作品に紐付いていれば作品ページへ（どちらも統合先の id）。
// mine はログイン中だけ（自分の来場と追加フォーム）
export const EditionDetail = ({
  e,
  page,
  pageSize,
  mine,
}: {
  e: EditionDetailData
  page: number
  pageSize: number
  mine?: EditionVisits
}) => (
  <>
    <TopBar back="/markets" label="出店イベント" />
    <div class="card">
      <span class="meta">{e.market.name}</span>
      <span class="title" style="font-size:22px">
        {e.label}
      </span>
      <dl class="kv">
        <KvRow label="期間">{editionPeriod(e)}</KvRow>
        {e.venue ? (
          <KvRow label="会場">
            <a href={`/venues/${e.venue.id}`}>
              {[e.venue.prefecture, e.venue.name].filter(Boolean).join(' · ')}
            </a>
          </KvRow>
        ) : null}
        {e.market.siteUrl ? (
          <KvRow label="公式サイト">
            <Ext href={e.market.siteUrl}>{e.market.siteUrl}</Ext>
          </KvRow>
        ) : null}
        {e.escapeIdUrl ? (
          <KvRow label="escape.id">
            <Ext href={e.escapeIdUrl}>{e.escapeIdUrl}</Ext>
          </KvRow>
        ) : null}
        {e.sourceUrl ? (
          <KvRow label="出典">
            <Ext href={e.sourceUrl}>{e.sourceUrl}</Ext>
          </KvRow>
        ) : null}
      </dl>
    </div>
    {mine ? <VisitsSection editionId={e.id} mine={mine} /> : null}
    <div class="sect">
      <h2>ブース</h2>
      {e.booths.length ? (
        <div class="list">
          {e.booths.map((b) => (
            <div class="card">
              <div>
                {b.boothNo ? `${b.boothNo} · ` : null}
                {b.orgId ? (
                  <a href={`/orgs/${b.orgId}`}>{b.nameAsListed}</a>
                ) : (
                  <span>{b.nameAsListed}</span>
                )}
              </div>
              {b.days || b.detailUrl ? (
                <div class="note">
                  {b.days ? `出展日: ${b.days}` : null}
                  {b.days && b.detailUrl ? ' · ' : null}
                  {b.detailUrl ? <Ext href={b.detailUrl}>詳細ページ</Ext> : null}
                </div>
              ) : null}
              {b.items.length ? (
                <ul>
                  {b.items.map((i) => (
                    <li>
                      {i.workId ? (
                        <a href={`/works/${i.workId}`}>{i.titleAsListed}</a>
                      ) : (
                        <span>{i.titleAsListed}</span>
                      )}
                      {i.priceYen !== null ? ` · ${formatYen(i.priceYen)}` : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <Empty>ブースはまだ登録されていません。</Empty>
      )}
      <Pager base={`/markets/${e.id}`} page={page} hasNext={e.hasNext} size={pageSize} />
    </div>
  </>
)

// 都道府県ごとにまとめる。並びは prefectures の順、未設定（と一覧に無い値）は最後。各組の中は受け取った順（name_norm 順）
const byPrefecture = (items: RoomVenue[]): { prefecture: string | null; venues: RoomVenue[] }[] => {
  const groups = new Map<number, RoomVenue[]>()
  for (const v of items) {
    const i = v.prefecture ? (prefectures as readonly string[]).indexOf(v.prefecture) : -1
    const k = i < 0 ? prefectures.length : i
    groups.set(k, [...(groups.get(k) ?? []), v])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([k, venues]) => ({ prefecture: prefectures[k] ?? null, venues }))
}

// ルーム型の店舗一覧（/rooms）。店舗 1 つ = 1 行で、作品は会場ページ（/venues/:id）で見る
export const RoomVenueList = ({
  items,
  truncated,
  loggedIn,
}: {
  items: RoomVenue[]
  truncated: boolean
  loggedIn: boolean
}) => (
  <>
    <TopBar back="/works?kind=room" label="ルーム型の店舗" />
    {items.length ? (
      byPrefecture(items).map((g) => (
        <div class="sect">
          <h2>{g.prefecture ?? '都道府県未設定'}</h2>
          <Menu>
            {g.venues.map((v) => (
              <MenuItem label={v.name} note={`${v.works}\u00a0作品`} href={`/venues/${v.id}`} />
            ))}
          </Menu>
        </div>
      ))
    ) : (
      <>
        <Empty>ルーム型の店舗はまだ登録されていません。</Empty>
        {loggedIn ? (
          <p style="margin:0;text-align:center">
            <a href="/requests/new?kind=new_room_venue">店舗の追加をリクエスト ›</a>
          </p>
        ) : null}
      </>
    )}
    {truncated ? <p class="note">店舗が多いため一部だけ表示しています。</p> : null}
  </>
)
