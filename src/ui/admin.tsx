// オーナー画面（/admin/*）のフォームと一覧。値は src/admin/validate.ts の Form（trim 済みの文字列）で受け取り、
// エラー時は送信値をそのまま埋め戻す（エスケープは JSX に任せる）。

import type { Child } from 'hono/jsx'
import type { Form } from '../admin/validate'
import type {
  AdminBoothItem,
  AdminBoothItemRow,
  AdminEditionItem,
  OrgAliasRow,
  RunRow,
  WorkAliasRow,
} from '../db/master'
import {
  organizationAliasKinds,
  runChannels,
  shopKinds,
  workAliasKinds,
  workKinds,
} from '../db/schema'
import type { Candidate } from '../lib/match'
import { prefectures } from '../lib/prefectures'
import {
  Checkbox,
  Empty,
  Field,
  FormErrors,
  Menu,
  MenuItem,
  Pager,
  SearchIcon,
  Select,
  TopBar,
} from './components'
import { Layout } from './Layout'
import {
  matchReasonLabel,
  organizationAliasKindLabels,
  runChannelLabels,
  shopKindLabels,
  workAliasKindLabels,
  workKindLabels,
} from './labels'
import { formatPeriod, formatYen } from './master'

type FormProps = { action: string; values: Form; errors?: readonly string[] }
type OrgOption = { id: string; name: string }

const orgSelectOptions = (orgs: readonly OrgOption[]) =>
  orgs.map((o) => ({ value: o.id, label: o.name }))

// 管理画面の区分。並び・文言・href は /settings の「管理（オーナーのみ）」（src/routes/ui.tsx）と同じにする
const adminSections = {
  master: { label: 'マスタ管理', href: '/admin' },
  requests: { label: 'リクエスト', href: '/admin/requests' },
  tokens: { label: 'agent トークン', href: '/admin/tokens' },
  proposals: { label: '承認待ちの提案', href: '/admin/proposals' },
} as const

export type AdminSection = keyof typeof adminSections

const adminSubItems = Object.values(adminSections)

// 全ページ見開き 1 枚（single）、タブは設定。PC のサイドの目次に管理の区分を出し、section を現在地にする
export const AdminPage = ({
  title,
  section,
  children,
}: {
  title: string
  section: AdminSection
  children?: Child
}) => (
  <Layout
    title={title}
    tab="settings"
    single
    left={children}
    sub={{ items: adminSubItems, current: adminSections[section].href }}
  />
)

export const AdminNotFound = ({ back }: { back: string }) => (
  <>
    <TopBar back={back} label="404" />
    <Empty>見つかりませんでした。</Empty>
  </>
)

export const Saved = () => (
  <p class="note" role="status">
    保存しました
  </p>
)

// 統合済みの行の編集ページ。フォームは出さない
export const MergedNotice = ({ href, name }: { href: string; name: string }) => (
  <div class="sect" style="margin-top:4px">
    <p>
      統合済み → <a href={href}>{name}</a>
    </p>
  </div>
)

const SubmitButton = () => (
  <button type="submit" class="btn pri">
    保存
  </button>
)

export const OrgForm = ({ action, values, errors = [] }: FormProps) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="名前" name="name" value={values.name} required />
    <Field label="公式サイト" name="site_url" type="url" value={values.site_url} />
    <Field
      label="escape.id の URL"
      name="escape_id_url"
      type="url"
      value={values.escape_id_url}
      placeholder="https://escape.id/〇〇-org/"
    />
    <Field label="メモ（オーナーのみ・公開されません）" name="note" value={values.note} multiline />
    <Field
      label="ロゴ"
      name="logo_url"
      type="url"
      value={values.logo_url}
      placeholder="https://static.escape.id/…"
    />
    <Field
      label="ロゴの取得元"
      name="logo_page_url"
      type="url"
      value={values.logo_page_url}
      placeholder="https://escape.id/〇〇-org/"
    />
    <Checkbox label="画像を載せない" name="image_blocked" checked={values.image_blocked === '1'} />
    <SubmitButton />
  </form>
)

const aliasPeriod = (since: string | null, until: string | null): string =>
  since || until ? `（${since ?? ''}〜${until ?? ''}）` : ''

