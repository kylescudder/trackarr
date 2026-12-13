// Self-contained e2e run: `bun run test:e2e [playwright args]`.
//
// 1. Starts a throwaway Postgres cluster (initdb in a temp dir, free port),
//    unless E2E_DATABASE_URL already names a disposable local database.
// 2. Migrates it and seeds throwaway, verified password users: allowlisted
//    members and an outsider who is not on the allowlist. A few more
//    allowlisted addresses have no account yet, as for a newly invited
//    member. The random credentials exist only in this process and the
//    Playwright child.
// 3. Starts a fake Brevo (e2e/brevo.ts) so sign-in emails can be read by the
//    tests and are never mailed.
// 4. Builds the app, then runs Playwright. playwright.config.ts starts the
//    production server against the throwaway database, beside a fake Emby,
//    each on a free port. A full run then checks that no test failed, was
//    skipped, needed a retry or went missing (e2e/verify-results.ts).
// 5. Stops the cluster and deletes its directory, even on failure.
//
// No production data, accounts or secrets are used.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashPassword } from 'better-auth/crypto'
import postgres from 'postgres'
import playwrightConfig from '../playwright.config'
import { startFakeBrevo } from './brevo'

// Per-repository settings.
const DATABASE_NAME = 'trackarr_e2e'
const MIGRATE = ['bun', 'server/migrate.ts']
const BUILD = ['bun', 'run', 'build']

const run = (command: string[], env: NodeJS.ProcessEnv = process.env) => {
  const result = spawnSync(command[0], command.slice(1), {
    stdio: 'inherit',
    env
  })
  if (result.status !== 0)
    throw new Error(`${command.join(' ')} exited with ${result.status}`)
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

const cleanup: (() => Promise<void> | void)[] = []
async function teardown() {
  for (const step of cleanup.reverse()) {
    try {
      await step()
    } catch (error) {
      console.error('e2e cleanup:', error)
    }
  }
  cleanup.length = 0
}
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => void teardown().then(() => process.exit(130)))

async function throwawayDatabase() {
  const external = process.env.E2E_DATABASE_URL
  if (external) {
    const url = new URL(external)
    if (!['localhost', '127.0.0.1'].includes(url.hostname))
      throw new Error('E2E_DATABASE_URL must be a local disposable database.')
    if (!url.pathname.slice(1).startsWith(DATABASE_NAME))
      throw new Error('Use a disposable e2e database for this app.')
    // CI points at a job-local server; create the throwaway database there.
    const server = postgres(new URL('/postgres', external).href, {
      max: 1,
      connect_timeout: 2,
      onnotice: () => {}
    })
    try {
      const name = url.pathname.slice(1)
      const [exists] =
        await server`SELECT 1 FROM pg_database WHERE datname = ${name}`
      if (!exists) await server.unsafe(`CREATE DATABASE "${name}"`)
    } finally {
      await server.end()
    }
    return external
  }
  if (spawnSync('initdb', ['--version']).status !== 0)
    throw new Error(
      'initdb not found. Install Postgres (brew install postgresql@18) or set E2E_DATABASE_URL to a disposable local database.'
    )
  const dir = await mkdtemp(join(tmpdir(), `${DATABASE_NAME}-`))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  const data = join(dir, 'data')
  const port = await freePort()
  // macOS Postgres refuses to start without a valid locale in the
  // environment; TCP only, because temp-dir socket paths can exceed the limit.
  const pgEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' }
  run(
    [
      'initdb',
      '-D',
      data,
      '-U',
      'postgres',
      '--auth=trust',
      '-E',
      'UTF8',
      '--locale=C',
      '--no-instructions'
    ],
    pgEnv
  )
  run(
    [
      'pg_ctl',
      '-D',
      data,
      '-l',
      join(dir, 'postgres.log'),
      '-o',
      `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`,
      '-w',
      'start'
    ],
    pgEnv
  )
  cleanup.push(() =>
    run(['pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'], pgEnv)
  )
  const admin = postgres(`postgres://postgres@127.0.0.1:${port}/postgres`, {
    max: 1,
    connect_timeout: 2,
    onnotice: () => {}
  })
  await admin.unsafe(`CREATE DATABASE ${DATABASE_NAME}`)
  await admin.end()
  return `postgres://postgres@127.0.0.1:${port}/${DATABASE_NAME}`
}

