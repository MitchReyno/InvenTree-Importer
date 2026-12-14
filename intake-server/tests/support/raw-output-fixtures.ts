// Raw output records and events shared by the unit and functional raw-output tests.
import type { TestContext } from 'node:test'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import type { nativeTurn } from '#/agents/shared-vm/native-turn.ts'

export function capture(text = 'hello'): RawOutputCaptureDto {
  const bytes = Buffer.byteLength(text)
  return {
    stdout: {
      text,
      bytes_read: bytes,
      bytes_kept: bytes,
      bytes_omitted: 0,
      bytes_refused: 0,
      lines_read: 1,
      lines_omitted: 0,
    },
    stderr: { text: '', bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 },
    redactions: 0,
    incomplete: false,
  }
}

/** The fixed events a run logs, in order. */
export async function dropEvents(run: () => Promise<unknown>) {
  const events: Record<string, unknown>[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const text = String(chunk)
    if (text.includes('"raw_output_dropped"')) {
      events.push(JSON.parse(text) as Record<string, unknown>)
      return true
    }
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write
  // Raw output events go through their sink; here it writes them where this helper reads.
  const restoreWriter = rawOutputEvents.useWriter((line, done) => {
    process.stderr.write(line)
    done(true)
  })
  try {
    await run()
  } finally {
    restoreWriter()
    process.stderr.write = write
  }
  return events
}

export function handshake(t: TestContext, value: '1' | undefined) {
  const before = process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
  if (value === undefined) {
    delete process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
  } else {
    process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE = value
  }
  t.after(() => {
    if (before === undefined) {
      delete process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE
    } else {
      process.env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE = before
    }
  })
}

/**
 * A native turn that leaves `record` in its sink, finalized after `delayMs`, then ends with
 * `error` or done.
 */
export function leaves(
  record: RawOutputCaptureDto | undefined,
  error?: Error,
  delayMs = 0,
): typeof nativeTurn {
  return async (context) => {
    if (record) {
      const finalized = new Promise<RawOutputCaptureDto>((resolve) =>
        setTimeout(() => resolve(record), delayMs),
      )
      context.rawOutput?.collect({ provider: 'claude', finalize: () => finalized })
    }
    if (error) {
      throw error
    }
  }
}
