// 画面部品。見た目は public/app.css（参照モックのクラス）に従う。

import type { Child } from 'hono/jsx'
import { attemptStatuses } from '../db/schema'
import type { DoneKind, MonthSeries } from '../lib/stats'
import { type AttemptStatus, statusesFor, statusLabel, type WorkKind } from './labels'

const BackIcon = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M15 5l-7 7 7 7" />
  </svg>
)

export const SearchIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-4-4" />
  </svg>
)

// 記録・作品の一覧の 1 行
export const Ticket = (props: {
  href: string
  stub: Child
  meta: Child
  title: string
  chip?: Child
  extra?: Child
  selected?: boolean
}) => (
  <a class={props.selected ? 'ticket sel' : 'ticket'} href={props.href}>
    <div class="stub">{props.stub}</div>
    <div class="tbody">
      <div class="row">
        <span class="meta">{props.meta}</span>
        {props.chip}
      </div>
      <span class="title">{props.title}</span>
      {props.extra ? <span class="meta">{props.extra}</span> : null}
    </div>
  </a>
)

// size="lg" は記録詳細の結果の行。stamp は作成直後のハンコの演出。kind は作品の形式（ラベルが変わる）
export const StatusChip = ({
  status,
  size,
  stamp,
  kind,
}: {
  status: AttemptStatus
  size?: 'lg'
  stamp?: boolean
  kind?: WorkKind | null
}) => (
  <span class={['chip', size, `st-${status}`, stamp ? 'stamp' : null].filter(Boolean).join(' ')}>
    {statusLabel(status, kind)}
  </span>
)

// YYYY-MM-DD を「年.月」と「日」に分けて出す
export const StubDate = ({ date }: { date: string | null }) => {
  if (!date) {
    return (
      <span class="nd">
        日付
        <br />
        なし
      </span>
    )
  }
  const [y, m, d] = date.split('-')
  return (
    <>
      <span class="m">
        {y}.{m}
      </span>
      <span class="d">{d}</span>
    </>
  )
}

// h1 版（title）と、戻るリンク版（back + label）
export const TopBar = (props: {
  title?: string
  back?: string
  label?: string
  action?: Child
}) => {
  if (props.back) {
    return (
      <div class="top">
        <a class="back" href={props.back} aria-label="戻る">
          <BackIcon />
        </a>
        <h1 class="sub">{props.label}</h1>
        {props.action ?? <span style="width:44px" />}
      </div>
    )
  }
  return (
    <div class="top">
      <h1>{props.title}</h1>
      {props.action}
    </div>
  )
}

export const Tabs = <K extends string>(props: {
  items: readonly { key: K; label: string; href: string }[]
  current: K
  label: string
}) => (
  <nav class="tabs" aria-label={props.label}>
    {props.items.map((t) =>
      t.key === props.current ? (
        <a class="tab on" href={t.href} aria-current="page">
          {t.label}
        </a>
      ) : (
        <a class="tab" href={t.href}>
          {t.label}
        </a>
      ),
    )}
  </nav>
)

// ステータスの選択肢（作品の形式 kind で statusesFor が決める。既定は 5 択）。radio は CSS で隠し、checked の label を塗る。
// current は記録の今の値。形式で選べない値でも選択肢に残す（データを勝手に変えない）
export const StatusSeg = (props: {
  name: string
  value?: AttemptStatus
  legend?: string
  idPrefix?: string
  kind?: WorkKind | null
  current?: AttemptStatus
}) => {
  const prefix = props.idPrefix ?? props.name
  const allowed = statusesFor(props.kind)
  return (
    <fieldset class="seg">
      <legend class="vh">{props.legend ?? 'ステータス'}</legend>
      {attemptStatuses
        .filter((s) => allowed.includes(s) || s === props.current)
        .map((s) => (
          <>
            <input
              type="radio"
              id={`${prefix}-${s}`}
              name={props.name}
              value={s}
              checked={props.value === s}
            />
            <label for={`${prefix}-${s}`}>{statusLabel(s, props.kind)}</label>
          </>
        ))}
    </fieldset>
  )
}

export const Field = (props: {
  label: Child
  name: string
  type?: string
  value?: string
  placeholder?: string
  multiline?: boolean
  required?: boolean
  min?: string
  max?: string
  step?: string
  inputmode?: 'decimal' | 'email' | 'none' | 'numeric' | 'search' | 'tel' | 'text' | 'url'
}) =>
  props.multiline ? (
    <label class="field">
      {props.label}
      <textarea name={props.name} placeholder={props.placeholder} required={props.required}>
        {props.value}
      </textarea>
    </label>
  ) : (
    <label class="field">
      {props.label}
      <input
        type={props.type ?? 'text'}
        name={props.name}
        value={props.value}
        placeholder={props.placeholder}
        required={props.required}
        min={props.min}
        max={props.max}
        step={props.step}
        inputmode={props.inputmode}
      />
    </label>
  )

