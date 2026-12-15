import type { Clock } from '#/time/clock.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import type { BlobStore } from './blob-store.service.ts'
import { backfillRuns, mediaWorkerStep, pauseAfter } from './backfill.service.ts'
import { processMediaCommand } from './worker.service.ts'
import { figureRenderRuns, renderFigureStep, sweepFigureRenders } from './figure-renders.service.ts'
import { isolatedViewRenderer, RENDER_SWEEP_INTERVAL_MS } from './figure-render-consumer.ts'
import { withDecoderAdmission } from './decoder-admission.ts'
import type { EventLog } from '#/events/log.ts'

/** The primary lane serves maintenance between decodes. A second lane serves photos only. */
export async function drainMedia(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  slots: 1 | 2,
  signal: AbortSignal,
  log: EventLog,
  clock: Pick<Clock, 'wallNow' | 'epochMs' | 'now'>,
) {
  const failed = new AbortController()
  const stop = AbortSignal.any([signal, failed.signal])
  const render = isolatedViewRenderer(image, clock)
  const backfill = backfillRuns(log)
  const renders = figureRenderRuns(log)
  let nextSweep = 0

  async function primaryStep() {
    const step = await mediaWorkerStep(pool, store, binding, image, {
      log,
      runs: backfill,
      clock,
    })
    if (step === 'completed' || step === 'skipped_mismatch') {
      log.write(step === 'completed' ? 'renditions_backfilled' : 'renditions_skipped_mismatch', {})
    }
    if (stop.aborted) {
      return !pauseAfter(step)
    }
    if (clock.epochMs() >= nextSweep) {
      await sweepFigureRenders(pool, store, binding, clock, clock)
      nextSweep = clock.epochMs() + RENDER_SWEEP_INTERVAL_MS
    }
    if (stop.aborted) {
      return !pauseAfter(step)
    }
    const figure = await withDecoderAdmission(
      image,
      'figure',
      'idle' as const,
      () => renderFigureStep(pool, store, binding, render, clock, renders),
      clock,
    )
    if (figure === 'idle') {
      return !pauseAfter(step)
    }
    log.write('figure_render', { outcome: figure })
    return true
  }

  async function lane(step: () => Promise<boolean>) {
    try {
      while (!stop.aborted) {
        const worked = await step()
        if (!worked && !stop.aborted) {
          // Aborting the wait is how the lane stops; the loop condition sees it.
          await delay(500, undefined, { signal: stop }).catch(() => undefined)
        }
      }
    } catch (error) {
      failed.abort()
      throw error
    }
  }

  const lanes = [lane(primaryStep)]
  if (slots === 2) {
    lanes.push(lane(() => processMediaCommand(pool, store, binding, image, { log, clock })))
  }
  // TODO(#745): when both lanes fail, the second lane's error is dropped.
  const results = await Promise.allSettled(lanes)
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}
