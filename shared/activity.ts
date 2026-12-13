// Turns Emby's activity log into a list of things people actually watched.
//
// Emby writes a "playback.start" and a "playback.stop" entry for everything
// it plays, including trailers, extras, theme videos and music, and repeats
// them when a player reconnects or resumes. Trackarr pairs each start with
// its stop, folds repeats and quick resumes into one watch, and keeps only
// films and TV episodes. Pure functions, shared by the server and the tests.

export type Kind = 'film' | 'episode'

// One playback entry from Emby's activity log.
export interface LogEntry {
  id: string
  event: 'start' | 'stop'
  date: string
  userId: string | null
  itemId: string | null
  // Emby's sentence ("kyle is playing …"), used only when the item is gone.
  name: string
}

// What an Emby library item is, as far as Trackarr cares.
export interface ItemInfo {
  id: string
  kind: Kind | 'extra' | 'other'
  title: string
  series: string | null
  season: number | null
  episode: number | null
  year: number | null
  runtimeMinutes: number | null
  // The item whose poster to show: the series for an episode. For an item
  // Emby no longer has, "series:<name>" or "film:<name>" (see describeRemoved).
  posterId: string | null
}

export interface Watch {
  id: string
  userId: string | null
  userName: string
  itemId: string
  kind: Kind
  title: string
  series: string | null
  season: number | null
  episode: number | null
  year: number | null
  runtimeMinutes: number | null
  posterId: string | null
  startedAt: string | null
  stoppedAt: string | null
  minutes: number | null
  // playing: Emby is playing it now. open: started, but Emby never logged a
  // stop (usually a server restart or a dropped player).
  state: 'playing' | 'stopped' | 'open'
  // The item is no longer in Emby, so its details come from the log sentence.
  removed: boolean
}

export interface ActivityLog {
  watches: Watch[]
  people: { id: string; name: string }[]
  // How many plays were left out: trailers and extras, and anything that is
  // neither a film nor an episode (music, live TV, home videos).
  cut: { extras: number; other: number }
  days: number
  from: string
  checkedAt: string
  // Emby's log was longer than Trackarr reads in one go.
  truncated: boolean
}

export interface NowPlaying {
  sessionId: string
  userId: string | null
  userName: string
  itemId: string
  kind: Kind
  title: string
  series: string | null
  season: number | null
  episode: number | null
  year: number | null
  runtimeMinutes: number | null
  posterId: string | null
  positionMinutes: number | null
  paused: boolean
  device: string | null
}

// The fields of an Emby BaseItemDto that Trackarr reads.
export interface EmbyItem {
  Id: string
  Name?: string | null
  Type?: string | null
  ExtraType?: string | null
  SeriesName?: string | null
  SeriesId?: string | null
  SeriesPrimaryImageTag?: string | null
  ParentIndexNumber?: number | null
  IndexNumber?: number | null
  ProductionYear?: number | null
  RunTimeTicks?: number | null
  ImageTags?: Record<string, string> | null
}

export const ALLOWED_DAYS = [7, 14, 30, 90] as const
// Plays shorter than this are hidden unless asked for: a few seconds of a
// film while choosing, or an episode skipped past.
export const SHORT_PLAY_MINUTES = 2
// A stop and a start of the same thing this close together are one watch:
// a pause long enough for the player to report a stop, or a reconnect.
export const RESUME_GAP_MS = 10 * 60 * 1000

// Emby 4.9 logs "playback.start" and "playback.stop"; older servers logged
// separate video and audio types.
const START_TYPES = new Set([
  'playback.start',
  'VideoPlayback',
  'AudioPlayback'
])
const STOP_TYPES = new Set([
  'playback.stop',
  'VideoPlaybackStopped',
  'AudioPlaybackStopped'
])

export function playbackEvent(type: string): LogEntry['event'] | null {
  if (START_TYPES.has(type)) return 'start'
  if (STOP_TYPES.has(type)) return 'stop'
  return null
}

const TICKS_PER_MINUTE = 600_000_000

export function describeItem(item: EmbyItem): ItemInfo {
  const kind: ItemInfo['kind'] =
    item.ExtraType || item.Type === 'Trailer'
      ? 'extra'
      : item.Type === 'Movie'
        ? 'film'
        : item.Type === 'Episode'
          ? 'episode'
          : 'other'
  const ownPoster = item.ImageTags?.Primary ? item.Id : null
  return {
    id: item.Id,
    kind,
    title: item.Name?.trim() || 'Untitled',
    series: kind === 'episode' ? item.SeriesName?.trim() || null : null,
    season: kind === 'episode' ? (item.ParentIndexNumber ?? null) : null,
    episode: kind === 'episode' ? (item.IndexNumber ?? null) : null,
    year: item.ProductionYear ?? null,
    runtimeMinutes:
      item.RunTimeTicks && item.RunTimeTicks > 0
        ? Math.round(item.RunTimeTicks / TICKS_PER_MINUTE)
        : null,
    posterId:
      kind === 'episode' && item.SeriesId && item.SeriesPrimaryImageTag
        ? item.SeriesId
        : ownPoster
  }
}

