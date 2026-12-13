import { afterAll, beforeEach, expect, test } from 'bun:test'
import sharp from 'sharp'
import {
  activity,
  ApiError,
  clearCaches,
  isItemId,
  isPosterId,
  nowPlaying,
  poster
} from '../server/emby'

// A local stand-in for Emby, answering only what Trackarr asks for, the way
// Emby 4.10 does: the activity log names users by an internal number ("1"),
// while /Users, /Sessions and user-scoped item routes use the user's GUID and
// answer 500 for the number.
const KEY = 'fixture-emby-key'
const KYLE = '0a1b2c3d4e5f60718293a4b5c6d7e8f9'
const users: Record<string, { Id: string; Name: string }> = {
  '1': { Id: KYLE, Name: 'kyle' },
  [KYLE]: { Id: KYLE, Name: 'kyle' }
}
const MINUTE = 60_000
const NOW = Date.now()
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * MINUTE).toISOString()

let log: object[] = []
let sessions: object[] = []
let status = 200
let imageType = 'image/jpeg'
let requests: URL[] = []
let searches: { type: string; body: unknown }[] = []
const library: Record<string, object> = {
  '10': {
    Id: '10',
    Name: 'Roofman',
    Type: 'Movie',
    ImageTags: { Primary: 'p' }
  },
  '20': {
    Id: '20',
    Name: 'Judgement',
    Type: 'Episode',
    SeriesName: 'Slow Horses',
    SeriesId: '2',
    SeriesPrimaryImageTag: 's',
    ParentIndexNumber: 6,
    IndexNumber: 6
  }
}
// Series and films, as a library search by name finds them.
const titles = [
  { Id: '2', Name: 'Slow Horses', Type: 'Series', ImageTags: { Primary: 's' } },
  { Id: '3', Name: 'Tires II', Type: 'Series', ImageTags: { Primary: 't' } }
]
// What Emby's metadata providers know, as its Identify dialog shows them.
const TVDB = 'https://artworks.thetvdb.com/banners/v4/series/446718/p.jpg'
const providers: Record<string, object[]> = {
  Series: [
    { Name: 'Tires', ImageUrl: TVDB, SearchProviderName: 'TheTVDB' },
    {
      Name: 'Fires',
      ImageUrl: 'https://artworks.thetvdb.com/fires.jpg',
      SearchProviderName: 'TheTVDB'
    },
    {
      Name: 'Bare',
      ImageUrl:
        'https://artworks.thetvdb.com/banners/images/missing/series.jpg',
      SearchProviderName: 'TheTVDB'
    }
  ],
  Movie: [
    {
      Name: 'Cosmópolis!',
      ImageUrl: 'https://image.tmdb.org/t/p/original/c.jpg',
      SearchProviderName: 'TheMovieDb'
    }
  ]
}
// A provider's full-size poster, as Emby relays it.
const original = await sharp({
  create: { width: 680, height: 1000, channels: 3, background: '#335' }
})
  .png()
  .toBuffer()

