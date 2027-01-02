import type { MatchCandidateDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import { DRAFTED, EXISTING, fakeMatchBatch, PART_PK } from '#test/support/fake-match-batch.ts'
import { partCandidate } from '#test/support/match-results.ts'
import { answerMatchBatch, answerMatchQuestion } from './answers.service.ts'
import { checkMatches, reopenMatch } from './match.service.ts'
import { MATCH_STEP_ID } from './questions.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS.map(({ lot }) => lot) as [string, string, string]
const IDENTITY = testId('7', 1)
const FOUND = partCandidate()
/** Another Part the search found, which Capture has never read. */
const UNREAD = partCandidate({
  part: { pk: '145', name: '10k resistor 0805', has_image: false },
  missing: [{ kind: 'datasheet' }],
})

/** The Part Capture has the lot on, as Match read it. */
const ON = { pk: PART_PK, name: '10k resistor 0603', has_image: false, state: 'active' as const }

/** Lots whose search found something, each asked what to do about it. */
async function world(
  found: Record<string, MatchCandidateDto[]> = { [FIRST]: [FOUND] },
  /** Lots the operator put on the existing Part in Capture before they were searched. */
  onExisting: string[] = [],
) {
  const fake = fakeMatchBatch()
  const asked = new Map<string, { id: string; generation: string }>()
  for (const [lot, candidates] of Object.entries(found)) {
    const own = onExisting.includes(lot)
    if (own) {
      fake.relink(lot, EXISTING)
      fake.matchOf(lot).binding = fake.bindingOf(lot)
    }
    fake.found(lot, candidates, own ? { capture_part: ON } : {})
    await reopenMatch(fake.pool, fake.config, BATCH, lot, `ask ${lot}`)
    const id = String(fake.matchOf(lot).question_id)
    asked.set(lot, { id, generation: String(fake.matchOf(lot).settled_generation) })
  }
  const question = (lot: string) =>
    fake.find('processing_match_question', { id: asked.get(lot)!.id })[0]!
  const answer = (
    value: object,
    { lot = FIRST, key = 'answer', revision = asked.get(lot)!.generation } = {},
  ) =>
    answerMatchQuestion(fake.pool, fake.config, BATCH, asked.get(lot)!.id, key, {
      expected_question_revision: revision,
      steps: [{ step_id: MATCH_STEP_ID, value: { kind: 'choice', ...value } }],
    } as never) as Promise<{ capture_revision: string }>
  /** Chooses an option, as an answer to another step than the one asked. */
  const misplaced = (option_id: string) =>
    answerMatchQuestion(fake.pool, fake.config, BATCH, asked.get(FIRST)!.id, 'misplaced', {
      expected_question_revision: asked.get(FIRST)!.generation,
      steps: [{ step_id: 'another', value: { kind: 'choice', option_id } }],
    } as never)
  const choose = (option_id: string, options?: Parameters<typeof answer>[1]) =>
    answer({ option_id }, options)
  const together = async (lots: string[], option_id = 'add_stock_1') =>
    answerMatchBatch(fake.pool, fake.config, BATCH, 'together', {
      answers: lots.map((lot) => ({
        question_id: asked.get(lot)!.id,
        expected_question_revision: asked.get(lot)!.generation,
        option_id,
      })),
    })
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => 'answered',
      (error: { code?: string }) => error.code ?? String(error),
    )
  const partOf = (lot: string) => String(fake.lotRow(lot).part_subject_id)
  const answers = () =>
    fake.tables.processing_match_answer!.map(
      ({ answer_bytes }) => JSON.parse(String(answer_bytes)) as object,
    )
  const outcome = (lot: string) => fake.find('processing_match_outcome', { lot_id: lot }).at(-1)!
  /** The stages of the lot that wait for a session. */
  const waiting = (lot: string) =>
    fake
      .find('processing_job', { subject_id: lot, state: 'unclaimed' })
      .map(({ stage }) => stage)
      .sort()
  return {
    ...fake,
    answer,
    answers,
    choose,
    misplaced,
    outcome,
    partOf,
    question,
    refusal,
    together,
    waiting,
  }
}