// Only used for items Emby no longer has. Extras are usually named after
// their film with a suffix, such as "Roofman (2025)-trailer".
const EXTRA_NAME =
  /(?:^|[^a-z])(?:trailers?|teasers?|featurettes?|behind the scenes|deleted scenes?)(?:$|[^a-z])|[-_.]sample(?:$|[^a-z])/i
const SENTENCE =
  /^.*?\b(?:is playing|has finished playing|has stopped playing|stopped playing|started playing)\s+/i
const EPISODE_NAME = /^(.*?)\s+-\s+S(\d+),\s*Ep?(\d+)\s*(?:-\s+(.*))?$/i
// Emby ends each sentence with the device: "… on Apple TV".
const DEVICE = /\s+on\s+((?:(?!\s+on\s).)+)$/i

// The device a log sentence names, or '' when it names none.
export const deviceOf = (sentence: string) =>
  sentence.match(DEVICE)?.[1].trim() ?? ''

// An item that has left the library, described from the log sentence alone.
// Its poster is looked up by name: the series for an episode, else the film.
export function describeRemoved(itemId: string, sentence: string): ItemInfo {
  const text = sentence.replace(SENTENCE, '').replace(DEVICE, '').trim()
  if (!text)
    return {
      id: itemId,
      kind: 'film',
      title: 'Unknown title',
      series: null,
      season: null,
      episode: null,
      year: null,
      runtimeMinutes: null,
      posterId: null
    }
  const base = { id: itemId, year: null, runtimeMinutes: null }
  // Episodes first: a series can have "Trailer" in its name.
  const episode = text.match(EPISODE_NAME)
  if (episode) {
    const series = episode[1].trim()
    return {
      ...base,
      kind: 'episode',
      title: episode[4]?.trim() || `Episode ${Number(episode[3])}`,
      series,
      season: Number(episode[2]),
      episode: Number(episode[3]),
      posterId: `series:${series}`
    }
  }
  if (EXTRA_NAME.test(text))
    return {
      ...base,
      kind: 'extra',
      title: text,
      series: null,
      season: null,
      episode: null,
      posterId: null
    }
  // "Film - Film (2012)" names the film, then its file. A title with a dash
  // of its own ("Mission: Impossible - Fallout") is kept whole.
  const [name, ...rest] = text.split(' - ')
  const title = rest.join(' - ').startsWith(name) ? name.trim() : text
  return {
    ...base,
    kind: 'film',
    title,
    series: null,
    season: null,
    episode: null,
    posterId: `film:${title}`
  }
}

interface Draft {
  id: string
  userId: string | null
  itemId: string
  name: string
  startedAt: number | null
  stoppedAt: number | null
}

const time = (entry: LogEntry) => Date.parse(entry.date)

