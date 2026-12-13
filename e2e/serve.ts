import { appendFileSync } from 'node:fs'
import sharp from 'sharp'
// Ports come from e2e/run.ts, which picks free ones.
const appPort = Number(process.env.E2E_PORT)
const embyPort = Number(process.env.E2E_EMBY_PORT)
if (!appPort || !embyPort)
  throw new Error('E2E_PORT and E2E_EMBY_PORT are set by bun run test:e2e.')
// localhost, not 127.0.0.1: WebAuthn refuses IP addresses as relying-party
// IDs, and the passkey test needs one. The server still binds 127.0.0.1.
const origin = `http://localhost:${appPort}`
const KEY = 'fixture-key'
const TICKS_PER_MINUTE = 600_000_000

// As Emby 4.10 does: the activity log names each user by an internal number,
// while /Users, /Sessions and user-scoped item routes use the user's GUID
// (and answer 500 for the number). /Users/{number} resolves to the user.
const ALEX = '0a1b2c3d4e5f60718293a4b5c6d7e8f9'
const ROBIN = '5b6c7d8e9f0a41b2c3d4e5f60718293a'
const users = [
  { Id: ALEX, Name: 'alex' },
  { Id: ROBIN, Name: 'robin' }
]
const logNumbers: Record<string, string> = { '1': ALEX, '2': ROBIN }
// The library, as Emby's /Items answers for it.
const library: Record<string, object> = {
  '10': {
    Id: '10',
    Name: 'Roofman',
    Type: 'Movie',
    ProductionYear: 2025,
    RunTimeTicks: 126 * TICKS_PER_MINUTE,
    ImageTags: { Primary: 'p10' }
  },
  '12': {
    Id: '12',
    Name: 'Natural Born Killers',
    Type: 'Movie',
    ProductionYear: 1994,
    RunTimeTicks: 119 * TICKS_PER_MINUTE,
    ImageTags: { Primary: 'p12' }
  },
  '20': {
    Id: '20',
    Name: 'Judgement',
    Type: 'Episode',
    SeriesName: 'Slow Horses',
    SeriesId: '2',
    SeriesPrimaryImageTag: 'p2',
    ParentIndexNumber: 6,
    IndexNumber: 6,
    RunTimeTicks: 58 * TICKS_PER_MINUTE
  },
  '21': {
    Id: '21',
    Name: 'Hello Goodbye',
    Type: 'Episode',
    SeriesName: 'Slow Horses',
    SeriesId: '2',
    SeriesPrimaryImageTag: 'p2',
    ParentIndexNumber: 6,
    IndexNumber: 5,
    RunTimeTicks: 52 * TICKS_PER_MINUTE
  },
  '30': { Id: '30', Name: 'A Song', Type: 'Audio' }
}
// Local trailers don't come back from a library query, only by their own ID.
const extras: Record<string, object> = {
  '11': { Id: '11', Name: 'Roofman', Type: 'Trailer', ExtraType: 'Trailer' }
}
const posters = new Set(['10', '12', '2'])
// A small JPEG standing in for Emby's resized posters.
const posterJpeg = await sharp({
  create: { width: 250, height: 375, channels: 3, background: '#7a3d14' }
})
  .jpeg()
  .toBuffer()
// A metadata provider's poster, full size, as Emby passes it through from
// Items/RemoteSearch/Image. Trackarr resizes it.
const providerJpeg = await sharp({
  create: { width: 1000, height: 1500, channels: 3, background: '#2a4d6e' }
})
  .jpeg()
  .toBuffer()
// What Emby's metadata providers know, by name, for titles that have left
// the library (Trackarr searches them as Emby's Identify dialog does).
const PROVIDER_IMAGE = 'https://image.tmdb.example/t/p/original/departed.jpg'
const providerResults: Record<string, object[]> = {
  'Movie:The Departed Print': [
    {
      Name: 'The Departed Print',
      ProductionYear: 2006,
      ImageUrl: PROVIDER_IMAGE,
      SearchProviderName: 'TheMovieDb'
    }
  ]
}

