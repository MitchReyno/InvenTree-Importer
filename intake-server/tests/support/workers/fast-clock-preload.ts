import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const rawSpeed = process.env.INTAKE_TEST_FAST_CLOCK_SPEED
const speed = Number(rawSpeed)
if (!Number.isFinite(speed) || speed <= 0) {
  throw new RangeError(
    `fast-clock-preload requires a positive finite INTAKE_TEST_FAST_CLOCK_SPEED, got ${String(rawSpeed)}`,
  )
}

const packageRoot = resolve(import.meta.dirname, '../../..')
const clockInstallUrl = pathToFileURL(join(packageRoot, 'src', 'time', 'install.ts')).href
const clocksHelperUrl = pathToFileURL(join(packageRoot, 'tests', 'support', 'clocks.ts')).href

/**
 * Replaces the production clock-install entrypoint with a fast monotonic clock (`scaleWall: false`)
 * when loaded via `--import` ahead of a worker entrypoint, keeping wall timestamps aligned with
 * PostgreSQL and the parent test process without modifying production code.
 */
registerHooks({
  load(url, context, nextLoad) {
    if (url === clockInstallUrl) {
      return {
        format: 'module',
        source: `import { useFastClock } from ${JSON.stringify(clocksHelperUrl)}\nuseFastClock(${speed}, { scaleWall: false })\n`,
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
