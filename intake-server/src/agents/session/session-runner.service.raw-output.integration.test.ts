import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Pool } from 'pg'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import {
  runSessionTurn,
  type RawOutputTurn,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { RawOutputRecorder, type RawOutputRoute } from '#/agents/raw-output.ts'

useSystemClock()

describe('raw-output-runner', () => {
  /** A driver that prints one frame through a recorder, as an adapter does, then fails. */
  function failingDriver(route: RawOutputRoute): SessionDriver {
    return async (_turn, context) => {
      const recorder = new RawOutputRecorder({ provider: 'claude', route, secrets: [] })
      recorder.providerStarted()
      const line = Buffer.from(
        '{"type":"result","subtype":"error_during_execution","is_error":true}',
      )
      recorder.stdoutChunk(line.length + 1)
      recorder.stdoutLine(line, JSON.parse(line.toString()))
      context.rawOutput?.collect(recorder)
      throw new NativeSessionError('agent_turn_failed')
    }
  }

  async function runOnce(
    driver: SessionDriver,
    signal: AbortSignal,
    observe: (
      capture: RawOutputCaptureDto | undefined,
      turn: RawOutputTurn,
      pool: Pool,
    ) => Promise<unknown> | void,
  ) {
    const observed: Promise<unknown>[] = []
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'raw-output-runner-'))
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: { 'synthetic-session/1': driver },
        onRawOutput: (capture: RawOutputCaptureDto | undefined, turn: RawOutputTurn) => {
          const pending = observe(capture, turn, fixture.db.pool)
          if (pending) {
            observed.push(pending)
          }
        },
      }
      const state = await runSessionTurn(deps, session.attempt, signal)
      await Promise.all(observed)
      const held = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
        session.attempt,
      ])
      return { state, attempt: session.attempt, slots: held.rowCount }
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }

  test('the runner is handed a failed turn its record after classifying the outcome', async () => {
    const seen: { capture: RawOutputCaptureDto | undefined; turn: RawOutputTurn }[] = []
    const { state, attempt } = await runOnce(
      failingDriver({ kind: 'text' }),
      new AbortController().signal,
      (capture, turn) => {
        seen.push({ capture, turn })
      },
    )
    assert.strictEqual(state, 'failed')
    assert.strictEqual(seen.length, 1)
    assert.deepEqual(seen[0]!.turn, { attemptId: attempt, turn: 1n, next: 'failed' })
    assert.match(seen[0]!.capture!.stdout.text, /"subtype":"error_during_execution"/)
  })

  test('a shutdown during a stalled finalization keeps the failure and drops only the record', async () => {
    const shutdown = new AbortController()
    const seen: (RawOutputCaptureDto | undefined)[] = []
    // The final credential read never answers; shutdown comes once finalization is inside it.
    const stalled: RawOutputRoute = {
      kind: 'claude_vm_subscription',
      readStore: () => {
        shutdown.abort()
        return new Promise(() => {})
      },
    }
    let reads = 0
    const counted: RawOutputRoute = {
      ...stalled,
      readStore: (...args) => {
        reads += 1
        return stalled.readStore(...args)
      },
    }
    const { state } = await runOnce(failingDriver(counted), shutdown.signal, (capture) => {
      seen.push(capture)
    })
    assert.strictEqual(reads, 1)
    assert.strictEqual(state, 'failed')
    assert.deepEqual(seen, [undefined])
  })

  test('a failing capture observer loses only the record; the turn still settles', async () => {
    const { state, slots } = await runOnce(
      failingDriver({ kind: 'text' }),
      new AbortController().signal,
      () => {
        throw new Error('observer_failed')
      },
    )
    assert.strictEqual(state, 'failed')
    assert.strictEqual(slots, 0)
  })

  test('the capture observer runs once settlement has committed', async () => {
    // A query the observer starts sees the turn's slot only if settlement hasn't released it.
    let slotsSeen: number | null | undefined
    const { state, attempt } = await runOnce(
      failingDriver({ kind: 'text' }),
      new AbortController().signal,
      async (_capture, turn, pool) => {
        const held = await pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
          turn.attemptId,
        ])
        slotsSeen = held.rowCount
      },
    )
    assert.strictEqual(state, 'failed')
    assert.ok(attempt)
    assert.strictEqual(slotsSeen, 0)
  })
})
