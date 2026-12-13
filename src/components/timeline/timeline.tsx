import type { CSSProperties } from 'react'
import {
  personKey,
  subtitle,
  type NowPlaying,
  type Watch
} from '../../../shared/activity'
import {
  clock,
  dayKey,
  dayLabel,
  duration,
  longDate
} from '../../../shared/format'
import {
  layoutStretches,
  MINUTE_PX,
  penFor,
  type Bar,
  type Stretch
} from '../../../shared/timeline'
import { Poster } from './poster'

type People = { id: string; name: string }[]

const when = (watch: Watch) => (watch.startedAt ?? watch.stoppedAt)!
const iso = (ms: number) => new Date(ms).toISOString()
// The ruler on the left, then the paper.
const columns = 'grid grid-cols-[3.25rem_1fr] sm:grid-cols-[4.5rem_1fr]'

// The household's screen time as a chart recorder draws it: now at the top,
// each watch a bar as tall as it played, each person a pen colour.
export function Timeline({
  watches,
  people,
  playing,
  now
}: {
  watches: Watch[]
  people: People
  playing: NowPlaying[]
  now: number
}) {
  const days: { key: string; watches: Watch[] }[] = []
  for (const watch of watches) {
    const key = dayKey(when(watch))
    const day = days.at(-1)
    if (day?.key === key) day.watches.push(watch)
    else days.push({ key, watches: [watch] })
  }
  // Today always opens the chart, with the now line, even if nothing
  // has been watched yet today.
  const today = dayKey(iso(now))
  if (days[0]?.key !== today) days.unshift({ key: today, watches: [] })
  return (
    <div className='flex flex-col gap-10'>
      {days.map((day, index) => (
        <Day
          key={day.key}
          date={iso(Number(day.key))}
          watches={day.watches}
          people={people}
          now={now}
          nowLine={index === 0 ? playing : undefined}
        />
      ))}
    </div>
  )
}

function Day({
  date,
  watches,
  people,
  now,
  nowLine
}: {
  date: string
  watches: Watch[]
  people: People
  now: number
  nowLine?: NowPlaying[]
}) {
  const label = dayLabel(date, now)
  const stretches = layoutStretches(watches, now)
  const sinceLast = stretches[0] ? now - stretches[0].endMs : null
  return (
    <section aria-label={label}>
      <h3 className='border-ink mb-3 flex flex-wrap items-baseline gap-x-3 border-b-2 pb-1.5'>
        <span className='narrow text-[28px] leading-none font-extrabold'>
          {label}
        </span>
        {label !== longDate(date, now) && (
          <span className='text-muted-foreground text-sm'>
            {longDate(date, now)}
          </span>
        )}
      </h3>
      {nowLine && <NowLine now={now} playing={nowLine} />}
      {nowLine && sinceLast !== null && sinceLast > 60_000 && (
        <Gap ms={sinceLast} label='since the last watch' />
      )}
      {nowLine && !stretches.length && (
        <p className={`${columns} text-muted-foreground mt-3 text-sm`}>
          <span />
          <span>Nothing watched yet today.</span>
        </p>
      )}
      {stretches.map((stretch, index) => (
        <div key={stretch.endMs}>
          {index > 0 && (
            <Gap
              ms={stretches[index - 1].startMs - stretch.endMs}
              label='earlier'
            />
          )}
          <StretchView stretch={stretch} people={people} now={now} />
        </div>
      ))}
    </section>
  )
}

function NowLine({ now, playing }: { now: number; playing: NowPlaying[] }) {
  return (
    <div className={columns}>
      <p className='narrow text-now pr-2 text-right text-lg leading-none font-bold'>
        {clock(iso(now))}
      </p>
      <div className='border-now relative border-t-2 pt-2 pl-3'>
        <span
          aria-hidden='true'
          className='pen-live bg-now absolute -top-[6px] -left-[6px] size-2.5 rounded-full'
        />
        <p className='text-sm'>
          <span className='text-now font-semibold'>Now. </span>
          {playing.length
            ? playing.map((session, index) => (
                <span key={session.sessionId}>
                  {index > 0 && ' '}
                  {describeSession(session)}
                </span>
              ))
            : 'Nothing playing.'}
        </p>
      </div>
    </div>
  )
}

function describeSession(session: NowPlaying) {
  const what = session.series
    ? `${session.series} ${subtitle(session)}`.trim()
    : session.title
  const at = session.positionMinutes
  const progress =
    at === null
      ? ''
      : session.runtimeMinutes
        ? `, ${at} of ${session.runtimeMinutes} min in`
        : `, ${at} min in`
  return `${session.paused ? 'Paused' : 'Playing'} ${what} for ${session.userName}${session.device ? ` on ${session.device}` : ''}${progress}.`
}

// Where quiet time is cut out of the chart.
function Gap({ ms, label }: { ms: number; label: string }) {
  const minutes = Math.round(ms / 60_000)
  const text =
    minutes >= 60 * 24
      ? `${Math.round(minutes / (60 * 24))} d ${label}`
      : `${duration(minutes)} ${label}`
  return (
    <div className={`${columns} items-center py-3`}>
      <span />
      <div className='relative'>
        <div className='break-line' aria-hidden='true' />
        <p className='bg-background text-muted-foreground absolute top-1/2 left-3 -translate-y-1/2 px-1.5 text-sm'>
          {text}
        </p>
      </div>
    </div>
  )
}

