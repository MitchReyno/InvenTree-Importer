import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONTINUATION_VECTORS, type ContinuationVectorView } from '@invimport/contracts/testing'
import {
  decideContinuation,
  type ContinuationFacts,
  type ContinuationGates,
} from '#/agents/session/continuation.service.ts'
import { describe } from 'node:test'

useSystemClock()

describe('continuation', () => {
  /**
   * The gates the vectors assume: one job's own lot, whose send the inbox takes, with nothing
   * parking its items or its claim, and no wake or idle claim pending.
   */
  const OPEN_GATES: ContinuationGates = {
    lots: [{ jobId: 'job', lotId: 'lot', reads: true, waits: [] }],
    claim: [],
    wakes: false,
    idles: false,
  }

  function factsOf(view: ContinuationVectorView): ContinuationFacts {
    return {
      sessionState: view.session_state,
      attemptState: view.attempt_state,
      job: view.current ? 'current' : 'moved_on',
      paused: view.paused,
      archived: view.archived,
      group: null,
      freshRefusal: null,
      gates: OPEN_GATES,
    }
  }

  test('each continuation vector is the decision the server makes for its view', () => {
    assert.ok(CONTINUATION_VECTORS.length > 0)
    for (const vector of CONTINUATION_VECTORS) {
      assert.deepEqual(
        decideContinuation(factsOf(vector.view)),
        vector.continuation,
        JSON.stringify(vector.view),
      )
    }
  })

  test('the vectors list each view once', () => {
    const views = CONTINUATION_VECTORS.map((vector) => JSON.stringify(vector.view))
    assert.equal(new Set(views).size, views.length)
  })
})
