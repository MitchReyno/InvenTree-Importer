import {
  validate,
  type ExamineIdentityV2Dto,
  type MatchIdentityDto,
  type ProcessingInputV7Dto,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
  type StageProposalDto,
} from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { IDENTIFY_MODES, outcomeRecord } from '#/processing/match/outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { lotInput, SEALED } from '#test/support/fake-lot-work.ts'
import type { Row } from '#test/support/fake-tables.ts'
import { UNBOUND } from '#test/support/match-results.ts'
import { identityContent } from './identity.service.ts'
import { applyPendingIdentityWork, recordIdentityWork } from './identity-work.service.ts'

useSystemClock()

const [{ lot: LOT, job: JOB }] = LOTS as [(typeof LOTS)[0]]
const [BASE, PUBLISHED, SECOND] = [testId('7', 1), testId('7', 2), testId('7', 3)]
const LEAD = testId('2', 9)
/** Capture bound the lot to an existing Part. */
const ON_PART = { ...UNBOUND, part_subject_id: testId('9', 1), part_pk: '144' }
const [photo] = examineIdentity().sources
const sources = [photo!]
const evidence = { confidence: 'high' as const, sources }
const relies_on = { fields: ['identity' as const], sources }
const bytesOf = (value: unknown) => Buffer.from(canonicalRecord(value))

/** Research says what the lot is. */
function amendment(values: Partial<ResearchIdentityV1Dto>): ResearchIdentityV1Dto {
  const value: ResearchIdentityV1Dto = {
    schema_version: 'research-identity/1',
    subject_id: LOT,
    summary: 'Read the marking.',
    sources,
    relies_on,
    resolution: 'resolved',
    ...(values.mpn === undefined ? {} : { mpn_evidence: evidence }),
    ...(values.manufacturer === undefined ? {} : { manufacturer_evidence: evidence }),
    ...values,
  }
  validate('ResearchIdentityV1', value)
  return value
}
const REFINED = amendment({ mpn: '1N4148W-7-F' })
const ANOTHER = amendment({ mpn: '1N914' })
const UNRESOLVED = amendment({ resolution: 'unresolved', tried: ['The maker’s site.'] })

/** Research found the lot's datasheet, noting other numbers it is sold under. */
function noted(...skus: string[]): ResearchV1Dto {
  const value = {
    schema_version: 'research/1',
    subject_id: LOT,
    summary: 'Found the datasheet.',
    sources,
    relies_on,
    match_notes: skus.map((sku) => ({
      kind: 'alias',
      text: 'Another number',
      key: { kind: 'sku', value: sku },
    })),
  }
  return value as ResearchV1Dto
}