// blank を渡すと先頭に値が空の選択肢（そのラベル）を足す
export const Select = (props: {
  label: Child
  name: string
  options: readonly { value: string; label: string }[]
  value?: string | null
  blank?: string
  required?: boolean
}) => (
  <label class="field">
    {props.label}
    <select name={props.name} required={props.required}>
      {props.blank !== undefined ? (
        <option value="" selected={!props.value}>
          {props.blank}
        </option>
      ) : null}
      {props.options.map((o) => (
        <option value={o.value} selected={o.value === props.value}>
          {o.label}
        </option>
      ))}
    </select>
  </label>
)

export const Checkbox = (props: {
  label: string
  name: string
  checked?: boolean
  value?: string
}) => (
  <label>
    <input type="checkbox" name={props.name} value={props.value ?? '1'} checked={props.checked} />{' '}
    {props.label}
  </label>
)

// サーバー側の入力検証エラー。無ければ何も出さない
export const FormErrors = ({ errors }: { errors: readonly string[] }) =>
  errors.length ? (
    <ul class="note" role="alert">
      {errors.map((e) => (
        <li>{e}</li>
      ))}
    </ul>
  ) : null

export const Switch = (props: {
  label: string
  name: string
  checked?: boolean
  disabled?: boolean
}) => (
  <label class="switch">
    <span>{props.label}</span>
    <input
      type="checkbox"
      // biome-ignore lint/a11y/useAriaPropsForRole: checked 状態がそのまま aria-checked になる。静的に書くと操作後にずれる
      role="switch"
      class="sw"
      name={props.name}
      checked={props.checked}
      disabled={props.disabled}
    />
  </label>
)

// cls は修飾クラス（統計の積み謎の backlog、管理画面の一覧の keepnote。どちらも右端の注記を折り返さない）
export const Menu = ({ children, cls }: { children?: Child; cls?: string }) => (
  <div class={cls ? `menu ${cls}` : 'menu'}>{children}</div>
)

// href があればリンク、action があればそこへ POST するボタン、disabled なら押しても何も起きない
// aria-disabled のボタン、どれも無ければ表示だけ
export const MenuItem = (props: {
  label: Child
  note?: Child
  href?: string
  action?: string
  disabled?: boolean
}) => {
  const note = props.note ? <span class="note">{props.note}</span> : null
  if (props.disabled) {
    return (
      <button type="button" aria-disabled="true">
        <span>{props.label}</span>
        {note}
      </button>
    )
  }
  if (props.action) {
    return (
      <form method="post" action={props.action}>
        <button type="submit">
          <span>{props.label}</span>
          {note}
        </button>
      </form>
    )
  }
  if (props.href) {
    return (
      <a href={props.href}>
        <span>{props.label}</span>
        {note}
      </a>
    )
  }
  return (
    <div>
      <span>{props.label}</span>
      {note}
    </div>
  )
}

export const Kpis = (props: {
  items: readonly {
    label: string
    value: Child
    note?: string
    hero?: boolean
    // hero の蛍光ペンの色。グラフの系列と同じ色を指すときだけ（docs/visual-design.md §3.3）
    mark?: 'green' | 'pink'
  }[]
}) => (
  <div class="kpis">
    {props.items.map((k) => (
      <div class={k.hero ? 'kpi hero' : 'kpi'}>
        <span>{k.label}</span>
        <b>{k.hero ? <span class={k.mark ? `hl mk-${k.mark}` : 'hl'}>{k.value}</span> : k.value}</b>
        {k.note ? <span>{k.note}</span> : null}
      </div>
    ))}
  </div>
)

// 完了型の形式 → グラフの系列クラス（docs/visual-design.md §3.7）
export const doneKindClass = (k: DoneKind): string => (k === null ? 'k-none' : `k-${k}`)

// 成功率の横棒。total = 成功＋失敗、cleared = 成功。1 本に成功（.r-ok）と失敗（.r-ng）を並べる。
// best はラベルに蛍光ペン＋「得意」（画面の蛍光ペンの 2 か所目。docs/visual-design.md §4.5）。note は棒の下の注記。
// labelTop はラベルを棒の上の行に置く（団体名・同行者名など長い自由入力向け）
export const RateBars = (props: {
  items: readonly { label: string; total: number; cleared: number; best?: boolean; note?: string }[]
  labelTop?: boolean
}) => (
  <div class={props.labelTop ? 'bars label-top' : 'bars'}>
    {props.items.map(({ label, total, cleared, best, note }) => (
      <div class="bar">
        {best ? (
          <span>
            <span class="hl">{label}</span> <span class="pen">得意</span>
          </span>
        ) : (
          <span>{label}</span>
        )}
        {total ? (
          <div class="tr">
            <div class="fl r-ok" style={`width:${(cleared / total) * 100}%`} />
            <div class="fl r-ng" style={`width:${((total - cleared) / total) * 100}%`} />
          </div>
        ) : (
          <div class="tr" />
        )}
        <span class="v">
          {total ? `${Math.round((cleared / total) * 100)}% · ${cleared}/${total}` : '—'}
        </span>
        {note ? <span class="bar-note">{note}</span> : null}
      </div>
    ))}
  </div>
)

