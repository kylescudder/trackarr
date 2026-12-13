import { expect, test } from 'bun:test'
import type { Watch } from '../shared/activity'
import {
  layoutStretches,
  MIN_BAR_PX,
  MINUTE_PX,
  penFor,
  span,
  UNKNOWN_MS
} from '../shared/timeline'

// Local times on one evening, as the browser would show them.
const at = (hour: number, minute = 0) =>
  new Date(2026, 11, 12, hour, minute).getTime()
const NOW = at(21, 14)
let nextId = 1
const watch = (
  start: number | null,
  stop: number | null,
  extra: Partial<Watch> = {}
): Watch => ({
  id: String(nextId++),
  userId: 'u1',
  userName: 'kyle',
  itemId: 'film',
  kind: 'film',
  title: 'Roofman',
  series: null,
  season: null,
  episode: null,
  year: 2025,
  runtimeMinutes: 126,
  posterId: null,
  startedAt: start === null ? null : new Date(start).toISOString(),
  stoppedAt: stop === null ? null : new Date(stop).toISOString(),
  minutes:
    start !== null && stop !== null ? Math.round((stop - start) / 60000) : null,
  state: stop === null ? 'open' : 'stopped',
  removed: false,
  ...extra
})

test('a watch with both ends spans exactly its time', () => {
  expect(span(watch(at(18, 26), at(19, 29)), NOW)).toEqual({
    startMs: at(18, 26),
    endMs: at(19, 29),
    openStart: false,
    openEnd: false
  })
})

test('something playing runs up to now', () => {
  expect(
    span(watch(at(20, 17), null, { state: 'playing' }), NOW)
  ).toMatchObject({ startMs: at(20, 17), endMs: NOW, openEnd: false })
})

test('a missing end gets a nominal length and fades', () => {
  expect(span(watch(at(20, 0), null), NOW)).toEqual({
    startMs: at(20, 0),
    endMs: at(20, 0) + UNKNOWN_MS,
    openStart: false,
    openEnd: true
  })
  expect(span(watch(null, at(9, 0)), NOW)).toEqual({
    startMs: at(9, 0) - UNKNOWN_MS,
    endMs: at(9, 0),
    openStart: true,
    openEnd: false
  })
  // A short runtime is shorter than the nominal length.
  expect(span(watch(null, at(9, 0), { runtimeMinutes: 5 }), NOW).startMs).toBe(
    at(8, 55)
  )
})

test('bars are drawn to scale, newest at the top', () => {
  const [stretch] = layoutStretches(
    [
      watch(at(20, 17), null, { state: 'playing' }),
      watch(at(19, 40), at(20, 10))
    ],
    NOW
  )
  expect(stretch.endMs).toBe(NOW)
  expect(stretch.startMs).toBe(at(19, 40))
  expect(stretch.height).toBe(94 * MINUTE_PX)
  const [playing, earlier] = stretch.bars
  expect(playing).toMatchObject({ top: 0, height: 57 * MINUTE_PX, lane: 0 })
  expect(earlier).toMatchObject({
    top: 64 * MINUTE_PX,
    height: 30 * MINUTE_PX,
    lane: 0
  })
  expect(stretch.lanes).toBe(1)
})

test('quiet time over half an hour is cut out between stretches', () => {
  const stretches = layoutStretches(
    [
      watch(at(20, 0), at(21, 0)),
      // 25 minutes before: the same stretch.
      watch(at(19, 0), at(19, 35)),
      // Three hours before that: a new stretch.
      watch(at(15, 0), at(16, 0))
    ],
    NOW
  )
  expect(stretches.map((s) => [s.startMs, s.endMs])).toEqual([
    [at(19, 0), at(21, 0)],
    [at(15, 0), at(16, 0)]
  ])
})

test('overlapping watches sit side by side', () => {
  const [stretch] = layoutStretches(
    [
      watch(at(20, 0), at(21, 0), { userId: 'u1' }),
      watch(at(20, 30), at(21, 0), { userId: 'u2' }),
      watch(at(19, 0), at(19, 50), { userId: 'u1' })
    ],
    NOW
  )
  expect(stretch.lanes).toBe(2)
  expect(stretch.bars.map((bar) => bar.lane).sort()).toEqual([0, 0, 1])
})

test('tiny bars keep a readable height, and push later bars aside', () => {
  const [stretch] = layoutStretches(
    [watch(at(20, 0), at(20, 1)), watch(at(19, 50), at(19, 59))],
    NOW
  )
  expect(stretch.bars[0].height).toBe(MIN_BAR_PX)
  // The minimum height overlaps the next bar, so it moves to a second lane.
  expect(stretch.lanes).toBe(2)
  expect(stretch.height).toBeGreaterThanOrEqual(MIN_BAR_PX)
})

test('hour ticks line up with the clock', () => {
  const [stretch] = layoutStretches([watch(at(18, 26), at(20, 45))], NOW)
  expect(stretch.ticks).toEqual([
    { ms: at(20, 0), y: 45 * MINUTE_PX },
    { ms: at(19, 0), y: 105 * MINUTE_PX }
  ])
  expect(stretch.gridOffset).toBe(45 * MINUTE_PX)
})

test('each person keeps one pen colour', () => {
  const people = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }]
  expect(penFor('u1', people)).toBe(1)
  expect(penFor('u3', people)).toBe(3)
  expect(penFor('unknown', people)).toBe(1)
  const many = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` }))
  expect(penFor('p6', many)).toBe(1)
})