function StretchView({
  stretch,
  people,
  now
}: {
  stretch: Stretch
  people: People
  now: number
}) {
  return (
    <div className={columns}>
      <div className='relative' style={{ height: stretch.height }}>
        {stretch.ticks.map((tick) => (
          <span
            key={tick.ms}
            aria-hidden='true'
            className='narrow text-muted-foreground absolute right-2 -translate-y-1/2 text-[13px] leading-none'
            style={{ top: tick.y }}
          >
            {clock(iso(tick.ms))}
          </span>
        ))}
      </div>
      <ol
        className='chart-paper border-rule relative border-l-2'
        style={
          {
            height: stretch.height,
            '--minute': `${MINUTE_PX}px`,
            '--grid-offset': `${stretch.gridOffset}px`
          } as CSSProperties
        }
      >
        {stretch.bars.map((bar) => (
          <BarView
            key={bar.watch.id}
            bar={bar}
            lanes={stretch.lanes}
            pen={penFor(personKey(bar.watch), people)}
            now={now}
          />
        ))}
      </ol>
    </div>
  )
}

function length(bar: Bar, now: number) {
  const { watch } = bar
  if (watch.state === 'playing')
    return `playing for ${duration(Math.max(0, Math.round((now - bar.startMs) / 60_000)))}`
  if (watch.state === 'open') return 'no stop recorded'
  if (watch.minutes === null) return `finished at ${clock(watch.stoppedAt!)}`
  return `${duration(watch.minutes)}, ${clock(watch.startedAt!)} to ${clock(watch.stoppedAt!)}`
}

// A full-size poster in a bar: 56 by 84 px. Smaller than the least, in the
// shortest bars, a poster is too small to make out and is left out.
const POSTER_PX = 84
const LEAST_POSTER_PX = 32

function BarView({
  bar,
  lanes,
  pen,
  now
}: {
  bar: Bar
  lanes: number
  pen: number
  now: number
}) {
  const { watch } = bar
  const heading =
    watch.kind === 'episode' && watch.series ? watch.series : watch.title
  const detail =
    watch.kind === 'episode'
      ? [subtitle(watch), watch.series ? watch.title : null]
          .filter(Boolean)
          .join(', ')
      : subtitle(watch)
  const meta = `${watch.userName}, ${length(bar, now)}${watch.removed ? '. No longer in Emby' : ''}`
  const compact = bar.height < 60
  // The bar's height less its padding, capped at a full-size poster.
  const posterHeight = Math.min(POSTER_PX, bar.height - 16)
  // A faded end means Emby didn't record that end of the watch.
  const fade = bar.openEnd
    ? 'linear-gradient(to bottom, transparent, black 16px)'
    : bar.openStart
      ? 'linear-gradient(to top, transparent, black 16px)'
      : undefined
  return (
    <li
      className='absolute pr-1.5 pb-1'
      style={
        {
          top: bar.top,
          height: bar.height,
          left: `${(bar.lane / lanes) * 100}%`,
          width: `${100 / lanes}%`,
          '--pen': `var(--pen-${pen})`
        } as CSSProperties
      }
    >
      <article
        className='@container flex h-full gap-3 overflow-hidden rounded-r-md border-l-4 border-(--pen) bg-[color-mix(in_oklab,var(--pen)_14%,var(--paper))] py-1.5 pr-2 pl-2.5'
        style={{ maskImage: fade, WebkitMaskImage: fade }}
      >
        <div className='min-w-0 flex-1'>
          {compact ? (
            <p className='truncate text-sm leading-tight'>
              <span className='narrow text-[17px] font-semibold'>
                {heading}
              </span>{' '}
              <span className='text-muted-foreground'>{meta}</span>
            </p>
          ) : (
            <>
              <h4 className='narrow truncate text-[19px] leading-tight font-semibold'>
                {heading}
              </h4>
              {detail && <p className='truncate text-sm'>{detail}</p>}
              <p className='text-muted-foreground mt-0.5 line-clamp-2 text-sm'>
                {/* The pen ink, deepened towards the page's ink so every pen reads at
                    WCAG AA (4.5:1) on its own tinted bar. */}
                <span className='font-semibold text-[color-mix(in_oklab,var(--pen)_70%,var(--ink))]'>
                  {watch.userName}
                </span>
                {meta.slice(watch.userName.length)}
              </p>
            </>
          )}
        </div>
        {/* The poster is as tall as the bar allows, up to its full size, and
            is left out of a lane too narrow for it and the text. */}
        {posterHeight >= LEAST_POSTER_PX && (
          <div
            className='hidden shrink-0 self-start @[15rem]:block'
            style={{ width: (posterHeight * 2) / 3 }}
          >
            <Poster
              posterId={watch.posterId}
              title={heading}
              size={250}
              className='w-full rounded-[3px]'
            />
          </div>
        )}
      </article>
    </li>
  )
}
