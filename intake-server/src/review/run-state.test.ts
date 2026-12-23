import { assert, describe, test } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { dispatchWaiting, reportedRunState, type RunDispatch } from './run-state.ts'

describe('run-state', () => {
  const dispatch = (fields: Partial<RunDispatch>): RunDispatch => ({
    state: 'queued',
    safeCode: null,
    revoked: false,
    ...fields,
  })
  const journal = (state: ManualRunDto['state'], cancelled = false) => ({
    state,
    cancellationRequested: cancelled,
  })

  test('a queued dispatch waits for the writer only with a writer reason and while not revoked', () => {
    assert.strictEqual(
      dispatchWaiting(dispatch({ safeCode: 'writer_identity_changed' })),
      'writer_identity_changed',
    )
    assert.strictEqual(
      dispatchWaiting(dispatch({ safeCode: 'writer_identity_unreadable' })),
      'writer_identity_unreadable',
    )
    assert.strictEqual(
      dispatchWaiting(dispatch({ safeCode: 'writer_identity_changed', revoked: true })),
      null,
    )
    assert.strictEqual(
      dispatchWaiting(dispatch({ state: 'finished', safeCode: 'dispatch_cancelled' })),
      null,
    )
    assert.strictEqual(dispatchWaiting(dispatch({ safeCode: 'verification_only_runner' })), null)
    assert.strictEqual(dispatchWaiting(dispatch({})), null)
  })

  test('a revoked dispatch is stopping, a check on a run that needs checking included', () => {
    const revoked = dispatch({ revoked: true, safeCode: 'writer_identity_changed' })
    assert.strictEqual(reportedRunState(journal('queued', true), revoked), 'stopping')
    assert.strictEqual(reportedRunState(journal('recovery_required', true), revoked), 'stopping')
    assert.strictEqual(reportedRunState(journal('settled_incomplete', true), revoked), 'stopping')
    // Control: a complete run is never reported as stopping.
    assert.strictEqual(
      reportedRunState(journal('settled_complete', true), revoked),
      'settled_complete',
    )
  })

  test('a check queued or running keeps its run needing checking', () => {
    for (const state of ['queued', 'running'] as const) {
      assert.strictEqual(
        reportedRunState(journal('recovery_required'), dispatch({ state })),
        'recovery_required',
      )
      // An earlier cancellation does not make a check chosen after it stop.
      assert.strictEqual(
        reportedRunState(journal('recovery_required', true), dispatch({ state })),
        'recovery_required',
      )
    }
  })

  test('otherwise the dispatch says what the run is doing', () => {
    assert.strictEqual(reportedRunState(journal('queued'), dispatch({})), 'queued')
    assert.strictEqual(
      reportedRunState(journal('queued'), dispatch({ state: 'running' })),
      'running',
    )
    assert.strictEqual(
      reportedRunState(journal('queued', true), dispatch({ state: 'running' })),
      'stopping',
    )
    assert.strictEqual(
      reportedRunState(journal('settled_incomplete'), dispatch({ state: 'interrupted' })),
      'recovery_required',
    )
    assert.strictEqual(
      reportedRunState(journal('settled_incomplete'), dispatch({ state: 'finished' })),
      'settled_incomplete',
    )
    assert.strictEqual(
      reportedRunState(journal('queued'), dispatch({ state: 'not_requested' })),
      'queued',
    )
    assert.strictEqual(
      reportedRunState(journal('settled_complete'), dispatch({ state: 'running' })),
      'settled_complete',
    )
  })
})