// 団体の別名一覧（削除ボタン付き）と追加フォーム
export const OrgAliasSection = (props: {
  orgId: string
  aliases: readonly OrgAliasRow[]
  values: Form
  errors?: readonly string[]
}) => (
  <div class="sect">
    <h2>別名</h2>
    {props.aliases.length ? (
      <div class="list">
        {props.aliases.map((a) => (
          <div class="card">
            <div class="row">
              <span>
                {organizationAliasKindLabels[a.kind]}: {a.name}
                {aliasPeriod(a.since, a.until)}
              </span>
              <form method="post" action={`/admin/org-aliases/${a.id}/delete`}>
                <button type="submit" class="btn danger">
                  削除
                </button>
              </form>
            </div>
          </div>
        ))}
      </div>
    ) : (
      <p class="note">別名はまだありません。</p>
    )}
    <form method="post" action={`/admin/orgs/${props.orgId}/aliases`} class="list">
      <FormErrors errors={props.errors ?? []} />
      <Field label="別名" name="name" value={props.values.name} required />
      <Select
        label="種類"
        name="kind"
        options={organizationAliasKinds.map((k) => ({
          value: k,
          label: organizationAliasKindLabels[k],
        }))}
        value={props.values.kind}
        blank="（選択）"
        required
      />
      <div class="grid2">
        <Field label="開始日" name="since" type="date" value={props.values.since} />
        <Field label="終了日" name="until" type="date" value={props.values.until} />
      </div>
      <button type="submit" class="btn">
        別名を追加
      </button>
    </form>
  </div>
)

export const VenueForm = ({
  action,
  values,
  errors = [],
  orgs,
}: FormProps & { orgs: readonly OrgOption[] }) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="名前" name="name" value={values.name} required />
    <Select
      label="都道府県"
      name="prefecture"
      options={prefectures.map((p) => ({ value: p, label: p }))}
      value={values.prefecture}
      blank="（未設定）"
    />
    <Field label="住所" name="address" value={values.address} />
    <Select
      label="運営団体"
      name="organization_id"
      options={orgSelectOptions(orgs)}
      value={values.organization_id}
      blank="（未設定）"
    />
    <SubmitButton />
  </form>
)

export const ShopForm = ({
  action,
  values,
  errors = [],
  orgs,
}: FormProps & { orgs: readonly OrgOption[] }) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="名前" name="name" value={values.name} required />
    <Select
      label="種類"
      name="kind"
      options={shopKinds.map((k) => ({ value: k, label: shopKindLabels[k] }))}
      value={values.kind}
      blank="（選択）"
      required
    />
    <Field label="URL" name="url" type="url" value={values.url} />
    <Select
      label="団体"
      name="organization_id"
      options={orgSelectOptions(orgs)}
      value={values.organization_id}
      blank="（未設定）"
    />
    <SubmitButton />
  </form>
)

// 作成時の重複チェックで止めたときの候補一覧
const DuplicateCandidates = ({ candidates }: { candidates: readonly Candidate[] }) => (
  <div class="list" role="alert">
    <p class="note">似た作品があります。重複でなければもう一度「保存」を押すと作成します。</p>
    <Menu>
      {candidates.map((c) => (
        <MenuItem
          label={c.name}
          note={[c.organization?.name, `score ${c.score.toFixed(2)}`, matchReasonLabel(c.reason)]
            .filter(Boolean)
            .join(' · ')}
          href={`/admin/works/${c.id}`}
        />
      ))}
    </Menu>
  </div>
)

