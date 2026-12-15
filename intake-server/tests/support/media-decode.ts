import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import type { BlobStore } from '#/media/blob-store.service.ts'
import { runMediaCommand } from '#/media/worker.service.ts'

/** How long a retry of a busy or deferred decode may still start, and the pause between tries. */
const DECODE_WAIT_MS = 60_000
const BUSY_PAUSE_MS = 100

/**
 * Decodes the next queued media command. Whichever dispatcher the caller uses, a run may find
 * it busy or defer the command it claimed; both leave the command queued for the next run. Fails when nothing is queued or the decoder stays busy. The window limits
 * when a try may start; each try is bounded by the worker's own decode limits, so one started
 * just inside the window may end after it.
 * `decoded` means the command reached a terminal result; callers check the state they need.
 */
export async function decodeQueuedMedia(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
) {
  const deadline = performance.now() + DECODE_WAIT_MS
  for (;;) {
    const outcome = await runMediaCommand(pool, store, binding, image, {
      clock: systemClock,
      log: discardLog(systemClock),
    })
    if (outcome === 'decoded') {
      return
    }
    if (outcome === 'idle') {
      throw new Error('no queued media command to decode')
    }
    await delay(BUSY_PAUSE_MS)
    if (performance.now() > deadline) {
      throw new Error(`media decode still ${outcome} after ${DECODE_WAIT_MS} ms`)
    }
  }
}

/**
 * Checks that no media command is queued: the worker reports `idle`. A busy decoder says nothing
 * either way, so it is tried again within the same window; any other outcome fails.
 */
export async function expectNoQueuedMedia(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
) {
  const deadline = performance.now() + DECODE_WAIT_MS
  for (;;) {
    const outcome = await runMediaCommand(pool, store, binding, image, {
      clock: systemClock,
      log: discardLog(systemClock),
    })
    if (outcome === 'idle') {
      return
    }
    if (outcome !== 'busy') {
      throw new Error(`expected no queued media command, but the worker reported ${outcome}`)
    }
    await delay(BUSY_PAUSE_MS)
    if (performance.now() > deadline) {
      throw new Error(`media decoder still busy after ${DECODE_WAIT_MS} ms`)
    }
  }
}
