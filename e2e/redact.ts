import { readFileSync, writeFileSync } from 'node:fs'
import type {
  FullConfig,
  Reporter,
  Suite,
  TestError,
  TestResult,
  TestStep
} from '@playwright/test/reporter'

// Keeps the run's passwords and emailed codes and links out of what CI
// uploads. Playwright puts every typed value in the step title (`Fill "…"`)
// and every field's value in error-context.md, and the HTML report keeps both.
// Listed first in playwright.config.ts: the HTML and JSON reporters build
// their reports in onEnd, after this one has scrubbed the results. e2e/run.ts
// then checks the reports for any secret left.

const REDACTED = '[redacted]'
const typed = /^(Fill|Type|Insert) ".*"$/s
const text = /^(text\/|application\/json)/

// The fake Brevo's control endpoint (e2e/brevo.ts) lists every email sent.
async function emailedSecrets() {
  const port = process.env.E2E_BREVO_PORT
  if (!port) return []
  const response = await fetch(`http://127.0.0.1:${port}/control`)
  const { messages } = (await response.json()) as {
    messages: { subject: string; text: string }[]
  }
  return messages.flatMap(({ subject, text }) => [
    ...(subject.match(/^\d{6}\b/) ?? []),
    ...(text.match(/https?:\/\/\S+/g) ?? []).flatMap((link) => {
      // Only sign-in links carry a token; the site's own address does not.
      const token = new URL(link).searchParams.get('token')
      return token ? [link, token] : []
    })
  ])
}

export default class RedactSecrets implements Reporter {
  private suite?: Suite

  printsToStdio() {
    return false
  }

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite
  }

  async onEnd() {
    const secrets = [
      process.env.E2E_PASSWORD,
      process.env.E2E_OUTSIDER_PASSWORD,
      process.env.BREVO_API_KEY,
      process.env.BETTER_AUTH_SECRET,
      ...(await emailedSecrets())
    ].filter((secret): secret is string => !!secret)
    const scrub = (value: string) =>
      secrets.reduce((out, secret) => out.replaceAll(secret, REDACTED), value)
    const scrubError = (error: TestError | undefined) => {
      if (!error) return
      for (const key of ['message', 'stack', 'snippet', 'value'] as const)
        if (error[key]) error[key] = scrub(error[key])
    }
    const scrubAttachments = (attachments: TestResult['attachments']) => {
      for (const attachment of attachments) {
        if (!text.test(attachment.contentType)) continue
        if (attachment.body)
          (attachment as { body?: Buffer }).body = Buffer.from(
            scrub(attachment.body.toString('utf8'))
          )
        if (attachment.path) {
          const content = readFileSync(attachment.path, 'utf8')
          const clean = scrub(content)
          if (clean !== content) writeFileSync(attachment.path, clean)
        }
      }
    }
    const scrubSteps = (steps: TestStep[]) => {
      for (const step of steps) {
        // The subtitle (not in the public type) holds a navigation's address.
        const writable = step as { title: string; subtitle?: string }
        writable.title = scrub(step.title).replace(typed, `$1 "${REDACTED}"`)
        if (writable.subtitle) writable.subtitle = scrub(writable.subtitle)
        scrubError(step.error)
        scrubAttachments(step.attachments)
        scrubSteps(step.steps)
      }
    }
    for (const test of this.suite?.allTests() ?? [])
      for (const result of test.results) {
        result.errors.forEach(scrubError)
        scrubError(result.error)
        scrubAttachments(result.attachments)
        scrubSteps(result.steps)
        for (const output of [result.stdout, result.stderr])
          output.forEach((chunk, index) => {
            if (typeof chunk === 'string') output[index] = scrub(chunk)
          })
      }
  }
}