// candidates があれば上に出す。confirm（確認済みの norm(title)）を hidden で付け、同じ題名の再送で作成させる
export const WorkForm = ({
  action,
  values,
  errors = [],
  orgs,
  candidates = [],
  confirm,
}: FormProps & {
  orgs: readonly OrgOption[]
  candidates?: readonly Candidate[]
  confirm?: string
}) => (
  <form method="post" action={action} class="list">
    {candidates.length ? <DuplicateCandidates candidates={candidates} /> : null}
    {confirm ? <input type="hidden" name="confirm" value={confirm} /> : null}
    <FormErrors errors={errors} />
    <Field label="題名" name="title" value={values.title} required />
    <Select
      label="形式"
      name="kind"
      options={workKinds.map((k) => ({ value: k, label: workKindLabels[k] }))}
      value={values.kind}
      blank="（未設定）"
    />
    <Select
      label="団体"
      name="primary_organization_id"
      options={orgSelectOptions(orgs)}
      value={values.primary_organization_id}
      blank="（未設定）"
    />
    <Field label="公式サイト" name="official_url" type="url" value={values.official_url} />
    <Field label="説明" name="description" value={values.description} multiline />
    <div class="grid2">
      <Field
        label="最少人数"
        name="player_min"
        type="number"
        inputmode="numeric"
        min="1"
        max="99"
        value={values.player_min}
      />
      <Field
        label="最多人数"
        name="player_max"
        type="number"
        inputmode="numeric"
        min="1"
        max="99"
        value={values.player_max}
      />
    </div>
    <div class="grid2">
      <Field
        label="所要時間（分）"
        name="estimated_minutes"
        type="number"
        inputmode="numeric"
        min="1"
        max="6000"
        value={values.estimated_minutes}
      />
      <Field
        label="制限時間（分）"
        name="time_limit_minutes"
        type="number"
        inputmode="numeric"
        min="1"
        max="6000"
        value={values.time_limit_minutes}
      />
    </div>
    <Field
      label="初演・発売日"
      name="first_released_on"
      type="date"
      value={values.first_released_on}
    />
    <Field
      label="画像"
      name="image_url"
      type="url"
      value={values.image_url}
      placeholder="https://static.escape.id/…"
    />
    <Field
      label="画像の取得元"
      name="image_page_url"
      type="url"
      value={values.image_page_url}
      placeholder="https://escape.id/〇〇-org/e-〇〇/"
    />
    <Checkbox label="画像を載せない" name="image_blocked" checked={values.image_blocked === '1'} />
    <SubmitButton />
  </form>
)

// 作品の別名一覧（削除ボタン付き）と追加フォーム。団体の別名と同じ形
export const WorkAliasSection = (props: {
  workId: string
  aliases: readonly WorkAliasRow[]
  values: Form
  errors?: readonly string[]
}) => (
  <div class="sect">
    <h2>別名</h2>
    {props.aliases.length ? (
      <div class="list">
        {props.aliases.map((a) => (
          <div class="card">
            <div class="row">
              <span>
                {workAliasKindLabels[a.kind]}: {a.title}
              </span>
              <form method="post" action={`/admin/work-aliases/${a.id}/delete`}>
                <button type="submit" class="btn danger">
                  削除
                </button>
              </form>
            </div>
          </div>
        ))}
      </div>
    ) : (
      <p class="note">別名はまだありません。</p>
    )}
    <form method="post" action={`/admin/works/${props.workId}/aliases`} class="list">
      <FormErrors errors={props.errors ?? []} />
      <Field label="別名" name="title" value={props.values.title} required />
      <Select
        label="種類"
        name="kind"
        options={workAliasKinds.map((k) => ({ value: k, label: workAliasKindLabels[k] }))}
        value={props.values.kind}
        blank="（選択）"
        required
      />
      <button type="submit" class="btn">
        別名を追加
      </button>
    </form>
  </div>
)

// 回の場所（会場 / 販売先 / オンライン）
const runPlace = (r: RunRow): string => {
  if (r.channel === 'performance') {
    return r.venue ? [r.venue.prefecture, r.venue.name].filter(Boolean).join(' · ') : '会場未定'
  }
  if (r.channel === 'sale') return r.shop?.name ?? ''
  return 'オンライン'
}

// 作品の編集ページの回一覧。並びは compareRuns（getAdminWork が並べて返す）
export const WorkRunsSection = ({ workId, runs }: { workId: string; runs: readonly RunRow[] }) => (
  <div class="sect">
    <h2>回</h2>
    {runs.length ? (
      <Menu cls="keepnote">
        {runs.map((r) => (
          <MenuItem
            label={[runChannelLabels[r.channel], runPlace(r), formatPeriod(r)]
              .filter(Boolean)
              .join(' · ')}
            note="編集"
            href={`/admin/runs/${r.id}`}
          />
        ))}
      </Menu>
    ) : (
      <p class="note">回はまだありません。</p>
    )}
    <a class="btn" href={`/admin/works/${workId}/runs/new`}>
      ＋ 回を追加
    </a>
  </div>
)

type VenueOption = { id: string; name: string; prefecture: string | null }

