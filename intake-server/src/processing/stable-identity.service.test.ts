import {
  validate,
  type CaptureSnapshotDto,
  type StageProposalDto,
  type RevisionChangeDto,
} from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { lotInput, SEALED } from '#test/support/fake-lot-work.ts'
import { matchResult, partCandidate, UNBOUND } from '#test/support/match-results.ts'
import { identityContent } from './match/identity.service.ts'
import { coveredOf, decisionModes, outcomeRecord } from './match/outcome.ts'
import { keysDigest } from './match/state.service.ts'
import {
  builtOn,
  claimPinnedIdentity,
  currentLotFacts,
  lotRetired,
  onLeadIdentity,
  proposalKinds,
  reliedObservationSet,
  supersedeEarlierFacts,
} from './stable-identity.service.ts'

useSystemClock()

const [{ lot: LOT, job: RESEARCH }] = LOTS as [(typeof LOTS)[0]]
const LEAD = testId('2', 9)
/** Examine's identities of the lot, and what Research published from the first, then from that. */
const [EARLIER, PUBLISHED, FOUND, CROPS] = [1, 2, 3, 4].map((n) => testId('7', n)) as [
  string,
  string,
  string,
  string,
]
const VERSION = '3'
/** The operator's first correction of what Examine said the lot is. */
const OPERATOR = { kind: 'operator', revision: '1' } as const

/** An identity Examine published, resting on this version of the lot's observations. */
function identityOn(version: string, change: object = {}) {
  const value = examineIdentity({ subject_id: LOT })
  const proposal = {
    ...value,
    relies_on: {
      fields: ['identity' as const],
      sources: [{ kind: 'observation_set' as const, lot_id: LOT, version }],
    },
    ...change,
  }
  validate('StageProposal', proposal)
  return proposal as StageProposalDto
}

const PART_ID = testId('9', 1)

/** Capture with the lot on Part 144, where the operator's correction keeps what it searched. */
function onExistingPart(snapshot: CaptureSnapshotDto): CaptureSnapshotDto {
  const part: CaptureSnapshotDto['parts'][number] = {
    id: PART_ID,
    label: 'Resistor',
    revision: '1',
    choice: {
      mode: 'set',
      value: {
        observation_id: testId('9', 2),
        pk: '144',
        model: 'part',
        target_context_id: snapshot.target_context_id,
      },
    },
  }
  const lots = snapshot.lots.map((lot) =>
    lot.id === LOT ? { ...lot, origin: 'agent' as const, part_subject_id: part.id } : lot,
  )
  const on = { ...snapshot, lots, parts: [part] }
  validate('CaptureSnapshot', on)
  return on
}

/**
 * After Examine's identity found nothing, the operator corrected it, and chose to fill in what the
 * Part it then found lacks. The lot's Research was sealed with that or, when `early`, before it.
 */
function correct(
  { conclude, examine, find }: ReturnType<typeof fakeLotClaim>,
  { early }: { early: boolean },
) {
  examine(LOT, EARLIER)
  const { keys } = matchResult()
  const said = identityContent(OPERATOR, { amendments: [], notes: [] }, keys)
  const binding = { ...UNBOUND, part_subject_id: PART_ID, part_pk: '144' }
  Object.assign(find('processing_match', { lot_id: LOT })[0]!, {
    binding,
    identity_bytes: Buffer.from(canonicalRecord(OPERATOR)),
    identity_content_digest: sha256(Buffer.from(said)),
    identity_revision: '2',
  })

  const basis = { kind: 'decision', decision: 'fill_gaps' } as const
  const part = partCandidate({ missing: [{ kind: 'datasheet' }] })
  // The question about the Part took the revision before.
  conclude(outcomeRecord(LOT, 3n, basis, decisionModes('fill_gaps', part)), part)
  const latest = { lot_id: LOT, generation: '2' }
  find('processing_match_search', latest)[0]!.keys_digest = keysDigest(keys)
  Object.assign(find('processing_match_outcome', latest)[0]!, {
    keys_digest: keysDigest(keys),
    covered_bytes: Buffer.from(coveredOf({ candidates: [part] })),
    question_id: testId('5', 1),
  })

  const input = early
    ? lotInput(LOT, undefined, { ...SEALED, identity_revision: '1' }, [EARLIER])
    : lotInput(LOT, undefined, {
        outcome: { revision: '3', basis },
        mode: { stage: 'research', mode: 'gaps', fields: ['datasheet'] },
        binding,
        identity_revision: '2',
      })
  Object.assign(find('processing_input', { id: LOTS[0]!.input })[0]!, {
    manifest_bytes: input.bytes,
    manifest_digest: input.digest,
  })
}

