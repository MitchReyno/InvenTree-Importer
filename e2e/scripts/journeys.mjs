import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Runs `playwright test` with this script's arguments, then fails the run when the fixture did not
// stop cleanly: Playwright exits 0 whatever its web server's shutdown does. See e2e/README.md.

const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const scratch = mkdtempSync(join(tmpdir(), 'e2e-journeys-'))
const report = join(scratch, 'fixture-stop')
const playwright = spawn(process.execPath, [cli, 'test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, E2E_STOP_REPORT: report },
})
// Ctrl-C reaches Playwright from the terminal already; a second SIGINT would make it exit at once.
process.on('SIGINT', () => {})
for (const signal of ['SIGTERM', 'SIGHUP']) {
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
if (stop !== undefined && stop !== 'stopped 0') {
  console.error(
    `e2e journeys: the fixture did not stop cleanly (${stop === 'started' ? 'it never finished stopping' : stop}); see its [WebServer] output above`,
  )
  process.exit(1)
}