// Not returned by a library query, only when asked for directly.
const extras: Record<string, object> = {
  '11': { Id: '11', Name: 'Roofman', Type: 'Trailer' }
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    requests.push(url)
    if (request.headers.get('X-Emby-Token') !== KEY)
      return new Response(null, { status: 401 })
    if (status !== 200) return new Response(null, { status })
    const path = url.pathname.replace(/^\/emby/, '')
    if (path === '/System/ActivityLog/Entries') {
      const start = Number(url.searchParams.get('StartIndex'))
      const limit = Number(url.searchParams.get('Limit'))
      return Response.json({
        Items: log.slice(start, start + limit),
        TotalRecordCount: log.length
      })
    }
    if (path === '/Users') return Response.json([users[KYLE]])
    const user = path.match(/^\/Users\/(\w+)$/)
    if (user)
      return users[user[1]]
        ? Response.json(users[user[1]])
        : new Response(null, { status: 404 })
    if (path === '/Sessions') return Response.json(sessions)
    const search = path.match(/^\/Items\/RemoteSearch\/(Series|Movie)$/)
    if (search && request.method === 'POST') {
      const body = await request.json()
      searches.push({ type: search[1], body })
      return Response.json(providers[search[1]])
    }
    if (path === '/Items/RemoteSearch/Image')
      return url.searchParams.get('ProviderName') &&
        url.searchParams.get('ImageUrl')?.startsWith('https://')
        ? new Response(original, { headers: { 'Content-Type': 'image/png' } })
        : new Response(null, { status: 400 })
    if (path === '/Items' && url.searchParams.has('SearchTerm'))
      return Response.json({
        Items: titles.filter(
          (title) =>
            url.searchParams.get('IncludeItemTypes') === title.Type &&
            title.Name.toLowerCase().includes(
              url.searchParams.get('SearchTerm')!.toLowerCase()
            )
        )
      })
    if (path === '/Items')
      return Response.json({
        Items: (url.searchParams.get('Ids') ?? '')
          .split(',')
          .flatMap((id) => library[id] ?? [])
      })
    const single = path.match(/^\/Users\/(\w+)\/Items\/(\w+)$/)
    if (single && single[1] !== KYLE) return new Response(null, { status: 500 })
    if (single)
      return extras[single[2]]
        ? Response.json(extras[single[2]])
        : new Response(null, { status: 404 })
    const image = path.match(/^\/Items\/(\w+)\/Images\/Primary$/)
    if (image)
      return ['10', '2'].includes(image[1])
        ? new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'Content-Type': imageType }
          })
        : new Response(null, { status: 404 })
    return new Response(null, { status: 404 })
  }
})

beforeEach(() => {
  process.env.EMBY_URL = `${server.url.origin}/emby`
  process.env.EMBY_API_KEY = KEY
  log = []
  sessions = []
  status = 200
  imageType = 'image/jpeg'
  requests = []
  searches = []
  clearCaches()
})

afterAll(() => {
  void server.stop(true)
  delete process.env.EMBY_URL
  delete process.env.EMBY_API_KEY
})

const entry = (
  Id: number,
  Type: string,
  ItemId: string | undefined,
  minutesAgo: number
) => ({
  Id,
  Name: 'kyle is playing Roofman',
  Type,
  ItemId,
  UserId: '1',
  Date: at(minutesAgo),
  Severity: 'Info'
})

test('the key goes in a header, never the URL, and the URL base is kept', async () => {
  await nowPlaying()
  expect(requests).toHaveLength(1)
  expect(requests[0].pathname).toBe('/emby/Sessions')
  expect(requests[0].search).not.toContain(KEY)
})

test('the log is read page by page, playback only, without repeats', async () => {
  // 1,200 entries: mostly sign-ins, with one film and one trailer.
  log = Array.from({ length: 1200 }, (_, index) =>
    entry(5000 - index, 'AuthenticationSucceeded', undefined, index / 10)
  )
  log.splice(0, 0, entry(9004, 'playback.stop', '10', 1))
  log.splice(600, 0, entry(9003, 'playback.start', '10', 100))
  // A repeat across a page boundary, as when new entries arrive mid-read.
  log.splice(1000, 0, entry(9003, 'playback.start', '10', 100))
  log.splice(1100, 0, entry(9002, 'playback.stop', '11', 102))
  log.splice(1101, 0, entry(9001, 'playback.start', '11', 104))
  const result = await activity(7, NOW)
  const pages = requests.filter((url) =>
    url.pathname.endsWith('/ActivityLog/Entries')
  )
  expect(pages.map((url) => url.searchParams.get('StartIndex'))).toEqual([
    '0',
    '500',
    '1000'
  ])
  expect(Date.parse(pages[0].searchParams.get('MinDate')!)).toBeLessThanOrEqual(
    NOW - 8 * 24 * 60 * MINUTE
  )
  expect(result.watches).toHaveLength(1)
  expect(result.watches[0]).toMatchObject({
    title: 'Roofman',
    minutes: 99,
    userName: 'kyle'
  })
  // The trailer was not in the library query, so it was asked for directly.
  expect(
    requests.some((url) => url.pathname === `/emby/Users/${KYLE}/Items/11`)
  ).toBe(true)
  expect(result.cut).toEqual({ extras: 1, other: 0 })
  expect(result.truncated).toBe(false)
})