export const RunForm = ({
  action,
  values,
  errors = [],
  orgs,
  venues,
  shops,
}: FormProps & {
  orgs: readonly OrgOption[]
  venues: readonly VenueOption[]
  shops: readonly OrgOption[]
}) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Select
      label="種別"
      name="channel"
      options={runChannels.map((k) => ({ value: k, label: runChannelLabels[k] }))}
      value={values.channel}
      blank="（選択）"
      required
    />
    <Select
      label="名義団体"
      name="organization_id"
      options={orgSelectOptions(orgs)}
      value={values.organization_id}
      blank="（未設定）"
    />
    <Field label="名義の表記" name="billed_as" value={values.billed_as} />
    <Select
      label="会場（公演のみ）"
      name="venue_id"
      options={venues.map((v) => ({
        value: v.id,
        label: [v.prefecture, v.name].filter(Boolean).join(' · '),
      }))}
      value={values.venue_id}
      blank="（未設定）"
    />
    <Select
      label="販売先（販売のみ・必須）"
      name="shop_id"
      options={orgSelectOptions(shops)}
      value={values.shop_id}
      blank="（未設定）"
    />
    <div class="grid2">
      <Field label="開始日" name="start_on" type="date" value={values.start_on} />
      <Field label="終了日" name="end_on" type="date" value={values.end_on} />
    </div>
    <Checkbox label="常設（公演のみ）" name="is_permanent" checked={values.is_permanent === '1'} />
    <Field
      label="escape.id の URL"
      name="escape_id_url"
      type="url"
      value={values.escape_id_url}
      placeholder="https://escape.id/〇〇-org/e-〇〇/"
    />
    <Field label="チケットの URL" name="ticket_url" type="url" value={values.ticket_url} />
    <Field
      label="価格（円）"
      name="price_yen"
      type="number"
      inputmode="numeric"
      min="0"
      max="999999"
      value={values.price_yen}
    />
    <Field
      label="escape.id の type（生値）"
      name="escape_type_raw"
      value={values.escape_type_raw}
    />
    <Field label="メモ" name="note" value={values.note} multiline />
    <SubmitButton />
  </form>
)

export const MarketForm = ({ action, values, errors = [] }: FormProps) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="名前" name="name" value={values.name} required />
    <Field label="公式サイト" name="site_url" type="url" value={values.site_url} />
    <SubmitButton />
  </form>
)

// マーケットの編集ページの開催回一覧。並びは getAdminMarket（start_on の新しい順、NULL は最後）
export const MarketEditionsSection = ({
  marketId,
  editions,
}: {
  marketId: string
  editions: readonly AdminEditionItem[]
}) => (
  <div class="sect">
    <h2>開催回</h2>
    {editions.length ? (
      <Menu cls="keepnote">
        {editions.map((e) => (
          <MenuItem
            label={[e.label, formatPeriod({ ...e, isPermanent: 0 }), e.venueName]
              .filter(Boolean)
              .join(' · ')}
            note="編集"
            href={`/admin/editions/${e.id}`}
          />
        ))}
      </Menu>
    ) : (
      <p class="note">開催回はまだありません。</p>
    )}
    <a class="btn" href={`/admin/markets/${marketId}/editions/new`}>
      ＋ 開催回を追加
    </a>
  </div>
)

export const EditionForm = ({
  action,
  values,
  errors = [],
  venues,
}: FormProps & { venues: readonly VenueOption[] }) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="開催回の名前" name="label" value={values.label} placeholder="2026春" required />
    <div class="grid2">
      <Field label="開始日" name="start_on" type="date" value={values.start_on} />
      <Field label="終了日" name="end_on" type="date" value={values.end_on} />
    </div>
    <Select
      label="会場"
      name="venue_id"
      options={venues.map((v) => ({
        value: v.id,
        label: [v.prefecture, v.name].filter(Boolean).join(' · '),
      }))}
      value={values.venue_id}
      blank="（未設定）"
    />
    <Field
      label="escape.id の URL"
      name="escape_id_url"
      type="url"
      value={values.escape_id_url}
      placeholder="https://escape.id/〇〇-org/e-〇〇/"
    />
    <Field label="出典の URL" name="source_url" type="url" value={values.source_url} />
    <Field
      label="外部キー（gamemarket.jp の target_gm など）"
      name="external_key"
      value={values.external_key}
      placeholder="2026a"
    />
    <SubmitButton />
  </form>
)

// 開催回の編集ページのブース一覧。並びは editionBooths（ブース番号の昇順、同じなら出展者名の昇順）
export const EditionBoothsSection = ({
  editionId,
  booths,
}: {
  editionId: string
  booths: readonly AdminBoothItem[]
}) => (
  <div class="sect">
    <h2>ブース</h2>
    {booths.length ? (
      <Menu cls="keepnote">
        {booths.map((b) => (
          <MenuItem
            label={[b.boothNo, b.nameAsListed, b.days].filter(Boolean).join(' · ')}
            note="編集"
            href={`/admin/booths/${b.id}`}
          />
        ))}
      </Menu>
    ) : (
      <p class="note">ブースはまだありません。</p>
    )}
    <a class="btn" href={`/admin/editions/${editionId}/booths/new`}>
      ＋ ブースを追加
    </a>
  </div>
)

