// Fails a full browser run that passed only because tests went missing,
// were skipped or needed a retry. Raise MINIMUM_TESTS when adding journeys.
import { readFile } from 'node:fs/promises'

// Every test runs in the desktop, mobile and iphone projects, except the
// passkey test, which runs in Chromium only.
const MINIMUM_TESTS = 67
const { stats } = JSON.parse(
  await readFile('state/e2e/results.json', 'utf8')
) as {
  stats: {
    expected: number
    unexpected: number
    skipped: number
    flaky: number
  }
}
const problems = [
  stats.unexpected && `${stats.unexpected} failed`,
  stats.skipped && `${stats.skipped} skipped`,
  stats.flaky && `${stats.flaky} flaky`,
  stats.expected < MINIMUM_TESTS &&
    `only ${stats.expected} passed, expected at least ${MINIMUM_TESTS}`
].filter(Boolean)
console.log(
  `Browser results: ${stats.expected} passed, ${stats.unexpected} failed, ${stats.skipped} skipped, ${stats.flaky} flaky`
)
if (problems.length) {
  console.error('Browser suite is incomplete: ' + problems.join(', '))
  process.exit(1)
}
