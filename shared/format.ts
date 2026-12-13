// Display helpers for the log. They run in the browser, so times are shown
// in the viewer's own time zone.

export function clock(iso: string) {
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit'
  })
}

const startOfDay = (ms: number) => {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// A stable key for grouping by the viewer's calendar day.
export const dayKey = (iso: string) => String(startOfDay(Date.parse(iso)))

export function dayLabel(iso: string, now = Date.now()) {
  const day = startOfDay(Date.parse(iso))
  // Whole days apart, allowing for a daylight-saving hour either way.
  const daysAgo = Math.round((startOfDay(now) - day) / 86_400_000)
  if (daysAgo === 0) return 'Today'
  if (daysAgo === 1) return 'Yesterday'
  return longDate(iso, now)
}

// "Friday 11 December", with the year only when it isn't this year.
export function longDate(iso: string, now = Date.now()) {
  const date = new Date(startOfDay(Date.parse(iso)))
  const part = (options: Intl.DateTimeFormatOptions) =>
    date.toLocaleDateString('en-GB', options)
  return [
    part({ weekday: 'long' }),
    date.getDate(),
    part({ month: 'long' }),
    date.getFullYear() === new Date(now).getFullYear() ? '' : date.getFullYear()
  ]
    .join(' ')
    .trim()
}

// "48 min", "1 h 3 min", "2 h"
export function duration(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}