/**
 * A lot whose Research a group is running: on an identity Examine published before, or, when
 * `corrected`, on the Part Match found for what the operator said the lot is. `early` Research was
 * sealed before that correction.
 */
async function world({ started = true, corrected = false, early = false } = {}) {
  const state = {
    /** Which proposals rest on each, by the one they rest on. */
    resting: { [EARLIER]: [FOUND], [FOUND]: [CROPS] } as Record<string, string[]>,
    owners: { [FOUND]: RESEARCH, [CROPS]: RESEARCH, [EARLIER]: LEAD } as Record<string, string>,
    facts: [] as string[],
    /** Identities whose basis Capture no longer matches, and whose lot was retired. */
    broken: [] as unknown[],
    retired: false,
  }
  const stale = () => fake.tables.processing_proposal_stale!.map(({ proposal_id }) => proposal_id)
  const fresh = (ids: readonly string[]) => ids.filter((id) => !stale().includes(id))
  const fake = fakeLotClaim({
    tables: { agent_slot: [] },
    routes: [
      // `selectProposalValueBytes`: what Examine published now
      {
        match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
        reply: () => [{ value_bytes: Buffer.from(canonicalRecord(identityOn(VERSION))) }],
      },
      // `lockObservationSetVersion`
      {
        match: /^select "observation_set_version" from "capture_lot" .* for update$/,
        reply: () => [[VERSION]],
      },
      // `selectOtherLotIdentities` and `selectOtherLotFacts`
      {
        match: "p.id<>$3 AND p.relies_on->'fields' ? 'identity'",
        reply: () => fresh([EARLIER]).map((id) => ({ id })),
      },
      {
        match: "->>'schema_version'='examine-facts/1'\n",
        reply: ([, , published]) =>
          fresh(state.facts)
            .filter((id) => id !== published)
            .map((id) => ({ id })),
      },
      // `selectFreshJobProposals`: only Research published
      {
        match: 'public.processing_proposal_job("processing_proposal"."id")',
        reply: ([job]) => (job === RESEARCH ? fresh([FOUND, CROPS]).map((id) => [id]) : []),
      },
      // `selectProposalsCitingProposals` and `selectProposalsBuiltOn`
      {
        match: 'unnest($2::uuid[]) AS stale(id)',
        reply: ([, ids]) =>
          fresh((ids as string[]).flatMap((id) => state.resting[id] ?? [])).map((id) => ({
            id,
            lineage: state.owners[id],
            fields: ['identity'],
          })),
      },
      {
        match: 'WITH RECURSIVE built(id)',
        reply: ([, ids]) => {
          const found = [...(ids as string[])]
          for (const id of found) {
            found.push(...fresh(state.resting[id] ?? []).filter((next) => !found.includes(next)))
          }
          return found.map((id) => ({ id }))
        },
      },
      // `selectProposalKinds`, `selectProposalAttemptId` and `selectAttemptStage`
      {
        match: "'schema_version' AS kind",
        reply: ([ids]) =>
          (ids as string[]).map((id) => ({
            id,
            kind: id === FOUND || id === CROPS ? 'research/1' : 'examine-identity/2',
          })),
      },
      {
        match: 'SELECT attempt_id FROM public.processing_proposal WHERE id=$1',
        reply: () => [{ attempt_id: testId('a', 9) }],
      },
      {
        match: 'SELECT j.stage FROM public.processing_attempt a',
        reply: () => [{ stage: 'examine' }],
      },
      // `selectFailingProposals`: asked for stale ones too, or for broken bases alone
      {
        match: /\$1::uuid.*\$2::uuid\[\]/s,
        reply: ([, ids, withStale]) =>
          (ids as unknown[])
            .filter((id) => state.broken.includes(id) || (withStale && stale().includes(id)))
            .map((id) => ({ root: id, id })),
      },
      // `insertBrokenPinsStale`: only the rows it added are returned
      {
        match: 'ON CONFLICT DO NOTHING RETURNING proposal_id AS id',
        reply: ([ids, reason]) => {
          const added = fresh(ids as string[])
          for (const proposal_id of added) {
            fake.tables.processing_proposal_stale!.push({ proposal_id, reason })
          }
          return added.map((id) => ({ id }))
        },
      },
      {
        match: 'INSERT INTO public.processing_proposal_stale(proposal_id,reason)\n',
        reply: ([ids, reason]) => {
          for (const proposal_id of ids as string[]) {
            fake.tables.processing_proposal_stale!.push({ proposal_id, reason })
          }
          return []
        },
      },
      // `selectProposalOwners`
      {
        match: 'JOIN public.capture_lot_retirement r ON r.lot_id=ib.lot_id',
        reply: ([ids]) =>
          (ids as string[]).map((id) => ({
            id,
            lineage: state.owners[id],
            revision: '2',
            retired: state.retired,
          })),
      },
      // `selectLotRetirement`
      {
        match: 'SELECT 1 FROM public.capture_lot_retirement WHERE lot_id=$1',
        reply: () => (state.retired ? [{}] : []),
      },
    ],
  })
  if (corrected) {
    correct(fake, { early })
  } else {
    fake.examine(LOT, EARLIER)
  }
  fake.tables.agent_session!.push({
    attempt_id: testId('a', 9),
    session_lineage_id: LEAD,
    session_state: 'waiting_input',
  })
  // The group as it was before the claim fixture released its lots
  for (const [index, { job }] of LOTS.entries()) {
    Object.assign(fake.job(job)!, {
      state: 'running',
      current_attempt_id: GROUP.attempt,
      unclaimed_since: null,
    })
    Object.assign(fake.tables.processing_attempt_lot![index]!, { state: 'active', ended_at: null })
  }
  const session = fake.tables.agent_session![0]!
  Object.assign(session, { turn_count: started ? '2' : '0', native_session_id: null })
  const attempt = fake.find('processing_attempt', { id: GROUP.attempt })[0]!
  attempt.state = started ? 'running' : 'queued'
  const client = await fake.pool.connect()
  const taken = await captureInTransaction(client, fake.config, BATCH)
  const snapshot = corrected ? onExistingPart(taken.snapshot) : taken.snapshot
  const publish = (proposal = identityOn(VERSION)) =>
    onLeadIdentity(client, snapshot, proposal, PUBLISHED)
  const searched = fake.find('processing_match_search', { lot_id: LOT }).length
  /** What the lot's Research session was told of proposals: each with its new state. */
  const toldOf = (lineage: string) =>
    fake
      .told()
      .filter((item) => item.lineage === lineage)
      .map(({ changes }) =>
        (changes as unknown as RevisionChangeDto[]).flatMap((change) =>
          change.kind === 'proposal' ? [`${change.proposal_id} ${change.state}`] : [],
        ),
      )
  const searches = () =>
    fake
      .find('processing_match_search', { lot_id: LOT })
      .slice(searched)
      .map(
        ({ request_bytes }) =>
          strictJson(String(request_bytes)) as { reason: string; identity: object },
      )
  return {
    ...fake,
    attempt,
    client,
    publish,
    searches,
    session,
    stale,
    facts: state,
    toldOf,
  }
}