// Every Playwright project runs the email sign-in tests, each with addresses
// of its own, since each address may be sent one email a minute.
const PROJECTS = (playwrightConfig.projects ?? []).map((p) => p.name!)

async function seedUsers(databaseUrl: string) {
  // The first member is allowlisted and signs in for every test. The
  // outsider is a verified account whose address is not on the allowlist, as
  // after access is removed. The email members sign in by emailed link.
  const users = [
    'E2E Tester',
    'Former Member',
    ...PROJECTS.map((project) => `Email Member ${project}`)
  ].map((name) => ({
    name,
    email: `e2e-${randomUUID()}@example.test`,
    password: randomBytes(24).toString('base64url')
  }))
  const sql = postgres(databaseUrl, {
    max: 1,
    connect_timeout: 2,
    onnotice: () => {}
  })
  try {
    // Reused disposable databases must start a new run's auth budget.
    // Rate limits remain enabled and accumulate normally within the run.
    await sql`TRUNCATE auth_rate_limit, auth_email_limit`
    for (const { name, email, password } of users) {
      const userId = randomUUID()
      await sql`INSERT INTO auth_user (id, name, email, email_verified)
        VALUES (${userId}, ${name}, ${email}, true)`
      await sql`INSERT INTO auth_account (id, account_id, provider_id, user_id, password)
        VALUES (${randomUUID()}, ${userId}, 'credential', ${userId}, ${await hashPassword(password)})`
    }
  } finally {
    await sql.end()
  }
  return users
}

// Every file under a folder, with the contents of zips (traces) and of the
// zip the HTML report embeds in index.html, for checking what CI uploads.
function* filesWithin(dir: string): Generator<[string, Buffer]> {
  if (!existsSync(dir)) return
  const unzipped = (zip: string, file: string) => {
    const result = spawnSync('unzip', ['-p', zip], { maxBuffer: 1 << 30 })
    if (result.error || (result.status ?? 2) > 1)
      throw new Error(`Could not open ${file} to check it for secrets`)
    return result.stdout
  }
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const file = join(dir, name)
    let content: Buffer
    try {
      content = readFileSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EISDIR') continue
      throw error
    }
    yield [file, content]
    if (file.endsWith('.zip')) yield [file, unzipped(file, file)]
    if (file.endsWith('.html'))
      for (const [, data] of content
        .toString('latin1')
        .matchAll(/data:application\/zip;base64,([A-Za-z0-9+/=]+)/g)) {
        const folder = mkdtempSync(join(tmpdir(), 'trackarr-e2e-'))
        const zip = join(folder, 'report.zip')
        try {
          writeFileSync(zip, Buffer.from(data, 'base64'))
          yield [file, unzipped(zip, file)]
        } finally {
          rmSync(folder, { recursive: true, force: true })
        }
      }
  }
}

