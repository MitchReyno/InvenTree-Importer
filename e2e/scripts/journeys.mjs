import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Runs `playwright test` with this script's arguments, then fails the run unless the fixture
// stopped cleanly and exited: Playwright exits 0 whatever its web server's shutdown does, and
// kills a server that outlives its shutdown timeout. See e2e/README.md.

const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const scratch = mkdtempSync(join(tmpdir(), 'e2e-journeys-'))
const report = join(scratch, 'fixture-stop')
const playwright = spawn(process.execPath, [cli, 'test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, E2E_STOP_REPORT: report },
})
// Playwright ignores a second SIGINT within a second, so one the terminal also sent it is harmless.
// TODO(#785): a Ctrl-C while the fixture stops can make Playwright kill it before its database drop.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => playwright.kill(signal))
}

const [code, signal] = await new Promise((resolve) =>
  playwright.on('exit', (...outcome) => resolve(outcome)),
)
const stop = existsSync(report) ? readFileSync(report, 'utf8').trim().split('\n').at(-1) : undefined
rmSync(scratch, { recursive: true, force: true })
if (signal || code !== 0) {
  process.exit(code ?? 1)
}
// No report: no journey ran, so the fixture never started (as for `--list`).
if (stop !== undefined && stop !== 'exited 0') {
  console.error(
    `e2e journeys: the fixture did not stop cleanly (${ending(stop)}); see its [WebServer] output above`,
  )
  process.exit(1)
}

function ending(last) {
  if (last === 'started') {
    return 'it never finished stopping'
  }
  if (last.startsWith('stopped')) {
    return `it was killed after it ${last}`
  }
  return `it ${last}`
}