describe('stable-identity.service', () => {
  describe('an identity on the lot’s observations now', () => {
    test('is searched, and stops the work on the one before, telling its session once', async () => {
      const { members, publish, searches, stale, toldOf } = await world()

      assert.strictEqual(await publish(), 'searching')

      assert.lengthOf(searches(), 1)
      assert.deepInclude(searches()[0], {
        reason: 'examine',
        identity: { kind: 'examine', proposal_id: PUBLISHED },
      })
      assert.strictEqual(members()[0], 'released')
      assert.deepEqual([...stale()].sort(), [EARLIER, FOUND, CROPS].sort())
      assert.deepEqual(toldOf(RESEARCH), [
        [`${PUBLISHED} published`, `${EARLIER} stale`, `${FOUND} stale`, `${CROPS} stale`],
      ])
    })

    test('tells another session once that what it published rests on the one before', async () => {
      const { facts, publish, stale, toldOf } = await world()
      const other = LOTS[1]!.job
      facts.owners[CROPS] = other

      await publish()

      assert.include(stale(), CROPS)
      assert.deepEqual(toldOf(other), [
        [`${PUBLISHED} published`, `${EARLIER} stale`, `${CROPS} stale`],
      ])
    })

    test('leaves the session’s other lots at work', async () => {
      const { job, members, publish } = await world()

      await publish()

      assert.deepEqual(members().slice(1), ['active', 'active'])
      assert.strictEqual(job(LOTS[1]!.job)!.state, 'running')
    })

    test('replaces work that never began without a word to it', async () => {
      const queued = await world({ started: false })
      queued.facts.resting = {}
      await queued.publish()
      assert.strictEqual(queued.members()[0], 'released')
      assert.deepEqual(queued.toldOf(RESEARCH), [])

      // A first turn waiting for its runner has begun nothing; one with a child, or a session
      // its provider named, has
      for (const [turn_child, native_session_id, told] of [
        ['none', null, 0],
        ['host', null, 1],
        ['none', 'native', 1],
      ] as const) {
        const first = await world()
        first.facts.resting = {}
        Object.assign(first.session, { turn_count: '1', native_session_id })
        first.tables.agent_slot!.push({ attempt_id: GROUP.attempt, turn_child })
        await first.publish()
        assert.lengthOf(first.toldOf(RESEARCH), told, `${turn_child} ${native_session_id}`)
      }
    })
  })

  describe('an identity published over an operator’s correction that stands', () => {
    test('leaves work resting on the correction alone, and Match searches the correction again', async () => {
      const { facts, find, members, publish, searches, stale, toldOf } = await world({
        corrected: true,
      })
      facts.resting = {}

      assert.strictEqual(await publish(), 'searching')

      assert.strictEqual(members()[0], 'active')
      assert.deepEqual(stale(), [EARLIER])
      assert.deepEqual(toldOf(RESEARCH), [])
      assert.lengthOf(searches(), 1)
      assert.deepInclude(searches()[0], { reason: 'operator', identity: OPERATOR })
      const [match] = find('processing_match', { lot_id: LOT })
      assert.strictEqual(match!.identity_revision, '2', 'the lot is what it was')
    })

    test('stops work that published something resting on the identity before', async () => {
      const { members, publish, stale } = await world({ corrected: true })

      await publish()

      assert.strictEqual(members()[0], 'released')
      assert.deepEqual([...stale()].sort(), [EARLIER, FOUND, CROPS].sort())
    })

    test('stops work sealed before the correction', async () => {
      const { facts, members, publish } = await world({ corrected: true, early: true })
      facts.resting = {}

      await publish()

      assert.strictEqual(members()[0], 'released')
    })
  })

  test('an identity on earlier observations is stale at once, and one on none is let be', async () => {
    const { publish, searches, stale } = await world()

    assert.strictEqual(await publish(identityOn('2')), 'not_stable')
    assert.deepEqual(stale(), [PUBLISHED])

    const none = identityOn(VERSION, {
      relies_on: {
        fields: ['identity'],
        sources: [{ kind: 'note', note_id: testId('8', 1), text_sha256: 'e'.repeat(64) }],
      },
    })
    assert.isNull(await publish(none))
    assert.deepEqual(searches(), [])
    assert.strictEqual(reliedObservationSet(identityOn('2')), '2')
  })

  describe('claiming work pinned to an identity', () => {
    test('goes ahead while the identity holds', async () => {
      const { client } = await world()

      const claimed = await claimPinnedIdentity(client, [EARLIER])

      assert.deepEqual(claimed, { current: true, repaired: false })
      assert.isTrue((await claimPinnedIdentity(client, [])).current)
    })

    test('whose basis broke stales it and what rests on it, telling Examine once', async () => {
      const { client, facts, stale, toldOf } = await world()
      facts.broken = [EARLIER]

      assert.deepEqual(await claimPinnedIdentity(client, [EARLIER]), {
        current: false,
        repaired: true,
      })
      assert.deepEqual([...stale()].sort(), [EARLIER, FOUND, CROPS].sort())
      assert.deepEqual(toldOf(LEAD), [[`${EARLIER} stale`]])

      assert.isFalse((await claimPinnedIdentity(client, [EARLIER])).repaired)
      assert.lengthOf(toldOf(LEAD), 1)
    })

    test('does not ask Examine again for a lot since retired', async () => {
      const { client, facts, toldOf } = await world()
      assert.isFalse(await lotRetired(client, LOT))
      Object.assign(facts, { broken: [EARLIER], retired: true })

      assert.isTrue((await claimPinnedIdentity(client, [EARLIER])).repaired)
      assert.deepEqual(toldOf(LEAD), [])
      assert.isTrue(await lotRetired(client, LOT))
    })
  })

  test('a lot has one facts record: publishing another stales the last', async () => {
    const { client, facts, stale } = await world()
    const [last, next] = [testId('7', 7), testId('7', 8)]
    facts.facts = [last]
    assert.strictEqual(await currentLotFacts(client, BATCH, LOT), last)

    facts.facts = [last, next]
    assert.deepEqual(await supersedeEarlierFacts(client, BATCH, LOT, next), [last])
    assert.deepEqual(stale(), [last])
    assert.strictEqual(await currentLotFacts(client, BATCH, LOT), next)
    assert.deepEqual(await supersedeEarlierFacts(client, BATCH, LOT, next), [])
  })

  test('what is built on a proposal is found at any depth', async () => {
    const { client } = await world()

    assert.deepEqual(await builtOn(client, BATCH, [EARLIER]), [EARLIER, FOUND, CROPS])
    assert.deepEqual(await builtOn(client, BATCH, []), [])
    assert.deepEqual(
      await proposalKinds(client, [EARLIER, FOUND]),
      new Map([
        [EARLIER, 'examine-identity/2'],
        [FOUND, 'research/1'],
      ]),
    )
  })
})
