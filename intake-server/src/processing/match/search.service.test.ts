import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { unreadRecords } from '#test/support/unread-records.ts'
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
      ...unreadRecords,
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
      ...unreadRecords,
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
      purchaseable: true,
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
    const holding = (makers: ReturnType<typeof listed>[] | 'down', part = PART) =>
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
        part: async () => ({ kind: 'found', value: part }),
        stock: async () => ({ kind: 'missing' }),
      }) as unknown as MatchReader

    /** A database holding no other lot, note or approval. */
    const empty = () => fakePool([{ match: '', reply: () => [] }]).pool

    const byMpn: MatchRequest = {
      ...request,
      keys: [{ kind: 'mpn', mpn: 'LTST-C190', manufacturer: 'Lite-On' }],
    }

    const reads = (rows: ReturnType<typeof listed>[], complete = true) => ({
      part_pk: PART.pk,
      makers: rows.map((row) => ({
        ...(row.MPN ? { mpn: row.MPN.trim() } : {}),
        manufacturer: { pk: row.manufacturer, name: row.manufacturer_name },
      })),
      complete,
    })

    test('is every manufacturer Part a found Part lists, once each', async () => {
      const makers = [listed('LTST-C190', 'Vishay', '7'), listed('LTST-C190', 'Lite-On', '61')]
      const world = fakeLotClaim()
      const found = await remoteCandidates(
        world.pool,
        { ...config, ...world.config },
        { ...holding(makers), targetContextId: world.config.targetContextId },
        { ...byMpn, batch_id: BATCH },
        Date.now() + 60_000,
      )
      assert.ok(found !== 'unavailable')
      // Both were hits for the MPN too.
      assert.deepEqual(found.identities, [reads(makers)])
      const [candidate] = found.candidates
      assert.ok(candidate.kind === 'part')
      assert.ok(!candidate.missing.some((item) => item.kind === 'manufacturer_part'))
    })

    test('is left incomplete for a Part not purchaseable, whose company parts are not asked for', async () => {
      const world = fakeLotClaim()
      const makers = [listed('LTST-C190', 'Lite-On', '61')]
      const reader = holding(makers, { ...PART, purchaseable: false })
      const asked: string[] = []
      const { list } = reader
      reader.list = (async (operation: { kind: string; part?: string }) => {
        if (operation.part && /^list_(manufacturer|supplier)_parts$/.test(operation.kind)) {
          asked.push(operation.kind)
        }
        return list(operation as never)
      }) as MatchReader['list']

      const found = await remoteCandidates(
        world.pool,
        { ...config, ...world.config },
        { ...reader, targetContextId: world.config.targetContextId },
        { ...byMpn, batch_id: BATCH },
        Date.now() + 60_000,
      )

      assert.ok(found !== 'unavailable')
      assert.deepEqual(asked, [])
      assert.deepEqual(found.identities, [reads(makers, false)])
      const [candidate] = found.candidates
      assert.ok(candidate.kind === 'part')
      assert.equal(candidate.company_parts_apply, false)
      assert.ok(!candidate.missing.some((item) => item.kind === 'manufacturer_part'))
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
      const rows = [listed(' LTST-C190 ', 'Lite-On', '61'), listed(null, 'Vishay', '7')]
      assert.deepEqual(await settled(rows), [reads(rows)])
      assert.deepEqual(await settled([]), [reads([])])
      assert.deepEqual(await settled('down'), [])
      // One page of more than it holds.
      const many = Array.from({ length: 101 }, (_, index) => listed('X', 'Maker', String(index)))
      assert.deepEqual(await settled(many), [reads(many.slice(0, 100), false)])
    })
  })
})
