import { expect, test } from 'bun:test'
import {
  buildWatches,
  describeItem,
  describeRemoved,
  filterWatches,
  playbackEvent,
  subtitle,
  type ItemInfo,
  type LogEntry,
  type LogFilters
} from '../shared/activity'

const NOW = Date.parse('2026-12-12T20:00:00Z')
const at = (time: string) => `2026-12-12T${time}:00Z`
let nextId = 1
const play = (
  event: LogEntry['event'],
  time: string,
  itemId: string,
  userId: string | null = 'u1',
  name = 'kyle is playing something'
): LogEntry => ({
  id: String(nextId++),
  event,
  date: at(time),
  userId,
  itemId,
  name
})

const film = describeItem({
  Id: 'film',
  Name: 'Roofman',
  Type: 'Movie',
  ProductionYear: 2025,
  RunTimeTicks: 126 * 600_000_000,
  ImageTags: { Primary: 'p' }
})
const episode = describeItem({
  Id: 'ep',
  Name: 'Judgement',
  Type: 'Episode',
  SeriesName: 'Slow Horses',
  SeriesId: 'series',
  SeriesPrimaryImageTag: 's',
  ParentIndexNumber: 6,
  IndexNumber: 6,
  RunTimeTicks: 58 * 600_000_000,
  ImageTags: { Primary: 'e' }
})
const trailer = describeItem({
  Id: 'trailer',
  Name: 'Roofman',
  Type: 'Trailer'
})
const featurette = describeItem({
  Id: 'featurette',
  Name: 'Making Roofman',
  Type: 'Video',
  ExtraType: 'BehindTheScenes'
})
const song = describeItem({ Id: 'song', Name: 'Song', Type: 'Audio' })
const items = new Map<string, ItemInfo | null>(
  [film, episode, trailer, featurette, song].map((item) => [item.id, item])
)
const users = new Map([
  ['u1', 'kyle'],
  ['u2', 'sam']
])
const build = (entries: LogEntry[], playing?: Set<string>) =>
  buildWatches({
    // Emby lists its log newest first.
    entries: [...entries].reverse(),
    items,
    users,
    playing,
    from: NOW - 7 * 86_400_000
  })

test('Emby playback types are recognised, including older servers', () => {
  expect(playbackEvent('playback.start')).toBe('start')
  expect(playbackEvent('playback.stop')).toBe('stop')
  expect(playbackEvent('VideoPlayback')).toBe('start')
  expect(playbackEvent('VideoPlaybackStopped')).toBe('stop')
  expect(playbackEvent('AuthenticationSucceeded')).toBeNull()
  expect(playbackEvent('SessionEnded')).toBeNull()
})

test('library items are classified, and episodes use their series poster', () => {
  expect(film).toMatchObject({
    kind: 'film',
    year: 2025,
    runtimeMinutes: 126,
    posterId: 'film'
  })
  expect(episode).toMatchObject({
    kind: 'episode',
    series: 'Slow Horses',
    season: 6,
    episode: 6,
    posterId: 'series'
  })
  expect(trailer.kind).toBe('extra')
  expect(featurette.kind).toBe('extra')
  expect(song.kind).toBe('other')
  expect(describeItem({ Id: 'x', Type: 'Movie' }).posterId).toBeNull()
})

test('a start and its stop become one watch, and trailers are cut', () => {
  // The evening in the screenshot: a trailer, then the film.
  const { watches, cut, people } = build([
    play('start', '18:40', 'trailer'),
    play('stop', '18:42', 'trailer'),
    play('start', '18:46', 'film'),
    play('stop', '20:52', 'film')
  ])
  expect(cut).toEqual({ extras: 1, other: 0 })
  expect(watches).toHaveLength(1)
  expect(watches[0]).toMatchObject({
    title: 'Roofman',
    kind: 'film',
    userName: 'kyle',
    startedAt: at('18:46').replace(':00Z', ':00.000Z'),
    stoppedAt: at('20:52').replace(':00Z', ':00.000Z'),
    minutes: 126,
    state: 'stopped',
    removed: false
  })
  expect(people).toEqual([{ id: 'u1', name: 'kyle' }])
})

