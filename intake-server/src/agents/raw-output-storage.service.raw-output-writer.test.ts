import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PoolClient } from 'pg'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { startRawOutputWriter, type PendingRawOutput } from '#/agents/raw-output-storage.service.ts'
import { describe } from 'node:test'

useSystemClock()

describe('raw-output-storage.raw-output-writer', () => {
  /** A record whose capture finishes only when it is discarded, counting the discards. */
  function pending(turn: bigint, discarded: bigint[]): PendingRawOutput {
    let finish: (value: RawOutputCaptureDto | undefined) => void = () => undefined
    const capture = new Promise<RawOutputCaptureDto | undefined>((resolve) => {
      finish = resolve
    })
    return {
      row: {
        attemptId: '00000000-0000-4000-8000-000000000001',
        turn,
        provider: 'claude',
        state: 'finished',
      },
      capture,
      discard: () => {
        discarded.push(turn)
        finish(undefined)
      },
    }
  }

  test('closing the writer stops the capture work of the record it waits on and of those queued', async () => {
    // A connection that never answers: nothing here may reach the database.
    const pool = {
      connect: () => new Promise<PoolClient>(() => undefined),
      options: {},
    }
    const writer = startRawOutputWriter(pool, new AbortController().signal)
    const discarded: bigint[] = []
    writer.enqueue(pending(1n, discarded))
    writer.enqueue(pending(2n, discarded))
    await new Promise((resolve) => setImmediate(resolve))

    await writer.close()

    assert.deepEqual(
      discarded.sort((a, b) => Number(a - b)),
      [1n, 2n],
    )
    assert.equal(writer.running(), false)
  })
})
