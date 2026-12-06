import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { DecoderGroups } from '../../support/decoder-child.ts'

const PARENT = fileURLToPath(new URL('../../fixtures/host-decoder-parent.ts', import.meta.url))
const PACKAGE = fileURLToPath(new URL('../../../', import.meta.url))

/** Long enough that only the supervisor's parent check can end the decoder within the window. */
const DECODE_DEADLINE_MS = 60_000
/** The supervisor checks its parent every 250 ms; this allows for a loaded host. */
const PARENT_LOSS_WINDOW_MS = 3_000
/** Bounds the case's own work, so its cleanup runs before the runner's timeout. */
const OUTER_BOUND_MS = 20_000
/** How long cleanup waits for the killed stand-in to exit. */
const CLEANUP_BOUND_MS = 5_000
/** The runner's timeout for the case, past the outer bound and cleanup. */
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

function anyAlive(groups: DecoderGroups) {
  return processGroupAlive(groups.supervisor) || processGroupAlive(groups.decoder)
}

/** Reads the first line the stand-in prints: its supervisor's and decoder's process groups. */
async function firstLine(stream: NodeJS.ReadableStream) {
  let text = ''
  for await (const chunk of stream) {
    text += String(chunk)
    const end = text.indexOf('\n')
    if (end >= 0) {
      return text.slice(0, end)
    }
  }
  throw new Error('stand_in_ended_without_groups')
}

/** Waits for the decoder to record that it is running, until `signal` aborts. */
async function decoderRunning(marker: string, signal: AbortSignal) {
  for (;;) {
    const written = await readFile(marker, 'utf8').catch(() => '')
    if (written !== '') {
      return Number(written)
    }
    await delay(50, undefined, { signal })
  }
}

test(
  'a host decoder ends soon after its test process is killed while the decoder runs',
  { timeout: CASE_TIMEOUT_MS },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'host-decoder-parent-'))
    const marker = join(directory, 'running.pid')
    const parent = spawn(
      process.execPath,
      ['--import', 'tsx', PARENT, String(DECODE_DEADLINE_MS), marker],
      { cwd: PACKAGE, stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const parentExited = once(parent, 'exit')
    let groups: DecoderGroups | undefined
    // Aborted when either branch of the race settles, so the other stops and can be awaited.
    const settled = new AbortController()
    const expired = delay(OUTER_BOUND_MS, undefined, { signal: settled.signal }).then(() => {
      throw new Error('outer_bound_expired')
    })

    const killAndWatch = async () => {
      groups = JSON.parse(await firstLine(parent.stdout)) as DecoderGroups
      const decoder = await decoderRunning(marker, settled.signal)
      assert.equal(decoder, groups.decoder, 'the decoder leads its own process group')
      assert.ok(
        processGroupAlive(groups.decoder),
        'the decoder runs before its test process is killed',
      )

      parent.kill('SIGKILL')
      await parentExited
      const killedAt = performance.now()
      while (anyAlive(groups) && performance.now() - killedAt < PARENT_LOSS_WINDOW_MS) {
        await delay(50)
      }
      assert.equal(
        processGroupAlive(groups.decoder),
        false,
        'the decoder outlived its test process',
      )
      assert.equal(
        processGroupAlive(groups.supervisor),
        false,
        'the supervisor outlived its test process',
      )
    }

    const watching = killAndWatch()
    try {
      await Promise.race([watching, expired])
    } finally {
      settled.abort()
      // Killed before awaiting the race, since a branch still reading its output ends only then.
      if (parent.exitCode === null && parent.signalCode === null) {
        parent.kill('SIGKILL')
      }
      await Promise.allSettled([watching, expired])
      const parentGone = await Promise.race([
        parentExited.then(() => true),
        delay(CLEANUP_BOUND_MS, false),
      ])
      for (const group of groups ? [groups.decoder, groups.supervisor] : []) {
        if (processGroupAlive(group)) {
          process.kill(-group, 'SIGKILL')
        }
      }
      await rm(directory, { recursive: true, force: true })
      assert.ok(parentGone, 'the stand-in exited after cleanup killed it')
    }
  },
)
