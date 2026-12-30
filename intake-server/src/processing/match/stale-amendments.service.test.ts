import type { PoolClient } from 'pg'
import type { MatchIdentityDto, ResearchIdentityV1Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool, type Route } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeDependents, LEAD, LOT, RESEARCH } from '#test/support/fake-dependents.ts'
import { BATCH } from '#test/support/fake-lot-group.ts'
import { PROPOSAL } from '#test/support/match-results.ts'
import { sealed } from '#/processing/model.ts'
import {
  droppedAmendments,
  droppedBy,
  tellStaleAmendments,
  withoutStaleAmendments,
} from './stale-amendments.service.ts'

useSystemClock()

const [STALE, MOVED, CURRENT] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]
const examine: MatchIdentityDto = { kind: 'examine', proposal_id: PROPOSAL }

const NOTE = { kind: 'note', note_id: testId('5', 1), text_sha256: 'a'.repeat(64) } as const

/** What Research read more of on the lot's label. */
const amendment = (
  lot: string,
  reliesOn: ResearchIdentityV1Dto['relies_on']['sources'] = [NOTE],
): ResearchIdentityV1Dto => ({
  schema_version: 'research-identity/1',
  subject_id: lot,
  summary: 'Read more of the label.',
  sources: [NOTE],
  relies_on: { fields: ['identity'], sources: reliesOn },
  resolution: 'resolved',
  mpn: 'LM317T',
  mpn_evidence: { confidence: 'high', sources: [NOTE] },
})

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
    const identity = { ...examine, amendments: [STALE, MOVED, CURRENT] }
    const before = { identity, questionId: null }
    assert.deepEqual(await droppedBy(client(), before, { ...examine, amendments: [MOVED] }), [
      STALE,
    ])
    assert.deepEqual(await droppedBy(client(), before, { kind: 'operator', revision: '1' }), [])
    assert.deepEqual(
      await droppedBy(client(), before, { kind: 'examine', proposal_id: testId('b', 9) }),
      [],
    )
  })

  test('a stale amendment whose question a search on the same base replaces was dropped too', async () => {
    const question = testId('8', 1)
    const asked = (id: string) =>
      client([
        {
          match: 'processing_identity_work_settlement WHERE question_id=$1',
          reply: ([of]) => (of === question ? [{ proposal_id: id }] : []),
        },
      ])
    const before = { identity: examine, questionId: question }
    assert.deepEqual(await droppedBy(asked(STALE), before, examine), [STALE])
    assert.deepEqual(await droppedBy(asked(CURRENT), before, examine), [])
    assert.deepEqual(await droppedBy(asked(STALE), before, { kind: 'operator', revision: '1' }), [])
  })

  test('a brief lists a drop only Research was told of, under an earlier identity, with the reason told', async () => {
    const [batch, lot] = [4, 5].map((n) => testId('7', n)) as [string, string]
    const value = amendment(lot)
    const { bytes, digest } = sealed(value)
    const brief = client([
      // `selectSearchedAmendments`: the lot's identity has changed base since
      { match: 'SELECT m.lot_id, merged.id', reply: () => [] },
      // `selectToldStale`
      {
        match: "SELECT change->>'proposal_id' AS id",
        reply: ([of, lots]) =>
          of === batch && (lots as string[]).includes(lot)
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
  test('a drop is told once to each session that can propose an identity, with why', async () => {
    const observation = testId('d', 9)
    const { bytes } = sealed(
      amendment(LOT, [
        NOTE,
        { kind: 'evidence_observation', evidence_observation_id: observation, revision: '1' },
      ]),
    )
    const fake = fakeDependents(
      [{ id: STALE, by: RESEARCH, on: [observation], kind: 'research-identity/1' }],
      {
        routes: [
          // `selectResearchJobOfLot` and `selectLeadJobOfBatch`
          { match: "stage='research' LIMIT 1", reply: () => [{ id: RESEARCH }] },
          { match: "stage='examine' LIMIT 1", reply: () => [{ id: LEAD }] },
          // No evidence was deleted; the observation left the lot
          { match: 'from "media_evidence_removal"', reply: () => [] },
          // `selectStaleReasons`
          {
            match: 'SELECT proposal_id AS id, reason',
            reply: () => [{ id: STALE, reason: 'evidence_removed' }],
          },
          {
            match: 'SELECT value_bytes FROM public.processing_proposal',
            reply: () => [{ value_bytes: bytes }],
          },
        ],
      },
    )
    const on = await fake.pool.connect()
    const lot = { batchId: BATCH, lotId: LOT, from: 2n, to: 3n }

    assert.isFalse(await tellStaleAmendments(on, lot, []))
    assert.isTrue(await tellStaleAmendments(on, lot, [STALE]))
    assert.isFalse(await tellStaleAmendments(on, lot, [STALE]))

    for (const lineage of [RESEARCH, LEAD]) {
      const items = fake.items(lineage)
      assert.lengthOf(items, 1)
      assert.include(String(items[0]!.reason), 'or an observation it relied on left the lot')
      assert.deepEqual(items[0]!.changes, [
        { kind: 'identity', lot_id: LOT, from: '2', to: '3', fields: ['mpn'] },
        {
          kind: 'proposal',
          proposal_id: STALE,
          proposal_kind: 'research-identity/1',
          state: 'stale',
          reason: 'evidence_removed',
        },
      ])
    }
  })
})
