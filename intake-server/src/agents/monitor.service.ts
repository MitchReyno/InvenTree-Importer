import { clock, sleep } from '#/time/clock.ts'
import type { Pool } from 'pg'
import { nativeAttemptState } from '#/processing/reads.service.ts'

/** Poll durable cancellation at a bounded rate; database uncertainty stops new native work. */
export function monitorNativeAttempt(pool: Pool, attemptId: string, shutdown?: AbortSignal) {
  const controller = new AbortController()

  const abort = () => controller.abort()

  shutdown?.addEventListener('abort', abort, { once: true })
  if (shutdown?.aborted) {
    controller.abort()
  }
  const cancelTimeout = clock.after(5 * 60 * 1000, abort)
  const monitor = (async () => {
    while (!controller.signal.aborted) {
      await sleep(500, { signal: controller.signal }).catch(() => undefined)
      if (controller.signal.aborted) {
        break
      }
      try {
        const attempts = await nativeAttemptState(pool, attemptId)
        if (attempts[0]?.state !== 'running') {
          controller.abort()
        }
      } catch {
        controller.abort()
      }
    }
  })()
  return {
    controller,
    async stop() {
      cancelTimeout()
      shutdown?.removeEventListener('abort', abort)
      controller.abort()
      await monitor
    },
  }
}
