import { assert, describe, test } from 'vitest'
import { dispatchWaiting, reportedRunState, type RunDispatch } from './run-state.ts'

describe('run-state', () => {
  const dispatch = (fields: Partial<RunDispatch>): RunDispatch => ({
    state: 'queued',
    safeCode: null,
    revoked: false,
    ...fields,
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
    assert.strictEqual(
      dispatchWaiting(dispatch({ safeCode: 'original_run_inspection_required' })),
      null,
    )
    assert.strictEqual(dispatchWaiting(dispatch({})), null)
  })

  test('a revoked dispatch is stopping, a check on a run that needs checking included', () => {
    const revoked = dispatch({ revoked: true, safeCode: 'writer_identity_changed' })
    assert.strictEqual(reportedRunState('queued', revoked), 'stopping')
    assert.strictEqual(reportedRunState('recovery_required', revoked), 'stopping')
    assert.strictEqual(reportedRunState('settled_incomplete', revoked), 'stopping')
    // Control: a complete run is never reported as stopping.
    assert.strictEqual(reportedRunState('settled_complete', revoked), 'settled_complete')
  })

  test('a running dispatch says so while one of its writes is outstanding, or it checks one', () => {
    const running = dispatch({ state: 'running' })
    assert.strictEqual(reportedRunState('recovery_required', running), 'running')
    assert.strictEqual(reportedRunState('settled_incomplete', running), 'running')
    // Cancelled since it was asked for.
    assert.strictEqual(
      reportedRunState('recovery_required', dispatch({ state: 'running', revoked: true })),
      'stopping',
    )
  })

  test('a run needs checking again while its check is queued, and once its dispatch is over', () => {
    for (const state of ['queued', 'finished', 'interrupted', 'not_requested']) {
      assert.strictEqual(
        reportedRunState('recovery_required', dispatch({ state })),
        'recovery_required',
        state,
      )
    }
  })

  test('otherwise the dispatch says what the run is doing', () => {
    assert.strictEqual(reportedRunState('queued', dispatch({})), 'queued')
    assert.strictEqual(reportedRunState('queued', dispatch({ state: 'running' })), 'running')
    assert.strictEqual(
      reportedRunState('queued', dispatch({ state: 'running', revoked: true })),
      'stopping',
    )
    assert.strictEqual(
      reportedRunState('settled_incomplete', dispatch({ state: 'interrupted' })),
      'recovery_required',
    )
    assert.strictEqual(
      reportedRunState('settled_incomplete', dispatch({ state: 'finished' })),
      'settled_incomplete',
    )
    assert.strictEqual(reportedRunState('queued', dispatch({ state: 'not_requested' })), 'queued')
    assert.strictEqual(
      reportedRunState('settled_complete', dispatch({ state: 'running' })),
      'settled_complete',
    )
  })
})
