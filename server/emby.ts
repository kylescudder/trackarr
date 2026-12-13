import { z } from 'zod'
import {
  buildWatches,
  describeItem,
  playbackEvent,
  type ActivityLog,
  type ItemInfo,
  type LogEntry,
  type NowPlaying
} from '../shared/activity'
import { readEmbyEnv } from './env'
import { ApiError } from './errors'
export { ApiError }

async function emby(
  path: string,
  params: Record<string, string> = {},
  { missingOk = false } = {}
): Promise<unknown> {
  const { EMBY_URL, EMBY_API_KEY } = readEmbyEnv()
  const url = new URL(`${EMBY_URL}/${path}`)
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value)
  let response: Response
  try {
    response = await fetch(url, {
      // A header rather than ?api_key=, so the key stays out of Emby's logs.
      headers: { 'X-Emby-Token': EMBY_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
      redirect: 'error'
    })
  } catch {
    throw new ApiError(
      'Could not reach Emby. Check its address and the server network connection.'
    )
  }
  if (missingOk && (response.status === 404 || response.status === 400))
    return null
  if (!response.ok)
    throw new ApiError(
      response.status === 401 || response.status === 403
        ? 'Emby rejected the API key. Check EMBY_API_KEY.'
        : `Emby returned HTTP ${response.status}. Try again after checking Emby.`
    )
  try {
    return await response.json()
  } catch {
    throw new ApiError('Emby returned an unreadable response.')
  }
}

const id = z.union([z.string(), z.number()]).transform(String)
const optionalId = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value) =>
    value === null || value === undefined ? null : String(value)
  )

const entrySchema = z.object({
  Id: id,
  Name: z.string().nullish(),
  Type: z.string().nullish(),
  ItemId: optionalId,
  UserId: optionalId,
  Date: z.string()
})
const entryPageSchema = z.object({
  Items: z.array(entrySchema),
  TotalRecordCount: z.number().optional()
})
const itemSchema = z.object({
  Id: id,
  Name: z.string().nullish(),
  Type: z.string().nullish(),
  ExtraType: z.string().nullish(),
  SeriesName: z.string().nullish(),
  SeriesId: optionalId,
  SeriesPrimaryImageTag: z.string().nullish(),
  ParentIndexNumber: z.number().nullish(),
  IndexNumber: z.number().nullish(),
  ProductionYear: z.number().nullish(),
  RunTimeTicks: z.number().nullish(),
  ImageTags: z.record(z.string(), z.string()).nullish()
})
const userSchema = z.object({ Id: id, Name: z.string() })
const usersSchema = z.union([
  z.array(userSchema),
  z.object({ Items: z.array(userSchema) }).transform((page) => page.Items)
])
const sessionSchema = z.object({
  Id: id,
  UserId: optionalId,
  UserName: z.string().nullish(),
  DeviceName: z.string().nullish(),
  NowPlayingItem: itemSchema.nullish(),
  PlayState: z
    .object({
      PositionTicks: z.number().nullish(),
      IsPaused: z.boolean().nullish()
    })
    .nullish()
})

const unexpected = (what: string) =>
  new ApiError(`Emby returned unexpected ${what}. Check your Emby version.`)

const DAY_MS = 24 * 60 * 60 * 1000
const PAGE_SIZE = 500
// A week of a busy household is a few hundred entries; this caps the work a
// 90-day view can ask of Emby.
const MAX_ENTRIES = 10000
// Starts are read from a day before the window, so a watch that began just
// before it still shows its start time.
const LOOKBACK_MS = DAY_MS

// Emby's activity log is newest first, and includes sign-ins, scheduled tasks
// and plugin updates; only playback entries are kept.
async function readLog(since: number) {
  const seen = new Set<string>()
  const entries: LogEntry[] = []
  let truncated = false
  for (let start = 0; ; start += PAGE_SIZE) {
    const page = entryPageSchema.safeParse(
      await emby('System/ActivityLog/Entries', {
        StartIndex: String(start),
        Limit: String(PAGE_SIZE),
        MinDate: new Date(since).toISOString()
      })
    )
    if (!page.success) throw unexpected('activity log data')
    for (const item of page.data.Items) {
      // New entries arriving while paging shift the pages; skip repeats.
      if (seen.has(item.Id)) continue
      seen.add(item.Id)
      const event = playbackEvent(item.Type ?? '')
      if (!event) continue
      entries.push({
        id: item.Id,
        event,
        date: item.Date,
        userId: item.UserId,
        itemId: item.ItemId,
        name: item.Name ?? ''
      })
    }
    const done =
      page.data.Items.length < PAGE_SIZE ||
      (page.data.TotalRecordCount !== undefined &&
        start + PAGE_SIZE >= page.data.TotalRecordCount)
    if (done) break
    if (start + PAGE_SIZE >= MAX_ENTRIES) {
      truncated = true
      break
    }
  }
  return { entries, truncated }
}

