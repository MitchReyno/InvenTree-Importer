import type { PoolClient } from 'pg'
import type { MatchBindingDto, MatchIdentityDto, MatchKeyDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { LOT, matchRow, PROPOSAL, UNBOUND } from '#test/support/match-results.ts'
import { identityContent } from './identity.service.ts'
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

const named = (mpn: string, summary = 'Read the marking.') =>
  examineIdentity({
    subject_id: LOT,
    summary,
    candidates: [
      {
        mpn,
        manufacturer: 'Texas Instruments',
        confidence: 'high',
        sources: examineIdentity().candidates[0]!.sources,
      },
    ],
  })
const LM358 = named('LM358')
const LM324 = named('LM324')
const SAME = testId('b', 4)
const OTHER = testId('b', 5)
const NOTE = testId('b', 3)
const PROPOSALS = new Map<unknown, unknown>([
  [PROPOSAL, LM358],
  [SAME, named('LM358', 'Read it again.')],
  [OTHER, LM324],
  [
    NOTE,
    {
      schema_version: 'research/1',
      subject_id: LOT,
      summary: 'Found the datasheet.',
      sources: [LM358.sources[0]],
      relies_on: { fields: ['identity'], sources: [LM358.sources[0]] },
      match_notes: [
        { kind: 'alias', text: 'Another number', key: { kind: 'sku', value: '296-1395-5-ND' } },
      ],
    },
  ],
])
/** The digest a request stores of what an identity on this proposal alone says. */
const says = (base: typeof LM358) =>
  sha256(Buffer.from(identityContent(examine, { base, amendments: [], notes: [] }, [])))

describe('state.service', () => {
  test('one key set has one digest, whatever order it was built in', () => {
    const reordered = { manufacturer: 'Texas Instruments', mpn: 'LM358', kind: 'mpn' as const }

    assert.isTrue(keysDigest([strong, weak]).equals(keysDigest([weak, reordered])))
    assert.isFalse(keysDigest([strong, weak]).equals(keysDigest([strong])))
  })

  test('an identity revision moves with what the identity says, and once for a row that never said', () => {
    const says = Buffer.alloc(32, 1)
    const row = matchRow(examine, { identityRevision: 4n, identityContentDigest: says })

    assert.strictEqual(nextIdentityRevision(undefined, says), 1n)
    assert.strictEqual(nextIdentityRevision(row, Buffer.alloc(32, 1)), 4n)
    assert.strictEqual(nextIdentityRevision(row, Buffer.alloc(32, 2)), 5n)
    assert.strictEqual(nextIdentityRevision({ ...row, identityContentDigest: null }, says), 5n)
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
      { ...request, core_keys: {} },
      { ...request, generation: 2 },
    ]) {
      assert.throws(() => decodeRequest(bytes(value)), 'match_request_corrupt')
    }
    assert.throws(() => decodeRequest(bytes({ ...request, keys: [{ kind: 'x' }] })))
    assert.throws(() => decodeRequest(bytes({ ...request, core_keys: [{ kind: 'x' }] })))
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
      const stored: {
        identity?: unknown
        revision?: unknown
        digest?: unknown
        search?: readonly unknown[]
      } = {}
      const { pool } = fakePool([
        {
          match: /^select .* from "processing_match"/,
          reply: () => (row ? [Object.values(row)] : []),
        },
        { match: 'SELECT public.processing_match_binding($1)', reply: () => [{ binding }] },
        // `selectProposalValueBytes`
        {
          match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
          reply: ([id]) => [{ value_bytes: bytes(PROPOSALS.get(id)) }],
        },
        {
          match: 'INSERT INTO public.processing_match',
          reply: ([, , identity, revision, digest]) => {
            Object.assign(stored, { identity: String(identity), revision, digest })
            return [{ generation: row ? String(row.searchGeneration + 1n) : '1' }]
          },
        },
        // `selectHeldLots`: no session works on the lot
        { match: 'g.lineage_id AS group_lineage', reply: () => [] },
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
    const noted: MatchIdentityDto = { ...examine, notes: [NOTE] }
    const input = {
      batchId: testId('c', 2),
      lotId: LOT,
      identity: noted,
      keys: [strong, weak],
      coreKeys: [strong],
      reason: 'note' as const,
    }
    /** The lot's row once a request has stored this identity for it. */
    const known = (identity: MatchIdentityDto = examine) =>
      matchRow(identity, { identityContentDigest: says(LM358) })

    test("keeps its notes' keys while the identity and binding they came under stand", async () => {
      const { client, stored } = match(known())
      const { request: made, generation, identityRevision } = await requestSearch(client, input)

      assert.deepEqual([made.identity, made.keys], [noted, [strong, weak]])
      assert.deepEqual([generation, identityRevision], ['2', 1n])
      assert.strictEqual(stored.identity, canonicalRecord(noted))
      assert.deepEqual(stored.digest, says(LM358))
      // The outcome it may keep is pinned to the identity's own keys.
      assert.isTrue(
        stored.search!.some(
          (value) => Buffer.isBuffer(value) && value.equals(keysDigest([strong])),
        ),
      )
    })

    test('drops them once the lot is something else or bound elsewhere', async () => {
      const moved = match(known(), { ...UNBOUND, part_pk: '144' })
      const renamed = match(matchRow(examine, { identityContentDigest: says(LM324) }))

      for (const { client } of [moved, renamed]) {
        const { request: made } = await requestSearch(client, input)
        assert.deepEqual([made.identity, made.keys], [examine, [strong]])
      }
    })

    describe('for a new identity', () => {
      const request = (proposal_id: string) => ({
        ...input,
        identity: { kind: 'examine' as const, proposal_id },
        keys: [strong],
        reason: 'examine' as const,
      })

      test('that says the same keeps the revision, and the notes the lot had with their keys', async () => {
        const { client } = match(known(noted))
        const { request: made, identityRevision } = await requestSearch(client, request(SAME))

        assert.strictEqual(identityRevision, 1n)
        assert.deepEqual(made.identity, { ...request(SAME).identity, notes: [NOTE] })
        assert.deepEqual(made.keys, [strong, { kind: 'sku', sku: '296-1395-5-ND' }])
      })

      test('that says something else advances it and drops them', async () => {
        const { client, stored } = match(known(noted))
        const { request: made, identityRevision } = await requestSearch(client, request(OTHER))

        assert.strictEqual(identityRevision, 2n)
        assert.deepEqual([made.identity, made.keys], [request(OTHER).identity, [strong]])
        assert.deepEqual(stored.digest, says(LM324))
      })

      test('drops them when the lot is bound elsewhere, though it says the same', async () => {
        const { client } = match(known(noted), { ...UNBOUND, part_pk: '144' })
        const { request: made, identityRevision } = await requestSearch(client, request(SAME))

        assert.strictEqual(identityRevision, 1n)
        assert.deepEqual([made.identity, made.keys], [request(SAME).identity, [strong]])
      })
    })

    test('must say which keys are the identity’s own when it carries notes', async () => {
      const { client } = match(undefined)

      await expect(requestSearch(client, { ...input, coreKeys: undefined })).rejects.toThrow(
        'match_core_keys_required',
      )
    })
  })
})