test('extras, music and other non-film plays are counted but never listed', () => {
  const { watches, cut } = build([
    play('start', '10:00', 'featurette'),
    play('stop', '10:05', 'featurette'),
    play('start', '10:06', 'song'),
    play('stop', '10:09', 'song')
  ])
  expect(watches).toEqual([])
  expect(cut).toEqual({ extras: 1, other: 1 })
})

test('repeated starts and stops, and a quick resume, fold into one watch', () => {
  const { watches } = build([
    play('start', '17:34', 'ep'),
    play('start', '17:35', 'ep'),
    play('stop', '17:50', 'ep'),
    play('stop', '17:50', 'ep'),
    // Back within ten minutes: the same sitting.
    play('start', '17:58', 'ep'),
    play('stop', '18:37', 'ep')
  ])
  expect(watches).toHaveLength(1)
  expect(watches[0]).toMatchObject({ minutes: 63, state: 'stopped' })
})

test('coming back to something much later is a separate watch', () => {
  const { watches } = build([
    play('start', '12:00', 'film'),
    play('stop', '13:00', 'film'),
    play('start', '19:00', 'film'),
    play('stop', '20:00', 'film')
  ])
  expect(watches.map((w) => w.minutes)).toEqual([60, 60])
  // Newest first.
  expect(watches[0].startedAt).toBe(new Date(at('19:00')).toISOString())
})

test('each device is paired on its own, and a second screen folds into the watch', () => {
  // Emby's log for a film started on the TV, glanced at on a laptop.
  const on = (device: string, event: LogEntry['event'], time: string) =>
    play(
      event,
      time,
      'film',
      'u1',
      `kyle ${event === 'start' ? 'is playing' : 'has finished playing'} Roofman on ${device}`
    )
  const tv = (from: string, to: string) =>
    build([
      on('Apple TV', 'start', '18:46'),
      on('Apple TV', 'stop', '18:46'),
      on('Chromium macOS', 'start', from),
      on('Apple TV', 'start', '18:48'),
      on('Chromium macOS', 'stop', to),
      on('Apple TV', 'stop', '20:47')
    ]).watches.map((w) => [w.startedAt, w.stoppedAt, w.minutes])
  const iso = (time: string) => new Date(at(time)).toISOString()
  // One watch, as long as the TV played, however long the glance.
  expect(tv('18:47', '18:49')).toEqual([[iso('18:46'), iso('20:47'), 121]])
  expect(tv('19:00', '19:30')).toEqual([[iso('18:46'), iso('20:47'), 121]])
  // Watching on through the laptop after the TV stopped is its own watch.
  expect(tv('20:00', '21:30')).toHaveLength(2)
})

test('a watch with a missed stop never swallows a later watch', () => {
  // The TV never logged its stop; days later the laptop played it through.
  const entries = [
    play('start', '09:00', 'film', 'u1', 'kyle is playing Roofman on Apple TV'),
    play('start', '18:00', 'film', 'u1', 'kyle is playing Roofman on Laptop'),
    play(
      'stop',
      '20:00',
      'film',
      'u1',
      'kyle has finished playing Roofman on Laptop'
    )
  ]
  const listed = (playing?: Set<string>) =>
    build(entries, playing).watches.map((w) => [w.state, w.minutes])
  expect(listed()).toEqual([
    ['stopped', 120],
    ['open', null]
  ])
  // Unless Emby is playing it now, when the laptop was the second screen.
  expect(listed(new Set(['u1:film']))).toEqual([['playing', null]])
})

test('pausing for a while and coming back is still one watch', () => {
  const iso = (time: string) => new Date(at(time)).toISOString()
  // An evening of Roofman with three long pauses.
  const { watches } = build([
    play('start', '17:50', 'film'),
    play('stop', '18:40', 'film'),
    play('start', '19:30', 'film'),
    play('stop', '19:50', 'film'),
    play('start', '20:20', 'film'),
    play('stop', '20:40', 'film'),
    play('start', '21:20', 'film'),
    play('stop', '21:50', 'film')
  ])
  expect(watches).toHaveLength(1)
  expect(watches[0]).toMatchObject({
    startedAt: iso('17:50'),
    stoppedAt: iso('21:50'),
    minutes: 240,
    state: 'stopped'
  })
  // Back and still playing: the watch is playing.
  const resumed = build(
    [
      play('start', '17:50', 'film'),
      play('stop', '18:40', 'film'),
      play('start', '19:30', 'film')
    ],
    new Set(['u1:film'])
  ).watches
  expect(resumed.map((w) => [w.startedAt, w.state])).toEqual([
    [iso('17:50'), 'playing']
  ])
})

