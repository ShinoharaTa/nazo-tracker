// 本人の統計（/stats）。集計は src/lib/stats.ts。JS は使わず、見方（来場型 / 完了型 / ふりかえり）と年は GET パラメータで切り替える

import type { DoneKind, Stats, StatsOf, StatsView, VisitKind } from '../lib/stats'
import {
  CountBars,
  doneKindClass,
  Empty,
  Kpis,
  Legend,
  Menu,
  MenuItem,
  MonthStack,
  RateBars,
  TopBar,
} from './components'
import { workKindLabels } from './labels'

export type { StatsView }

// 見方は stats.view（computeStats に渡したもの）
export type StatsPageProps = {
  stats: Stats
  year: number
  thisYear: number
  minYear: number
  capped: boolean
  // oldestDays はいちばん古い登録からの日数（ふりかえりだけに出す。無ければ出さない）
  wishlist: { total: number; played: number; oldestDays?: number | null }
  // 出店イベントの来場の件数（ふりかえりだけに渡す）
  marketVisits?: number
}

const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`)
const avg = (n: number | null) => (n === null ? '—' : n.toFixed(1))
// 積み謎の経過日数。0 以下（今日・未来の日付）は「今日購入」
const backlogNote = (days: number | null) =>
  days === null ? '日付なし' : days <= 0 ? '今日購入' : `${days} 日前に購入`

// 各見方の部品が受け取る形。stats はその見方の集計に絞ってある
type ViewProps<V extends StatsView = StatsView> = Omit<StatsPageProps, 'stats'> & {
  view: V
  stats: StatsOf<V>
}

// 合計プレイ時間。分は四捨五入、1 時間未満は「m 分」
const totalDuration = (sec: number) => {
  const min = Math.round(sec / 60)
  const h = Math.floor(min / 60)
  return h ? `${h} 時間 ${min % 60} 分` : `${min} 分`
}
// マイリストのいちばん古い登録。0 以下（今日・未来の日付）は「今日」
const oldestNote = (days: number) => `いちばん古い登録: ${days <= 0 ? '今日' : `${days} 日前`}`

// view は既定がデータ次第なので常に付ける。year は今年なら省く
const statsHref = (p: { view: StatsView; year: number; thisYear: number }) => {
  const sp = new URLSearchParams({ view: p.view })
  if (p.year !== p.thisYear) sp.set('year', String(p.year))
  return `/stats?${sp.toString()}`
}

const doneKindLabel = (k: DoneKind) => (k === null ? '形式未設定' : workKindLabels[k])
const visitKindLabel = (k: VisitKind) => workKindLabels[k]

const resultSeries = {
  cls: (k: 'cleared' | 'failed') => (k === 'cleared' ? 'r-ok' : 'r-ng'),
  label: (k: 'cleared' | 'failed') => (k === 'cleared' ? '成功' : '失敗'),
}
const resultLegend = [
  { label: '成功', cls: 'r-ok' },
  { label: '失敗', cls: 'r-ng' },
]

const sumSeries = (series: readonly { counts: readonly number[] }[]) =>
  series.reduce((sum, s) => sum + s.counts.reduce((a, b) => a + b, 0), 0)

const MonthHead = (p: ViewProps & { title: string }) => (
  <div class="row">
    <h2>
      {p.title} {p.year} 年
    </h2>
    <nav aria-label="年" style="display:flex;gap:8px">
      {p.year > p.minYear ? (
        <a class="btn ghost" href={statsHref({ ...p, year: p.year - 1 })}>
          ‹ 前年
        </a>
      ) : null}
      {p.year < p.thisYear ? (
        <a class="btn ghost" href={statsHref({ ...p, year: p.year + 1 })}>
          翌年 ›
        </a>
      ) : null}
    </nav>
  </div>
)

const Wishlist = ({ wishlist, view }: ViewProps) => (
  <div class="sect">
    <h2>マイリスト</h2>
    <p>
      {wishlist.total} 件 · うちプレイ済み {wishlist.played} 件
      {view === 'all' && wishlist.oldestDays != null ? ` · ${oldestNote(wishlist.oldestDays)}` : ''}
    </p>
  </div>
)

const VisitView = (p: ViewProps<'visit'>) => {
  const { summary, byDifficulty, byVolume, byGenre, byKind, byOrg, byCompanion, monthly } =
    p.stats.visit
  const noResult = <Empty>ルーム・公演の結果はまだありません。</Empty>
  const noData = <Empty>まだデータがありません。</Empty>
  return (
    <>
      <Kpis
        items={[
          {
            label: '成功率',
            hero: true,
            mark: 'green',
            value: pct(summary.rate),
            note: `作品ベース ${pct(summary.rateByWork)}`,
          },
          {
            label: '参加',
            value: summary.played,
            note: `成功 ${summary.cleared} / 失敗 ${summary.failed}${summary.retries ? ` · 再挑戦 ${summary.retries}` : ''}`,
          },
          { label: '予約済み', value: summary.reserved, note: '参加予定' },
        ]}
      />
      {summary.played ? (
        <div class="sect">
          <Legend items={resultLegend} />
        </div>
      ) : null}
      <div class="sect">
        <h2>難易度別の成功率</h2>
        {summary.played ? <RateBars items={byDifficulty} /> : noResult}
      </div>
      <div class="sect">
        <h2>物量別の成功率</h2>
        {summary.played ? <RateBars items={byVolume} /> : noResult}
      </div>
      <div class="sect">
        <h2>ジャンル別の成功率</h2>
        {byGenre.length ? <RateBars items={byGenre} /> : noData}
      </div>
      <div class="sect">
        <h2>形式別の成功率</h2>
        {summary.played ? (
          <RateBars items={byKind.map((k) => ({ ...k, label: visitKindLabel(k.kind) }))} />
        ) : (
          noResult
        )}
      </div>
      <div class="sect">
        <h2>団体別の成功率</h2>
        {byOrg.length ? (
          <RateBars
            labelTop
            items={byOrg.map((o) => ({
              ...o,
              note: o.rating === null ? undefined : `平均評価 ${o.rating.toFixed(1)}`,
            }))}
          />
        ) : summary.played ? (
          <Empty>3 件以上の団体はまだありません。</Empty>
        ) : (
          noData
        )}
      </div>
      <div class="sect">
        <h2>同行者別の成功率</h2>
        {byCompanion.length ? (
          <RateBars labelTop items={byCompanion} />
        ) : summary.played ? (
          <Empty>3 件以上の同行者はまだありません。</Empty>
        ) : (
          noData
        )}
      </div>
      <div class="sect">
        <MonthHead {...p} title="月別の成功・失敗" />
        {sumSeries(monthly) ? (
          <MonthStack series={monthly} {...resultSeries} />
        ) : (
          <Empty>{p.year} 年の記録はありません。</Empty>
        )}
      </div>
      {summary.excluded ? (
        <p class="note">
          ルーム・公演の「進行中」「断念」（以前の記録）{summary.excluded}{' '}
          件は集計に入れていません。
        </p>
      ) : null}
      <Wishlist {...p} />
      <p class="note" style="margin-top:14px">
        成功率 = 成功 ÷（成功＋失敗）。予約済みは含めません。統計は自分だけに表示されます。
      </p>
    </>
  )
}

const DoneView = (p: ViewProps<'done'>) => {
  const { summary, byKind, monthly, backlogOldest, averages } = p.stats.done
  return (
    <>
      <Kpis
        items={[
          {
            label: '完了',
            hero: true,
            value: summary.cleared,
            note: `断念 ${summary.dropped}${summary.failed ? ` · 失敗 ${summary.failed}` : ''}`,
          },
          { label: '進行中', value: summary.inProgress, note: '始めた・続きあり' },
          { label: '積み謎', value: summary.backlog, note: '買った・未着手' },
        ]}
      />
      <div class="sect">
        <h2>形式別の完了数</h2>
        {byKind.length ? (
          <CountBars
            items={byKind.map((k) => ({
              label: doneKindLabel(k.kind),
              count: k.cleared,
              cls: doneKindClass(k.kind),
            }))}
          />
        ) : (
          <Empty>まだ完了した記録がありません。</Empty>
        )}
      </div>
      {/* 完了 0 件なら節ごと出さない（形式別の完了数と同じ空文言を並べない） */}
      {averages.length ? (
        <div class="sect">
          <h2>形式別の平均</h2>
          <dl class="kv">
            {averages.map((a) => (
              <>
                <dt>{doneKindLabel(a.kind)}</dt>
                <dd>
                  難易度 {avg(a.difficulty)} · 物量 {avg(a.volume)}
                </dd>
              </>
            ))}
          </dl>
        </div>
      ) : null}
      <div class="sect">
        <MonthHead {...p} title="月別の完了数" />
        {sumSeries(monthly) ? (
          <>
            <Legend
              items={monthly.map((s) => ({
                label: doneKindLabel(s.key),
                cls: doneKindClass(s.key),
              }))}
            />
            <MonthStack series={monthly} cls={doneKindClass} label={doneKindLabel} />
          </>
        ) : (
          <Empty>{p.year} 年の記録はありません。</Empty>
        )}
      </div>
      <div class="sect">
        <h2>積み謎の古い順</h2>
        {backlogOldest.length ? (
          <>
            <Menu cls="backlog">
              {backlogOldest.map((b) => (
                <MenuItem
                  href={`/records/${b.attemptId}`}
                  label={b.title}
                  note={backlogNote(b.days)}
                />
              ))}
            </Menu>
            {summary.backlog > backlogOldest.length ? (
              <p class="note">古い順に {backlogOldest.length} 件を表示しています。</p>
            ) : null}
          </>
        ) : (
          <Empty>買った・未着手の記録はありません。</Empty>
        )}
      </div>
      <Wishlist {...p} />
      <p class="note" style="margin-top:14px">
        完了 =
        クリアした記録の数です。ルーム・公演は「ルーム・公演」で成功率として見られます。統計は自分だけに表示されます。
      </p>
    </>
  )
}

const LookbackView = (p: ViewProps<'all'>) => {
  const { summary, byYear, byRating, byPrefecture, prefectureRecords, companions } = p.stats.all
  const noData = <Empty>まだデータがありません。</Empty>
  // 遊んだ数も時間の記録も無ければ、節ごとの空文言を並べず 1 つにする
  const empty = summary.played === 0 && summary.timedRecords === 0
  // 件数の棒は系列の意味を持たないので cls を渡さない（インクで塗る）
  return (
    <>
      <Kpis
        items={[
          { label: '遊んだ数', hero: true, value: summary.played },
          {
            label: '合計プレイ時間',
            value: summary.timedRecords ? totalDuration(summary.durationSec) : '—',
            note: `時間の記録がある ${summary.timedRecords} 件`,
          },
          { label: '再挑戦', value: summary.retries },
        ]}
      />
      {empty ? (
        <div class="sect">{noData}</div>
      ) : (
        <>
          <div class="sect">
            <h2>年別の遊んだ数</h2>
            {byYear.length ? (
              <CountBars items={byYear.map((y) => ({ label: `${y.year} 年`, count: y.count }))} />
            ) : (
              noData
            )}
          </div>
          <div class="sect">
            <h2>評価の分布</h2>
            {byRating.some((r) => r.count) ? <CountBars items={byRating} /> : noData}
          </div>
          <div class="sect">
            <h2>都道府県別</h2>
            {byPrefecture.length ? (
              <>
                <CountBars items={byPrefecture} />
                <p class="note">会場が分かる記録 {prefectureRecords} 件</p>
              </>
            ) : (
              noData
            )}
          </div>
          <div class="sect">
            <h2>よく一緒に行く人</h2>
            {companions.length ? <CountBars labelTop items={companions} /> : noData}
          </div>
        </>
      )}
      <div class="sect">
        <h2>出店イベント</h2>
        <p>来場したイベント {p.marketVisits ?? 0} 回</p>
      </div>
      <Wishlist {...p} />
      <p class="note" style="margin-top:14px">
        遊んだ数 =
        ルーム・公演の成功・失敗と、持ち帰り・周遊などのクリアの合計です。統計は自分だけに表示されます。
      </p>
    </>
  )
}

export const StatsPage = (p: StatsPageProps) => {
  const { stats } = p
  const view = stats.view
  return (
    <>
      <TopBar title="統計" />
      <nav class="chips" aria-label="集計の対象">
        {[
          { view: 'visit' as const, label: 'ルーム・公演' },
          { view: 'done' as const, label: '持ち帰り・周遊など' },
          { view: 'all' as const, label: 'ふりかえり' },
        ].map((f) => {
          const href = statsHref({ view: f.view, year: p.year, thisYear: p.thisYear })
          return f.view === view ? (
            <a class="fchip on" href={href} aria-current="page">
              {f.label}
            </a>
          ) : (
            <a class="fchip" href={href}>
              {f.label}
            </a>
          )
        })}
      </nav>
      {p.capped ? <p class="note">直近 5000 件だけを集計しています</p> : null}
      {stats.view === 'visit' ? (
        <VisitView {...p} view={stats.view} stats={stats} />
      ) : stats.view === 'done' ? (
        <DoneView {...p} view={stats.view} stats={stats} />
      ) : (
        <LookbackView {...p} view={stats.view} stats={stats} />
      )}
    </>
  )
}