// The log, relative to when this fake started, newest first as Emby lists it.
const started = Date.now()
const MINUTE = 60_000
let nextId = 1000
const entry = (
  minutesAgo: number,
  Type: string,
  ItemId: string | undefined,
  UserId: string,
  Name: string
) => ({
  Id: nextId++,
  Name,
  Type,
  ItemId,
  UserId,
  Date: new Date(started - minutesAgo * MINUTE).toISOString(),
  Severity: 'Info'
})
const fullLog = [
  // Ten days ago: only shown once the past 14 days are asked for.
  entry(
    14460,
    'playback.start',
    '21',
    '1',
    'alex is playing Slow Horses - S6, Ep5 - Hello Goodbye'
  ),
  entry(
    14408,
    'playback.stop',
    '21',
    '1',
    'alex has finished playing Slow Horses - S6, Ep5 - Hello Goodbye'
  ),
  // Yesterday: robin watched a film.
  entry(1620, 'AuthenticationSucceeded', undefined, '2', 'robin has signed in'),
  entry(
    1600,
    'playback.start',
    '12',
    '2',
    'robin is playing Natural Born Killers'
  ),
  entry(
    1480,
    'playback.stop',
    '12',
    '2',
    'robin has finished playing Natural Born Killers'
  ),
  // A song: neither a film nor an episode.
  entry(300, 'playback.start', '30', '2', 'robin is playing A Song'),
  entry(297, 'playback.stop', '30', '2', 'robin has finished playing A Song'),
  // A few seconds of a film while choosing: a short play.
  entry(
    181,
    'playback.start',
    '12',
    '1',
    'alex is playing Natural Born Killers'
  ),
  entry(
    180.5,
    'playback.stop',
    '12',
    '1',
    'alex has finished playing Natural Born Killers'
  ),
  // An episode, with a repeated start as players send.
  entry(
    180,
    'playback.start',
    '20',
    '1',
    'alex is playing Slow Horses - S6, Ep6 - Judgement'
  ),
  entry(
    179,
    'playback.start',
    '20',
    '1',
    'alex is playing Slow Horses - S6, Ep6 - Judgement'
  ),
  entry(
    117,
    'playback.stop',
    '20',
    '1',
    'alex has finished playing Slow Horses - S6, Ep6 - Judgement'
  ),
  entry(
    116,
    'SessionEnded',
    undefined,
    '1',
    'alex has disconnected from Living Room'
  ),
  // The trailer before the film, then the film, which is still playing.
  entry(
    60,
    'playback.start',
    '11',
    '1',
    'alex is playing Roofman - Roofman (2025)-trailer'
  ),
  entry(
    58,
    'playback.stop',
    '11',
    '1',
    'alex has finished playing Roofman - Roofman (2025)-trailer'
  ),
  entry(
    57,
    'playback.start',
    '10',
    '1',
    'alex is playing Roofman - Roofman (2025)'
  )
].reverse()
const playingSession = {
  Id: 'session-1',
  UserId: ALEX,
  UserName: 'alex',
  Client: 'Emby Theater',
  DeviceName: 'Living Room',
  NowPlayingItem: library['10'],
  PlayState: { PositionTicks: 50 * TICKS_PER_MINUTE, IsPaused: false }
}
const idleSession = { Id: 'session-2', UserId: ROBIN, UserName: 'robin' }

// 'removed': robin also watched a film that has since left the library, so
// Emby no longer knows its ID and Trackarr describes it from the log sentence.
const removedLog = [
  entry(
    400,
    'playback.start',
    '40',
    '2',
    'robin is playing The Departed Print - The Departed Print (2006)'
  ),
  entry(
    310,
    'playback.stop',
    '40',
    '2',
    'robin has finished playing The Departed Print - The Departed Print (2006)'
  )
].reverse()
// 'long': a busy server, where sign-ins and other housekeeping push the
// playback entries onto later pages of the log.
const housekeeping = Array.from({ length: 700 }, (_, index) =>
  entry(
    20 + index / 100,
    'AuthenticationSucceeded',
    undefined,
    '2',
    'robin has signed in'
  )
)
const logFor = (current: string) =>
  current === 'empty'
    ? []
    : current === 'removed'
      ? [...fullLog, ...removedLog].sort(
          (a, b) => Date.parse(b.Date) - Date.parse(a.Date)
        )
      : current === 'long'
        ? [...housekeeping, ...fullLog]
        : fullLog

// Modes: '' (the log above, Roofman playing), 'idle' (nothing playing),
// 'empty' (nothing in the log), 'removed', 'long' (see above),
// 'unauthorized' and 'failing'.
let mode = ''
let requests: string[] = []

