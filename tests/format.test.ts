import { expect, test } from 'bun:test'
import { clock, dayKey, dayLabel, duration } from '../shared/format'

const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime()

test('durations read as minutes, then hours and minutes', () => {
  expect(duration(0)).toBe('0 min')
  expect(duration(48)).toBe('48 min')
  expect(duration(60)).toBe('1 h')
  expect(duration(63)).toBe('1 h 3 min')
  expect(duration(134)).toBe('2 h 14 min')
})

test('clock shows 24-hour local time', () => {
  expect(clock(new Date(local(2026, 12, 12, 18, 46)).toISOString())).toBe(
    '18:46'
  )
  expect(clock(new Date(local(2026, 12, 12, 9, 5)).toISOString())).toBe('09:05')
})

test('days are named relative to today in local time', () => {
  const now = local(2026, 12, 13, 9)
  const at = (ms: number) => new Date(ms).toISOString()
  expect(dayLabel(at(local(2026, 12, 13, 0, 5)), now)).toBe('Today')
  expect(dayLabel(at(local(2026, 12, 12, 23, 55)), now)).toBe('Yesterday')
  expect(dayLabel(at(local(2026, 12, 11, 18)), now)).toBe('Friday 11 December')
  expect(dayLabel(at(local(2025, 12, 31, 18)), now)).toBe(
    'Wednesday 31 December 2025'
  )
})

test('watches on the same local day share a group', () => {
  const at = (ms: number) => new Date(ms).toISOString()
  expect(dayKey(at(local(2026, 12, 12, 0, 1)))).toBe(
    dayKey(at(local(2026, 12, 12, 23, 59)))
  )
  expect(dayKey(at(local(2026, 12, 12, 23, 59)))).not.toBe(
    dayKey(at(local(2026, 12, 13, 0, 1)))
  )
})