describe('answers.service', () => {
  describe('adding stock', () => {
    test('moves only that lot onto the Part the batch already has for it', async () => {
      const { answers, capture, choose, matchOf, outcome, partOf, question, waiting } =
        await world()
      const read = capture.capture_observation!.length

      const receipt = await choose('add_stock_1')

      assert.strictEqual(receipt.capture_revision, '3')
      assert.lengthOf(capture.capture_observation!, read, 'it had read the Part already')
      assert.deepEqual([FIRST, SECOND].map(partOf), [EXISTING, DRAFTED])
      assert.deepInclude(answers()[0], { decision: 'add_stock', part_pk: PART_PK })
      assert.strictEqual(outcome(FIRST).target_part_pk, PART_PK)
      assert.strictEqual(question(FIRST).state, 'answered')
      assert.include(waiting(FIRST), 'images')
      assert.deepInclude(matchOf(FIRST), {
        state: 'decided',
        question_id: null,
        waits: [],
        binding: { part_subject_id: EXISTING, part_pk: PART_PK, operator: true, draft: null },
      })
      assert.deepEqual(await choose('add_stock_1'), receipt, 'sent again')
      assert.lengthOf(answers(), 1)
    })

    test('gives the batch a Part it did not have, from what Match read', async () => {
      const { bindingOf, capture, choose, partOf } = await world({ [FIRST]: [UNREAD] })

      await choose('fill_gaps_1')

      assert.notInclude([DRAFTED, EXISTING], partOf(FIRST))
      assert.strictEqual(bindingOf(FIRST).part_pk, '145')
      const { label, model, pk } = capture.capture_observation!.at(-1)!
      assert.deepEqual([label, model, pk], ['10k resistor 0805', 'part', '145'])
    })
  })

  test('the Part a lot is on is its operator’s choice, and a batch answer never takes another for it', async () => {
    const { answers, capture, choose, outcome, partOf, refusal, together } = await world(
      { [FIRST]: [UNREAD], [SECOND]: [UNREAD] },
      [FIRST],
    )
    assert.strictEqual(await refusal(together([FIRST, SECOND])), 'invalid_match_answer')

    await choose('add_stock_own')

    assert.deepInclude(answers()[0], { decision: 'add_stock', part_pk: PART_PK })
    assert.strictEqual(outcome(FIRST).target_part_pk, PART_PK)
    assert.notInclude(String(outcome(FIRST).covered_bytes), `part:${PART_PK}:`)
    assert.strictEqual(partOf(FIRST), EXISTING)
    assert.strictEqual(capture.capture_batch![0]!.revision, '2', 'it changes nothing in Capture')
  })

  test('one already imported changes nothing in the capture', async () => {
    const { answers, capture, choose, matchOf, partOf } = await world()

    await choose('already_imported')

    assert.deepInclude(answers()[0], { decision: 'already_imported' })
    assert.strictEqual(matchOf(FIRST).state, 'decided')
    assert.strictEqual(partOf(FIRST), DRAFTED)
    assert.strictEqual(capture.capture_batch![0]!.revision, '2')
  })

  test('adding stock again for the Part a lot is on makes no other edit', async () => {
    const setup = await world()
    await setup.choose('add_stock_1')
    setup.found(FIRST, [FOUND])
    await reopenMatch(setup.pool, setup.config, BATCH, FIRST, 'again')
    const { question_id, settled_generation } = setup.matchOf(FIRST)

    await answerMatchQuestion(setup.pool, setup.config, BATCH, String(question_id), 'same', {
      expected_question_revision: String(settled_generation),
      steps: [{ step_id: MATCH_STEP_ID, value: { kind: 'choice', option_id: 'add_stock_1' } }],
    } as never)

    assert.lengthOf(setup.answers(), 2)
    assert.strictEqual(setup.partOf(FIRST), EXISTING)
    assert.strictEqual(String(setup.capture.capture_batch![0]!.revision), '3', 'the first edit’s')
  })

  test('a new Part keeps a draft, and moves a lot off an existing Part onto its own', async () => {
    const drafted = await world()
    await drafted.choose('new_part')
    assert.strictEqual(drafted.partOf(FIRST), DRAFTED)
    assert.strictEqual(drafted.capture.capture_batch![0]!.revision, '2', 'nothing to edit')

    const linked = await world({ [FIRST]: [FOUND], [SECOND]: [FOUND] })
    await linked.choose('add_stock_1')
    linked.found(FIRST, [FOUND])
    await reopenMatch(linked.pool, linked.config, BATCH, FIRST, 'again')
    const id = String(linked.matchOf(FIRST).question_id)
    await answerMatchQuestion(linked.pool, linked.config, BATCH, id, 'changed', {
      expected_question_revision: String(linked.matchOf(FIRST).settled_generation),
      steps: [{ step_id: MATCH_STEP_ID, value: { kind: 'choice', option_id: 'new_part' } }],
    } as never)
    assert.notInclude([DRAFTED, EXISTING], linked.partOf(FIRST))
    assert.isNull(linked.bindingOf(FIRST).part_pk)
  })

  test('something else is kept as said, and holds the lot', async () => {
    const { answer, answers, matchOf, outcome, waiting } = await world()

    await answer({ other: 'Ask the supplier.' })

    assert.deepInclude(answers()[0], { text: 'Ask the supplier.' })
    assert.deepInclude(matchOf(FIRST), { state: 'held', waits: ['research', 'images'] })
    assert.strictEqual(outcome(FIRST).revision, '1', 'no decision')
    assert.notInclude(waiting(FIRST), 'images')
  })

  describe('an answer is refused', () => {
    test('that the question does not offer', async () => {
      const { answers, choose, misplaced, refusal, together } = await world({
        [FIRST]: [FOUND],
        [SECOND]: [FOUND, UNREAD],
      })

      assert.strictEqual(await refusal(choose('add_stock_2')), 'invalid_match_answer')
      assert.strictEqual(await refusal(misplaced('add_stock_1')), 'invalid_match_answer')
      assert.strictEqual(await refusal(together([FIRST, SECOND])), 'invalid_match_answer')
      assert.strictEqual(await refusal(together([FIRST, FIRST])), 'invalid_match_answer')
      assert.strictEqual(
        await refusal(together([FIRST, SECOND], 'new_part')),
        'invalid_match_answer',
      )
      assert.deepEqual(answers(), [])
    })

    test('once the question is not the one open, or what it asked about moved', async () => {
      type World = Awaited<ReturnType<typeof world>>
      const attempt = async (arrange: (setup: World) => unknown, revision?: string) => {
        const setup = await world()
        await arrange(setup)
        const code = await setup.refusal(setup.choose('add_stock_1', revision ? { revision } : {}))
        assert.lengthOf(setup.answers(), code === 'answered' ? 1 : 0, code)
        assert.strictEqual(setup.partOf(FIRST) === EXISTING, code === 'answered')
        return code
      }

      assert.strictEqual(await attempt(() => {}), 'answered')
      assert.strictEqual(await attempt(() => {}, '9'), 'stale_question')
      assert.strictEqual(
        await attempt(({ question }) => {
          Object.assign(question(FIRST), { state: 'superseded', closed_at: 'now' })
        }),
        'stale_question',
      )
      assert.strictEqual(
        await attempt(({ matchOf }) => {
          matchOf(FIRST).search_generation = '2'
        }),
        'match_waiting',
      )
      assert.strictEqual(
        await attempt(({ matchOf }) => {
          matchOf(FIRST).state = 'unavailable'
        }),
        'match_waiting',
      )
      assert.strictEqual(await attempt(({ relink }) => relink(FIRST, null)), 'match_waiting')
      assert.strictEqual(
        await attempt(({ opened, question, state }) => {
          const amendment = testId('7', 5)
          opened.set(question(FIRST).id, [amendment])
          state.stale = [amendment]
        }),
        'match_waiting',
      )
      // Asked while Capture bound the lot otherwise, though it is now as Match last saw it
      assert.strictEqual(
        await attempt(({ question, UNBOUND }) => {
          question(FIRST).binding = UNBOUND
        }),
        'match_waiting',
      )
      assert.strictEqual(
        await attempt(({ examine, state }) => {
          examine(FIRST, IDENTITY)
          state.stale = [IDENTITY]
        }),
        'match_waiting',
      )
      assert.strictEqual(
        await attempt(({ capture }) => {
          capture.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: FIRST })
        }),
        'stale_question',
      )
      assert.strictEqual(
        await attempt(({ capture }) => {
          capture.capture_batch![0]!.archived = true
        }),
        'batch_archived',
      )
    })
  })

  test('a search since that found the same leaves the question open to answer', async () => {
    for (const [keys, code] of [
      [undefined, 'answered'],
      [sha256('other keys'), 'stale_question'],
    ] as const) {
      const setup = await world()
      await checkMatches(setup.pool, setup.config, BATCH, 'check', { lot_ids: [FIRST] })
      setup.found(FIRST, [FOUND])
      const latest = setup.find('processing_match_search', { lot_id: FIRST }).at(-1)!
      latest.keys_digest = keys ?? latest.keys_digest

      assert.strictEqual(await setup.refusal(setup.choose('add_stock_1')), code)
    }
  })

  test('several exact matches are answered as one, sharing the Part', async () => {
    const { answers, capture, matchOf, partOf, together, waiting } = await world({
      [FIRST]: [FOUND],
      [SECOND]: [FOUND],
    })

    await together([SECOND, FIRST])

    assert.deepEqual([FIRST, SECOND, THIRD].map(partOf), [EXISTING, EXISTING, DRAFTED])
    assert.strictEqual(String(capture.capture_batch![0]!.revision), '3', 'one edit')
    assert.lengthOf(answers(), 2)
    for (const kept of answers()) {
      assert.propertyVal(kept, 'batch', true)
    }
    assert.deepEqual(
      [FIRST, SECOND, THIRD].map((lot) => matchOf(lot).state),
      ['decided', 'decided', 'clear'],
    )
    assert.deepEqual(waiting(THIRD), ['research'])
  })
})
