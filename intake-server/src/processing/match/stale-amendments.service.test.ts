import type { PoolClient } from 'pg'
import type { MatchIdentityDto, ResearchIdentityV1Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { PROPOSAL } from '#test/support/match-results.ts'
import { sealed } from '#/processing/model.ts'
import { droppedAmendments, droppedBy, withoutStaleAmendments } from './stale-amendments.service.ts'

const [STALE, MOVED, CURRENT] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]
const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }

/** STALE has a stale row; MOVED relies on an output whose Match outcome its lot moved on from. */
function client(routes: readonly Route[] = []) {
  return fakePool([
    {
      match: 'WITH RECURSIVE scoped',
      reply: ([, ids]) =>
        (ids as string[]).filter((id) => id === STALE).map((id) => ({ root: id, id })),
    },
    { match: 'AS moved', reply: ([ids]) => [{ moved: (ids as string[]).includes(MOVED) }] },
    ...routes,
  ]).pool as unknown as PoolClient
}

describe('stale-amendments.service', () => {
  test('an identity keeps its base, its notes and its current amendments', async () => {
    const identity = { ...examine, amendments: [STALE, CURRENT], notes: [MOVED] }
    assert.deepEqual(await withoutStaleAmendments(client(), identity), {
      ...identity,
      amendments: [CURRENT],
    })
    assert.deepEqual(
      await withoutStaleAmendments(client(), { ...examine, amendments: [STALE] }),
      examine,
    )
    const current = { ...examine, amendments: [CURRENT] }
    assert.strictEqual(await withoutStaleAmendments(client(), current), current)
  })

  test('only a stale amendment left out on the same base was dropped', async () => {
    const before = { ...examine, amendments: [STALE, MOVED, CURRENT] }
    assert.deepEqual(await droppedBy(client(), before, { ...examine, amendments: [MOVED] }), [
      STALE,
    ])
    assert.deepEqual(await droppedBy(client(), before, { kind: 'operator', revision: '1' }), [])
    assert.deepEqual(
      await droppedBy(client(), before, { kind: 'examine', proposal_id: testId('b', 9) }),
      [],
    )
  })

  test('a brief lists a drop only Research was told of, under an earlier identity, with the reason told', async () => {
    const [batch, lot, research] = [4, 5, 6].map((n) => testId('7', n)) as [string, string, string]
    const note = { kind: 'note', note_id: testId('5', 1), text_sha256: 'a'.repeat(64) } as const
    const value: ResearchIdentityV1Dto = {
      schema_version: 'research-identity/1',
      subject_id: lot,
      summary: 'Read more of the label.',
      sources: [note],
      relies_on: { fields: ['identity'], sources: [note] },
      resolution: 'resolved',
      mpn: 'LM317T',
      mpn_evidence: { confidence: 'high', sources: [note] },
    }
    const { bytes, digest } = sealed(value)
    const brief = client([
      // `selectSearchedAmendments`: the lot's identity has changed base since
      { match: 'SELECT m.lot_id, merged.id', reply: () => [] },
      // `selectLeadJobOfBatch`: no photo had been added at the drop
      { match: "AND stage='examine' LIMIT 1", reply: () => [] },
      { match: 'subject_id=ANY($1::uuid[])', reply: () => [{ id: research }] },
      // `selectToldStale`
      {
        match: "SELECT change->>'proposal_id' AS id",
        reply: ([lineages]) =>
          (lineages as string[]).includes(research)
            ? [{ id: STALE, reason: 'source_superseded' }]
            : [],
      },
      // `selectStaleReasons`: its photo was deleted later
      {
        match: 'SELECT proposal_id AS id, reason',
        reply: () => [{ id: STALE, reason: 'evidence_removed' }],
      },
      { match: 'value_bytes', reply: () => [{ value_bytes: bytes, value_digest: digest }] },
    ])

    assert.deepEqual(await droppedAmendments(brief, batch, [lot]), [
      { lotId: lot, proposalId: STALE, reason: 'source_superseded', value },
    ])
  })
})
