import { randomUUID } from 'node:crypto'
import type { BriefEntryDto, ResearchIdentityV1Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { sealed } from '#/processing/model.ts'
import { identityProposal } from './brief-proposals.ts'
import { withoutRemovedMedia } from './brief-removal.service.ts'

const BATCH = testId('b', 1)
const LOT = testId('1', 1)
const SHA = 'b'.repeat(64)
const REGION = {
  kind: 'pixels' as const,
  x: 10,
  y: 10,
  width: 20,
  height: 20,
  source_width: 640,
  source_height: 480,
}
/** The photo removed, its version, a note on it and its observation; and the same of one kept. */
const [GONE, KEPT] = [1, 2].map((n) => ({
  evidence: testId('d', n),
  version: testId('c', n),
  note: testId('9', n),
  observation: testId('0', n),
})) as [Photo, Photo]
interface Photo {
  evidence: string
  version: string
  note: string
  observation: string
}

/** The output read off a photo. */
const factsOf = ({ version }: Photo) => version.replace(/^./, '6')
const seen = ({ evidence, version }: Photo) => ({
  kind: 'media_version',
  evidence_id: evidence,
  version_id: version,
  sha256: SHA,
})

/** Which entries reach a session once photo 1 was removed, or while nothing was. */
async function delivered(
  entries: BriefEntryDto[],
  removed = true,
  onSets: string[] = [],
  /** Other outputs, by id, as published. */
  outputs: Readonly<Record<string, object>> = {},
  /** Amendments citing a set of observations that has changed since. */
  pastSets: string[] = [],
  /** Amendments that are stale. */
  stale: string[] = [],
) {
  const { pool, queries } = fakePool([
    // `selectProposalsWithStale`: the outputs read off each photo
    {
      match: 'p.value_bytes,p.value_digest',
      reply: ([ids]) =>
        Object.entries({
          ...outputs,
          [factsOf(GONE)]: { relies_on: { sources: [seen(GONE)] } },
          [factsOf(KEPT)]: { relies_on: { sources: [seen(KEPT)] } },
        })
          .filter(([id]) => (ids as string[]).includes(id))
          .map(([id, value]) => {
            const { bytes, digest } = sealed(value)
            return { id, value_bytes: bytes, value_digest: digest }
          }),
    },
    // `selectCurrentRemovals`
    {
      match: 'from "media_evidence_removal"',
      reply: () => (removed ? [[GONE.evidence, true, '2', '2026-01-02 00:00:00+00']] : []),
    },
    // `staleAmendments`: `selectFailingProposals`, then `selectReliesOnMovedOutcome`
    { match: 'WITH RECURSIVE scoped', reply: () => stale.map((id) => ({ id, root: id })) },
    { match: 'AS moved', reply: () => [{ moved: false }] },
    // `selectProposalsOnPastSets`
    {
      match: 'IS DISTINCT FROM source',
      reply: ([ids]) =>
        pastSets.filter((id) => (ids as string[]).includes(id)).map((id) => ({ id })),
    },
    // `selectProposalsOnSetsHolding`: those resting on the removed observation through a set
    { match: "source->>'kind'='observation_set'", reply: () => onSets.map((id) => ({ id })) },
    // `selectNoteIds`
    { match: 'from "media_evidence_note"', reply: () => [[GONE.note]] },
    // `selectObservationsOnRemovedMedia` and `selectBatchRemovedVersions`
    {
      match: 'SELECT o.id FROM public.capture_evidence_observation o',
      reply: () => [{ id: GONE.observation }],
    },
    { match: 'SELECT v.id FROM public.media_version v', reply: () => [{ id: GONE.version }] },
  ])
  const kept = await withoutRemovedMedia(await pool.connect(), BATCH, entries)
  return { kept, queries }
}

const evidence = ({ evidence: evidence_id, version }: Photo): BriefEntryDto => ({
  kind: 'evidence',
  evidence_id,
  version_id: version,
  sha256: SHA,
  media_type: 'image/png',
  label: null,
  regions: [],
})
type Observation = Extract<BriefEntryDto, { kind: 'observation' }>['observation']
const observation = (photo: Photo, change: Partial<Observation> = {}) =>
  ({
    kind: 'observation',
    observation: {
      id: photo.observation,
      evidence_version_id: photo.version,
      page: 1,
      region: REGION,
      readings: { markings: ['LM317T'], confidence: 'high' },
      visible_count: 1,
      status: 'active',
      supersedes_observation_id: null,
      origin: 'agent',
      agent_session_id: testId('f', 1),
      operator_edited: false,
      revision: '1',
      lot_id: LOT,
      suggested_lot_ids: [],
      ...change,
    },
  }) satisfies BriefEntryDto
const note = (evidence_id: string | null, note_id: string): BriefEntryDto => ({
  kind: 'note',
  source: 'human',
  note_id,
  subject_id: evidence_id ? null : LOT,
  evidence_id,
  group_id: null,
  text: 'From the top drawer.',
  text_sha256: SHA,
  actor_id: testId('a', 1),
  created_at: '2026-01-01T00:00:00.000Z',
})
const keepOut = (photo: Photo): BriefEntryDto => ({
  kind: 'keep_out',
  observation_id: photo.observation,
  lot_id: null,
  evidence_version_id: photo.version,
  page: 1,
  region: REGION,
  markings: ['7805'],
})
const correction = (photo: Photo): BriefEntryDto => ({
  kind: 'correction',
  source: 'human',
  observation_id: photo.observation,
  lot_id: LOT,
  before: null,
  after: { markings: ['LM317T'], confidence: 'high' },
  earlier_known: false,
  actor_id: testId('a', 1),
  corrected_at: '2026-01-01T00:00:00.000Z',
  revision: '2',
})
const identity = (photo: Photo): BriefEntryDto => {
  const source = {
    kind: 'media_version',
    evidence_id: photo.evidence,
    version_id: photo.version,
    sha256: SHA,
  }
  return {
    kind: 'identity',
    proposal_id: factsOf(photo),
    stale: false,
    proposal: identityProposal({
      schema_version: 'examine-identity/2',
      subject_id: LOT,
      summary: 'Read the label.',
      sources: [source],
      relies_on: { fields: ['identity'], sources: [source] },
      markings: [{ observation_id: photo.observation, text: ['LM317T'] }],
      candidates: [],
    }),
  }
}
const lot = (ids: string[]) =>
  ({
    kind: 'lot',
    lot_id: LOT,
    label: 'Lot 1',
    origin: 'agent',
    operator_edited: false,
    retired: false,
    excluded: null,
    reexamine: true,
    reexamine_reasons: ids.map((observation_id) => ({
      reason: 'observation_edited' as const,
      observation_id,
      revision: '2',
    })),
    reexamine_reasons_omitted: 0,
    part_subject_id: null,
    estimated_quantity: null,
    quantity_basis: null,
    observation_set_version: '1',
    observation_ids: ids,
    suggested_observation_ids: ids,
  }) satisfies BriefEntryDto

describe('brief-removal.service', () => {
  test('while nothing is removed every entry is delivered, after one read', async () => {
    const entries = [evidence(GONE), observation(GONE), identity(GONE)]

    const { kept, queries } = await delivered(entries, false)

    assert.deepEqual(kept, entries)
    assert.lengthOf(queries, 1)
  })

  test('an entry about removed evidence goes, and the same of kept evidence stays', async () => {
    for (const about of [evidence, observation, keepOut, correction, identity]) {
      const { kept } = await delivered([about(GONE), about(KEPT)])

      assert.deepEqual(kept, [about(KEPT)], about(GONE).kind)
    }
  })

  test('a note on removed evidence goes, whichever way it is known', async () => {
    const stays = [note(KEPT.evidence, KEPT.note), note(null, randomUUID())]

    const { kept } = await delivered([
      note(GONE.evidence, randomUUID()),
      note(null, GONE.note),
      ...stays,
    ])

    assert.deepEqual(kept, stays)
  })

  test('a kept observation loses its links to removed ones only', async () => {
    const links = (id: string) => ({ same_item_as: id, supersedes_observation_id: id })
    const other = links(testId('0', 3))

    const { kept } = await delivered([
      observation(KEPT, links(GONE.observation)),
      observation(KEPT, other),
    ])

    assert.deepEqual(kept, [observation(KEPT), observation(KEPT, other)])
  })

  test('a lot stays, without its removed observations', async () => {
    const { kept } = await delivered([lot([GONE.observation, KEPT.observation])])

    assert.deepEqual(kept, [lot([KEPT.observation])])
  })

  test('any other entry still naming removed evidence is not delivered', async () => {
    const answer = (value: string): BriefEntryDto => ({
      kind: 'answer',
      source: 'human',
      question_id: testId('5', 1),
      answer_id: testId('5', 2),
      subject_id: LOT,
      actor_id: testId('a', 1),
      answered_at: '2026-01-01T00:00:00.000Z',
      steps: [{ step_id: 'step-1', prompt: 'Which photo shows it?', value }],
    })

    const { kept } = await delivered([
      answer(`Photo ${GONE.evidence}`),
      answer(`Photo ${KEPT.evidence}`),
    ])

    assert.deepEqual(kept, [answer(`Photo ${KEPT.evidence}`)])
  })

  test('an amendment on removed evidence, itself or through what it relies on, is not given', async () => {
    const kept = seen(KEPT)
    /** An amendment from a kept photo and what else it relies on. */
    const amendment = (relied: object) =>
      identityProposal({
        schema_version: 'research-identity/1',
        subject_id: LOT,
        summary: 'Read more of the label.',
        sources: [kept],
        relies_on: {
          fields: ['identity'],
          sources: [kept, relied],
        },
        resolution: 'resolved',
      }) as ResearchIdentityV1Dto
    const [first, second, other] = [1, 2, 3].map((n) => testId('7', n)) as [string, string, string]
    const outputs = {
      [first]: amendment(seen(GONE)),
      [second]: amendment({ kind: 'proposal', proposal_id: first }),
      [other]: amendment({ kind: 'observation_set', lot_id: LOT, version: '1' }),
    }
    const dropped = (proposal_id: string) =>
      ({
        kind: 'dropped_amendment',
        use: 'context_only',
        lot_id: LOT,
        proposal_id,
        stale_reason: 'answer_received',
        fields: ['resolution'],
        proposal: outputs[proposal_id]!,
        withheld: null,
      }) satisfies BriefEntryDto
    const pinned = (proposal_id: string): BriefEntryDto => ({
      kind: 'identity',
      proposal_id,
      stale: true,
      proposal: outputs[proposal_id]!,
    })
    const entries = [first, second, other].flatMap((id) => [dropped(id), pinned(id)])

    const { kept: left } = await delivered(entries, true, [], outputs)

    // A dropped one is still named to its session; a pinned one goes.
    assert.deepEqual(left, [
      { ...dropped(first), proposal: null, withheld: 'evidence_deleted' },
      { ...dropped(second), proposal: null, withheld: 'evidence_deleted' },
      dropped(other),
      pinned(other),
    ])

    // What its set of observations held isn't known, so neither is whether the photo was in it.
    const { kept: unsure } = await delivered([dropped(other)], true, [], outputs, [other])
    assert.deepEqual(unsure, [
      { ...dropped(other), proposal: null, withheld: 'evidence_unchecked' },
    ])
    // Not even when the set holds it now, unless it is the set that was cited.
    const { kept: joined } = await delivered([dropped(other)], true, [other], outputs, [other])
    assert.deepEqual(joined, unsure)
    const { kept: held } = await delivered([dropped(other)], true, [other], outputs)
    assert.deepEqual(held, [{ ...dropped(other), proposal: null, withheld: 'evidence_deleted' }])
    const { kept: nothingGone } = await delivered([dropped(other)], false, [], outputs, [other])
    assert.deepEqual(nothingGone, [dropped(other)])
    // Nor is what a message its session was sent repeats, for a pinned one that is stale as well.
    const message = { kind: 'inbox_item', inbox_item_id: testId('5', 1) }
    const messaged = amendment(message)
    const both = [
      { ...dropped(other), proposal: messaged },
      { ...pinned(other), proposal: messaged } as BriefEntryDto,
    ]
    const published = { [other]: messaged }
    const { kept: repeating } = await delivered(both, true, [], published, [], [other])
    assert.deepEqual(repeating, unsure)
    const { kept: current } = await delivered(both.slice(1), true, [], published)
    assert.deepEqual(current, both.slice(1))
  })

  test('a lot’s values go with the facts record they were read from, and the operator’s stay', async () => {
    const values = (from: object) =>
      ({
        kind: 'values',
        lot_id: LOT,
        values: [{ field: 'quantity', value: '10', from, used: 'accepted', ref: SHA }],
      }) as unknown as BriefEntryDto
    const agent = (photo: Photo) =>
      values({ kind: 'agent', stage: 'examine', proposal_id: factsOf(photo) })
    const operator = values({ kind: 'operator' })

    const { kept } = await delivered([agent(GONE), agent(KEPT), operator])

    assert.deepEqual(kept, [agent(KEPT), operator])

    // Neither names it: their lot's observations held it.
    const resting = [agent(KEPT), identity(KEPT), operator]
    const { kept: left } = await delivered(resting, true, [factsOf(KEPT)])
    assert.deepEqual(left, [operator])
  })
})
