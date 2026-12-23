import { IntakeError } from '#/errors/intake-error.ts'
import { clock } from '#/time/clock.ts'
export class BoundedBodyError extends IntakeError {
  readonly code: string

  constructor(readonly reason: 'too_large' | 'timeout') {
    super(`bounded_body_${reason}`)
    this.code = `bounded_body_${reason}`
  }
}

/** Reads a target response body with a byte ceiling and a total deadline, cancelling on failure. */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  deadlineMs: number,
): Promise<Buffer> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let timedOut = false
  let complete = false
  const cancelTimer = clock.after(deadlineMs, () => {
    timedOut = true
    void reader.cancel().catch(() => undefined)
  })
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) {
        complete = true
        break
      }
      size += result.value.byteLength
      if (size > maxBytes) {
        throw new BoundedBodyError('too_large')
      }
      chunks.push(result.value)
    }
  } finally {
    cancelTimer()
    if (!complete) {
      // Not awaited: a cancel may never settle, and one that fails must not hide why it stopped.
      void reader.cancel().catch(() => undefined)
    }
    reader.releaseLock()
  }
  if (timedOut) {
    throw new BoundedBodyError('timeout')
  }
  return Buffer.concat(chunks)
}
