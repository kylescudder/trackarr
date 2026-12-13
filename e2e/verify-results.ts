// Fails a full browser run that passed only because tests went missing, were
// skipped, were interrupted or needed a retry. e2e/run.ts runs it after a full
// run (no Playwright arguments).
//
// Exact, not just a floor: every test Playwright declares for this config
// (`playwright test --list`, per project) must have run exactly once and
// passed. MINIMUM_TESTS stays as a backstop against the whole list shrinking,
// say a project or spec file dropped from the config; raise it when adding
// journeys.
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

// Every test runs in the desktop, mobile and iphone projects, except the
// passkey test (Chromium only) and the keyboard tests (desktop only).
const MINIMUM_TESTS = 100

interface JsonTest {
  projectName: string
  status?: string
  results: { status: string; retry: number }[]
}
interface JsonSuite {
  title: string
  file: string
  specs?: { title: string; tests: JsonTest[] }[]
  suites?: JsonSuite[]
}
interface JsonReport {
  suites: JsonSuite[]
  errors?: { message?: string }[]
  stats?: {
    expected: number
    unexpected: number
    skipped: number
    flaky: number
  }
}

// project › file › describe titles › test title, for every test in a report.
function* tests(
  suites: JsonSuite[],
  path: string[] = []
): Generator<[string, JsonTest]> {
  for (const suite of suites) {
    // Top-level suites are files; their title is the file name.
    const here = path.length ? [...path, suite.title] : [suite.file]
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests)
        yield [[test.projectName, ...here, spec.title].join(' › '), test]
    yield* tests(suite.suites ?? [], here)
  }
}

const problems: string[] = []

const ran = new Map<string, JsonTest>()
let report: JsonReport
try {
  report = JSON.parse(await readFile('state/e2e/results.json', 'utf8'))
} catch {
  console.error(
    'Browser suite is incomplete: state/e2e/results.json is missing'
  )
  process.exit(1)
}
for (const [key, test] of tests(report.suites)) {
  if (ran.has(key)) problems.push(`${key} is declared twice`)
  ran.set(key, test)
}
for (const error of report.errors ?? [])
  problems.push(`run error: ${error.message?.split('\n')[0]}`)

const listed = spawnSync(
  'bunx',
  ['--no-install', 'playwright', 'test', '--list', '--reporter=json'],
  { encoding: 'utf8', maxBuffer: 1 << 26, env: process.env }
)
const declared = new Set<string>()
try {
  const list = JSON.parse(listed.stdout) as JsonReport
  for (const [key] of tests(list.suites)) declared.add(key)
} catch {
  problems.push(
    `could not list the declared tests (playwright exited ${listed.status}): ${listed.stderr.trim().split('\n')[0]}`
  )
}

let passed = 0
const counts: Record<string, number> = {}
for (const [key, test] of ran) {
  const statuses = test.results.map((result) => result.status)
  for (const status of statuses) counts[status] = (counts[status] ?? 0) + 1
  if (!declared.has(key) && declared.size)
    problems.push(`${key} ran but is not declared`)
  if (statuses.length === 1 && statuses[0] === 'passed') passed++
  else if (!statuses.length) problems.push(`${key} did not run`)
  else
    problems.push(
      `${key} ${statuses.length > 1 ? `ran ${statuses.length} times (${statuses.join(', ')})` : statuses[0]}`
    )
}
for (const key of declared)
  if (!ran.has(key))
    problems.push(`${key} is declared but missing from the results`)
if (passed < MINIMUM_TESTS)
  problems.push(`only ${passed} passed, expected at least ${MINIMUM_TESTS}`)

console.log(
  `Browser results: ${passed} passed of ${declared.size} declared (${Object.entries(
    counts
  )
    .map(([status, count]) => `${count} ${status}`)
    .join(', ')})`
)
if (problems.length) {
  console.error(
    `Browser suite is incomplete:\n- ${problems.slice(0, 50).join('\n- ')}`
  )
  process.exit(1)
}