/** A lot Examine identified as a 1N4148, which one Research session works on. */
function world({ lead = false, batch = {} as object } = {}) {
  const proposals = new Map<unknown, unknown>([
    [
      BASE,
      examineIdentity({
        subject_id: LOT,
        candidates: [
          {
            mpn: '1N4148',
            manufacturer: 'Diodes Inc.',
            confidence: 'high',
            sources: examineIdentity().candidates[0]!.sources,
          },
        ],
      }),
    ],
  ])
  const state = {
    binding: UNBOUND,
    /** Proposals that went stale, or rest on an outcome the lot has left. */
    stale: [] as unknown[],
    moved: [] as unknown[],
    /** Proposals that are this lot's own Research or Images output. */
    outputs: [] as unknown[],
    corrupt: false,
    /** Who made the lot, and the label written to it. */
    origin: 'operator',
    label: null as unknown,
  }
  const work = (lot: unknown) =>
    fake
      .find('processing_identity_work', lot === undefined ? {} : { lot_id: lot })
      .filter(
        ({ proposal_id }) =>
          !fake.find('processing_identity_work_settlement', { proposal_id }).length,
      )
  const row = () => fake.find('processing_match', { lot_id: LOT })[0]!
  const fake = fakeLotClaim({
    batch,
    tables: { processing_identity_work: [], processing_identity_work_settlement: [] },
    routes: [
      // `selectProposalSealedValue`, then `selectProposalValueBytes`
      {
        match: 'SELECT value_bytes,value_digest FROM public.processing_proposal WHERE id=$1',
        reply: ([id]) => {
          const value_bytes = bytesOf(proposals.get(id))
          return [{ value_bytes, value_digest: sha256(state.corrupt ? 'other' : value_bytes) }]
        },
      },
      {
        match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
        reply: ([id]) => (proposals.has(id) ? [{ value_bytes: bytesOf(proposals.get(id)) }] : []),
      },
      // `selectProposalJob`
      { match: 'select public.processing_proposal_job("id")', reply: () => [[JOB]] },
      // `selectMergedRevisions`
      {
        match: "WHERE w.lot_id=$1 AND w.lineage_id=$2 AND s.outcome='merged'",
        reply: ([lot, lineage]) =>
          fake
            .find('processing_identity_work', { lot_id: lot, lineage_id: lineage })
            .flatMap(({ proposal_id }) =>
              fake.find('processing_identity_work_settlement', { proposal_id, outcome: 'merged' }),
            )
            .map(({ identity_revision }) => ({ revision: identity_revision })),
      },
      // `selectPendingProposals`
      { match: 'ORDER BY w.recorded_at, w.proposal_id', reply: () => work(undefined) },
      // `selectPendingWork`
      {
        match: 'left join "processing_identity_work_settlement"',
        reply: ([lot]) => work(lot).map(({ proposal_id }) => [proposal_id]),
      },
      // `selectReliesOnMovedOutcome`
      {
        match: 'WITH RECURSIVE rests(root, id)',
        reply: ([ids]) => [{ moved: (ids as unknown[]).some((id) => state.moved.includes(id)) }],
      },
      // `selectFailingProposals`
      {
        match: /\$1::uuid.*\$2::uuid\[\]/s,
        reply: ([, ids]) =>
          (ids as unknown[])
            .filter((id) => state.stale.includes(id))
            .map((id) => ({ root: id, id })),
      },
      // `selectProposalMatchOfLot`
      {
        match: 'SELECT 1 FROM public.processing_proposal_match WHERE',
        reply: ([ids]) =>
          (ids as unknown[]).filter((id) => state.outputs.includes(id)).map(() => ({})),
      },
      // `selectBinding`
      {
        match: 'SELECT public.processing_match_binding($1)',
        reply: () => [{ binding: state.binding }],
      },
      // `selectReliedValues`: no output names a value of the lot's
      { match: "jsonb_to_recordset(p.relies_on->'values')", reply: () => [] },
      // `selectLeadJobOfBatch`
      {
        match: "SELECT id FROM public.processing_job WHERE batch_id=$1 AND stage='examine'",
        reply: () => (lead ? [{ id: LEAD }] : []),
      },
      // `insertSupersededStale`
      {
        match: 'INSERT INTO public.processing_proposal_stale(proposal_id,reason) VALUES ($1,$2)',
        reply: ([proposal_id, reason]) => {
          fake.tables.processing_proposal_stale!.push({ proposal_id, reason })
          return []
        },
      },
      // `selectAttemptStage`
      {
        match: 'SELECT j.stage FROM public.processing_attempt a',
        reply: () => [{ stage: 'research' }],
      },
      // `lockLots`, then `selectSubjectLabel`, `relabelSubject`, `updateFormedLot` and the revision
      {
        match: /^select "id", "origin", "operator_edited".* from "capture_lot"/,
        reply: () => [[LOT, state.origin, false, null, null]],
      },
      { match: /^select "label" from "capture_subject"/, reply: () => [['Lot 1']] },
      {
        match: /^update "capture_subject" set "label"/,
        reply: ([label]) => {
          state.label = label
          return []
        },
      },
      { match: /^(update "capture_(lot|batch)"|insert into "capture_revision")/, reply: () => [] },
      // `updateQuestionBinding` and `updateMatchAsked`
      { match: 'UPDATE public.processing_match_question SET binding=$2', reply: () => [] },
      {
        match: 'UPDATE public.processing_match SET settled_generation=$2',
        reply: ([, settled_generation, outcome_revision, question_id, lotState, waits]) => {
          Object.assign(row(), {
            settled_generation,
            outcome_revision,
            question_id,
            state: lotState,
            waits,
          })
          return []
        },
      },
      // `selectOutcomeSessions`: no other session works on the lot
      { match: 'IS DISTINCT FROM $4\n', reply: () => [] },
    ],
  })
  if (lead) {
    fake.tables.agent_session!.push({
      attempt_id: testId('a', 9),
      session_lineage_id: LEAD,
      session_state: 'waiting_input',
    })
  }
  const identify = (identity: MatchIdentityDto) => {
    row().identity_bytes = bytesOf(identity)
    const base = proposals.get(BASE) as ExamineIdentityV2Dto
    const says = identityContent(identity, { base, amendments: [], notes: [] }, [])
    row().identity_content_digest = sha256(Buffer.from(says))
  }
  identify({ kind: 'examine', proposal_id: BASE })
  const sealed = lotInput(LOT, undefined, {
    ...SEALED,
    binding: UNBOUND,
    identity_revision: '1',
  })
  const manifest = decodeSessionInput(sealed.bytes, sealed.digest) as ProcessingInputV7Dto
  /** Publishes a proposal from the lot's Research session. */
  const publish = async (value: object, id = PUBLISHED, change: object = {}) => {
    proposals.set(id, value)
    const client = await fake.pool.connect()
    await recordIdentityWork(
      client,
      {
        batchId: BATCH,
        lineageId: JOB,
        attemptId: GROUP.attempt,
        manifest: { ...manifest, ...change } as ProcessingInputV7Dto,
      },
      value as StageProposalDto,
      id,
    )
  }
  const refusal = async (value: object, id?: string) => {
    try {
      await publish(value, id)
      return 'recorded'
    } catch (error) {
      return (error as { code?: string }).code
    }
  }
  const recorded = () => fake.tables.processing_identity_work!.length
  const apply = () => applyPendingIdentityWork(fake.pool, fake.config)
  const settled = () => fake.tables.processing_identity_work_settlement!.at(-1)!
  const identity = () => strictJson((row().identity_bytes as Buffer).toString()) as MatchIdentityDto
  /** The keys and reason of the lot's latest search request. */
  const searched = () => {
    const [latest] = fake
      .find('processing_match_search', { lot_id: LOT })
      .sort((a, b) => Number(b.generation) - Number(a.generation))
    return strictJson((latest!.request_bytes as Buffer).toString()) as {
      reason: string
      keys: Row[]
    }
  }
  return {
    ...fake,
    apply,
    identify,
    identity,
    proposals,
    publish,
    recorded,
    refusal,
    row,
    searched,
    settled,
    state,
  }
}

