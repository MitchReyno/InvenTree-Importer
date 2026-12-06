import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const PARENT = fileURLToPath(new URL('../../fixtures/host-decoder-parent.ts', import.meta.url))
const PACKAGE = fileURLToPath(new URL('../../../', import.meta.url))

/** Long enough that only the supervisor's parent check can end the decoder within the window. */
const DECODE_DEADLINE_MS = 60_000
/** The supervisor checks its parent every 250 ms; this allows for a loaded host. */
const PARENT_LOSS_WINDOW_MS = 3_000
/** Bounds the case's own work, so its cleanup runs before the runner's timeout. */
const OUTER_BOUND_MS = 20_000
/** The runner's timeout for the case, past the outer bound. */
const CASE_TIMEOUT_MS = 30_000

function processGroupAlive(group: number) {
  try {
    process.kill(-group, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return false
    }
    throw error
  }
}

/** Reads the first line the stand-in prints: its decoder's process group ID. */
async function firstLine(stream: NodeJS.ReadableStream) {
  let text = ''
  for await (const chunk of stream) {
    text += String(chunk)
    const end = text.indexOf('\n')
    if (end >= 0) {
      return text.slice(0, end)
    }
  }
  throw new Error('stand_in_ended_without_a_group')
}

test(
  'a host decoder ends soon after its test process is killed',
  { timeout: CASE_TIMEOUT_MS },
  async () => {
    const parent = spawn(
      process.execPath,
      ['--import', 'tsx', PARENT, String(DECODE_DEADLINE_MS)],
      { cwd: PACKAGE, stdio: ['ignore', 'pipe', 'inherit'] },
    )
    let group: number | undefined
    const outerBound = new AbortController()
    const expired = delay(OUTER_BOUND_MS, undefined, { signal: outerBound.signal }).then(() => {
      throw new Error('outer_bound_expired')
    })
    expired.catch(() => undefined)

    const killAndWatch = async () => {
      group = Number(await firstLine(parent.stdout))
      assert.ok(Number.isSafeInteger(group) && group > 1, 'the stand-in printed a process group')
      assert.ok(processGroupAlive(group), 'the decoder runs before its test process is killed')

      const exited = once(parent, 'exit')
      parent.kill('SIGKILL')
      await exited
      const killedAt = performance.now()
      while (processGroupAlive(group) && performance.now() - killedAt < PARENT_LOSS_WINDOW_MS) {
        await delay(50)
      }
      assert.equal(processGroupAlive(group), false, 'the decoder outlived its test process')
    }

    try {
      await Promise.race([killAndWatch(), expired])
    } finally {
      outerBound.abort()
      if (parent.exitCode === null && parent.signalCode === null) {
        parent.kill('SIGKILL')
      }
      if (group !== undefined && processGroupAlive(group)) {
        process.kill(-group, 'SIGKILL')
      }
    }
  },
)