// Library details rarely change, so they are kept for a while in memory.
// Items Emby no longer has are remembered for less time, in case they return.
const ITEM_TTL_MS = 30 * 60 * 1000
const MISSING_TTL_MS = 5 * 60 * 1000
const ITEM_CACHE_LIMIT = 5000
const itemCache = new Map<string, { info: ItemInfo | null; at: number }>()

function remember(itemId: string, info: ItemInfo | null, now: number) {
  itemCache.delete(itemId)
  itemCache.set(itemId, { info, at: now })
  while (itemCache.size > ITEM_CACHE_LIMIT)
    itemCache.delete(itemCache.keys().next().value!)
}

export function clearCaches() {
  itemCache.clear()
  usersCache = undefined
  logUserIds.clear()
}

const ITEM_BATCH = 100
// Extras such as local trailers don't always come back from a library query,
// so missing items are asked for one at a time, as the user who played them.
const MAX_SINGLE_LOOKUPS = 40

async function readItems(
  wanted: { itemId: string; userId: string | null }[],
  now = Date.now()
) {
  const items = new Map<string, ItemInfo | null>()
  const missing = new Map<string, string | null>()
  for (const { itemId, userId } of wanted) {
    if (items.has(itemId) || missing.has(itemId)) continue
    const cached = itemCache.get(itemId)
    const ttl = cached?.info ? ITEM_TTL_MS : MISSING_TTL_MS
    if (cached && now - cached.at < ttl) items.set(itemId, cached.info)
    else missing.set(itemId, userId)
  }
  const ids = [...missing.keys()]
  for (let index = 0; index < ids.length; index += ITEM_BATCH) {
    const batch = ids.slice(index, index + ITEM_BATCH)
    const page = z.object({ Items: z.array(itemSchema) }).safeParse(
      await emby('Items', {
        Ids: batch.join(','),
        Fields: 'ProductionYear,ExtraType,RunTimeTicks,SeriesPrimaryImageTag'
      })
    )
    if (!page.success) throw unexpected('library data')
    for (const item of page.data.Items) {
      if (!missing.has(item.Id)) continue
      const info = describeItem(item)
      items.set(item.Id, info)
      remember(item.Id, info, now)
      missing.delete(item.Id)
    }
  }
  const lookups = [...missing].filter(([, userId]) => userId)
  for (const [itemId, userId] of lookups.slice(0, MAX_SINGLE_LOOKUPS)) {
    const body = await emby(
      `Users/${encodeURIComponent(userId!)}/Items/${encodeURIComponent(itemId)}`,
      {},
      { missingOk: true }
    )
    const item = body === null ? null : itemSchema.safeParse(body)
    const info = item?.success ? describeItem(item.data) : null
    items.set(itemId, info)
    remember(itemId, info, now)
    missing.delete(itemId)
  }
  // Anything left is treated as gone, and described from the log sentence.
  for (const itemId of missing.keys()) items.set(itemId, null)
  return items
}

const USERS_TTL_MS = 5 * 60 * 1000
let usersCache: { users: Map<string, string>; at: number } | undefined

async function readUsers(now = Date.now()) {
  if (usersCache && now - usersCache.at < USERS_TTL_MS) return usersCache.users
  const parsed = usersSchema.safeParse(await emby('Users'))
  if (!parsed.success) throw unexpected('user data')
  const users = new Map(parsed.data.map((user) => [user.Id, user.Name]))
  usersCache = { users, at: now }
  logUserIds.clear()
  return users
}

// Emby's activity log names each user by an internal number ("1"), while
// /Users, /Sessions and the user-scoped item routes use the user's ID (a
// GUID), and answer 500 for the number. Emby resolves /Users/{number}, so
// each number is looked up once and the log is rewritten to the real IDs.
// A number Emby can't resolve (a deleted user) is kept as it is.
const logUserIds = new Map<string, string | null>()

