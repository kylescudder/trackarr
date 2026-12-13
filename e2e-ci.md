# Pull request end-to-end check

Every pull request runs the permanent browser suite in the independent `E2E tests`
job in `.github/workflows/ci.yml`. It has no dependency on lint, typechecking or
unit-test jobs. Failures fail the check, and so does a run where any test was
skipped, interrupted, retried or missing against `playwright test --list`
(`e2e/verify-results.ts`), or where Trackarr sent the
fake Emby a request it does not expect (`e2e/serve.ts`). Reports and logs are
retained for seven days on success and failure. Authentication storage state is excluded from uploads.
The repository is public, so its artifacts are too. `e2e/redact.ts` removes the run's
passwords and emailed codes and links from the reports, and `e2e/run.ts` fails the run
if one is still in the reports, test results or traces.

Run locally with Bun 1.4.4:

```sh
HUSKY=0 bun install --frozen-lockfile
bunx --no-install playwright install chromium webkit
bun run test:e2e
```

The Playwright configuration and existing harness define the application servers,
fixtures and disposable data. This check does not deploy or access production.
