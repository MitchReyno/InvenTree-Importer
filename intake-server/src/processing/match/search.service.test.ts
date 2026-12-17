import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { matchListPath } from '#/inventory/transport.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { remoteCandidates } from './search.service.ts'
import type { MatchRequest } from './state.service.ts'

useSystemClock()

describe('match-search-budgets', () => {
  const config: ProcessingConfig = {
    actorId: '00000000-0000-4000-8000-000000000001',
    targetId: '00000000-0000-4000-8000-000000000002',
    targetContextId: '00000000-0000-4000-8000-000000000003',
    profileId: 'synthetic-research/2',
    channelSecret: 'test-secret',
  }

  const request: MatchRequest = {
    schema_version: 'bench-intake-match-request/1',
    batch_id: '00000000-0000-4000-8000-000000000010',
    lot_id: '00000000-0000-4000-8000-000000000020',
    generation: '1',
    reason: 'examine',
    identity: {
      kind: 'examine',
      proposal_id: '00000000-0000-4000-8000-000000000030',
      amendments: [],
      notes: [],
    },
    keys: [{ kind: 'ipn', ipn: 'IPN-42' }],
  }

  test('fractional monotonic remaining budget floors to an integer for matchListPath', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const timeouts: number[] = []
    const reader: MatchReader = {
      targetContextId: config.targetContextId,
      async list(operation, timeoutMs) {
        // Validates that matchListPath accepts the integer timeout.
        matchListPath(operation, timeoutMs)
        timeouts.push(timeoutMs!)
        return { kind: 'unavailable', reason: 'transport' }
      },
      async category() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async part() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async stock() {
        return { kind: 'unavailable', reason: 'transport' }
      },
    }
    const deadline = manual.clock.now() + 124
    manual.stepNow(0.3)
    const result = await remoteCandidates(fakePool([]).pool, config, reader, request, deadline)
    assert.equal(result, 'unavailable')
    assert.deepEqual(timeouts, [123])
  })

  test('sub-1-ms remaining budget settles as unavailable with zero list calls', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    let listCalls = 0
    const reader: MatchReader = {
      targetContextId: config.targetContextId,
      async list() {
        listCalls += 1
        return { kind: 'found', count: 0, rows: [] }
      },
      async category() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async part() {
        return { kind: 'unavailable', reason: 'transport' }
      },
      async stock() {
        return { kind: 'unavailable', reason: 'transport' }
      },
    }
    const deadline = manual.clock.now() + 1
    manual.stepNow(0.6)
    const result = await remoteCandidates(fakePool([]).pool, config, reader, request, deadline)
    assert.equal(result, 'unavailable')
    assert.equal(listCalls, 0)
  })
})