async function resolveLogUsers(
  entries: LogEntry[],
  users: Map<string, string>
): Promise<LogEntry[]> {
  for (const userId of new Set(entries.map((entry) => entry.userId))) {
    if (!userId || users.has(userId) || logUserIds.has(userId)) continue
    const body = await emby(
      `Users/${encodeURIComponent(userId)}`,
      {},
      { missingOk: true }
    )
    const user = z.object({ Id: id }).safeParse(body)
    logUserIds.set(userId, user.success ? user.data.Id : null)
  }
  return entries.map((entry) => ({
    ...entry,
    userId:
      (entry.userId && logUserIds.get(entry.userId)) || entry.userId || null
  }))
}

async function readSessions() {
  const parsed = z.array(sessionSchema).safeParse(await emby('Sessions'))
  if (!parsed.success) throw unexpected('session data')
  return parsed.data
}

export async function activity(days: number, now = Date.now()) {
  const from = now - days * DAY_MS
  const [log, users, sessions] = await Promise.all([
    readLog(from - LOOKBACK_MS),
    readUsers(now),
    readSessions()
  ])
  const { truncated } = log
  const entries = await resolveLogUsers(log.entries, users)
  const items = await readItems(
    entries.map((entry) => ({
      itemId: entry.itemId!,
      // Only a user Emby knows can be asked for an item directly.
      userId: entry.userId && users.has(entry.userId) ? entry.userId : null
    })),
    now
  )
  const playing = new Set(
    sessions
      .filter((session) => session.NowPlayingItem)
      .map((session) => `${session.UserId ?? ''}:${session.NowPlayingItem!.Id}`)
  )
  return {
    ...buildWatches({ entries, items, users, playing, from }),
    days,
    from: new Date(from).toISOString(),
    checkedAt: new Date(now).toISOString(),
    truncated
  } satisfies ActivityLog
}

// What Emby is playing right now, without trailers and extras.
export async function nowPlaying(): Promise<NowPlaying[]> {
  const sessions = await readSessions()
  return sessions.flatMap((session) => {
    if (!session.NowPlayingItem) return []
    const info = describeItem(session.NowPlayingItem)
    if (info.kind !== 'film' && info.kind !== 'episode') return []
    const ticks = session.PlayState?.PositionTicks
    return [
      {
        sessionId: session.Id,
        userId: session.UserId,
        userName: session.UserName?.trim() || 'Someone',
        itemId: info.id,
        kind: info.kind,
        title: info.title,
        series: info.series,
        season: info.season,
        episode: info.episode,
        year: info.year,
        runtimeMinutes: info.runtimeMinutes,
        posterId: info.posterId,
        positionMinutes:
          typeof ticks === 'number' && ticks >= 0
            ? Math.floor(ticks / 600_000_000)
            : null,
        paused: session.PlayState?.IsPaused === true,
        device: session.DeviceName?.trim() || null
      }
    ]
  })
}

// Emby and Jellyfin item IDs: numbers, or 32 hex digits with optional dashes.
export const isItemId = (value: string) => /^[A-Za-z0-9-]{1,64}$/.test(value)

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

// Posters are fetched server-side so the API key never reaches the browser.
export async function poster(itemId: string, width: 250 | 500) {
  const { EMBY_URL, EMBY_API_KEY } = readEmbyEnv()
  const url = new URL(
    `${EMBY_URL}/Items/${encodeURIComponent(itemId)}/Images/Primary`
  )
  url.searchParams.set('maxWidth', String(width))
  url.searchParams.set('quality', '90')
  let response: Response
  try {
    response = await fetch(url, {
      headers: { 'X-Emby-Token': EMBY_API_KEY },
      signal: AbortSignal.timeout(15000),
      redirect: 'error'
    })
  } catch {
    throw new ApiError('Could not reach Emby for this poster.')
  }
  if (response.status === 404)
    throw new ApiError('No poster for this title.', 404)
  const type = response.headers.get('content-type')?.split(';')[0].trim() ?? ''
  if (!response.ok || !IMAGE_TYPES.has(type))
    throw new ApiError('Emby could not supply this poster.')
  return new Response(response.body, {
    headers: {
      'Content-Type': type,
      // Posters rarely change; keep them in this browser for a day.
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin'
    }
  })
}

export async function respond(action: () => Promise<unknown>) {
  try {
    return Response.json(await action(), {
      headers: { 'Cache-Control': 'no-store' }
    })
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof ApiError
            ? error.message
            : 'The request failed. Check the server configuration and try again.'
      },
      {
        status: error instanceof ApiError ? error.status : 500,
        headers: { 'Cache-Control': 'no-store' }
      }
    )
  }
}