// The fake answers only the calls Trackarr makes, as Emby would: GET, the
// right path and query, always with the key in a header. Anything else is
// refused and written to E2E_EMBY_UNEXPECTED, which fails the run
// (e2e/run.ts), even if the app copes with the refusal.
const unexpectedLog = process.env.E2E_EMBY_UNEXPECTED
function unexpected(request: Request, why: string, status: number) {
  const { pathname, search } = new URL(request.url)
  const line = `${request.method} ${pathname}${search}: ${why}`
  console.error(`[fake Emby] unexpected request, ${line}`)
  if (unexpectedLog) appendFileSync(unexpectedLog, line + '\n')
  return new Response(null, { status })
}
const mock = Bun.serve({
  hostname: '127.0.0.1',
  port: embyPort,
  async fetch(request) {
    const url = new URL(request.url)
    const { pathname, searchParams } = url
    if (pathname === '/control' && request.method === 'POST') {
      mode = (await request.json()).mode || ''
      requests = []
      return Response.json({ ok: true })
    }
    if (pathname === '/control') return Response.json({ mode, requests })
    if (searchParams.has('api_key'))
      return unexpected(request, 'API key in the URL', 400)
    if (request.headers.get('X-Emby-Token') !== KEY)
      return unexpected(request, 'missing or wrong API key', 401)
    if (!pathname.startsWith('/emby/'))
      return unexpected(request, 'outside the configured URL base', 404)
    const route = pathname.slice('/emby'.length)
    // Only the metadata search is a POST, as in Emby's API.
    const search = route.match(/^\/Items\/RemoteSearch\/(Movie|Series)$/)
    if (request.method !== (search ? 'POST' : 'GET'))
      return unexpected(request, `expected ${search ? 'POST' : 'GET'}`, 405)
    requests.push(
      `${request.method === 'GET' ? '' : 'POST '}${route}${url.search}`
    )
    if (mode === 'unauthorized') return new Response(null, { status: 401 })
    if (mode === 'failing') return new Response(null, { status: 500 })

    if (route === '/System/ActivityLog/Entries') {
      const start = Number(searchParams.get('StartIndex'))
      const limit = Number(searchParams.get('Limit'))
      const since = Date.parse(searchParams.get('MinDate') ?? '')
      if (!Number.isInteger(start) || !(limit > 0) || Number.isNaN(since))
        return unexpected(
          request,
          'expected StartIndex, Limit and MinDate',
          400
        )
      const log = logFor(mode).filter((item) => Date.parse(item.Date) >= since)
      return Response.json({
        Items: log.slice(start, start + limit),
        TotalRecordCount: log.length
      })
    }
    if (route === '/Users') return Response.json(users)
    if (route === '/Sessions')
      return Response.json(
        mode === '' ? [playingSession, idleSession] : [idleSession]
      )
    if (route === '/Items') {
      const ids = searchParams.get('Ids')
      if (ids)
        return Response.json({
          Items: ids.split(',').flatMap((id) => library[id] ?? [])
        })
      // A library search by name, for a title that may still be there.
      const term = searchParams.get('SearchTerm')
      const type = searchParams.get('IncludeItemTypes')
      if (
        !term ||
        !['Movie', 'Series'].includes(type ?? '') ||
        searchParams.get('Recursive') !== 'true'
      )
        return unexpected(
          request,
          'expected Ids, or a recursive SearchTerm and IncludeItemTypes',
          400
        )
      return Response.json({
        Items: Object.values(library).filter(
          (item) =>
            (item as { Type: string }).Type === type &&
            (item as { Name: string }).Name.toLowerCase().includes(
              term.toLowerCase()
            )
        )
      })
    }
    if (search) {
      const body = (await request.json().catch(() => null)) as {
        SearchInfo?: { Name?: string }
      } | null
      const name = body?.SearchInfo?.Name
      if (!name || request.headers.get('Content-Type') !== 'application/json')
        return unexpected(request, 'expected a JSON SearchInfo.Name', 400)
      return Response.json(providerResults[`${search[1]}:${name}`] ?? [])
    }
    if (route === '/Items/RemoteSearch/Image') {
      if (
        searchParams.get('ImageUrl') !== PROVIDER_IMAGE ||
        searchParams.get('ProviderName') !== 'TheMovieDb'
      )
        return unexpected(request, 'not an image a search returned', 400)
      return new Response(providerJpeg, {
        headers: { 'Content-Type': 'image/jpeg' }
      })
    }
    const user = route.match(/^\/Users\/(\w+)$/)
    if (user) {
      const found = users.find(
        (candidate) => candidate.Id === (logNumbers[user[1]] ?? user[1])
      )
      return found
        ? Response.json(found)
        : unexpected(request, 'unknown user', 404)
    }
    const single = route.match(/^\/Users\/(\w+)\/Items\/(\w+)$/)
    if (single) {
      if (logNumbers[single[1]])
        return unexpected(
          request,
          'item asked for by log number, not user ID',
          500
        )
      if (!users.some((candidate) => candidate.Id === single[1]))
        return unexpected(request, 'unknown user', 404)
      const item = extras[single[2]] ?? library[single[2]]
      return item ? Response.json(item) : new Response(null, { status: 404 })
    }
    const image = route.match(/^\/Items\/(\w+)\/Images\/Primary$/)
    if (image) {
      if (!['250', '500'].includes(searchParams.get('maxWidth') ?? ''))
        return unexpected(request, 'expected maxWidth 250 or 500', 400)
      return posters.has(image[1])
        ? new Response(posterJpeg, {
            headers: { 'Content-Type': 'image/jpeg' }
          })
        : new Response(null, { status: 404 })
    }
    return unexpected(request, 'not an endpoint Trackarr uses', 404)
  }
})
const child = Bun.spawn(['bun', 'server/production.ts'], {
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(appPort),
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    EMBY_URL: `http://127.0.0.1:${embyPort}/emby`,
    EMBY_API_KEY: KEY
  },
  stdout: 'inherit',
  stderr: 'inherit'
})
process.on('SIGTERM', () => {
  child.kill()
  void mock.stop()
  process.exit(0)
})
process.on('SIGINT', () => {
  child.kill()
  void mock.stop()
  process.exit(0)
})
await child.exited
await mock.stop()

export {}
