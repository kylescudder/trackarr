// Lays watches out on a vertical timeline. Time runs upward: the top of the
// page is now, and scrolling down goes back in time. A watch is a bar as tall
// as it played. Quiet time between watches is cut out, so the chart holds
// evenings rather than empty afternoons; each cut is a "stretch" boundary.
// Runs in the browser, so hours are the viewer's own.

import type { Watch } from './activity'

// Pixels per minute: a two-hour film is 180 px, a 45-minute episode 68 px.
export const MINUTE_PX = 1.5
// Short enough bars are drawn at this height so their title stays readable.
export const MIN_BAR_PX = 36
// Watches closer together than this share a stretch of drawn time.
export const STRETCH_GAP_MS = 30 * 60_000
// A watch missing its start or stop is drawn this long, with a faded end.
export const UNKNOWN_MS = 20 * 60_000

const MINUTE_MS = 60_000

export interface Span {
  startMs: number
  endMs: number
  // The start or stop isn't known, so that end of the bar fades out.
  openStart: boolean
  openEnd: boolean
}

export interface Bar extends Span {
  watch: Watch
  top: number
  height: number
  lane: number
}

export interface Stretch {
  startMs: number
  endMs: number
  height: number
  lanes: number
  bars: Bar[]
  // Whole hours inside the stretch, measured down from its top.
  ticks: { ms: number; y: number }[]
  // Lines the paper's hour grid up with the clock.
  gridOffset: number
}

export function span(watch: Watch, now: number): Span {
  const started = watch.startedAt ? Date.parse(watch.startedAt) : null
  const stopped = watch.stoppedAt ? Date.parse(watch.stoppedAt) : null
  if (started !== null && stopped !== null)
    return {
      startMs: started,
      endMs: Math.max(started, stopped),
      openStart: false,
      openEnd: false
    }
  if (started !== null) {
    // Still playing runs up to now; a missing stop gets a nominal length.
    const playing = watch.state === 'playing'
    return {
      startMs: started,
      endMs: playing
        ? Math.max(started, now)
        : started + Math.min(UNKNOWN_MS, lengthMs(watch)),
      openStart: false,
      openEnd: !playing
    }
  }
  // Started before the log Trackarr read: only the stop is known.
  return {
    startMs: stopped! - Math.min(UNKNOWN_MS, lengthMs(watch)),
    endMs: stopped!,
    openStart: true,
    openEnd: false
  }
}

const lengthMs = (watch: Watch) =>
  watch.runtimeMinutes ? watch.runtimeMinutes * MINUTE_MS : UNKNOWN_MS

const px = (ms: number, scale: number) => (ms / MINUTE_MS) * scale

function hourFloor(ms: number) {
  const hour = new Date(ms)
  hour.setMinutes(0, 0, 0)
  return hour.getTime()
}

export function layoutStretches(
  watches: Watch[],
  now: number,
  scale = MINUTE_PX
): Stretch[] {
  const spans = watches
    .map((watch) => ({ watch, ...span(watch, now) }))
    .sort((a, b) => b.endMs - a.endMs || b.startMs - a.startMs)
  const groups: { startMs: number; endMs: number; items: typeof spans }[] = []
  for (const item of spans) {
    const group = groups.at(-1)
    if (group && item.endMs >= group.startMs - STRETCH_GAP_MS) {
      group.items.push(item)
      group.startMs = Math.min(group.startMs, item.startMs)
    } else
      groups.push({ startMs: item.startMs, endMs: item.endMs, items: [item] })
  }
  return groups.map(({ startMs, endMs, items }) => {
    const bars: Bar[] = items
      .map((item) => ({
        ...item,
        top: px(endMs - item.endMs, scale),
        height: Math.max(MIN_BAR_PX, px(item.endMs - item.startMs, scale)),
        lane: 0
      }))
      .sort((a, b) => a.top - b.top || b.height - a.height)
    // Overlapping bars (two people at once, or a bar stretched to its
    // minimum height) sit side by side, each in the first free lane.
    const laneBottoms: number[] = []
    for (const bar of bars) {
      const free = laneBottoms.findIndex((bottom) => bottom <= bar.top + 0.5)
      bar.lane = free === -1 ? laneBottoms.length : free
      laneBottoms[bar.lane] = bar.top + bar.height
    }
    const ticks: Stretch['ticks'] = []
    for (let hour = hourFloor(endMs); hour > startMs; hour -= 60 * MINUTE_MS)
      ticks.push({ ms: hour, y: px(endMs - hour, scale) })
    return {
      startMs,
      endMs,
      height: Math.max(px(endMs - startMs, scale), ...laneBottoms),
      lanes: Math.max(1, laneBottoms.length),
      bars,
      ticks,
      gridOffset: px(endMs - hourFloor(endMs), scale)
    }
  })
}

// Pen colours, assigned in the order of the people list (sorted by name), so
// each person keeps their colour wherever they appear.
export const PEN_COUNT = 6
export function penFor(key: string, people: { id: string }[]) {
  const index = people.findIndex((person) => person.id === key)
  return (Math.max(0, index) % PEN_COUNT) + 1
}
