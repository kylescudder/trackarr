// Runs the Bun test suites (`bun run test`) and fails if any test failed, was
// skipped or went missing. A run that passes because a file was renamed,
// moved, emptied or stopped loading must not look green, so:
//
// - every test file Bun or Playwright would pick up must belong to a suite;
// - each suite writes a JUnit report, and a missing or unreadable one fails;
// - each file must run exactly the number of tests declared for it below
//   (update the count when adding or removing tests), and the suite at least
//   its minimum.
//
//   bun scripts/bun-suite.ts              every suite
//   bun scripts/bun-suite.ts server       one or more suites by name
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'

const SUITES: Record<
  string,
  { paths: string[]; files: Record<string, number>; minimum: number }
> = {
  // Pure logic: Emby parsing, watches, the timeline's layout, formatting.
  tests: {
    paths: ['tests'],
    files: {
      'tests/activity.test.ts': 24,
      'tests/emby.test.ts': 13,
      'tests/env.test.ts': 4,
      'tests/format.test.ts': 4,
      'tests/timeline.test.ts': 9
    },
    minimum: 48
  },
  // Against TEST_DATABASE_URL: migrations, roles, auth and the API routes.
  server: {
    paths: [
      './server/auth-email.test.ts',
      './server/database.test.ts',
      './server/env.test.ts'
    ],
    files: {
      'server/auth-email.test.ts': 1,
      'server/database.test.ts': 23,
      'server/env.test.ts': 10
    },
    minimum: 34
  },
  // The sign-in components on happy-dom.
  client: {
    paths: ['./client/safe-path.test.ts', './client/sign-in.test.ts'],
    files: {
      'client/safe-path.test.ts': 1,
      'client/sign-in.test.ts': 11
    },
    minimum: 12
  }
}
// Run by Playwright (bun run test:e2e), not by Bun.
const ELSEWHERE = /^e2e\/[^/]+\.spec\.ts$/

const names = process.argv.slice(2)
const unknown = names.filter((name) => !SUITES[name])
if (unknown.length) {
  console.error(
    `Usage: bun scripts/bun-suite.ts [${Object.keys(SUITES).join('|')}]...\nUnknown suite: ${unknown.join(', ')}`
  )
  process.exit(2)
}

const problems: string[] = []

// Bun finds *.test, *_test, *.spec and *_spec files wherever it is pointed;
// git lists tracked and new, unignored files.
const listed = spawnSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' }
)
if (listed.status !== 0) problems.push('could not list the repository files')
const owned = new Set(
  Object.values(SUITES).flatMap((suite) => Object.keys(suite.files))
)
const testFiles = listed.stdout
  .split('\n')
  .filter((path) => /[._](test|spec)\.[cm]?[jt]sx?$/.test(path))
for (const file of testFiles)
  if (!owned.has(file) && !ELSEWHERE.test(file))
    problems.push(
      `${file} is not in any suite in scripts/bun-suite.ts, so it never runs`
    )
for (const file of owned)
  if (!testFiles.includes(file))
    problems.push(`${file} is listed in scripts/bun-suite.ts but missing`)
if (!testFiles.some((file) => ELSEWHERE.test(file)))
  problems.push('no Playwright specs left in e2e/')

mkdirSync('state/unit', { recursive: true })
let total = 0
for (const name of names.length ? names : Object.keys(SUITES)) {
  const { paths, files, minimum } = SUITES[name]
  const report = `state/unit/${name}.xml`
  rmSync(report, { force: true })
  const run = spawnSync(
    'bun',
    ['test', ...paths, '--reporter=junit', `--reporter-outfile=${report}`],
    { stdio: 'inherit' }
  )
  // Bun can exit 0 without writing the report, so a missing report is a
  // failure of its own.
  if (!existsSync(report)) {
    problems.push(
      `${name}: no results were written (bun exited ${run.status ?? run.signal})`
    )
    continue
  }
  const xml = readFileSync(report, 'utf8')
  const attribute = (tag: string, key: string) =>
    Number(tag.match(new RegExp(`\\b${key}="(\\d+)"`))?.[1] ?? NaN)
  const totals = xml.match(/<testsuites\b[^>]*>/)?.[0] ?? ''
  const [tests, failed, skipped] = ['tests', 'failures', 'skipped'].map((key) =>
    attribute(totals, key)
  )
  if (![tests, failed, skipped].every(Number.isInteger)) {
    problems.push(`${name}: the results could not be read`)
    continue
  }
  const passed = tests - failed - skipped
  total += passed
  console.log(
    `${name}: ${passed} passed, ${failed} failed, ${skipped} skipped (minimum ${minimum})`
  )
  if (failed) problems.push(`${name}: ${failed} failed`)
  if (skipped) problems.push(`${name}: ${skipped} skipped`)
  if (passed < minimum)
    problems.push(
      `${name}: only ${passed} passed, expected at least ${minimum}`
    )
  if (run.status !== 0)
    problems.push(`${name}: bun test exited ${run.status ?? run.signal}`)

  // Declared against ran, file by file.
  const ran = new Map<string, number>()
  for (const [tag, file] of xml.matchAll(
    /<testsuite\b[^>]*\bfile="([^"]+)"[^>]*>/g
  ))
    ran.set(file.replace(/^\.\//, ''), attribute(tag, 'tests'))
  for (const [file, declared] of Object.entries(files)) {
    const count = ran.get(file)
    if (count === undefined) problems.push(`${file}: did not run`)
    else if (count !== declared)
      problems.push(
        `${file}: ran ${count} tests, declared ${declared} (update scripts/bun-suite.ts if that is intended)`
      )
  }
  for (const file of ran.keys())
    if (!(file in files))
      problems.push(`${file}: ran in ${name} but is not declared there`)
}

console.log(`Unit and database results: ${total} passed`)
if (problems.length) {
  console.error(`\nTest suite incomplete:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