// 件数の横棒。幅は最大の行を 100% とする。cls は系列のクラス（無ければ系列の色を付けずインクで塗る）。
// labelTop は RateBars と同じ（ラベルを棒の上の行に置く）
export const CountBars = (props: {
  items: readonly { label: string; count: number; cls?: string }[]
  labelTop?: boolean
}) => {
  const max = Math.max(1, ...props.items.map((i) => i.count))
  return (
    <div class={props.labelTop ? 'bars label-top' : 'bars'}>
      {props.items.map(({ label, count, cls }) => (
        <div class="bar">
          <span>{label}</span>
          <div class="tr">
            <div class={cls ? `fl ${cls}` : 'fl'} style={`width:${(count / max) * 100}%`} />
          </div>
          <span class="v">{count} 件</span>
        </div>
      ))}
    </div>
  )
}

// 月別の積み上げ（1〜12 月）。系列の DOM 順 = 下から上。0 件の系列は描かず、aria-label にも入れない
export const MonthStack = <K,>(props: {
  series: MonthSeries<K>
  cls: (k: K) => string
  label: (k: K) => string
}) => {
  const totals = Array.from({ length: 12 }, (_, i) =>
    props.series.reduce((sum, s) => sum + (s.counts[i] ?? 0), 0),
  )
  const max = Math.max(1, ...totals)
  return (
    <div class="cols">
      {totals.map((total, i) => {
        const parts = props.series
          .map((s) => ({ key: s.key, n: s.counts[i] ?? 0 }))
          .filter((p) => p.n > 0)
        const aria = parts.length
          ? `${i + 1}月 ${parts.map((p) => `${props.label(p.key)} ${p.n}`).join('・')}`
          : `${i + 1}月 0 件`
        return (
          <div class="col" role="img" aria-label={aria}>
            <span>{total || ''}</span>
            {total ? (
              <div class="stk">
                {parts.map((p) => (
                  <i class={props.cls(p.key)} style={`height:${(p.n / max) * 60}px`} />
                ))}
              </div>
            ) : null}
            <span>{i + 1}</span>
          </div>
        )
      })}
    </div>
  )
}

// グラフの凡例。cls は系列のクラス（色と模様の見本になる）
export const Legend = (props: { items: readonly { label: string; cls: string }[] }) => (
  <ul class="legend">
    {props.items.map((i) => (
      <li>
        <i class={`key ${i.cls}`} />
        {i.label}
      </li>
    ))}
  </ul>
)

// ネタバレ。本文は初期 HTML に含めず、public/app.js が「表示」操作時に src から断片を取得する。
// JS が無いときは src へ普通に遷移する（spoilerResponse が全体ページを返す）
export const SpoilerCard = (props: { src: string; count?: { memo: number; photos: number } }) => {
  const id = `spoil-${props.src.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
  return (
    <section class="spoil" data-spoiler>
      <div class="row">
        <h3 class="spoil-title">ネタバレ</h3>
        <a
          class="btn"
          href={props.src}
          data-spoiler-toggle
          aria-expanded="false"
          aria-controls={id}
        >
          表示
        </a>
      </div>
      <span class="lock">
        自分だけに表示されます。フレンドにも見えません。
        {props.count ? `（メモ ${props.count.memo} · 写真 ${props.count.photos}）` : ''}
      </span>
      <div id={id} class="spoil-body" hidden />
      <div class="veil" aria-hidden="true" />
    </section>
  )
}

export const Empty = ({ children }: { children?: Child }) => <div class="empty">{children}</div>

// 一覧の前後ページ（size 件ずつ、既定 50）。params は引き継ぐクエリ（空文字は落とす）
export const Pager = (props: {
  base: string
  page: number
  hasNext: boolean
  params?: Record<string, string>
  size?: number
}) => {
  const size = props.size ?? 50
  if (props.page <= 1 && !props.hasNext) return null
  const href = (page: number) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(props.params ?? {})) if (v) q.set(k, v)
    if (page > 1) q.set('page', String(page))
    const s = q.toString()
    return s ? `${props.base}?${s}` : props.base
  }
  return (
    <nav class="btns" aria-label="ページ" style="margin-top:14px">
      {props.page > 1 ? (
        <a class="btn ghost" href={href(props.page - 1)}>
          ‹ 前の {size} 件
        </a>
      ) : null}
      {props.hasNext ? (
        <a class="btn ghost" href={href(props.page + 1)}>
          次の {size} 件 ›
        </a>
      ) : null}
    </nav>
  )
}

// public/app.js が [data-open="id"] で開き、[data-close] で閉じる
export const Sheet = (props: { id: string; title: string; children?: Child }) => (
  <dialog class="sheet" id={props.id} aria-labelledby={`${props.id}-title`}>
    <div class="in">
      <div class="grab" />
      <div class="head">
        <h3 id={`${props.id}-title`}>{props.title}</h3>
        <button type="button" class="btn ghost" data-close>
          閉じる
        </button>
      </div>
      {props.children}
    </div>
  </dialog>
)
