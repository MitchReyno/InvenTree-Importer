import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { describe, test } from 'vitest'
import assert from 'node:assert/strict'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { matchListPath } from '#/inventory/transport.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH } from '#test/support/fake-lot-group.ts'
import { matchSearch, remoteCandidates } from './search.service.ts'
import type { MatchRequest } from './state.service.ts'

useSystemClock()

describe('match-search-budgets', () => {
  const config: ProcessingConfig = {
    actorId: '00000000-0000-4000-8000-000000000001',
    targetId: '00000000-0000-4000-8000-000000000002',
    targetContextId: '00000000-0000-4000-8000-000000000003',
    profileId: 'synthetic-session/1',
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

  describe('the identity of each Part', () => {
    const PART = {
      pk: '415',
      name: 'Red LED',
      IPN: null,
      description: '',
      category: null,
      has_image: false,
      active: true,
    }
    const listed = (MPN: string | null, manufacturer_name: string, manufacturer: string) => ({
      pk: `${manufacturer}0`,
      part: PART.pk,
      MPN,
      manufacturer,
      manufacturer_name,
      part_detail: PART,
    })

    /** An InvenTree holding one Part, with these manufacturer Parts, and nothing else. */
    const holding = (makers: ReturnType<typeof listed>[] | 'down') =>
      ({
        targetContextId: config.targetContextId,
        list: async (operation: { kind: string; limit?: number }) => {
          if (operation.kind !== 'list_manufacturer_parts') {
            return { kind: 'found', count: 0, rows: [] }
          }
          return makers === 'down'
            ? { kind: 'unavailable', reason: 'transport' }
            : {
                kind: 'found',
                count: makers.length,
                rows: makers.slice(0, operation.limit ?? makers.length),
              }
        },
        category: async () => ({ kind: 'missing' }),
        part: async () => ({ kind: 'found', value: PART }),
        stock: async () => ({ kind: 'missing' }),
      }) as unknown as MatchReader

    /** A database holding no other lot, note or approval. */
    const empty = () => fakePool([{ match: '', reply: () => [] }]).pool

    const byMpn: MatchRequest = {
      ...request,
      keys: [{ kind: 'mpn', mpn: 'LTST-C190', manufacturer: 'Lite-On' }],
    }

    test('is the matching manufacturer Part whose maker agrees', async () => {
      const reader = holding([
        listed('LTST-C190', 'Vishay', '7'),
        listed('LTST-C190', 'Lite-On', '61'),
      ])
      const world = fakeLotClaim()
      const found = await remoteCandidates(
        world.pool,
        { ...config, ...world.config },
        { ...reader, targetContextId: world.config.targetContextId },
        { ...byMpn, batch_id: BATCH },
        Date.now() + 60_000,
      )
      assert.ok(found !== 'unavailable')
      assert.deepEqual(found.identities, [
        { part_pk: '415', mpn: 'LTST-C190', manufacturer: { pk: '61', name: 'Lite-On' } },
      ])
    })

    test('of a chosen Part is read, and one InvenTree can’t give leaves the choice standing', async () => {
      const chosen: MatchRequest = {
        ...request,
        reason: 'operator_choice',
        identity: { kind: 'operator', revision: '1' },
        chosen_part_pk: PART.pk,
      }
      const settled = async (makers: Parameters<typeof holding>[0]) => {
        const result = await matchSearch(empty(), config, holding(makers))(chosen)
        assert.equal(result.searched, 'remote')
        return result.part_identities
      }
      assert.deepEqual(await settled([listed(' LTST-C190 ', 'Lite-On', '61')]), [
        { part_pk: '415', mpn: 'LTST-C190', manufacturer: { pk: '61', name: 'Lite-On' } },
      ])
      assert.deepEqual(await settled([listed(null, 'Lite-On', '61')]), [
        { part_pk: '415', manufacturer: { pk: '61', name: 'Lite-On' } },
      ])
      assert.deepEqual(await settled([]), [{ part_pk: '415' }])
      assert.deepEqual(await settled('down'), [])
    })

    test('of a chosen Part with several makers is the one the lot’s keys name', async () => {
      const chosen: MatchRequest = {
        ...byMpn,
        reason: 'operator_choice',
        identity: { kind: 'operator', revision: '1' },
        chosen_part_pk: PART.pk,
      }
      const settled = async (makers: ReturnType<typeof listed>[]) =>
        (await matchSearch(empty(), config, holding(makers))(chosen)).part_identities
      const other = listed('VLMS1500', 'Vishay', '7')
      const samePart = listed('ltst-c190', 'Vishay', '8')

      assert.deepEqual(await settled([other, samePart, listed('LTST-C190', 'Lite-On', '61')]), [
        { part_pk: '415', mpn: 'LTST-C190', manufacturer: { pk: '61', name: 'Lite-On' } },
      ])
      assert.deepEqual(await settled([other, samePart]), [
        { part_pk: '415', mpn: 'ltst-c190', manufacturer: { pk: '8', name: 'Vishay' } },
      ])
      assert.deepEqual(await settled([other]), [
        { part_pk: '415', mpn: 'VLMS1500', manufacturer: { pk: '7', name: 'Vishay' } },
      ])
    })
  })
})