export function buildWatches({
  entries,
  items,
  users,
  playing = new Set<string>(),
  from
}: {
  entries: LogEntry[]
  // Library details by item ID; missing or null means Emby no longer has it.
  items: Map<string, ItemInfo | null>
  users: Map<string, string>
  // `${userId}:${itemId}` for everything Emby is playing now.
  playing?: Set<string>
  // Watches that ended (or, still open, started) before this are left out.
  from: number
}): Pick<ActivityLog, 'watches' | 'people' | 'cut'> {
  const ordered = entries
    .filter((entry) => entry.itemId && !Number.isNaN(time(entry)))
    .sort((a, b) => time(a) - time(b) || compareIds(a.id, b.id))
  const drafts: Draft[] = []
  const open = new Map<string, Draft>()
  const last = new Map<string, Draft>()
  for (const entry of ordered) {
    // Each device is paired on its own: a film started on the TV, glanced at
    // on a laptop and stopped on the laptop is still playing on the TV.
    const key = `${entry.userId ?? ''}:${entry.itemId}:${deviceOf(entry.name)}`
    const at = time(entry)
    const previous = last.get(key)
    const resumed =
      previous?.stoppedAt != null && at - previous.stoppedAt <= RESUME_GAP_MS
    if (entry.event === 'start') {
      // A second start while already playing is the same watch.
      if (open.has(key)) continue
      if (previous && resumed) {
        previous.stoppedAt = null
        open.set(key, previous)
        continue
      }
      const draft: Draft = {
        id: entry.id,
        userId: entry.userId,
        itemId: entry.itemId!,
        name: entry.name,
        startedAt: at,
        stoppedAt: null
      }
      drafts.push(draft)
      open.set(key, draft)
      continue
    }
    const current = open.get(key)
    if (current) {
      current.stoppedAt = at
      open.delete(key)
      last.set(key, current)
      continue
    }
    // A repeated stop, with no start since the last: Emby logs more as a
    // player pauses or closes. Soon after, it is a pause that ran on; later,
    // nothing was playing, so it is ignored rather than drawn as a watch.
    if (previous) {
      if (resumed) previous.stoppedAt = at
      continue
    }
    // A stop whose start is older than the log we read.
    const draft: Draft = {
      id: entry.id,
      userId: entry.userId,
      itemId: entry.itemId!,
      name: entry.name,
      startedAt: null,
      stoppedAt: at
    }
    drafts.push(draft)
    last.set(key, draft)
  }

  const cut = { extras: 0, other: 0 }
  const watches: Watch[] = []
  for (const draft of drafts) {
    const ended = draft.stoppedAt ?? draft.startedAt!
    if (ended < from) continue
    if (insideAnother(draft, drafts, playing)) continue
    const known = items.get(draft.itemId)
    const info = known ?? describeRemoved(draft.itemId, draft.name)
    if (info.kind === 'extra') {
      cut.extras++
      continue
    }
    if (info.kind === 'other') {
      cut.other++
      continue
    }
    const isPlaying =
      draft.stoppedAt === null &&
      playing.has(`${draft.userId ?? ''}:${draft.itemId}`)
    watches.push({
      id: draft.id,
      userId: draft.userId,
      userName:
        (draft.userId && users.get(draft.userId)) ||
        nameFromSentence(draft.name),
      itemId: draft.itemId,
      kind: info.kind,
      title: info.title,
      series: info.series,
      season: info.season,
      episode: info.episode,
      year: info.year,
      runtimeMinutes: info.runtimeMinutes,
      posterId: info.posterId,
      startedAt: iso(draft.startedAt),
      stoppedAt: iso(draft.stoppedAt),
      minutes:
        draft.startedAt !== null && draft.stoppedAt !== null
          ? Math.round((draft.stoppedAt - draft.startedAt) / 60000)
          : null,
      state:
        draft.stoppedAt !== null ? 'stopped' : isPlaying ? 'playing' : 'open',
      removed: !known
    })
  }
  watches.sort((a, b) => sortTime(b) - sortTime(a) || compareIds(b.id, a.id))

  const people = new Map<string, string>()
  for (const watch of watches) people.set(personKey(watch), watch.userName)
  return {
    watches,
    cut,
    people: [...people]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
}

// A play that falls inside a longer play of the same thing by the same person,
// on another device, is part of that watch: a glance at a second screen.
function insideAnother(draft: Draft, drafts: Draft[], playing: Set<string>) {
  if (draft.startedAt === null || draft.stoppedAt === null) return false
  const length = draft.stoppedAt - draft.startedAt
  return drafts.some((other) => {
    if (
      other === draft ||
      other.userId !== draft.userId ||
      other.itemId !== draft.itemId ||
      other.startedAt === null
    )
      return false
    // Unstopped counts as running only while Emby is playing it now; a
    // missed stop says nothing about how long it played.
    const end =
      other.stoppedAt ??
      (playing.has(`${other.userId ?? ''}:${other.itemId}`) ? Infinity : null)
    return (
      end !== null &&
      other.startedAt <= draft.startedAt! &&
      end >= draft.stoppedAt! &&
      end - other.startedAt > length
    )
  })
}

// Short plays are hidden by default, but only when their length is known.
export const isShort = (watch: Pick<Watch, 'minutes'>) =>
  watch.minutes !== null && watch.minutes < SHORT_PLAY_MINUTES

export const personKey = (watch: Pick<Watch, 'userId' | 'userName'>) =>
  watch.userId ?? `name:${watch.userName}`

export interface LogFilters {
  // A person's key (see personKey), or 'all'.
  person: string
  kind: 'all' | Kind
  query: string
  includeShort: boolean
}

export function filterWatches(watches: Watch[], filters: LogFilters) {
  const query = filters.query.trim().toLowerCase()
  return watches.filter(
    (watch) =>
      (filters.person === 'all' || personKey(watch) === filters.person) &&
      (filters.kind === 'all' || watch.kind === filters.kind) &&
      (filters.includeShort || !isShort(watch)) &&
      (!query ||
        [watch.title, watch.series ?? ''].some((text) =>
          text.toLowerCase().includes(query)
        ))
  )
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString()

const sortTime = (watch: Watch) =>
  Date.parse(watch.startedAt ?? watch.stoppedAt!)

// Emby's log IDs are increasing numbers; compare them as numbers when they are.
function compareIds(a: string, b: string) {
  const [x, y] = [Number(a), Number(b)]
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b)
}

function nameFromSentence(sentence: string) {
  return (
    sentence.match(/^(.*?)\s+(?:is|has|started|stopped)\s/i)?.[1]?.trim() ||
    'Someone'
  )
}

// "S6 E6" for an episode, the year for a film.
export function subtitle(
  item: Pick<ItemInfo, 'kind' | 'season' | 'episode' | 'year'>
) {
  if (item.kind === 'film') return item.year ? String(item.year) : ''
  const parts = [
    item.season !== null ? `S${item.season}` : null,
    item.episode !== null ? `E${item.episode}` : null
  ].filter(Boolean)
  return parts.join(' ')
}