test("a pause's stops logged under another device or item join the watch", () => {
  const iso = (time: string) => new Date(at(time)).toISOString()
  // The start on the TV never logged its stop; each pause logged a stop
  // that has no start of its own, under another name for the film.
  const stop = (time: string, itemId: string, device: string) =>
    play(
      'stop',
      time,
      itemId,
      'u1',
      `kyle has finished playing Roofman on ${device}`
    )
  const { watches } = build([
    play('start', '17:50', 'film', 'u1', 'kyle is playing Roofman on Apple TV'),
    stop('19:14', 'gone-1', 'Apple TV'),
    stop('20:24', 'gone-2', 'Apple TV'),
    stop('20:54', 'film', 'Living Room'),
    stop('21:44', 'gone-3', 'Apple TV')
  ])
  expect(watches.map((w) => [w.title, w.startedAt, w.stoppedAt])).toEqual([
    ['Roofman', iso('17:50'), iso('21:44')]
  ])
  expect(watches[0].removed).toBe(false)
  // While Emby still plays the start, a stray stop never ends the watch.
  const stray = build(
    [
      play(
        'start',
        '17:50',
        'film',
        'u1',
        'kyle is playing Roofman on Apple TV'
      ),
      stop('19:14', 'gone-1', 'Apple TV')
    ],
    new Set(['u1:film'])
  ).watches
  expect(stray.map((w) => w.state)).toEqual(['stopped', 'playing'])
})

test('playing something again after finishing it is a rewatch', () => {
  // Roofman runs 126 minutes.
  const { watches } = build([
    play('start', '12:00', 'film'),
    play('stop', '14:06', 'film'),
    play('start', '14:30', 'film'),
    play('stop', '16:36', 'film')
  ])
  expect(watches.map((w) => w.minutes)).toEqual([126, 126])
})

test('a pause never joins a different episode or person', () => {
  const other = describeItem({
    Id: 'ep7',
    Name: 'Scars',
    Type: 'Episode',
    SeriesName: 'Slow Horses',
    ParentIndexNumber: 6,
    IndexNumber: 7,
    RunTimeTicks: 58 * 600_000_000
  })
  const { watches } = buildWatches({
    entries: [
      play('start', '19:00', 'ep'),
      play('stop', '19:20', 'ep'),
      play('start', '19:40', 'ep7'),
      play('stop', '20:30', 'ep7'),
      play('start', '20:40', 'ep', 'u2'),
      play('stop', '21:00', 'ep', 'u2')
    ].reverse(),
    items: new Map([...items, ['ep7', other]]),
    users,
    from: 0
  })
  expect(watches).toHaveLength(3)
})

test('two people watching the same thing are two watches', () => {
  const { watches, people } = build([
    play('start', '12:00', 'film', 'u1'),
    play('start', '12:01', 'film', 'u2'),
    play('stop', '14:00', 'film', 'u2'),
    play('stop', '14:01', 'film', 'u1')
  ])
  expect(watches.map((w) => w.userName).sort()).toEqual(['kyle', 'sam'])
  expect(people.map((p) => p.name)).toEqual(['kyle', 'sam'])
})

test('an unstopped play is playing only if Emby is playing it now', () => {
  const entries = [play('start', '19:30', 'ep')]
  expect(build(entries).watches[0].state).toBe('open')
  expect(build(entries, new Set(['u1:ep'])).watches[0].state).toBe('playing')
  expect(build(entries, new Set(['u2:ep'])).watches[0].state).toBe('open')
})