export const BoothForm = ({
  action,
  values,
  errors = [],
  orgs,
}: FormProps & { orgs: readonly OrgOption[] }) => (
  <form method="post" action={action} class="list">
    <FormErrors errors={errors} />
    <Field label="出展者名" name="name_as_listed" value={values.name_as_listed} required />
    <Select
      label="団体"
      name="organization_id"
      options={orgSelectOptions(orgs)}
      value={values.organization_id}
      blank="（未設定）"
    />
    <div class="grid2">
      <Field label="ブース番号" name="booth_no" value={values.booth_no} placeholder="A-01" />
      <Field label="出展日" name="days" value={values.days} placeholder="土 / 日 / 両日" />
    </div>
    <Field label="詳細ページの URL" name="detail_url" type="url" value={values.detail_url} />
    <SubmitButton />
  </form>
)

type WorkOption = { id: string; title: string; orgName: string | null }

// ブースの頒布物一覧（削除ボタン付き）と追加フォーム。別名の節と同じ形。追加・削除の後は #items に戻る
export const BoothItemsSection = (props: {
  boothId: string
  items: readonly AdminBoothItemRow[]
  works: readonly WorkOption[]
  values: Form
  errors?: readonly string[]
}) => (
  <div class="sect" id="items">
    <h2>頒布物</h2>
    {props.items.length ? (
      <div class="list">
        {props.items.map((i) => (
          <div class="card">
            <div class="row">
              <span>
                {[
                  i.titleAsListed,
                  i.priceYen !== null ? formatYen(i.priceYen) : null,
                  i.workTitle ? `作品: ${i.workTitle}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <form method="post" action={`/admin/booth-items/${i.id}/delete`}>
                <button type="submit" class="btn danger">
                  削除
                </button>
              </form>
            </div>
          </div>
        ))}
      </div>
    ) : (
      <p class="note">頒布物はまだありません。</p>
    )}
    <form method="post" action={`/admin/booths/${props.boothId}/items`} class="list">
      <FormErrors errors={props.errors ?? []} />
      <Field
        label="頒布物の名前"
        name="title_as_listed"
        value={props.values.title_as_listed}
        required
      />
      <Select
        label="作品"
        name="work_id"
        options={props.works.map((w) => ({
          value: w.id,
          label: [w.title, w.orgName].filter(Boolean).join(' · '),
        }))}
        value={props.values.work_id}
        blank="（未設定）"
      />
      <Field
        label="価格（円）"
        name="price_yen"
        type="number"
        inputmode="numeric"
        min="0"
        max="1000000"
        value={props.values.price_yen}
      />
      <button type="submit" class="btn">
        頒布物を追加
      </button>
    </form>
  </div>
)

// ブースの編集ページ末尾の「ブースを削除」節。確認画面（GET）へ
export const BoothDeleteSection = ({ boothId }: { boothId: string }) => (
  <div class="sect">
    <h2>ブースを削除</h2>
    <p class="note">間違えて登録したブースを、頒布物ごと消します。</p>
    <a class="btn danger" href={`/admin/booths/${boothId}/delete`}>
      削除へ進む
    </a>
  </div>
)

// ブースの削除の確認。POST は同じ URL に confirm=yes
export const BoothDeleteConfirm = (props: {
  boothId: string
  name: string
  itemCount: number
  errors?: readonly string[]
}) => (
  <>
    <div class="card">
      <span class="title">{props.name}</span>
    </div>
    <form method="post" action={`/admin/booths/${props.boothId}/delete`} class="sect list">
      <FormErrors errors={props.errors ?? []} />
      <p class="note">消えるもの: ブース、頒布物 {props.itemCount} 件</p>
      <p class="note">元に戻せません。</p>
      <Checkbox label="確認しました" name="confirm" value="yes" />
      <button type="submit" class="btn danger">
        削除する
      </button>
    </form>
  </>
)

export type AdminListRow = {
  href: string
  label: string
  note?: string | null
  // 統合先を選ぶモードで「ここに統合」を出す行の id（A 自身と統合済みの行には付けない）
  mergeInto?: string
}

// 統合先を選ぶモード（?merge_from=A）。action は A の確認画面 /admin/works/A/merge など
export type MergeFrom = { id: string; name: string; back: string; action: string }

// 統合先を選ぶモードの行。名前は編集ページへのリンク、右に「ここに統合」（GET で確認画面へ）
const MergeTargetRow = ({ row, action }: { row: AdminListRow; action: string }) => (
  <div class="card">
    <div class="row">
      <span>
        <a href={row.href}>{row.label}</a>
        {row.note ? <span class="note"> {row.note}</span> : null}
      </span>
      {row.mergeInto ? (
        <form method="get" action={action}>
          <input type="hidden" name="into" value={row.mergeInto} />
          <button type="submit" class="btn">
            ここに統合
          </button>
        </form>
      ) : null}
    </div>
  </div>
)

// 管理一覧。base は /admin/orgs など。newHref が無ければ「新規」を出さない。
// mergeFrom があれば統合先を選ぶモード（新規は出さず、検索とページ送りで merge_from を保つ）
export const AdminList = (props: {
  label: string
  base: string
  newHref?: string
  q: string
  page: number
  hasNext: boolean
  rows: readonly AdminListRow[]
  mergeFrom?: MergeFrom
}) => {
  const m = props.mergeFrom
  return (
    <>
      <TopBar
        back={m ? m.back : '/admin'}
        label={m ? '統合先を選ぶ' : props.label}
        action={
          !m && props.newHref ? (
            <a class="btn ghost" style="min-height:40px" href={props.newHref}>
              ＋ 新規
            </a>
          ) : undefined
        }
      />
      {m ? <p class="note">「{m.name}」をまとめる先を選んでください。</p> : null}
      <form class="search" method="get" action={props.base}>
        <SearchIcon />
        {m ? <input type="hidden" name="merge_from" value={m.id} /> : null}
        <input
          type="search"
          name="q"
          value={props.q}
          placeholder="名前で検索"
          aria-label={`${props.label}を検索`}
        />
      </form>
      {props.rows.length ? (
        m ? (
          <div class="list">
            {props.rows.map((r) => (
              <MergeTargetRow row={r} action={m.action} />
            ))}
          </div>
        ) : (
          <Menu>
            {props.rows.map((r) => (
              <MenuItem label={r.label} note={r.note ?? undefined} href={r.href} />
            ))}
          </Menu>
        )
      ) : props.q.trim() ? (
        <Empty>「{props.q}」に一致するものはありません</Empty>
      ) : (
        <Empty>まだ登録されていません。</Empty>
      )}
      <Pager
        base={props.base}
        page={props.page}
        hasNext={props.hasNext}
        params={m ? { merge_from: m.id, q: props.q } : { q: props.q }}
      />
    </>
  )
}

// 統合したあとの統合先の編集ページ（?merged=1）
export const MergedDone = () => (
  <p class="note" role="status">
    統合しました
  </p>
)

// 編集ページ末尾の「別の〇〇に統合する」節。href は統合先を選ぶ一覧（?merge_from=）
export const MergeSection = ({ label, href }: { label: string; href: string }) => (
  <div class="sect">
    <h2>別の{label}に統合する</h2>
    <p class="note">
      重複して登録した{label}を、別の{label}にまとめます。
    </p>
    <a class="btn" href={href}>
      統合先を選ぶ
    </a>
  </div>
)

export type MergeSide = { label: string; name: string; href: string; rows: [string, string][] }

const MergeSideCard = ({ side }: { side: MergeSide }) => (
  <div class="card">
    <p class="note">{side.label}</p>
    <p>
      <a href={side.href}>{side.name}</a>
    </p>
    {side.rows.length ? (
      <dl class="kv">
        {side.rows.map(([k, v]) => (
          <>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </>
        ))}
      </dl>
    ) : null}
  </div>
)

// 統合の確認画面。POST は同じ URL に into と confirm=yes
export const MergeConfirm = (props: {
  action: string
  into: string
  a: MergeSide
  b: MergeSide
  notes: readonly string[]
  errors?: readonly string[]
}) => (
  <div class="sect" style="margin-top:4px">
    <div class="list">
      <MergeSideCard side={props.a} />
      <MergeSideCard side={props.b} />
    </div>
    <form method="post" action={props.action} class="list">
      <FormErrors errors={props.errors ?? []} />
      {props.notes.map((n) => (
        <p class="note">{n}</p>
      ))}
      <p class="note">元に戻せません。</p>
      <input type="hidden" name="into" value={props.into} />
      <Checkbox label="確認しました" name="confirm" value="yes" />
      <button type="submit" class="btn danger">
        統合する
      </button>
    </form>
  </div>
)
