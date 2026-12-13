// Fails `bun run test` when it passed only because tests went missing: a file
// that stopped loading, tests that were skipped, or a test file in a place no
// runner looks. Raise MINIMUM_TESTS when adding tests.
// Not a test itself (no .test. in the name), so `bun test tests` skips it.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const MINIMUM_TESTS = 83
// The three runs in package.json's "test" script, each writing JUnit XML.
const RUNS = ['tests', 'server', 'client'].map(
  (name) => `state/unit/${name}.xml`
)

const problems: string[] = []
let passed = 0
for (const file of RUNS) {
  let xml: string
  try {
    xml = readFileSync(file, 'utf8')
  } catch {
    problems.push(`${file} is missing`)
    continue
  }
  const totals = xml.match(/<testsuites\b[^>]*>/)?.[0] ?? ''
  const count = (name: string) =>
    Number(totals.match(new RegExp(`\\b${name}="(\\d+)"`))?.[1] ?? NaN)
  const [tests, failures, skipped] = ['tests', 'failures', 'skipped'].map(count)
  if (![tests, failures, skipped].every(Number.isInteger)) {
    problems.push(`${file} has no test totals`)
    continue
  }
  if (failures) problems.push(`${failures} failed in ${file}`)
  if (skipped) problems.push(`${skipped} skipped in ${file}`)
  passed += tests - failures - skipped
}
if (passed < MINIMUM_TESTS)
  problems.push(`only ${passed} passed, expected at least ${MINIMUM_TESTS}`)

// Where each runner looks: `bun test tests` (any depth), `bun test
// ./server/*.test.ts` and `./client/*.test.ts` (top level only), and
// Playwright's e2e/ folder. A test file anywhere else would never run.
const runnable = [
  /^tests\/.+\.test\.tsx?$/,
  // .ts only: package.json runs ./server/*.test.ts and ./client/*.test.ts.
  /^(server|client)\/[^/]+\.test\.ts$/,
  /^e2e\/.+\.spec\.ts$/
]
const listed = spawnSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' }
)
if (listed.status !== 0) problems.push('could not list the repository files')
const testFiles = listed.stdout
  .split('\n')
  .filter((path) => /[._](test|spec)\.[cm]?[jt]sx?$/.test(path))
const stray = testFiles.filter(
  (path) => !runnable.some((pattern) => pattern.test(path))
)
if (stray.length)
  problems.push(
    `test files no runner picks up (move them into tests/, server/, client/ or e2e/): ${stray.join(', ')}`
  )
// And each runner still has something to run, so a renamed folder or a
// changed glob can't quietly empty one.
for (const [folder, pattern] of [
  ['tests/', /^tests\//],
  ['server/', /^server\//],
  ['client/', /^client\//],
  ['e2e/', /^e2e\//]
] as const)
  if (!testFiles.some((path) => pattern.test(path)))
    problems.push(`no test files left in ${folder}`)

console.log(`Unit and database results: ${passed} passed`)
if (problems.length) {
  console.error('Test suite is incomplete: ' + problems.join('; '))
  process.exit(1)
}
