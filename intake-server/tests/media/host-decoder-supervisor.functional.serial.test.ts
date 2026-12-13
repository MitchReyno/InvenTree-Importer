import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { DecoderGroups } from '#test/support/decoder-child.ts'
import { killProcessGroup, processGroupAlive } from '#test/support/process-group.ts'
import { describe } from 'node:test'

describe('host-decoder-supervisor', () => {
  const PARENT = fileURLToPath(new URL('../fixtures/host-decoder-parent.ts', import.meta.url))
  const PACKAGE = fileURLToPath(new URL('../../', import.meta.url))

  /** Long enough that only the supervisor's parent check can end the decoder within the window. */
  const DECODE_DEADLINE_MS = 60_000
  /** The supervisor checks its parent every 250 ms; this allows for a loaded host. */
  const PARENT_LOSS_WINDOW_MS = 3_000
  /** Bounds the case's own work, so its cleanup runs before the runner's timeout. */
  const OUTER_BOUND_MS = 20_000
  /** Bounds cleanup: the watcher settling and the killed stand-in exiting. */
  const CLEANUP_BOUND_MS = 5_000
  /** The runner's timeout for the case, past the outer bound and cleanup. */
  const CASE_TIMEOUT_MS = 30_000

  function anyAlive(groups: DecoderGroups) {
    return processGroupAlive(groups.supervisor) || processGroupAlive(groups.decoder)
  }

  /** Rejects once `signal` aborts, so a wait raced against it ends with the case. */
  function untilAborted(signal: AbortSignal) {
    return new Promise<never>((_resolve, reject) => {
      const abort = () => reject(new Error('watch_aborted'))
      if (signal.aborted) {
        abort()
      }
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  /** Reads the first line the stand-in prints: its supervisor's and decoder's process groups. */
  function firstLine(stream: Readable, signal: AbortSignal) {
    const read = new Promise<string>((resolve, reject) => {
      let text = ''
      stream.on('data', (chunk: Buffer) => {
        text += String(chunk)
        const end = text.indexOf('\n')
        if (end >= 0) {
          resolve(text.slice(0, end))
        }
      })
      stream.once('end', () => reject(new Error('stand_in_ended_without_groups')))
      stream.once('error', reject)
    })
    return Promise.race([read, untilAborted(signal)])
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
      // Its own group, so cleanup can end anything it started without touching the runner's group.
      const parent = spawn(
        process.execPath,
        ['--import', 'tsx', PARENT, String(DECODE_DEADLINE_MS), marker],
        { cwd: PACKAGE, detached: true, stdio: ['ignore', 'pipe', 'inherit'] },
      )
      const parentExited = once(parent, 'exit')
      let groups: DecoderGroups | undefined
      // Aborted when either branch of the race settles, so the other stops and can be awaited.
      const settled = new AbortController()
      const expired = delay(OUTER_BOUND_MS, undefined, { signal: settled.signal }).then(() => {
        throw new Error('outer_bound_expired')
      })

      const killAndWatch = async () => {
        groups = JSON.parse(await firstLine(parent.stdout, settled.signal)) as DecoderGroups
        const decoder = await decoderRunning(marker, settled.signal)
        assert.ok(
          Number.isSafeInteger(decoder) && decoder > 1,
          'the decoder recorded its process ID',
        )
        assert.ok(processGroupAlive(groups.decoder), 'the decoder group runs before the kill')
        assert.equal(
          process.kill(decoder, 0),
          true,
          'the decoder runs before its test process is killed',
        )

        parent.kill('SIGKILL')
        await Promise.race([parentExited, untilAborted(settled.signal)])
        const killedAt = performance.now()
        while (anyAlive(groups) && performance.now() - killedAt < PARENT_LOSS_WINDOW_MS) {
          await delay(50, undefined, { signal: settled.signal })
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
        // Every wait in the watcher is abortable, and the stand-in's whole group is killed, so cleanup
        // ends within its bound even if the stand-in never reported its groups.
        if (parent.pid !== undefined) {
          killProcessGroup(parent.pid)
        }
        for (const group of groups ? [groups.decoder, groups.supervisor] : []) {
          killProcessGroup(group)
        }
        parent.stdout.destroy()
        const cleanup = Promise.allSettled([watching, expired, parentExited])
        const cleaned = await Promise.race([
          cleanup.then(() => true),
          delay(CLEANUP_BOUND_MS, false),
        ])
        await rm(directory, { recursive: true, force: true })
        assert.ok(cleaned, 'the watcher and the stand-in ended within the cleanup bound')
      }
    },
  )
})