test('library details are remembered between reads', async () => {
  log = [
    entry(2, 'playback.stop', '10', 1),
    entry(1, 'playback.start', '10', 60)
  ]
  await activity(7, NOW)
  requests = []
  await activity(7, NOW)
  expect(requests.some((url) => url.pathname === '/emby/Items')).toBe(false)
})

test('what is playing leaves out trailers and reports progress', async () => {
  sessions = [
    { Id: 'a', UserId: KYLE, UserName: 'kyle' },
    {
      Id: 'b',
      UserId: KYLE,
      UserName: 'kyle',
      DeviceName: 'Living Room',
      NowPlayingItem: { ...library['20'], RunTimeTicks: 58 * 600_000_000 },
      PlayState: { PositionTicks: 34.5 * 600_000_000, IsPaused: true }
    },
    {
      Id: 'c',
      UserId: KYLE,
      UserName: 'kyle',
      NowPlayingItem: extras['11']
    }
  ]
  expect(await nowPlaying()).toEqual([
    {
      sessionId: 'b',
      userId: KYLE,
      userName: 'kyle',
      itemId: '20',
      kind: 'episode',
      title: 'Judgement',
      series: 'Slow Horses',
      season: 6,
      episode: 6,
      year: null,
      runtimeMinutes: 58,
      posterId: '2',
      positionMinutes: 34,
      paused: true,
      device: 'Living Room'
    }
  ])
})

test('a playing session marks its open watch as playing', async () => {
  log = [entry(1, 'playback.start', '10', 30)]
  sessions = [
    { Id: 's', UserId: KYLE, UserName: 'kyle', NowPlayingItem: library['10'] }
  ]
  expect((await activity(7, NOW)).watches[0].state).toBe('playing')
})

test("the log's user numbers are matched to Emby's user IDs", async () => {
  const episode = 'Slow Horses - S6, Ep6 - Judgement Day on Apple TV'
  log = [
    {
      ...entry(1, 'playback.start', '43', 200),
      Name: `kyle is playing ${episode}`
    },
    {
      ...entry(2, 'playback.stop', '43', 140),
      Name: `kyle has finished playing ${episode}`
    },
    entry(3, 'playback.start', '10', 30)
  ]
  sessions = [
    { Id: 's', UserId: KYLE, UserName: 'kyle', NowPlayingItem: library['10'] }
  ]
  const { watches, people } = await activity(7, NOW)
  expect(people).toEqual([{ id: KYLE, name: 'kyle' }])
  // Matched to the session, so it is playing, not "no stop recorded".
  expect(watches[0]).toMatchObject({
    itemId: '10',
    userId: KYLE,
    state: 'playing'
  })
  // An item Emby has removed is asked for as the real user (404, not 500)
  // and described from the log sentence.
  expect(watches[1]).toMatchObject({
    itemId: '43',
    userId: KYLE,
    removed: true,
    series: 'Slow Horses',
    title: 'Judgement Day',
    posterId: 'series:Slow Horses'
  })
  expect(requests.map((url) => url.pathname)).toContain(
    `/emby/Users/${KYLE}/Items/43`
  )
  // The number is looked up once, then remembered.
  await activity(7, NOW)
  expect(
    requests.filter((url) => url.pathname === '/emby/Users/1')
  ).toHaveLength(1)
})

