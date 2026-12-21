# Trackarr

A clean watch history for the Forge arr stack: what everyone watched in Emby,
paired start to finish, without the trailers, extras and repeated log lines.
Public hostname: **trackarr.thescudders.org**, for allowlisted members signed
in with Better Auth.

## Development

Use Bun 1.4.4. Install the committed dependencies with
`bun install --frozen-lockfile`. This also installs the pre-commit hook.

Copy `.env.example` to `.env` and fill in the values; see
[Runtime configuration](#runtime-configuration). Start a disposable Postgres
for local work:

```sh
docker run -d --name trackarr-db -e POSTGRES_HOST_AUTH_METHOD=trust -p 5432:5432 postgres:18-alpine
docker exec trackarr-db createdb -U postgres trackarr
bun run db:migrate
bun run dev
```

Open **http://127.0.0.1:3212** and sign in with an address on
`AUTH_ALLOWED_EMAILS`. All application pages, including Profile and unknown
URLs, redirect signed-out visitors to the app's sign-in screen before
rendering. The activity, now-playing and poster APIs require an allowlisted
session too. Authentication and recovery endpoints and `/api/health` remain
reachable without a session. The Emby API key stays on the server.

## Checks

See [CONTRIBUTING.md](CONTRIBUTING.md). In short:

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test       # needs TEST_DATABASE_URL pointing at a disposable Postgres
bun run build
bun run test:e2e   # provisions its own throwaway Postgres and member
```

`test` runs `scripts/bun-suite.ts`: the unit and database tests in three Bun
runs (`tests/`, `server/` and `client/`), each writing a JUnit report. It
fails if any test failed or was skipped, if a report is missing, if a file ran
a different number of tests than the script declares for it (update the count
when adding or removing tests), or if a test file sits where no suite looks.

`test:e2e` starts a throwaway Postgres (or uses `E2E_DATABASE_URL`), seeds a
verified member with a random password, then runs Playwright against the
production build and a fake Emby, each on a free port. Sign-in emails go to a
fake Brevo (`e2e/brevo.ts`, through `BREVO_API_URL`), so the tests sign in
with emailed codes and links without mailing anyone. It never contacts a real
Emby or Brevo. A full run (no Playwright arguments) then checks the results
against `playwright test --list` (`e2e/verify-results.ts`): every declared test
in every project must have run exactly once and passed, with no skips, retries
or interruptions, and at least `MINIMUM_TESTS` (raise it when adding
journeys). Lint refuses `.only`, `.skip`, `.todo`, `.fixme`, `skipIf` and
`todoIf` in test files.

Specs import `test` from `e2e/fixtures.ts` (lint enforces it). Its `auto`
fixture puts the fake Emby back on its default log and Brevo back to sending
before and after every test, and checks that each test starts clean. The
browsers run in a fixed time zone where it is mid-afternoon
(`playwright.config.ts`), so checks that depend on how much of today has
passed always run. `e2e/a11y.spec.ts` runs axe's WCAG 2.1 A and AA rules on
every page, and checks that nothing is wider than the screen, in every
project.

Playwright records every typed value and field in its reports, which CI
uploads. `e2e/redact.ts` replaces the run's passwords and emailed codes and
links with `[redacted]`, and the run fails if any is still in the reports,
test results or traces. Traces can't be redacted, so tests that type a secret
turn them off (`test.use({ trace: 'off' })`).

The fake Emby (`e2e/serve.ts`) answers only the calls Trackarr makes, with
the method, path and query Emby expects and the key in the `X-Emby-Token`
header. Any other request fails the run, even if every test passed. Its log
is modelled on a real evening: an episode, a few seconds of a film, a
trailer before a film that is still playing, and a song. Tests can switch it
to an idle, empty, long (several pages) or failing log, or one with a film
that has left the library.

CI's `Check` job also builds the production image and starts it with
`scripts/smoke-image.sh`: migrations run from the image, then the app must
run as a non-root user, answer `/api/health` with the build's revision, keep
signed-out visitors out, and pass Docker's `HEALTHCHECK`. Run it locally with
an image and a disposable Postgres the containers can reach on the host
network.

Each journey runs in three projects: desktop and phone-sized Chromium, and
`iphone`, which is WebKit (Safari's engine) with an iPhone 15's screen, touch
and user agent. Install both browsers once with
`bunx playwright install chromium webkit`. WebKit is close to iOS Safari but
is not Safari on an iPhone.

## Database

Drizzle owns the schema (`src/server/schema.ts`): Better Auth's `auth_*`
tables and `user_profile` for profile photos. Watch history is not stored;
it is read from Emby on each request. Generate migrations with
`bun run db:generate` and commit them; never edit an applied migration.
Migrations are additive. Dropping a column takes two releases: stop using it,
then drop it.

The app connects with postgres.js v4. When PostgreSQL refuses a connection
because there are too many connections (`53300`), v4 retries until
`connect_timeout` has passed instead of failing at once. Every client here (the
app in `src/server/db.ts`, migrations, tests and the e2e harness) sets
`connect_timeout: 2`, so a refused connection fails in about 3 seconds rather
than leaving pages waiting.

## Deployment

Trackarr runs as a service in the udms Compose stack on Forge
(`kylescudder/docker-compose`, `udms/compose/udms/trackarr.yml`), on the
`udms_default` network next to Emby. It is not a deploy-core app.

Merging to `main` runs CI, then publishes a multi-platform image to
`ghcr.io/kylescudder/trackarr` tagged `main` and `sha-<commit>`. To roll out a
release, run this on Forge from `udms/`:

```sh
docker --context colima compose pull trackarr trackarr-migrate
docker --context colima compose up -d trackarr
```

Roll back by pinning `TRACKARR_IMAGE_TAG` to a previous `sha-<commit>` tag. The
`forge-udms` Cloudflare Tunnel routes `trackarr.thescudders.org` to
`trackarr:3212`; the container publishes no host port. Better Auth is the only
gate. Like Listarr, Trackarr keeps a database of its own (`trackarr`, with
owner and runtime roles) on the existing `sortarr-db` Postgres, and a
`trackarr-migrate` one-shot applies migrations with the owner role before the
app starts.

## What counts as a watch

Emby's activity log records a "playback.start" and a "playback.stop" entry
for everything it plays, including trailers before a film, extras, theme
videos and music, and repeats them when a player reconnects. Trackarr reads
the log (`/System/ActivityLog/Entries`) and:

- keeps only playback entries, and only films and TV episodes. Trailers and
  extras (anything Emby marks with an extra type), music, live TV and home
  videos are counted and left out;
- pairs each start with its stop for the same person and title, folding a
  repeated start or stop, and a stop followed by a start within 10 minutes,
  into one watch;
- treats a stop with no start since the last stop as more of the same watch.
  Emby's Apple TV and iPhone apps log a stop at every pause and no start on
  resume, so the watch runs on to that stop, if it comes within 2 hours of
  the last one and the person hasn't started anything else since. A paused
  app also logs stray stops later, so these are ignored after that;
- joins the same film or episode played again by the same person within 2
  hours of a stop into one watch with a pause in it, on whatever device,
  unless the first play reached 90% of the runtime (then it is a rewatch).
  Either way, a watch never spans more than its runtime plus 2 hours;
- hides plays under 2 minutes unless asked for;
- marks a watch with no stop as playing now if Emby's sessions say so, and
  otherwise as "no stop recorded" (usually an Emby restart or a dropped
  player).

A watch's length is the time from its start to its stop, pauses included.
Library details (title, series, episode, runtime, poster) come from Emby and
are cached in memory for 30 minutes. An item that has since left the library
is described from the log sentence and marked "no longer in Emby". Posters
are fetched from Emby by the server, so the key never reaches the browser.

## The timeline

The page draws the watches the way a chart recorder would. Time runs up the
page with now at the top, marked by a red line that says what is playing.
Each watch is a bar as tall as it played (1.5 px a minute, at least 36 px),
in its person's pen colour, and the pen key doubles as the person filter.
Watches that overlap sit side by side. Quiet spells over 30 minutes are cut
out and marked with a break, so an evening's viewing stays together. A faded
bar end means Emby didn't record that end of the watch. The time-scale
layout lives in `shared/timeline.ts`.

The timeline shows the past 7 days, and 14, 30 or 90 on request. It refreshes
every minute; what is playing now refreshes every 15 seconds while something
plays. Every member sees every Emby user's history: the allowlist is the
privacy boundary.

## Sign-in

Better Auth with password, email code, magic link and passkey, as in the other
house apps. There is no sign-up: an address on `AUTH_ALLOWED_EMAILS` gets an
account the first time it signs in by email code or magic link, and can set a
password later from Profile. The allowlist is checked on every request, so
removing an address revokes access immediately. Everything except
`/api/health` and the sign-in pages requires a signed-in member.

Any address gets the same answer when it asks for a sign-in email, whether or
not it is allowlisted, so the forms never reveal who is allowed in. The
exception is when Brevo refuses the email: a member is told it could not be
sent and can ask again straight away, while an outsider still gets the usual
answer, so during a Brevo outage the forms do show who is allowlisted.

## Runtime configuration

| Variable                 | Required | Purpose                                                                                |
| ------------------------ | -------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`           | yes      | Postgres connection for the runtime role                                               |
| `APP_ORIGIN`             | yes      | Public https origin: `https://trackarr.thescudders.org`                                |
| `BETTER_AUTH_URL`        | yes      | Must equal `APP_ORIGIN`                                                                |
| `BETTER_AUTH_SECRET`     | yes      | 32+ random characters, stable across releases                                          |
| `BREVO_API_KEY`          | yes      | Transactional email                                                                    |
| `BREVO_API_URL`          | no       | Brevo API base; defaults to `https://api.brevo.com/v3`. Leave unset outside tests      |
| `AUTH_EMAIL_FROM`        | yes      | `trackarr@kylescudder.co.uk`                                                           |
| `AUTH_EMAIL_DAILY_LIMIT` | yes      | `40`                                                                                   |
| `AUTH_ALLOWED_EMAILS`    | yes      | Comma-separated addresses that may sign in                                             |
| `EMBY_URL`               | yes      | Emby base URL, including any URL base. `http://emby:8096` on Forge                     |
| `EMBY_API_KEY`           | yes      | From Emby → Settings → Advanced → API Keys. Sent only in the `X-Emby-Token` header     |
| `HOST`                   | no       | Bind address: `127.0.0.1` by default, `0.0.0.0` in the image                           |
| `PORT`                   | no       | `3212`                                                                                 |
| `TRACKARR_REVISION`      | no       | Set by the image build. Reported by `/api/health` and the `X-Trackarr-Revision` header |

Errors name a missing variable, never its value. Never commit `.env`.