let exitCode = 1
try {
  const databaseUrl = await throwawayDatabase()
  run(MIGRATE, { ...process.env, DATABASE_URL: databaseUrl })
  const [user, outsider, ...emailMembers] = await seedUsers(databaseUrl)
  // Addresses for the email sign-in tests (e2e/email-sign-in.spec.ts), one
  // set per project. Invited addresses are allowlisted but have no account.
  const invited = () => `e2e-invited-${randomUUID()}@example.test`
  const emailUsers = Object.fromEntries(
    PROJECTS.map((project, index) => [
      project,
      {
        member: emailMembers[index].email,
        invited: invited(),
        undelivered: invited()
      }
    ])
  )
  const brevo = startFakeBrevo({
    port: 0,
    apiKey: randomBytes(16).toString('hex'),
    from: 'e2e@example.test'
  })
  cleanup.push(() => brevo.server.stop(true))
  if (process.env.E2E_SKIP_BUILD !== '1') run(BUILD)

  // e2e/serve.ts runs the production server beside a fake Emby, each on a
  // free port, so parallel checkouts and other local services don't collide.
  const port = await freePort()
  let embyPort = await freePort()
  while (embyPort === port) embyPort = await freePort()
  // localhost, not 127.0.0.1, for the passkey test (see e2e/serve.ts).
  const origin = `http://localhost:${port}`
  const filters = process.argv.slice(2)
  // e2e/serve.ts lists here any request its fake Emby does not expect.
  const unexpectedEmby = 'state/e2e/emby-unexpected.log'
  mkdirSync('state/e2e', { recursive: true })
  rmSync(unexpectedEmby, { force: true })
  const env = {
    ...process.env,
    E2E_EMBY_UNEXPECTED: unexpectedEmby,
    E2E_PORT: String(port),
    E2E_EMBY_PORT: String(embyPort),
    E2E_BASE_URL: origin,
    E2E_DATABASE_URL: databaseUrl,
    E2E_USERNAME: user.email,
    E2E_PASSWORD: user.password,
    E2E_OUTSIDER_USERNAME: outsider.email,
    E2E_OUTSIDER_PASSWORD: outsider.password,
    E2E_BREVO_PORT: String(brevo.server.port),
    E2E_EMAIL_USERS: JSON.stringify(emailUsers),
    // Production server settings for the throwaway environment. Sign-in
    // emails go to the fake Brevo above and are never mailed. Emby is the
    // fake in e2e/serve.ts, so no real watch history is read.
    NODE_ENV: 'test',
    PORT: String(port),
    DATABASE_URL: databaseUrl,
    APP_ORIGIN: origin,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BREVO_API_URL: brevo.url,
    BREVO_API_KEY: brevo.apiKey,
    AUTH_EMAIL_FROM: 'e2e@example.test',
    AUTH_ALLOWED_EMAILS: [
      user.email,
      ...Object.values(emailUsers).flatMap(Object.values)
    ].join(',')
  }
  const child = spawn(
    'bunx',
    ['--no-install', 'playwright', 'test', ...filters],
    { stdio: 'inherit', env }
  )
  exitCode = await new Promise<number>((resolve) =>
    child.on('exit', (code) => resolve(code ?? 1))
  )
  if (existsSync(unexpectedEmby)) {
    console.error(
      'Trackarr made Emby requests the fake does not expect:\n' +
        readFileSync(unexpectedEmby, 'utf8')
    )
    exitCode = 1
  }
  if (brevo.unexpected.length) {
    console.error(
      'Trackarr sent the fake Brevo requests it does not expect:\n' +
        brevo.unexpected.join('\n')
    )
    exitCode = 1
  }
  // CI uploads the reports and test results. e2e/redact.ts keeps the run's
  // secrets out of them; this checks it did. The six-digit codes are left
  // out, as they could match any number, but they are redacted too.
  const secrets = [
    ...[user, outsider, ...emailMembers].map(({ password }) => password),
    env.BETTER_AUTH_SECRET,
    brevo.apiKey,
    ...brevo.sent.flatMap(({ text }) =>
      (text.match(/https?:\/\/\S+/g) ?? []).flatMap(
        (link) => new URL(link).searchParams.get('token') ?? []
      )
    )
  ]
  const leaks = new Set<string>()
  for (const [file, content] of filesWithin('state/e2e'))
    if (secrets.some((secret) => content.includes(secret))) leaks.add(file)
  if (leaks.size) {
    console.error(
      'These test outputs contain a password, key or sign-in link:\n' +
        [...leaks].join('\n')
    )
    exitCode = 1
  }
  // A filtered run is a developer convenience; only a full run must prove
  // that nothing was skipped, retried or silently dropped.
  if (exitCode === 0 && !filters.length)
    exitCode =
      spawnSync('bun', ['e2e/verify-results.ts'], { stdio: 'inherit', env })
        .status ?? 1
} catch (error) {
  // Also after Playwright passed: an unfinished secret check is a failure.
  console.error(error instanceof Error ? error.message : error)
  exitCode = 1
} finally {
  await teardown()
}
process.exit(exitCode)
