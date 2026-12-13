import {
  keepPreviousData,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { CircleAlertIcon, RefreshCwIcon, SearchIcon } from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import {
  ALLOWED_DAYS,
  filterWatches,
  isShort,
  SHORT_PLAY_MINUTES,
  type ActivityLog,
  type LogFilters,
  type NowPlaying
} from '../../shared/activity'
import { penFor } from '../../shared/timeline'
import { Timeline } from '@/components/timeline/timeline'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'

const UserMenu = lazy(() =>
  import('@/components/BetterAuthUserMenu').then((m) => ({
    default: m.BetterAuthUserMenu
  }))
)

const defaults: LogFilters = {
  person: 'all',
  kind: 'all',
  query: '',
  includeShort: false
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(path)
  // A session that expired or lost its allowlisting goes back to sign-in.
  if (response.status === 401) {
    window.location.assign('/auth/sign-in?redirectTo=%2F')
    throw new Error('Sign in to use Trackarr.')
  }
  const result = await response.json().catch(() => ({}))
  if (!response.ok)
    throw new Error(result.error || 'The request failed. Try again.')
  return result as T
}

// The now line creeps up the chart as the minutes pass.
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export function Log() {
  const [days, setDays] = useState<number>(ALLOWED_DAYS[0])
  const [filters, setFilters] = useState<LogFilters>(defaults)
  const queryClient = useQueryClient()
  const now = useNow()

  const log = useQuery({
    queryKey: ['activity', days],
    queryFn: () => api<ActivityLog>(`/api/activity?days=${days}`),
    // Keep the current chart on screen while earlier days load.
    placeholderData: keepPreviousData,
    refetchInterval: 60000
  })
  // Polled often while something is playing, so progress moves.
  const live = useQuery({
    queryKey: ['now-playing'],
    queryFn: () =>
      api<{ sessions: NowPlaying[]; checkedAt: string }>('/api/now-playing'),
    refetchInterval: (query) =>
      query.state.data?.sessions.length ? 15000 : 60000
  })
  const playing = live.data?.sessions ?? []
  // When something stops (or starts) playing, the log has a new watch.
  const signature = playing
    .map((s) => `${s.sessionId}:${s.itemId}`)
    .sort()
    .join(',')
  const previous = useRef<string | null>(null)
  useEffect(() => {
    if (previous.current !== null && previous.current !== signature)
      void queryClient.invalidateQueries({ queryKey: ['activity'] })
    previous.current = signature
  }, [signature, queryClient])

  const data = log.data
  const watches = data?.watches ?? []
  const people = data?.people ?? []
  const visible = filterWatches(watches, filters)
  const shortCount = filterWatches(watches, {
    ...filters,
    includeShort: true
  }).filter(isShort).length
  const loading = log.isFetching || live.isFetching
  const nextDays = ALLOWED_DAYS.find((option) => option > days)
  const cut = data ? data.cut.extras + data.cut.other : 0
  // Short plays aren't counted as watches, as they aren't shown by default.
  const watched = watches.filter((watch) => !isShort(watch)).length
  const filtered =
    filters.person !== 'all' || filters.kind !== 'all' || !!filters.query

  function update(next: Partial<LogFilters>) {
    setFilters((old) => ({ ...old, ...next }))
  }
  function refresh() {
    void log.refetch()
    void live.refetch()
  }

  return (
    <main className='mx-auto max-w-[760px] px-4 pb-20 sm:px-8'>
      <header className='flex items-center gap-3 pt-6 pb-5 sm:pt-10'>
        <h1 className='wide mr-auto text-[26px] leading-none font-black tracking-[-0.02em]'>
          Trackarr
        </h1>
        <Button
          variant='ghost'
          size='icon'
          onClick={refresh}
          disabled={loading}
          aria-label='Refresh'
        >
          {loading ? <Spinner /> : <RefreshCwIcon />}
        </Button>
        <Suspense fallback={<span className='size-9' />}>
          <UserMenu />
        </Suspense>
      </header>

      <p
        className='text-muted-foreground max-w-[60ch] text-[15px]'
        aria-live='polite'
      >
        {data ? (
          <>
            {watched} watch{watched === 1 ? '' : 'es'} in the past {data.days}{' '}
            days
            {cut
              ? `. ${cut} trailer${cut === 1 ? '' : 's'}, extra${cut === 1 ? '' : 's'} and other plays left out.`
              : '.'}
          </>
        ) : log.isPending ? (
          <span className='inline-flex items-center gap-2'>
            <Spinner className='size-3.5' />
            Reading Emby’s activity log…
          </span>
        ) : null}
      </p>

      <section
        aria-label='Filters'
        className='border-border mt-5 flex flex-col gap-4 border-y py-4'
      >
        {!!people.length && (
          // The pen key: each person's colour on the chart, and a filter.
          <div
            role='group'
            aria-label='Who'
            className='flex flex-wrap gap-x-1 gap-y-1'
          >
            {people.map((person) => {
              const pressed = filters.person === person.id
              return (
                <button
                  key={person.id}
                  aria-pressed={pressed}
                  onClick={() =>
                    update({ person: pressed ? 'all' : person.id })
                  }
                  className='hover:bg-muted aria-pressed:bg-ink aria-pressed:text-primary-foreground focus-visible:ring-ring inline-flex items-center gap-2 rounded-full py-1 pr-3 pl-2 text-[15px] font-medium outline-none focus-visible:ring-2'
                  style={
                    {
                      '--pen': `var(--pen-${penFor(person.id, people)})`
                    } as CSSProperties
                  }
                >
                  <span
                    aria-hidden='true'
                    className='h-3.5 w-1.5 rounded-full bg-(--pen)'
                  />
                  {person.name}
                </button>
              )
            })}
          </div>
        )}
        <div className='flex flex-wrap items-center gap-x-5 gap-y-3'>
          <div
            role='group'
            aria-label='What was watched'
            className='bg-muted inline-flex rounded-md p-0.5'
          >
            {(
              [
                ['all', 'Everything'],
                ['film', 'Films'],
                ['episode', 'Episodes']
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filters.kind === value}
                onClick={() => update({ kind: value })}
                className='text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground focus-visible:ring-ring rounded-[5px] px-3 py-1 text-sm font-medium outline-none focus-visible:ring-2 aria-pressed:shadow-xs'
              >
                {label}
              </button>
            ))}
          </div>
          <div className='relative min-w-[12rem] flex-1'>
            <Label htmlFor='query' className='sr-only'>
              Find a title
            </Label>
            <SearchIcon
              aria-hidden='true'
              className='text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2'
            />
            <Input
              id='query'
              type='search'
              placeholder='Find a film or series'
              value={filters.query}
              onChange={(e) => update({ query: e.target.value })}
              className='bg-card h-9 pl-8'
            />
          </div>
        </div>
        <div className='flex items-center gap-2'>
          <Checkbox
            id='include-short'
            checked={filters.includeShort}
            onCheckedChange={(value) =>
              update({ includeShort: value === true })
            }
          />
          <Label htmlFor='include-short' className='font-normal'>
            Include plays under {SHORT_PLAY_MINUTES} minutes
            {shortCount ? ` (${shortCount})` : ''}
          </Label>
        </div>
      </section>

      {live.error && (
        <p className='text-destructive mt-4 flex items-start gap-2 text-sm'>
          <CircleAlertIcon className='mt-0.5 size-4 shrink-0' />
          <span>Couldn’t check what’s playing: {live.error.message}</span>
        </p>
      )}
      {log.error && (
        <Alert variant='destructive' className='mt-4'>
          <CircleAlertIcon />
          <AlertDescription>{log.error.message}</AlertDescription>
        </Alert>
      )}

      {data && (
        <section aria-labelledby='timeline-heading' className='mt-8'>
          <h2 id='timeline-heading' className='sr-only'>
            Timeline
          </h2>
          <Timeline
            watches={visible}
            people={people}
            playing={filtered ? [] : playing}
            now={now}
          />
          {!visible.length && (
            <div className='mt-6'>
              <p className='font-semibold'>
                {watches.length
                  ? 'Nothing matches these filters'
                  : `Nothing watched in the past ${data.days} days`}
              </p>
              <p className='text-muted-foreground mt-1 text-sm'>
                {watches.length
                  ? 'Try everyone and everything, or include short plays.'
                  : 'Films and episodes played in Emby show up here.'}
              </p>
              {!!watches.length && (
                <Button
                  variant='outline'
                  className='mt-3'
                  onClick={() => setFilters(defaults)}
                >
                  Show everything
                </Button>
              )}
            </div>
          )}
        </section>
      )}

      {data && (
        <div className='mt-10 flex flex-col items-start gap-3'>
          {nextDays && (
            <Button
              variant='outline'
              disabled={log.isFetching}
              onClick={() => setDays(nextDays)}
            >
              {log.isFetching && log.isPlaceholderData && <Spinner />}
              Show the past {nextDays} days
            </Button>
          )}
          {data.truncated && (
            <p className='text-muted-foreground text-sm'>
              Emby’s log is longer than Trackarr reads at once, so the oldest
              days may be incomplete.
            </p>
          )}
        </div>
      )}

      <footer className='text-muted-foreground mt-12 max-w-[60ch] text-sm'>
        From Emby’s activity log. Only films and TV episodes are drawn:
        trailers, extras, music and live TV are left out, and a pause or
        reconnect counts as one watch. Bars are drawn to scale; quiet time
        between them is cut out.
      </footer>
    </main>
  )
}