test('stops logged at each pause, with no start on resume, extend the watch', () => {
  const iso = (time: string) => new Date(at(time)).toISOString()
  // As Emby logged a film on an Apple TV: one start, then a stop at each
  // pause until the end, 2 h 46 min later.
  const { watches } = build([
    play('start', '18:58', 'film'),
    play('stop', '18:59', 'film'),
    play('stop', '19:14', 'film'),
    play('stop', '20:24', 'film'),
    play('stop', '20:54', 'film'),
    play('stop', '21:04', 'film')
  ])
  expect(watches).toHaveLength(1)
  expect(watches[0]).toMatchObject({
    startedAt: iso('18:58'),
    stoppedAt: iso('21:04'),
    minutes: 126,
    state: 'stopped'
  })
})

test('stops long after a watch never become a watch of their own', () => {
  // The next morning, or after it could have played through, nothing was
  // playing: the app closed.
  const { watches } = buildWatches({
    entries: [
      play('start', '09:00', 'ep'),
      play('stop', '09:20', 'ep'),
      play('stop', '11:30', 'ep'),
      play('start', '12:00', 'film'),
      play('stop', '14:06', 'film'),
      play('stop', '14:30', 'film'),
      play('start', '15:00', 'ep', 'u2'),
      play('stop', '15:10', 'ep', 'u2'),
      play('stop', '16:00', 'ep', 'u2'),
      play('stop', '17:50', 'ep', 'u2'),
      play('stop', '19:00', 'ep', 'u2')
    ].reverse(),
    items,
    users,
    from: 0
  })
  expect(watches.map((w) => [w.itemId, w.userId, w.minutes])).toEqual([
    // Slow Horses runs 58 minutes: 2 h 58 min is as long as it can go.
    ['ep', 'u2', 170],
    ['film', 'u1', 126],
    ['ep', 'u1', 20]
  ])
})

test('people without a user ID are kept apart by name', () => {
  // Emby omitted the user: one person starting something never cuts short
  // another's watch.
  const by = (
    who: string,
    event: LogEntry['event'],
    time: string,
    itemId: string
  ) =>
    play(
      event,
      time,
      itemId,
      null,
      `${who} ${event === 'start' ? 'is playing' : 'has finished playing'} something on Apple TV`
    )
  const { watches } = build([
    by('kyle', 'start', '18:00', 'film'),
    by('kyle', 'stop', '18:10', 'film'),
    by('sam', 'start', '18:20', 'ep'),
    by('sam', 'stop', '19:00', 'ep'),
    by('kyle', 'stop', '19:30', 'film')
  ])
  expect(watches.map((w) => [w.userName, w.minutes])).toEqual([
    ['sam', 40],
    ['kyle', 90]
  ])
})

test('a stop whose start is older than the log still lists the watch', () => {
  const { watches } = build([play('stop', '09:00', 'film')])
  expect(watches[0]).toMatchObject({
    startedAt: null,
    minutes: null,
    state: 'stopped'
  })
})

test('watches that ended before the window are left out', () => {
  const { watches } = buildWatches({
    entries: [
      play('start', '08:00', 'film'),
      play('stop', '09:00', 'film'),
      play('start', '10:00', 'ep'),
      play('stop', '11:00', 'ep')
    ],
    items,
    users,
    from: Date.parse(at('10:30'))
  })
  expect(watches.map((w) => w.itemId)).toEqual(['ep'])
})

test('items Emby no longer has are described from the log sentence', () => {
  const { watches, cut } = buildWatches({
    entries: [
      play(
        'start',
        '17:34',
        'gone-trailer',
        'u1',
        'kyle is playing Natural Born Killers - Trailer of the film'
      ),
      play(
        'stop',
        '17:35',
        'gone-trailer',
        'u1',
        'kyle has finished playing Natural Born Killers - Trailer of the film'
      ),
      play(
        'start',
        '18:00',
        'gone-film',
        'u1',
        'kyle is playing Silver Linings Playbook - Silver Linings Playbook (2012)'
      ),
      play(
        'stop',
        '20:00',
        'gone-film',
        'u1',
        'kyle has finished playing Silver Linings Playbook - Silver Linings Playbook (2012)'
      ),
      play(
        'start',
        '20:10',
        'gone-ep',
        'u9',
        'alex is playing Slow Horses - S6, Ep6 - Judgement'
      ),
      play(
        'stop',
        '21:00',
        'gone-ep',
        'u9',
        'alex has finished playing Slow Horses - S6, Ep6 - Judgement'
      )
    ],
    items: new Map(),
    users,
    from: 0
  })
  expect(cut.extras).toBe(1)
  expect(watches.map((w) => [w.kind, w.title, w.series, w.userName])).toEqual([
    ['episode', 'Judgement', 'Slow Horses', 'alex'],
    ['film', 'Silver Linings Playbook', null, 'kyle']
  ])
  expect(watches.every((w) => w.removed)).toBe(true)
})

