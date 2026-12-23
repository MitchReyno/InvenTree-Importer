import type { PoolClient } from 'pg'
import type { MatchBindingDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { LOT, matchRow, PROPOSAL, UNBOUND } from '#test/support/match-results.ts'
import {
  currentBinding,
  decodeIdentity,
  decodeRequest,
  keysDigest,
  nextIdentityRevision,
  operatorKeysOf,
  outcomePinned,
  requestSearch,
  sameBinding,
  searchPending,
  type MatchRequest,
} from './state.service.ts'

const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }
const AMENDMENT = testId('b', 2)
const strong: MatchKeyDto = { kind: 'mpn', mpn: 'LM358', manufacturer: 'Texas Instruments' }
const weak: MatchKeyDto = { kind: 'batch_code', batch_code: '2407' }

const request: MatchRequest = {
  schema_version: 'bench-intake-match-request/1',
  batch_id: testId('c', 2),
  lot_id: LOT,
  generation: '2',
  identity: examine,
  keys: [strong],
  reason: 'examine',
}
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))

describe('state.service', () => {
  test('one key set has one digest, whatever order it was built in', () => {
    const reordered = { manufacturer: 'Texas Instruments', mpn: 'LM358', kind: 'mpn' as const }

    assert.isTrue(keysDigest([strong, weak]).equals(keysDigest([weak, reordered])))
    assert.isFalse(keysDigest([strong, weak]).equals(keysDigest([strong])))
  })

  test('an identity revision moves with what the lot is, not with notes that only add keys', () => {
    const row = matchRow(examine, { identityRevision: 4n })

    assert.strictEqual(nextIdentityRevision(undefined, examine), 1n)
    assert.strictEqual(nextIdentityRevision(row, examine), 4n)
    assert.strictEqual(nextIdentityRevision(row, { ...examine, notes: [AMENDMENT] }), 4n)
    assert.strictEqual(nextIdentityRevision(row, { ...examine, amendments: [AMENDMENT] }), 5n)
    assert.strictEqual(nextIdentityRevision(row, { kind: 'operator', revision: '1' }), 5n)
  })

  test('a search is pending until its own generation settles', () => {
    assert.isFalse(searchPending(matchRow(examine)))
    assert.isTrue(searchPending(matchRow(examine, { searchGeneration: 2n })))
  })

  test('a retained request or identity that is not one is refused', () => {
    assert.deepEqual(decodeRequest(bytes(request)), request)
    for (const value of [
      null,
      { ...request, schema_version: 'bench-intake-match-request/2' },
      { ...request, reason: 'other' },
      { ...request, keys: {} },
      { ...request, generation: 2 },
    ]) {
      assert.throws(() => decodeRequest(bytes(value)), 'match_request_corrupt')
    }
    assert.throws(() => decodeRequest(bytes({ ...request, keys: [{ kind: 'x' }] })))
    assert.throws(() => decodeRequest(bytes({ ...request, identity: {} })))
    assert.deepEqual(decodeIdentity(matchRow(examine)), examine)
    assert.throws(() => decodeIdentity(matchRow(examine, { identityBytes: bytes({}) })))
  })

  test('two bindings are the same only when every part of them is', () => {
    const bound: MatchBindingDto = {
      part_subject_id: testId('e', 1),
      part_pk: '144',
      operator: true,
      draft: 'a'.repeat(64),
    }

    assert.isTrue(sameBinding(bound, { ...bound }))
    assert.isFalse(sameBinding(undefined, undefined))
    for (const change of [
      { part_subject_id: null },
      { part_pk: null },
      { operator: false },
      { draft: null },
    ]) {
      assert.isFalse(sameBinding(bound, { ...bound, ...change }), JSON.stringify(change))
    }
  })

  test('an outcome is in force only for the identity and keys it was decided for', async () => {
    const digest = keysDigest([strong])
    const client = fakePool([
      {
        match: 'keys_digest',
        reply: ([lot, generation]) =>
          lot === LOT && generation === '1' ? [{ keys_digest: digest }] : [],
      },
    ]).pool as unknown as PoolClient
    const row = matchRow(examine)
    const pinned = (identityRevision: bigint | null, keys: Buffer | null, generation?: bigint) =>
      outcomePinned(client, row, { identityRevision, keysDigest: keys }, generation)

    assert.isTrue(await pinned(1n, digest))
    assert.isFalse(await pinned(2n, digest))
    assert.isFalse(await pinned(1n, keysDigest([weak])))
    assert.isFalse(await pinned(1n, null))
    assert.isFalse(await pinned(1n, digest, 2n))
  })

  test('a lot Capture says nothing about is bound to nothing', async () => {
    const client = fakePool([{ match: 'processing_match_binding', reply: () => [] }]).pool

    assert.deepEqual(await currentBinding(client as unknown as PoolClient, LOT), UNBOUND)
  })

  test('the operator’s identifiers are those searched before Research added any', async () => {
    const own: MatchIdentityDto = { kind: 'operator', revision: '2' }
    const { pool, queries } = fakePool([
      {
        match: 'SELECT request_bytes FROM public.processing_match_search',
        reply: ([lot, identity]) =>
          lot === LOT && identity === JSON.stringify(own)
            ? [{ request_bytes: bytes({ ...request, identity: own, keys: [strong] }) }]
            : [],
      },
    ])
    const client = pool as unknown as PoolClient
    const grown = { ...own, amendments: [AMENDMENT], notes: [testId('b', 3)] }

    assert.deepEqual(await operatorKeysOf(client, LOT, grown), [strong])
    assert.deepEqual(await operatorKeysOf(client, LOT, { ...own, revision: '3' }), [])
    const asked = queries.length
    assert.deepEqual(await operatorKeysOf(client, LOT, examine), [])
    assert.strictEqual(queries.length, asked)
  })

  describe('a search request', () => {
    /**
     * The lot's row and what Capture binds it to now; keeps what the request stored. The upsert
     * starts at generation 1 and adds one after, as `upsertMatchSearching` does
     * (`match.repository.ts`), and `insertSearch` (`searches.repository.ts`) keeps the request.
     */
    function match(row: ReturnType<typeof matchRow> | undefined, binding = UNBOUND) {
      const stored: { identity?: unknown; revision?: unknown; search?: readonly unknown[] } = {}
      const { pool } = fakePool([
        {
          match: /^select .* from "processing_match" .* for update$/,
          reply: () => (row ? [Object.values(row)] : []),
        },
        { match: 'SELECT public.processing_match_binding($1)', reply: () => [{ binding }] },
        {
          match: 'INSERT INTO public.processing_match',
          reply: ([, , identity, revision]) => {
            Object.assign(stored, { identity: String(identity), revision })
            return [{ generation: row ? String(row.searchGeneration + 1n) : '1' }]
          },
        },
        {
          match: /^insert into "processing_match_search"/,
          reply: (values) => {
            stored.search = values
            return []
          },
        },
      ])
      return { client: pool as unknown as PoolClient, stored }
    }
    const noted: MatchIdentityDto = { ...examine, notes: [AMENDMENT] }
    const input = {
      batchId: testId('c', 2),
      lotId: LOT,
      identity: noted,
      keys: [strong, weak],
      coreKeys: [strong],
      reason: 'note' as const,
    }

    test("keeps its notes' keys while the identity and binding they came under stand", async () => {
      const { client, stored } = match(matchRow(examine))
      const { request: made, generation, identityRevision } = await requestSearch(client, input)

      assert.deepEqual([made.identity, made.keys], [noted, [strong, weak]])
      assert.deepEqual([generation, identityRevision], ['2', 1n])
      assert.strictEqual(stored.identity, canonicalRecord(noted))
      // The outcome it may keep is pinned to the identity's own keys.
      assert.isTrue(
        stored.search!.some(
          (value) => Buffer.isBuffer(value) && value.equals(keysDigest([strong])),
        ),
      )
    })

    test('drops them once the lot is something else or bound elsewhere', async () => {
      const moved = match(matchRow(examine), { ...UNBOUND, part_pk: '144' })
      const renamed = match(matchRow({ kind: 'examine', proposal_id: testId('b', 9) }))

      for (const { client } of [moved, renamed]) {
        const { request: made } = await requestSearch(client, input)
        assert.deepEqual([made.identity, made.keys], [examine, [strong]])
      }
    })

    test('must say which keys are the identity’s own when it carries notes', async () => {
      const { client } = match(undefined)

      await expect(requestSearch(client, { ...input, coreKeys: undefined })).rejects.toThrow(
        'match_core_keys_required',
      )
    })
  })
})