describe('identity-work.service', () => {
  describe('publishing', () => {
    test('what names the lot, or adds a key to it, is kept to be applied', async () => {
      const { publish, tables } = world()

      await publish(REFINED)

      assert.lengthOf(tables.processing_identity_work!, 1)
      assert.deepInclude(tables.processing_identity_work![0], {
        proposal_id: PUBLISHED,
        kind: 'amendment',
        lot_id: LOT,
        lineage_id: JOB,
        attempt_id: GROUP.attempt,
      })
      const other = world()
      await other.publish(noted('296-1395-5-ND'))
      assert.strictEqual(other.tables.processing_identity_work![0]!.kind, 'note')
    })

    test('nothing is kept for Images, or for a note that adds no key', async () => {
      const { publish, recorded } = world()

      await publish(noted())
      await publish({
        ...noted(),
        match_notes: [
          { kind: 'alias', text: 'Same number', key: { kind: 'mpn', value: '1N4148' } },
        ],
      })
      await publish(REFINED, PUBLISHED, { stage: 'images' })

      assert.strictEqual(recorded(), 0)
    })

    test('one piece waits at a time', async () => {
      const { refusal } = world()

      assert.strictEqual(await refusal(REFINED), 'recorded')
      assert.strictEqual(await refusal(ANOTHER, SECOND), 'stale')
    })

    test('it is refused where Match has not searched, or the lot moved since', async () => {
      const attempt = async (change: (setup: ReturnType<typeof world>) => void) => {
        const setup = world()
        change(setup)
        return [await setup.refusal(REFINED), setup.recorded()]
      }

      assert.deepEqual(await attempt(() => {}), ['recorded', 1])
      for (const change of [
        ({ tables }) => {
          tables.processing_match = []
        },
        ({ row }) => {
          row().identity_revision = '2'
        },
        ({ state }) => {
          state.binding = ON_PART
        },
      ] satisfies ((setup: ReturnType<typeof world>) => void)[]) {
        assert.deepEqual(await attempt(change), ['stale', 0])
      }
    })

    test('it may not rest on the lot’s own output, or on work the lot has left', async () => {
      const { refusal, state } = world()
      const resting = {
        ...REFINED,
        relies_on: { ...relies_on, sources: [{ kind: 'proposal', proposal_id: SECOND }] },
      }

      state.outputs = [SECOND]
      assert.strictEqual(await refusal(resting), 'validation_failed')
      Object.assign(state, { outputs: [], moved: [SECOND] })
      assert.strictEqual(await refusal(resting), 'stale')
      state.moved = []
      assert.strictEqual(await refusal(resting), 'recorded')
    })

    test('an identity that holds all it can takes no more', async () => {
      const { identify, proposals, refusal } = world()
      const amendments = Array.from({ length: 15 }, (_, index) => testId('c', index + 1))
      for (const id of amendments) {
        proposals.set(id, REFINED)
      }
      identify({ kind: 'examine', proposal_id: BASE, amendments })

      assert.strictEqual(await refusal(ANOTHER), 'capacity_reached')
      identify({ kind: 'examine', proposal_id: BASE, amendments: amendments.slice(1) })
      assert.strictEqual(await refusal(ANOTHER), 'recorded')
    })
  })

  describe('applying', () => {
    test('work on a lot retired or a batch archived since is let go, telling no one', async () => {
      for (const batch of [{ retiredLots: [LOT] }, { archived: true }]) {
        const { apply, identity, publish, settled, told } = world({ batch })
        await publish(REFINED)

        assert.deepEqual(await apply(), ['superseded'])

        assert.strictEqual(settled().outcome, 'superseded')
        assert.notProperty(identity(), 'amendments')
        assert.deepEqual(told(), [])
      }
    })

    test('a closer name is merged and searched, and its session and the lead are told', async () => {
      const { apply, identity, publish, row, searched, settled, told } = world({ lead: true })
      await publish(REFINED)

      assert.deepEqual(await apply(), ['merged'])

      assert.deepEqual(identity(), { kind: 'examine', proposal_id: BASE, amendments: [PUBLISHED] })
      assert.strictEqual(searched().reason, 'amendment')
      assert.include(JSON.stringify(searched().keys), '1N4148W-7-F')
      assert.deepInclude(settled(), {
        proposal_id: PUBLISHED,
        outcome: 'merged',
        identity_revision: 2n,
        question_id: null,
      })
      assert.strictEqual(row().identity_revision, '2')
      assert.deepEqual(
        told().map(({ lineage, changes }) => [lineage, changes[0]]),
        [JOB, LEAD].map((lineage) => [
          lineage,
          { kind: 'identity', lot_id: LOT, from: '1', to: '2', fields: ['mpn'] },
        ]),
      )
      assert.deepEqual(await apply(), [], 'it is settled once')
    })

    test('the label it gives a lot the operator made is only suggested', async () => {
      const { apply, publish, settled, state } = world()
      await publish(REFINED)
      await apply()

      assert.include(String(settled().label_suggestion), '1N4148W-7-F')
      assert.isNull(state.label)
    })

    test('the label of a lot Examine made, and nobody has edited, is written', async () => {
      const { apply, publish, settled, state } = world()
      state.origin = 'agent'
      await publish(REFINED)
      await apply()

      assert.include(String(state.label), '1N4148W-7-F')
      assert.isNull(settled().label_suggestion)
    })

    test('a session may build on the identity its own amendment made', async () => {
      const { apply, publish, refusal } = world()
      await publish(REFINED)
      await apply()

      assert.strictEqual(
        await refusal(amendment({ manufacturer: 'Diodes Incorporated' }), SECOND),
        'recorded',
      )
    })

    test('another part, or none found, asks the operator without a search', async () => {
      for (const [value, kind, amendments] of [
        [ANOTHER, 'conflict', undefined],
        [UNRESOLVED, 'unresolved', [PUBLISHED]],
      ] as const) {
        const { apply, identity, publish, row, settled, tables } = world()
        await publish(value)

        assert.deepEqual(await apply(), ['question'], kind)

        const [question] = tables.processing_match_question!
        assert.strictEqual(question!.kind, kind)
        assert.deepEqual(identity().amendments, amendments && [...amendments])
        assert.deepInclude(row(), {
          state: 'question',
          question_id: question!.id,
          search_generation: '2',
          settled_generation: '2',
        })
        assert.strictEqual(settled().question_id, question!.id)
      }
    })

    test('a conflict shows the operator both names, and an unresolved lot what was tried', async () => {
      const asked = async (value: object) => {
        const { apply, publish, tables } = world()
        await publish(value)
        await apply()
        return String(tables.processing_match_question![0]!.question_bytes)
      }

      const conflict = await asked(ANOTHER)
      assert.include(conflict, 'Research says this is 1N914; the identity so far is 1N4148')
      assert.include(await asked(UNRESOLVED), 'Tried: The maker’s site.')
    })

    test('a note adds its keys to the search, and does not change what the lot is', async () => {
      const { apply, identity, publish, row, searched, settled, told } = world()
      await publish(noted('296-1395-5-ND'))

      assert.deepEqual(await apply(), ['merged'])

      assert.deepEqual(identity(), { kind: 'examine', proposal_id: BASE, notes: [PUBLISHED] })
      assert.strictEqual(searched().reason, 'note')
      assert.include(JSON.stringify(searched().keys), '296-1395-5-ND')
      assert.strictEqual(row().identity_revision, '1')
      assert.strictEqual(String(settled().identity_revision), '1')
      assert.deepEqual(told(), [])
    })

    test('a note on a lot still to be identified is let go', async () => {
      // No session can publish one now: this holds should the rules on publishing change
      const { apply, conclude, identity, publish } = world()
      conclude(outcomeRecord(LOT, 2n, { kind: 'identify' }, IDENTIFY_MODES))
      await publish(noted('296-1395-5-ND'))

      assert.deepEqual(await apply(), ['ignored'])
      assert.notProperty(identity(), 'notes')
    })

    test('work the lot has moved on from goes stale, and its session is told to read again', async () => {
      const changes = {
        identity: ({ row }) => {
          row().identity_revision = '3'
        },
        binding: ({ state }) => {
          state.binding = ON_PART
        },
        amendment: ({ state }) => {
          state.stale = [PUBLISHED]
        },
        base: ({ state }) => {
          state.stale = [BASE]
        },
        outcome: ({ state }) => {
          state.moved = [PUBLISHED]
        },
      } satisfies Record<string, (setup: ReturnType<typeof world>) => void>
      for (const [name, change] of Object.entries(changes)) {
        const setup = world()
        await setup.publish(REFINED)
        change(setup)

        assert.deepEqual(await setup.apply(), ['superseded'], name)

        assert.deepEqual(
          setup.tables.processing_proposal_stale!.map(({ proposal_id }) => proposal_id),
          [PUBLISHED],
          name,
        )
        const [notice] = setup.told()
        assert.include(notice!.reason, 'publish again', name)
        assert.notProperty(setup.identity(), 'amendments', name)
      }
    })

    test('a note’s keys are taken though its own output went stale', async () => {
      const { apply, publish, state } = world()
      await publish(noted('296-1395-5-ND'))
      state.stale = [PUBLISHED]

      assert.deepEqual(await apply(), ['merged'])
    })

    test('a proposal changed since it was sealed is not applied', async () => {
      const { apply, publish, settled, state } = world()
      await publish(REFINED)
      state.corrupt = true

      await expect(apply()).rejects.toMatchObject({
        code: 'identity_work_failed',
        cause: { message: 'identity_work_proposal_corrupt' },
      })
      assert.isUndefined(settled())
    })
  })
})