test('removed items drop the device and name the poster to look up', () => {
  expect(
    describeRemoved(
      'x',
      'kyle is playing Slow Horses - S6, Ep3 - Resurrection on Apple TV'
    )
  ).toMatchObject({
    kind: 'episode',
    series: 'Slow Horses',
    title: 'Resurrection',
    posterId: 'series:Slow Horses'
  })
  expect(
    describeRemoved(
      'x',
      'kyle has finished playing Murder on the Orient Express on Chromium macOS'
    )
  ).toMatchObject({
    kind: 'film',
    title: 'Murder on the Orient Express',
    posterId: 'film:Murder on the Orient Express'
  })
  // A film's own dash is kept; "Film - Film (2012)" is the film and its file.
  expect(
    describeRemoved(
      'x',
      'kyle is playing Mission: Impossible - Fallout on iPhone'
    ).title
  ).toBe('Mission: Impossible - Fallout')
  expect(
    describeRemoved('x', 'kyle is playing Trainspotting - Trainspotting (1996)')
      .title
  ).toBe('Trainspotting')
  expect(describeRemoved('x', 'kyle is playing ').posterId).toBeNull()
})

test('removed items are matched as extras by their usual suffixes', () => {
  for (const name of [
    'kyle is playing Roofman - Roofman (2025)-trailer',
    'kyle is playing Dune - Teaser 2',
    'kyle is playing Heat - Behind the Scenes',
    'kyle is playing Alien - Deleted Scene 3',
    'kyle is playing Up - Featurette',
    'kyle is playing Heat - Heat (1995)-sample'
  ])
    expect(describeRemoved('x', name).kind).toBe('extra')
  for (const name of [
    'kyle is playing Trainspotting - Trainspotting (1996)',
    'kyle is playing The Sample Man',
    'kyle is playing Trailer Park Boys - S1, Ep1 - Take Your Little Gun'
  ])
    expect(describeRemoved('x', name).kind).not.toBe('extra')
})

test('filters choose a person, a kind, short plays and a title', () => {
  const { watches } = build([
    play('start', '10:00', 'film', 'u1'),
    play('stop', '10:01', 'film', 'u1'),
    play('start', '12:00', 'ep', 'u2'),
    play('stop', '13:00', 'ep', 'u2'),
    play('start', '14:00', 'film', 'u1'),
    play('stop', '16:00', 'film', 'u1')
  ])
  const base: LogFilters = {
    person: 'all',
    kind: 'all',
    query: '',
    includeShort: false
  }
  const titles = (filters: Partial<LogFilters>) =>
    filterWatches(watches, { ...base, ...filters }).map(
      (w) => `${w.title}:${w.minutes}`
    )
  expect(titles({})).toEqual(['Roofman:120', 'Judgement:60'])
  expect(titles({ includeShort: true })).toEqual([
    'Roofman:120',
    'Judgement:60',
    'Roofman:1'
  ])
  expect(titles({ person: 'u2' })).toEqual(['Judgement:60'])
  expect(titles({ kind: 'film' })).toEqual(['Roofman:120'])
  expect(titles({ query: 'slow' })).toEqual(['Judgement:60'])
  expect(titles({ query: '  ROOF ' })).toEqual(['Roofman:120'])
})

test('subtitles show season and episode, or the year', () => {
  expect(subtitle(episode)).toBe('S6 E6')
  expect(subtitle(film)).toBe('2025')
  expect(subtitle({ ...film, year: null })).toBe('')
})
