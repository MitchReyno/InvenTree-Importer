import type {
  MatchDecisionDto,
  MatchIdentityDto,
  MatchKeyDto,
  MatchPartCandidateDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { examineIdentity, testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { outcomeRow } from '#test/support/fake-lot-work.ts'
import { matchResult, partCandidate, UNBOUND } from '#test/support/match-results.ts'
import { decisionModes, outcomeRecord, type MatchResult } from './outcome.ts'
import { matchQuestion } from './questions.ts'
import { decidedPartOf, fillTargetOf, locationProposalOf, readBatchMatch } from './read.service.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS.map(({ lot }) => lot) as [string, string, string]
const PLACE = { pk: '43' }
/** The Part InvenTree holds for the first lot, which lacks one parameter. */
const PART = partCandidate({
  missing: [{ kind: 'parameter', template: '12' }],
})
const bytesOf = (value: unknown) => Buffer.from(canonicalRecord(value))

function world(setup?: Parameters<typeof fakeLotClaim>[0]) {
  const fake = fakeLotClaim(setup)
  const row = (table: string, lot_id = FIRST) => fake.find(table, { lot_id })[0]!
  /** The first lot's search found this. */
  const found = (change: Partial<MatchResult>) => {
    const bytes = bytesOf(matchResult({ lot_id: FIRST, generation: '1', ...change }))
    Object.assign(row('processing_match_search'), {
      result_bytes: bytes,
      result_digest: sha256(bytes),
    })
  }
  /** The operator decided the first lot, about the Part its search found. */
  const decide = (decision: MatchDecisionDto, part: MatchPartCandidateDto = PART) => {
    found({ candidates: [part], verdict: 'exact' })
    const outcome = outcomeRecord(
      FIRST,
      1n,
      { kind: 'decision', decision },
      decisionModes(decision, part),
    )
    Object.assign(row('processing_match_outcome'), outcomeRow(outcome), {
      target_part_pk: decision === 'new_part' ? null : part.part.pk,
    })
    Object.assign(row('processing_match'), { state: 'decided' })
  }
  /** Asks the lot which Part it is, at `minute`, answering unless the question is still open. */
  const ask = (n: number, lot_id: string, state: 'open' | 'answered', minute: number) => {
    const id = testId('5', n)
    const at = `2026-01-01 00:0${minute}:00+00`
    const question = bytesOf(
      matchQuestion('candidates', 'Packet A', {
        keys: PART.matched_by.map(({ key }) => key),
        candidates: [PART],
        notes: [],
      }),
    )
    fake.tables.processing_match_question!.push({
      id,
      lot_id,
      batch_id: BATCH,
      generation: '1',
      outcome_revision: '1',
      kind: 'candidates',
      question_bytes: question,
      question_digest: sha256(question),
      state,
      asked_at: at,
      closed_at: state === 'open' ? null : at,
      binding: UNBOUND,
    })
    if (state === 'answered') {
      const answer = bytesOf({ answered_at: '2026-01-01T00:09:00.000Z', decision: 'new_part' })
      fake.tables.processing_match_answer!.push({
        question_id: id,
        batch_id: BATCH,
        actor_id: fake.config.actorId,
        answer_bytes: answer,
        answer_digest: sha256(answer),
        answered_at: at,
      })
    }
    return id
  }
  const read = () => readBatchMatch(fake.pool, fake.config, BATCH)
  const first = async () => (await read()).lots[0]!
  return { ...fake, ask, decide, first, found, read, row }
}

describe('match read.service', () => {
  test('each lot shows what its search looked for, found and led to', async () => {
    const { decide, queries, read } = world()
    decide('add_stock')

    const { capture_revision, lots } = await read()

    assert.strictEqual(capture_revision, '2')
    assert.deepEqual(
      lots.map(({ lot_id }) => lot_id),
      [FIRST, SECOND, THIRD],
    )
    assert.deepInclude(lots[0], {
      state: 'decided',
      verdict: 'exact',
      keys: matchResult().keys,
      candidates: [PART],
      target: { part_pk: PART.part.pk, name: PART.part.name },
      decided_at: '2026-01-01T00:00:00.000Z',
      searched_at: '2026-01-01T00:00:00.000Z',
    })
    assert.deepInclude(lots[1], { state: 'clear', verdict: 'none', candidates: [] })
    assert.notProperty(lots[1], 'target')
    assert.notProperty(lots[1], 'decided_at')
    assert.include(queries[1]!.text, 'REPEATABLE READ READ ONLY')
  })

  test('a lot bound to another Part since is searching, with nothing to act on', async () => {
    const { decide, first, rebound } = world()
    decide('add_stock')
    rebound.set(FIRST, { ...UNBOUND, part_pk: '7' })

    const lot = await first()

    assert.deepInclude(lot, {
      state: 'searching',
      candidates: [],
      waits: ['research', 'images'],
    })
    for (const gone of ['outcome', 'target', 'verdict']) {
      assert.notProperty(lot, gone)
    }
  })

  test('a decision names its Part only while it is for the lot’s identity and keys now', async () => {
    for (const change of [{ keys: sha256('other keys') }, { identity_revision: '2' }]) {
      const { conclude, decide, first, searchAgain } = world()
      decide('add_stock')
      assert.property(await first(), 'target')

      searchAgain(FIRST, change)
      assert.notProperty(await first(), 'target', JSON.stringify(change))

      const again = { kind: 'decision', decision: 'add_stock' } as const
      conclude(outcomeRecord(FIRST, 2n, again, decisionModes('add_stock', PART)), PART)
      assert.property(await first(), 'target')
    }
  })

  test('while a new search runs, the last one’s findings stay, without its target', async () => {
    const { decide, first, row, tables } = world()
    decide('add_stock')
    tables.processing_match_search!.push({
      ...row('processing_match_search'),
      generation: '2',
      settlement: null,
      result_bytes: null,
      result_digest: null,
      settled_at: null,
    })
    row('processing_match').search_generation = '2'

    const lot = await first()

    assert.deepInclude(lot, { state: 'searching', generation: '2', settled_generation: '1' })
    assert.lengthOf(lot.candidates, 1)
    assert.notProperty(lot, 'target')
  })

  test('a search that could not reach InvenTree gives no verdict', async () => {
    const { first, found } = world()
    found({ searched: 'unavailable' })

    assert.notProperty(await first(), 'verdict')
  })

  test('a result changed since it was stored is refused', async () => {
    const { read, row } = world()
    row('processing_match_search').result_digest = sha256('other')

    await expect(read()).rejects.toThrow('match_result_corrupt')
  })

  describe('questions', () => {
    test('are listed oldest first, each answered one with its answer', async () => {
      const { ask, read } = world()
      const [newest, oldest, middle] = [
        ask(1, FIRST, 'open', 3),
        ask(2, FIRST, 'answered', 1),
        ask(3, SECOND, 'answered', 2),
      ]

      const { questions } = await read()

      assert.deepEqual(
        questions.map(({ id, state }) => [id, state]),
        [
          [oldest, 'answered'],
          [middle, 'answered'],
          [newest, 'open'],
        ],
      )
      assert.deepEqual(questions[0]!.answer, {
        answered_at: '2026-01-01T00:09:00.000Z',
        decision: 'new_part',
      })
      assert.notProperty(questions[2], 'answer')
    })

    test('an answer changed since it was stored is refused', async () => {
      const { ask, read, tables } = world()
      ask(1, FIRST, 'answered', 1)
      tables.processing_match_answer![0]!.answer_digest = sha256('other')

      await expect(read()).rejects.toThrow('match_answer_corrupt')
    })

    test('a retired lot is not listed, and its open question reads as superseded', async () => {
      const { ask, read } = world({ batch: { retiredLots: [FIRST] } })
      ask(1, FIRST, 'open', 1)
      ask(2, SECOND, 'open', 2)

      const { lots, questions } = await read()

      assert.deepEqual(
        lots.map(({ lot_id }) => lot_id),
        [SECOND, THIRD],
      )
      assert.deepEqual(
        questions.map(({ lot_id, state }) => [lot_id, state]),
        [
          [FIRST, 'superseded'],
          [SECOND, 'open'],
        ],
      )
    })
  })

  describe('what Review may fill in or propose for a lot', () => {
    test('a decision to fill gaps gives the Part and its missing parameters', async () => {
      const { decide, pool } = world()
      const client = await pool.connect()

      decide('fill_gaps')
      assert.deepEqual(await fillTargetOf(client, FIRST), {
        partPk: PART.part.pk,
        missingTemplates: ['12'],
      })
      decide('add_stock')
      assert.isUndefined(await fillTargetOf(client, FIRST))
      assert.isUndefined(await fillTargetOf(client, testId('1', 9)))
    })

    test('a decision gives the Part’s MPN and maker as its search listed them', async () => {
      const { decide, found, pool } = world()
      const client = await pool.connect()
      const identity = {
        part_pk: PART.part.pk,
        makers: [{ mpn: 'LTST-C190', manufacturer: { pk: '61', name: 'Lite-On' } }],
        complete: true,
      }
      const other = { part_pk: '999', makers: [], complete: true }

      assert.isUndefined(await decidedPartOf(client, FIRST))
      decide('add_stock')
      found({ candidates: [PART], verdict: 'exact', part_identities: [other, identity] })
      assert.deepEqual(await decidedPartOf(client, FIRST), {
        decision: 'add_stock',
        targetPartPk: PART.part.pk,
        identity,
      })
      // A search from before identities were kept lists none.
      decide('fill_gaps')
      assert.deepEqual(await decidedPartOf(client, FIRST), {
        decision: 'fill_gaps',
        targetPartPk: PART.part.pk,
      })
      decide('new_part')
      assert.deepEqual(await decidedPartOf(client, FIRST), {
        decision: 'new_part',
        targetPartPk: null,
      })
    })

    test('a decision that adds stock gives the Part and where its stock is kept', async () => {
      const { decide, pool } = world()
      const client = await pool.connect()
      const place = async (decision: MatchDecisionDto) => {
        decide(decision, { ...PART, stock_locations: [PLACE] })
        return locationProposalOf(client, FIRST)
      }

      const proposed = { partPk: PART.part.pk, locationPks: [PLACE.pk] }
      assert.deepEqual(await place('add_stock'), proposed)
      assert.deepEqual(await place('fill_gaps'), proposed)
      assert.isUndefined(await place('new_part'))
      assert.isUndefined(await place('already_imported'))
      assert.isUndefined(await locationProposalOf(client, testId('1', 9)))
    })
  })

  test('an MPN the operator gave is theirs, also by a maker they drafted', async () => {
    const { first, row, tables } = world()
    const keys: MatchKeyDto[] = [{ kind: 'mpn', mpn: 'NM-10K', manufacturer: 'New Maker' }]
    const search = row('processing_match_search')
    const request = JSON.parse(String(search['request_bytes'])) as object
    const bytes = Buffer.from(canonicalRecord({ ...request, keys }))
    Object.assign(search, { request_bytes: bytes, request_digest: sha256(bytes) })

    assert.deepEqual((await first()).merged, [
      { field: 'mpn', value: 'NM-10K', stage: 'operator' },
      { field: 'manufacturer', value: 'New Maker', stage: 'operator' },
    ])

    // Once its photos have left, those of a lot Examine identified can be Examine's.
    const identity = { kind: 'examine', proposal_id: testId('b', 1) }
    const earlier = bytesOf({ ...request, keys, identity })
    const later = bytesOf({ ...request, keys, generation: '2' })
    tables.processing_match_search!.unshift({
      ...search,
      ...{ request_bytes: earlier, request_digest: sha256(earlier) },
    })
    Object.assign(search, {
      ...{ generation: '2', request_bytes: later, request_digest: sha256(later) },
    })
    Object.assign(row('processing_match'), {
      ...{ binding: { ...UNBOUND, operator: true }, search_generation: '2' },
      settled_generation: '2',
    })
    assert.notProperty(await first(), 'merged')
  })

  test('a label is suggested only while the lot’s identity still gives it', async () => {
    const amendment = testId('b', 1)
    const [source] = examineIdentity().sources
    assert.ok(source)
    const evidence = { confidence: 'high' as const, sources: [source] }
    const value: ResearchIdentityV1Dto = {
      ...{ schema_version: 'research-identity/1', subject_id: FIRST, summary: 'Read it.' },
      ...{ sources: [source], relies_on: { fields: ['markings'], sources: [source] } },
      ...{ resolution: 'resolved', mpn: 'AA-10K-T5', mpn_evidence: evidence },
      ...{ manufacturer: 'Yageo', manufacturer_evidence: evidence },
    }
    const { first, row } = world({
      routes: [
        {
          match: 'SELECT s.proposal_id, s.label_suggestion',
          reply: () => [{ proposal_id: amendment, label_suggestion: 'AA-10K-T5 yageo' }],
        },
        {
          match: 'SELECT value_bytes FROM public.processing_proposal WHERE id=$1',
          reply: () => [{ value_bytes: bytesOf(value) }],
        },
      ],
    })
    /** The operator's own MPN, with Research's reading still in the lot's identity. */
    const given = (mpn: string) => {
      const keys: MatchKeyDto[] = [
        { kind: 'mpn', mpn, manufacturer: 'Yageo', manufacturer_pk: '9' },
      ]
      const identity = { kind: 'operator', revision: '4', amendments: [amendment] }
      const search = row('processing_match_search')
      const request = JSON.parse(String(search['request_bytes'])) as object
      const bytes = bytesOf({ ...request, keys, identity, operator_keys: keys })
      Object.assign(search, { request_bytes: bytes, request_digest: sha256(bytes) })
      Object.assign(row('processing_match'), { identity_bytes: bytesOf(identity) })
    }

    given('AA-10K-T5')
    assert.deepEqual((await first()).label_suggestion, {
      label: 'AA-10K-T5 yageo',
      proposal_id: amendment,
    })
    given('AA-10K')
    assert.notProperty(await first(), 'label_suggestion')
  })

  test('an identity nobody has settled a search for shows its keys alone', async () => {
    const { first, row, tables } = world()
    const identity: MatchIdentityDto = { kind: 'operator', revision: '4' }
    tables.processing_match_outcome = []
    Object.assign(row('processing_match_search'), {
      settlement: null,
      result_bytes: null,
      result_digest: null,
      settled_at: null,
    })
    Object.assign(row('processing_match'), {
      settled_generation: '0',
      outcome_revision: '0',
      state: 'searching',
      waits: ['research', 'images'],
    })

    const lot = await first()

    assert.deepInclude(lot, {
      identity,
      state: 'searching',
      candidates: [],
      keys: matchResult().keys,
    })
    assert.notProperty(lot, 'verdict')
    assert.notProperty(lot, 'searched_at')
    assert.notProperty(lot, 'outcome')
  })
})
