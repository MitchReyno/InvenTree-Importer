// File operations that hold one step of a detail record's read, and the drop events it logs.
import * as fs from 'node:fs/promises'
import { deferred } from '@invimport/test-kit'
import type { JournalFiles } from '#/agents/shared-vm/journal.ts'
import type { TestScope } from './test-scope.ts'

export type ReadStep = 'open' | 'read' | 'close'

/**
 * File operations that hold one step of reading a detail record until `release`. The gate and
 * every read and close belong to the test's `scope`, so teardown lets the step go and joins them.
 */
export function heldRead(scope: TestScope, step: ReadStep) {
  const gate = scope.gate()
  const track = <T>(work: Promise<T>) => scope.start(work)
  const closed = deferred()
  const reached = deferred()
  let opened = false
  const files: JournalFiles = {
    ...fs,
    open: (file, flags, mode) => track(heldOpen(file, flags, mode)),
  }
  async function heldOpen(...[file, flags, mode]: Parameters<typeof fs.open>) {
    const record = String(file).endsWith('.detail') && flags === 'r'
    if (record) {
      opened = true
    }
    if (record && step === 'open') {
      reached.resolve()
      await gate.held
    }
    const handle = await fs.open(file, flags, mode)
    if (!record) {
      return handle
    }
    return Object.assign(Object.create(handle), {
      read: (...args: Parameters<typeof handle.read>) =>
        track(
          (async () => {
            if (step === 'read') {
              reached.resolve()
              await gate.held
            }
            return handle.read(...args)
          })(),
        ),
      close: () =>
        track(
          (async () => {
            if (step === 'close') {
              reached.resolve()
              await gate.held
            }
            await handle.close()
            closed.resolve()
          })(),
        ),
    })
  }
  return {
    files,
    release: gate.release,
    closed: closed.promise,
    reached: reached.promise,
    opened: () => opened,
  }
}

/** Logs `turn_end_field_dropped` events while `run` settles. */
export async function drops<T>(run: () => Promise<T>) {
  const events: unknown[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    if (String(chunk).includes('turn_end_field_dropped')) {
      events.push(JSON.parse(String(chunk)))
      return true
    }
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
  }) as typeof process.stderr.write
  try {
    return { value: await run(), events }
  } finally {
    process.stderr.write = write
  }
}

export const late = {
  event: 'turn_end_field_dropped',
  hop: 'journal',
  field: 'detail',
  reason: 'late',
}
