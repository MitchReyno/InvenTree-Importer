import type { RevisionChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, OWNER } from '#test/support/fake-lot-group.ts'
import {
  EVIDENCE,
  fakeDependents,
  type FakeProposal,
  IMAGES,
  LEAD,
  LOT,
  OTHER_LOT,
  OTHER_RESEARCH,
  RESEARCH,
} from '#test/support/fake-dependents.ts'
import {
  evidenceRemoved,
  evidenceRestored,
  fieldsSuperseded,
  lotRegroupedNotices,
  notifyRevision,
  observationAdded,
  observationCorrected,
  observationRemoved,
  staleChanges,
  type RevisionContext,
} from './currentness.service.ts'

useSystemClock()

const [PHOTO, OTHER_PHOTO] = [testId('9', 1), testId('9', 2)]
const [IDENTITY, FOUND, CROPS, FACTS, OTHER_FOUND] = [1, 2, 3, 4, 5].map((n) => testId('7', n)) as [
  string,
  string,
  string,
  string,
  string,
]
const BY_OPERATOR: RevisionContext = { origin: { by: 'operator' }, briefRevision: '7' }

/** The operator answered what the first lot is. */
const ANSWERED = {
  batchId: BATCH,
  subjectId: LOT,
  fields: ['identity' as const],
  reason: 'answer_received' as const,
  message: 'The operator answered.',
  key: 'answer:1',
  changes: [],
  context: BY_OPERATOR,
}

/**
 * The lead identified the lot from its photo, Research built on that and Images on Research. The
 * facts record and the other lot's Research rest on another photo.
 */
async function world(more: readonly FakeProposal[] = []) {
  const fake = fakeDependents([
    {
      id: IDENTITY,
      by: LEAD,
      about: LOT,
      on: [PHOTO],
      fields: ['identity'],
      kind: 'examine-identity/2',
    },
    { id: FOUND, by: RESEARCH, on: [IDENTITY], fields: ['identity'] },
    { id: CROPS, by: IMAGES, on: [FOUND], fields: ['research'], kind: 'images/1' },
    {
      id: FACTS,
      by: LEAD,
      about: OTHER_LOT,
      on: [OTHER_PHOTO],
      fields: ['quantity'],
      kind: 'examine-facts/1',
    },
    { id: OTHER_FOUND, by: OTHER_RESEARCH, on: [OTHER_PHOTO], fields: ['identity'] },
    ...more,
  ])
  fake.state.lots = { [PHOTO]: LOT, [OTHER_PHOTO]: OTHER_LOT }
  const client = await fake.pool.connect()
  /** The proposals each session was told went stale, by session, one list an item. */
  const told = () =>
    Object.fromEntries(
      [LEAD, RESEARCH, IMAGES, OTHER_RESEARCH].flatMap((lineage) => {
        const items = fake
          .items(lineage)
          .map(({ changes }) =>
            ((changes ?? []) as RevisionChangeDto[]).flatMap((change) =>
              change.kind === 'proposal' ? [change.proposal_id] : [],
            ),
          )
        return items.length ? [[lineage, items]] : []
      }),
    )
  return { ...fake, client, told }
}

