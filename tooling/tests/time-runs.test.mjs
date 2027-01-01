import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parseRun, timeRuns } = require('../test-budgets/time-runs.cjs')

const SCRIPT = fileURLToPath(new URL('../test-budgets/time-runs.cjs', import.meta.url))
const NODE = JSON.stringify(process.execPath)

test('a run splits at its first equals sign, so the command may contain one', () => {
  assert.deepEqual(parseRun('contracts test:unit=FOO=1 pnpm test:unit'), {
    gate: 'contracts test:unit',
    command: 'FOO=1 pnpm test:unit',
  })
  for (const bad of ['no-equals', '=command', 'gate=']) {
    assert.throws(() => parseRun(bad), /expected <gate>=<command>/)
  }
})

test('each run is timed whole, and a failing command is named', () => {
  const { elapsed, failed } = timeRuns(
    [
      { gate: 'slow', command: `${NODE} -e "setTimeout(() => {}, 300)"` },
      { gate: 'fails', command: `${NODE} -e "process.exit(3)"` },
      { gate: 'passes', command: `${NODE} -e ""` },
    ],
    { stdio: 'ignore' },
  )
  assert.deepEqual(Object.keys(elapsed), ['slow', 'fails', 'passes'])
  assert.ok(elapsed.slow >= 0.3, `slow took ${elapsed.slow} s`)
  assert.deepEqual(failed, ['fails'])
})

test('a gate named twice is refused before its second run', () => {
  assert.throws(
    () =>
      timeRuns(
        [
          { gate: 'same', command: `${NODE} -e ""` },
          { gate: 'same', command: `${NODE} -e ""` },
        ],
        { stdio: 'ignore' },
      ),
    /gate same is named twice/,
  )
})

test('the command writes every time and fails when a run fails', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'time-runs-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const passing = join(directory, 'passing.json')
  const ok = spawnSync(process.execPath, [SCRIPT, passing, `a=${NODE} -e ""`], { stdio: 'ignore' })
  assert.equal(ok.status, 0)
  const passed = JSON.parse(readFileSync(passing, 'utf8'))
  assert.deepEqual([Object.keys(passed.elapsed), passed.failed], [['a'], []])

  const failing = join(directory, 'failing.json')
  const bad = spawnSync(
    process.execPath,
    [SCRIPT, failing, `a=${NODE} -e ""`, `b=${NODE} -e "process.exit(1)"`],
    { encoding: 'utf8' },
  )
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /time-runs: b failed/)
  const written = JSON.parse(readFileSync(failing, 'utf8'))
  assert.deepEqual([Object.keys(written.elapsed), written.failed], [['a', 'b'], ['b']])

  const usage = spawnSync(process.execPath, [SCRIPT, failing], { encoding: 'utf8' })
  assert.equal(usage.status, 2)
})