test('Emby errors become readable messages without the key', async () => {
  status = 401
  const rejected = await nowPlaying().catch((error: ApiError) => error)
  expect(rejected).toBeInstanceOf(ApiError)
  expect((rejected as ApiError).message).toContain('EMBY_API_KEY')
  status = 500
  expect(
    ((await nowPlaying().catch((error) => error)) as ApiError).message
  ).toContain('HTTP 500')
  process.env.EMBY_API_KEY = 'wrong'
  status = 200
  expect(
    ((await nowPlaying().catch((error) => error)) as ApiError).message
  ).not.toContain('wrong')
  process.env.EMBY_URL = 'http://127.0.0.1:9'
  expect(
    ((await nowPlaying().catch((error) => error)) as ApiError).message
  ).toContain('Could not reach Emby')
})

test('posters pass through only as images', async () => {
  const response = await poster('10', 250)
  expect(response.headers.get('Content-Type')).toBe('image/jpeg')
  expect(response.headers.get('Cache-Control')).toBe('private, max-age=86400')
  expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe(
    'same-origin'
  )
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3])
  )
  const asked = requests.at(-1)!
  expect(asked.searchParams.get('maxWidth')).toBe('250')
  imageType = 'text/html'
  expect(
    ((await poster('10', 500).catch((error) => error)) as ApiError).status
  ).toBe(502)
  expect(
    ((await poster('99', 500).catch((error) => error)) as ApiError).status
  ).toBe(404)
})

test("a removed episode's series poster comes from the library when it is there", async () => {
  const response = await poster('series:Slow Horses', 250)
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3])
  )
  expect(requests.at(-1)!.pathname).toBe('/emby/Items/2/Images/Primary')
  // Found in the library, so the providers are not asked.
  expect(searches).toEqual([])
})

test("otherwise its poster is found by name with Emby's Identify search", async () => {
  // "Tires II" is in the library, but only an exact name counts.
  const response = await poster('series:Tires', 250)
  expect(searches).toEqual([
    { type: 'Series', body: { SearchInfo: { Name: 'Tires' } } }
  ])
  const relayed = requests.at(-1)!
  expect(relayed.pathname).toBe('/emby/Items/RemoteSearch/Image')
  expect(relayed.searchParams.get('ImageUrl')).toBe(TVDB)
  expect(relayed.searchParams.get('ProviderName')).toBe('TheTVDB')
  // Resized from the provider's full-size image.
  expect(response.headers.get('Content-Type')).toBe('image/jpeg')
  expect(response.headers.get('Cache-Control')).toBe('private, max-age=86400')
  const { width, format } = await sharp(
    new Uint8Array(await response.arrayBuffer())
  ).metadata()
  expect([width, format]).toEqual([250, 'jpeg'])
  // What was found is remembered: the next poster skips the search.
  await poster('series:Tires', 500)
  expect(searches).toHaveLength(1)
  // Films are searched as films, matched despite accents and punctuation.
  await poster('film:Cosmopolis', 250)
  expect(searches.at(-1)!.type).toBe('Movie')
})

test('a title the providers have no artwork or no exact match for has no poster', async () => {
  for (const id of ['series:Bare', 'series:Tire', 'film:Unknown'])
    expect(
      ((await poster(id, 250).catch((error) => error)) as ApiError).status
    ).toBe(404)
  // Not found is remembered too.
  const asked = searches.length
  await poster('series:Bare', 250).catch(() => {})
  expect(searches).toHaveLength(asked)
})

test('only plain item IDs, or a kind and a name, are accepted as posters', () => {
  expect(isPosterId('series:Slow Horses')).toBe(true)
  expect(isPosterId('film:Face/Off')).toBe(true)
  for (const bad of [
    'series:',
    'show:Slow Horses',
    'film:a\nb',
    `film:${'a'.repeat(201)}`,
    '../System/Info'
  ])
    expect(isPosterId(bad)).toBe(false)
})

test('only plain item IDs are accepted', () => {
  expect(isItemId('123456')).toBe(true)
  expect(isItemId('f2a5b1c0d3e44f5a8b6c7d8e9f001122')).toBe(true)
  for (const bad of ['', '../System/Info', '1/Images', '1?x=1', 'a'.repeat(65)])
    expect(isItemId(bad)).toBe(false)
})