describe('currentness.service', () => {
  describe('a field that changed', () => {
    test('makes stale what relies on it at any depth, telling each session once', async () => {
      const { client, staled, told } = await world()

      const result = await fieldsSuperseded(client, ANSWERED)

      assert.deepEqual(staled(), {
        [IDENTITY]: 'answer_received',
        [FOUND]: 'answer_received',
        [CROPS]: 'answer_received',
      })
      assert.deepEqual(result.notified, [LEAD, RESEARCH, IMAGES])
      assert.deepEqual(told(), {
        [LEAD]: [[IDENTITY]],
        [RESEARCH]: [[FOUND]],
        [IMAGES]: [[CROPS]],
      })
    })

    test('is not told to the session that asked, though its work is stale', async () => {
      const { client, staled, told } = await world()

      await fieldsSuperseded(client, { ...ANSWERED, except: RESEARCH })

      assert.property(staled(), FOUND)
      assert.deepEqual(Object.keys(told()), [LEAD, IMAGES])
    })

    test('is told to a session started from what went stale, before it publishes', async () => {
      const { client, state, told } = await world()
      state.pinned = { [OTHER_RESEARCH]: [FOUND, IDENTITY] }

      await fieldsSuperseded(client, ANSWERED)

      assert.sameMembers(told()[OTHER_RESEARCH]![0]!, [IDENTITY, FOUND])
    })

    test('makes a facts record stale by its quantity only where the answer set none', async () => {
      const counted = { ...ANSWERED, subjectId: OTHER_LOT, fields: ['quantity' as const] }
      const { client, staled } = await world()

      await fieldsSuperseded(client, counted)
      assert.deepEqual(staled(), {})

      await fieldsSuperseded(client, { ...counted, quantityUnset: true })
      assert.deepEqual(staled(), { [FACTS]: 'answer_received' })
    })

    test('is told to each session naming a value it was about, once, and not twice', async () => {
      const steps: RevisionChangeDto = {
        kind: 'answer',
        question_id: testId('5', 1),
        answer_id: testId('5', 2),
        steps: [{ step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } }],
      }
      const about = { ...ANSWERED, changes: [steps], about: ['quantity' as const] }
      const named = { id: testId('7', 6), by: RESEARCH, on: [], names: { quantity: '480' } }
      const kinds = (fake: Awaited<ReturnType<typeof world>>) =>
        fake
          .items(RESEARCH)
          .map(({ changes }) => (changes as RevisionChangeDto[]).map(({ kind }) => kind))

      const confirmed = await world([named])
      await fieldsSuperseded(confirmed.client, { ...about, fields: ['quantity'] })
      assert.deepEqual(kinds(confirmed), [['answer']])
      assert.deepEqual(confirmed.staled(), {})

      const other = await world([{ ...named, names: { packaging: { kind: 'bag' } } }])
      await fieldsSuperseded(other.client, { ...about, fields: ['quantity'] })
      assert.deepEqual(kinds(other), [])

      const already = await world([named])
      await fieldsSuperseded(already.client, { ...about, fields: ['quantity'], told: [RESEARCH] })
      assert.deepEqual(kinds(already), [])
      const moved: RevisionChangeDto = {
        kind: 'field',
        subject_id: LOT,
        field: 'quantity',
        from: '500',
        to: '480',
      }
      await fieldsSuperseded(already.client, {
        ...about,
        changes: [steps, moved],
        told: [RESEARCH],
      })
      assert.deepEqual(kinds(already), [['field', 'proposal']], 'all but the answer')
    })

    test('nothing relies on changes nothing', async () => {
      const { client, staled, told } = await world()

      const result = await fieldsSuperseded(client, { ...ANSWERED, fields: ['markings'] })

      assert.deepEqual(result, { stale: [], notified: [] })
      assert.deepEqual([staled(), told()], [{}, {}])
    })
  })

  describe('an observation', () => {
    test('that joins a lot is new evidence to each of its sessions', async () => {
      const { client, items, state } = await world()

      assert.deepEqual(await observationAdded(client, LOT, PHOTO), [RESEARCH, IMAGES])
      assert.deepEqual(items(RESEARCH), [EVIDENCE])

      await observationAdded(client, LOT, PHOTO)
      assert.lengthOf(items(RESEARCH), 1, 'the same join is told once')
      state.version = '5'
      await observationAdded(client, LOT, PHOTO)
      assert.lengthOf(items(RESEARCH), 2, 'it left and came back')
      assert.deepEqual(await observationAdded(client, LOT, testId('9', 9)), [])
    })

    test('that leaves makes stale what cites it, and all the lot’s sessions hear', async () => {
      const { client, items, staled, told } = await world()

      const stale = await observationRemoved(client, LOT, PHOTO, OTHER_LOT, BY_OPERATOR)

      assert.deepEqual(stale, [IDENTITY])
      assert.deepEqual(Object.keys(staled()).sort(), [IDENTITY, FOUND, CROPS])
      assert.deepEqual(told()[LEAD], [[IDENTITY]])
      assert.deepEqual(told()[RESEARCH], [[FOUND], []])
      const moved = { kind: 'observation', observation_id: PHOTO, lot_from: LOT, lot_to: OTHER_LOT }
      assert.deepEqual((items(LEAD)[0]!.changes as object[])[0], moved)
      assert.deepEqual(items(RESEARCH)[1]!.changes, [moved])
    })
  })

  test('a lot session that cited an observation is told once when it leaves', async () => {
    const { client, told } = await world()

    await observationRemoved(client, OTHER_LOT, OTHER_PHOTO, null, BY_OPERATOR)

    assert.deepEqual(told(), { [LEAD]: [[FACTS]], [OTHER_RESEARCH]: [[OTHER_FOUND]] })
  })

  describe('an operator’s correction', () => {
    const before = { count: { before: 1, after: 2 } }
    const region = (x: number) => ({
      kind: 'pixels' as const,
      x,
      y: 0,
      width: 10,
      height: 10,
      source_width: 640,
      source_height: 480,
    })
    const corrected = { batchId: BATCH, observationId: PHOTO, revision: '7' }

    test('of what the photo shows is told to the lead and the lot’s sessions', async () => {
      const { client, items, staled, told } = await world()

      const { notified } = await observationCorrected(client, {
        ...corrected,
        region: { before: region(0), after: region(5) },
      })

      assert.deepEqual(staled(), {
        [IDENTITY]: 'operator_correction',
        [FOUND]: 'operator_correction',
        [CROPS]: 'operator_correction',
      })
      assert.deepEqual(notified, [LEAD, RESEARCH, IMAGES])
      assert.deepEqual(told(), {
        [LEAD]: [[IDENTITY]],
        [RESEARCH]: [[FOUND]],
        [IMAGES]: [[CROPS]],
      })
      assert.deepInclude(items(LEAD)[0], {
        source: { kind: 'operator', actor_id: OWNER.actor_id },
        brief_revision: '7',
      })
    })

    test('of a count is not told to a lot whose work it left standing', async () => {
      const { client, staled, told } = await world()

      const { notified } = await observationCorrected(client, { ...corrected, ...before })

      assert.deepEqual(staled(), {}, 'an identity cannot rest on a count')
      assert.deepEqual(notified, [LEAD])
      assert.deepEqual(told(), { [LEAD]: [[]] })
    })

    test('reaches the lot’s sessions, and not a lead that has ended', async () => {
      const { client, state, told } = await world()
      state.ended = [LEAD]
      const moved = { before: region(0), after: region(5) }

      await observationCorrected(client, {
        ...corrected,
        observationId: OTHER_PHOTO,
        region: moved,
      })
      assert.deepEqual(told(), { [LEAD]: [[FACTS]], [OTHER_RESEARCH]: [[OTHER_FOUND]] })

      const unused = testId('9', 3)
      state.lots[unused] = LOT
      const { notified } = await observationCorrected(client, {
        ...corrected,
        observationId: unused,
        region: moved,
      })
      assert.deepEqual(notified, [RESEARCH, IMAGES])
    })

    test('made by the lead itself says so, and why its work is stale', async () => {
      const { client, items, staled } = await world()

      await observationCorrected(client, {
        ...corrected,
        region: { before: region(0), after: region(5) },
        origin: { by: 'session', attemptId: testId('a', 1) },
      })

      assert.strictEqual(staled()[FOUND], 'source_superseded')
      assert.deepInclude(items(RESEARCH)[0]!.source as object, {
        kind: 'session',
        stage: 'examine',
      })
    })
  })

  describe('evidence', () => {
    const removed = {
      batchId: BATCH,
      evidenceIds: [EVIDENCE.evidence_id],
      lotIds: [LOT],
      leadEvidenceIds: [EVIDENCE.evidence_id],
      revision: '4',
    }

    test('removed takes with it all that rests on it, and the lead hears in its own words', async () => {
      const { client, items, staled, state } = await world()
      state.lots = { [PHOTO]: LOT }

      const result = await evidenceRemoved(client, removed)

      assert.deepEqual(result, { stale: [IDENTITY], notified: [LEAD, RESEARCH, IMAGES] })
      assert.deepEqual(new Set(Object.values(staled())), new Set(['evidence_removed']))
      assert.lengthOf(Object.keys(staled()), 3)
      assert.include(items(LEAD)[0]!.reason, 'from this batch')
      assert.include(items(RESEARCH).at(-1)!.reason, 'this lot used')
    })

    test('removed tells the lead nothing of a file it never knew, unless it relied on it', async () => {
      const relied = await world()
      relied.state.lots = { [PHOTO]: LOT }
      await evidenceRemoved(relied.client, { ...removed, leadEvidenceIds: [] })
      assert.include(relied.items(LEAD)[0]!.reason, 'from this batch')

      const { client, state } = await world()
      state.lots = {}
      const unread = await evidenceRemoved(client, { ...removed, leadEvidenceIds: [] })
      assert.deepEqual(unread.notified, [RESEARCH, IMAGES])
    })

    test('removed or restored together, the lead is told of its own and those it knows', async () => {
      const [own, known, other] = [1, 2, 3].map((n) => testId('d', n)) as [string, string, string]
      const { client, items, state } = await world()
      state.lots = {}
      state.known = [known]
      const together = { batchId: BATCH, leadEvidenceIds: [own] }
      const named = (lineage: string) =>
        items(lineage).flatMap(({ changes, evidence_id }) =>
          changes
            ? (changes as RevisionChangeDto[]).map((change) =>
                change.kind === 'evidence' ? change.evidence_id : change.kind,
              )
            : [evidence_id],
        )

      await evidenceRemoved(client, {
        ...together,
        evidenceIds: [own, known, other],
        lotIds: [LOT],
        revision: '4',
      })
      assert.deepEqual(named(LEAD), [own, known])
      assert.deepEqual(named(RESEARCH), [own, known, other], 'a lot’s sessions hear of them all')

      await evidenceRestored(client, {
        ...together,
        versions: [own, known, other].map((evidenceId, n) => ({
          evidenceId,
          versionId: testId('c', n + 1),
        })),
        revision: '5',
      })
      assert.deepEqual(named(LEAD), [own, known, own, known])
    })

    test('removed is told to the lot’s sessions alone once the lead has ended', async () => {
      const { client, state } = await world()
      state.lots = {}
      state.ended = [LEAD]

      const { notified } = await evidenceRemoved(client, removed)

      assert.deepEqual(notified, [RESEARCH, IMAGES])
    })

    test('restored is new evidence to the lead, while it can be told', async () => {
      const { client, items, state } = await world()
      const restored = {
        batchId: BATCH,
        versions: [{ evidenceId: EVIDENCE.evidence_id, versionId: EVIDENCE.version_id }],
        leadEvidenceIds: [EVIDENCE.evidence_id],
        revision: '5',
      }

      assert.deepEqual(await evidenceRestored(client, restored), [LEAD])
      assert.deepEqual(items(LEAD), [EVIDENCE])
      state.ended = [LEAD]
      assert.deepEqual(await evidenceRestored(client, { ...restored, revision: '6' }), [])
    })
  })

  describe('a regrouped lot', () => {
    test('is told to who published for it only when the operator did it', async () => {
      const { client, items, staled } = await world()

      await lotRegroupedNotices(client, [IDENTITY, FACTS], BY_OPERATOR)

      assert.deepEqual(staled(), { [FOUND]: 'lot_regrouped', [CROPS]: 'lot_regrouped' })
      assert.deepEqual(
        items(LEAD).map(({ fields }) => fields),
        [['identity'], ['quantity']],
      )
      const other = await world()
      await lotRegroupedNotices(other.client, [IDENTITY], {
        origin: { by: 'session', attemptId: testId('a', 1) },
        briefRevision: '7',
      })
      assert.deepEqual(other.items(LEAD), [])
      assert.lengthOf(other.items(RESEARCH), 1, 'what rested on it still hears')
    })
  })

  test('a deployment without Processing has no one to tell', async () => {
    const { client, queries, state } = await world()
    state.visible = false
    const asked = queries.length

    await observationAdded(client, LOT, PHOTO)
    await observationRemoved(client, LOT, PHOTO, null, BY_OPERATOR)
    await observationCorrected(client, { batchId: BATCH, observationId: PHOTO, revision: '7' })
    await lotRegroupedNotices(client, [IDENTITY], BY_OPERATOR)
    await fieldsSuperseded(client, ANSWERED)
    const { evidence_id: evidenceId, version_id: versionId } = EVIDENCE
    const photo = { batchId: BATCH, revision: '4', leadEvidenceIds: [evidenceId] }
    await evidenceRemoved(client, { ...photo, evidenceIds: [evidenceId], lotIds: [LOT] })
    await evidenceRestored(client, { ...photo, versions: [{ evidenceId, versionId }] })

    assert.lengthOf(queries.slice(asked), 7, 'each asks only whether Processing is there')
  })

  test('a stale proposal is told with its own kind, and one that is not stored is refused', async () => {
    const { client } = await world()

    assert.deepEqual(await staleChanges(client, [FOUND, IDENTITY], 'lot_regrouped'), [
      {
        kind: 'proposal',
        proposal_id: IDENTITY,
        proposal_kind: 'examine-identity/2',
        state: 'stale',
        reason: 'lot_regrouped',
      },
      {
        kind: 'proposal',
        proposal_id: FOUND,
        proposal_kind: 'research/1',
        state: 'stale',
        reason: 'lot_regrouped',
      },
    ])
    await expect(staleChanges(client, [testId('7', 9)], 'lot_regrouped')).rejects.toThrow(
      'processing_proposal_missing',
    )
  })

  describe('a long revision', () => {
    const change = (n: number, value = 'x'): RevisionChangeDto => ({
      kind: 'proposal',
      proposal_id: testId('7', n + 1),
      proposal_kind: value,
      state: 'published',
    })
    const notify = async (changes: RevisionChangeDto[]) => {
      const { client, items } = await world()
      await notifyRevision(
        client,
        RESEARCH,
        'long',
        { fields: ['identity'], reason: 'Changed.', changes },
        BY_OPERATOR,
      )
      return items(RESEARCH)
    }
    const changesIn = (item: { changes?: unknown }) => item.changes as RevisionChangeDto[]

    test('is split into numbered parts that together leave nothing out', async () => {
      const changes = Array.from({ length: 101 }, (_, n) => change(n))

      const parts = await notify(changes)

      assert.deepEqual(
        parts.map(({ part }) => part),
        [
          { index: 1, count: 2 },
          { index: 2, count: 2 },
        ],
      )
      assert.deepEqual(parts.flatMap(changesIn), changes)
      assert.notProperty((await notify(changes.slice(1)))[0], 'part')
    })

    test('leaves a long reading to the brief, naming it', async () => {
      // As much as one reading may hold, in letters of three bytes each
      const long = (letter: string) => ({
        markings: Array.from({ length: 32 }, () => letter.repeat(256)),
        text: letter.repeat(2048),
      })
      const reading: RevisionChangeDto = {
        kind: 'reading',
        observation_id: PHOTO,
        reading_from: long('電'),
        reading_to: long('抵'),
      }

      const [item] = await notify([reading, change(1)])

      assert.strictEqual(item!.values_in_brief, true)
      assert.deepEqual(changesIn(item!), [
        { kind: 'reading_in_brief', observation_id: PHOTO, revision: '7' },
        change(1),
      ] as RevisionChangeDto[])
    })
  })
})
