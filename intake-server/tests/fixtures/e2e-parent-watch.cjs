'use strict'

// Loaded by the end-to-end fixture's web and runner children. Playwright stops the fixture with
// SIGKILL to its process group when a graceful stop is abandoned; those children run in their own
// groups, so they watch the fixture and stop themselves when it is gone.

const parent = Number(process.env.E2E_FIXTURE_PID)
if (Number.isInteger(parent) && parent >= 2) {
  const watch = setInterval(() => {
    if (process.ppid !== parent) {
      // Once: the web process drains on the first SIGTERM and dies on a second.
      clearInterval(watch)
      process.kill(process.pid, 'SIGTERM')
    }
  }, 100)
  watch.unref()
}
