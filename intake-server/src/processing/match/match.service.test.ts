import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { BATCH, LOTS } from '#test/support/fake-lot-group.ts'
import {
  DRAFTED,
  draftOf,
  EXISTING,
  fakeMatchBatch,
  keysOf,
} from '#test/support/fake-match-batch.ts'
import { partCandidate } from '#test/support/match-results.ts'
import {
  checkMatches,
  matchCaptureHooks,
  reopenMatch,
  requestDriftedSearches,
} from './match.service.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS.map(({ lot }) => lot) as [string, string, string]
const PROPOSAL = testId('7', 1)

function world() {
  const fake = fakeMatchBatch()
  const check = (lot_ids: string[], key = 'check') =>
    checkMatches(fake.pool, fake.config, BATCH, key, { lot_ids }) as Promise<{
      lots: { lot_id: string; generation: string }[]
    }>
  const reopen = (lot = FIRST, key = 'reopen') =>
    reopenMatch(fake.pool, fake.config, BATCH, lot, key)
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => 'done',
      (error: { code?: string }) => error.code,
    )
  /**
   * The lot is Examine's, searched by this proposal, which is still its identity or is not. It
   * reads the MPN the lot's draft has, or another.
   */
  const byExamine = (lot: string, { stable = true, mpn = MPN } = {}) => {
    Object.assign(fake.lotRow(lot), { origin: 'agent', agent_session_id: testId('a', 6) })
    const proposal = lot === FIRST ? PROPOSAL : testId('7', 2)
    fake.examine(lot, proposal, mpn)
    if (stable) {
      fake.stable.set(lot, proposal)
    }
  }
  const searches = (lot: string) => fake.find('processing_match_search', { lot_id: lot }).length
  const question = (lot = FIRST) =>
    fake.find('processing_match_question', { id: fake.matchOf(lot).question_id })[0]
  const events = () => fake.tables.ui_event!.length
  return { ...fake, byExamine, check, events, question, refusal, reopen, searches }
}

describe('match.service', () => {
  describe('checking again', () => {
    test('searches each lot by what it is now, once for each request', async () => {
      const { check, events, requested, searches } = world()

      const receipt = await check([SECOND, FIRST])

      assert.deepEqual(receipt.lots, [
        { lot_id: FIRST, generation: '2' },
        { lot_id: SECOND, generation: '2' },
      ])
      const { identity, keys, reason } = requested(FIRST)
      assert.deepEqual(
        [identity, keys, reason],
        [{ kind: 'operator', revision: '4' }, keysOf(MPN), 'check_again'],
      )
      assert.strictEqual(events(), 1)
      assert.deepEqual(await check([SECOND, FIRST]), receipt)
      assert.strictEqual(searches(FIRST), 2)
    })

    test('a whole batch is its live lots as the check is applied', async () => {
      const { byExamine, config, pool, searches } = world()
      byExamine(SECOND, { stable: false })

      const receipt = await checkMatches(pool, config, BATCH, 'whole', { scope: 'batch' })

      // The second has no identity yet, and the third is as it was.
      const { lots } = receipt as { lots: { lot_id: string }[] }
      assert.include(
        lots.map(({ lot_id }) => lot_id),
        FIRST,
      )
      assert.notInclude(
        lots.map(({ lot_id }) => lot_id),
        SECOND,
      )
      assert.strictEqual(searches(SECOND), 1)
    })

    test('a draft whose identifiers changed is another identity', async () => {
      const { check, choose, requested } = world()
      choose(DRAFTED, draftOf('RC0603FR-0722KL'))

      await check([FIRST])

      assert.deepInclude(requested(FIRST), {
        identity: { kind: 'operator', revision: '5' },
        keys: keysOf('RC0603FR-0722KL'),
      })
    })

    test('Examine’s lot is searched by its identity, or left out until it has one', async () => {
      const { byExamine, check, refusal, requested, searches } = world()
      byExamine(FIRST)
      byExamine(SECOND, { stable: false })

      const { lots } = await check([FIRST, SECOND])

      assert.deepEqual(
        lots.map(({ lot_id }) => lot_id),
        [FIRST],
      )
      assert.deepEqual(requested(FIRST).identity, { kind: 'examine', proposal_id: PROPOSAL })
      assert.strictEqual(await refusal(check([SECOND], 'alone')), 'match_not_searchable')
      assert.strictEqual(searches(SECOND), 1)
    })

    test('Examine’s lot is searched by its draft when that says otherwise', async () => {
      const { byExamine, check, requested } = world()
      byExamine(FIRST, { mpn: 'BC547B' })
      await check([FIRST])
      assert.deepInclude(requested(FIRST), {
        identity: { kind: 'operator', revision: '1' },
        keys: keysOf(MPN),
      })
    })

    test('an amendment’s question waits for its answer, while it still holds', async () => {
      const { bindingOf, check, find, found, question, refusal, relink, reopen, requested } =
        world()
      found(FIRST, [partCandidate()])
      await reopen()
      const [search] = find('processing_match_search', { lot_id: FIRST })
      const asked = { ...requested(FIRST), reason: 'amendment_question' }
      search!.request_bytes = Buffer.from(canonicalRecord(asked))
      question()!.binding = bindingOf(FIRST)

      assert.strictEqual(await refusal(check([FIRST])), 'match_waiting')
      const { lots } = await check([FIRST, SECOND], 'with another')
      assert.deepEqual(
        lots.map(({ lot_id }) => lot_id),
        [SECOND],
      )

      relink(FIRST, EXISTING)
      assert.strictEqual(await refusal(check([FIRST], 'moved')), 'done')
    })

    test('a lot since retired has nothing to search', async () => {
      const { capture, check, refusal } = world()
      capture.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: FIRST })

      assert.strictEqual(await refusal(check([FIRST])), 'match_not_searchable')
      assert.lengthOf((await check([FIRST, SECOND], 'both')).lots, 1)

      capture.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: SECOND })
      assert.strictEqual(await refusal(check([FIRST, SECOND], 'gone')), 'match_not_searchable')
    })

    test('an operator’s correction of Examine’s lot stands while its draft confirms it', async () => {
      const { check, lotRow, requested, stable } = world()
      Object.assign(lotRow(FIRST), { origin: 'agent', agent_session_id: testId('a', 6) })
      stable.set(FIRST, PROPOSAL)

      await check([FIRST])

      assert.deepInclude(requested(FIRST), {
        identity: { kind: 'operator', revision: '4' },
        keys: keysOf(MPN),
      })
    })

    test('it stands on an existing Part too, by what it was searched with', async () => {
      const { bindingOf, check, lotRow, matchOf, relink, requested } = world()
      Object.assign(lotRow(FIRST), { origin: 'agent', agent_session_id: testId('a', 6) })
      relink(FIRST, EXISTING)
      matchOf(FIRST).binding = bindingOf(FIRST)

      await check([FIRST])

      assert.deepInclude(requested(FIRST), {
        identity: { kind: 'operator', revision: '4' },
        keys: keysOf(MPN),
      })
    })
  })

  describe('deciding again', () => {
    test('asks about what the last search found, and holds the lot until answered', async () => {
      const { events, found, matchOf, question, reopen } = world()
      found(FIRST, [partCandidate()])

      await reopen()

      assert.deepInclude(question(), { kind: 'candidates', state: 'open', lot_id: FIRST })
      assert.deepInclude(matchOf(FIRST), {
        state: 'question',
        waits: ['research', 'images'],
        outcome_revision: '2',
      })
      assert.strictEqual(events(), 1)
    })

    test('a lot split or merged since is refused, and asked nothing', async () => {
      const { capture, events, found, question, refusal, reopen } = world()
      found(FIRST, [partCandidate()])
      capture.capture_lot_retirement!.push({ batch_id: BATCH, lot_id: FIRST, revision: '2' })
      capture.capture_lot_lineage!.push({
        batch_id: BATCH,
        predecessor_lot_id: FIRST,
        successor_lot_id: SECOND,
        kind: 'merge',
      })

      assert.strictEqual(await refusal(reopen()), 'subject_retired')
      assert.isUndefined(question())
      assert.strictEqual(events(), 0)
    })

    test('a search that found nothing asks what the lot is', async () => {
      const { found, question, reopen } = world()
      found(FIRST, [])

      await reopen()

      assert.strictEqual(question()!.kind, 'unresolved')
    })

    test('waits for the question open, the search under way or a search that ran', async () => {
      const { check, found, refusal, reopen } = world()
      found(FIRST, [partCandidate()])
      await reopen()
      assert.strictEqual(await refusal(reopen(FIRST, 'again')), 'match_waiting')

      found(SECOND, [], { searched: 'unavailable' })
      assert.strictEqual(await refusal(reopen(SECOND, 'second')), 'match_waiting')

      await check([THIRD])
      assert.strictEqual(await refusal(reopen(THIRD, 'third')), 'match_waiting')
      assert.strictEqual(await refusal(reopen(testId('a', 9), 'none')), 'not_found')
    })

    test('a lot of another batch is not found in this one', async () => {
      const { found, matchOf, refusal, reopen } = world()
      found(FIRST, [partCandidate()])
      matchOf(FIRST).batch_id = testId('b', 9)

      assert.strictEqual(await refusal(reopen()), 'not_found')
    })
  })

  describe('a lot Capture has bound again', () => {
    test('is searched by what it is now, and the rest are left alone', async () => {
      const { choose, events, pool, config, relink, requested, searches } = world()
      choose(EXISTING, draftOf('RC0603FR-0722KL'))
      relink(SECOND, EXISTING)

      const scan = await requestDriftedSearches(pool, config)

      assert.deepEqual(scan, { searched: [SECOND], pageFilled: false })
      assert.deepEqual(requested(SECOND).keys, keysOf('RC0603FR-0722KL'))
      assert.strictEqual(searches(FIRST), 1)
      assert.strictEqual(events(), 1)
      assert.deepEqual((await requestDriftedSearches(pool, config)).searched, [])
    })

    test('so is one asked about as already added, once no round claims it', async () => {
      const { config, found, pool, question, reopen, searches } = world()
      found(FIRST, [partCandidate()])
      await reopen()
      assert.deepEqual((await requestDriftedSearches(pool, config)).searched, [])

      question()!.kind = 'contribution'

      assert.deepEqual((await requestDriftedSearches(pool, config)).searched, [FIRST])
      assert.strictEqual(searches(FIRST), 2)
      assert.deepEqual((await requestDriftedSearches(pool, config)).searched, [])
    })

    test('waits, looked at, where there is nothing to search it by', async () => {
      const { byExamine, config, events, pool, relink } = world()
      byExamine(FIRST, { stable: false })
      relink(FIRST, EXISTING)
      const looks: unknown[] = []
      const memory = { current: () => [], record: (taken: unknown[]) => looks.push(...taken) }

      const scan = await requestDriftedSearches(pool, config, memory as never, 1)

      assert.deepEqual(scan, { searched: [], pageFilled: true })
      assert.deepInclude(looks[0], { lotId: FIRST, head: '7' })
      assert.strictEqual(events(), 0)
    })
  })

  describe('after the operator’s edit', () => {
    const edited = async (
      setup: ReturnType<typeof world>,
      change: object,
      config = setup.config,
    ) => {
      const client = await setup.pool.connect()
      const { snapshot } = await captureInTransaction(client, setup.config, BATCH)
      await matchCaptureHooks(config).afterEdit(client, snapshot, change as never)
    }

    test('a correction leaves alone another lot on its draft that Examine reads the same', async () => {
      const setup = world()
      setup.byExamine(FIRST, { mpn: 'BC547B' })
      setup.byExamine(SECOND)
      await setup.check([FIRST])
      const before = setup.searches(SECOND)
      await edited(setup, { kind: 'add_part', label: 'Unrelated' })
      assert.strictEqual(setup.requested(FIRST).identity.kind, 'operator')
      assert.strictEqual(setup.searches(SECOND), before)
    })

    test('a draft’s new identifiers search its lots, and other edits do not', async () => {
      const setup = world()
      const { choose, requested, searches } = setup
      await edited(setup, { kind: 'lot', id: FIRST, quantity: { mode: 'set', value: '5' } })
      assert.strictEqual(searches(FIRST), 1)

      choose(DRAFTED, draftOf('RC0603FR-0722KL'))
      await edited(setup, { kind: 'part', id: DRAFTED })

      for (const lot of [FIRST, SECOND, THIRD]) {
        assert.deepInclude(requested(lot), {
          reason: 'operator',
          keys: keysOf('RC0603FR-0722KL'),
        })
      }
    })

    test('choosing an existing Part decides the lot, with nothing left to ask', async () => {
      const setup = world()
      const { matchOf, relink, requested } = setup
      relink(FIRST, EXISTING)

      await edited(setup, { kind: 'lot', id: FIRST, part_subject_id: EXISTING })

      assert.deepInclude(matchOf(FIRST), { state: 'decided', waits: ['images'] })
      assert.deepInclude(requested(FIRST), { reason: 'operator_choice', keys: keysOf(MPN) })
      assert.strictEqual(matchOf(SECOND).state, 'clear')

      const { search_generation, outcome_revision } = matchOf(FIRST)
      await edited(setup, { kind: 'lot', id: FIRST, quantity: { mode: 'set', value: '5' } })
      assert.deepInclude(
        matchOf(FIRST),
        { search_generation, outcome_revision },
        'another edit does not choose it again',
      )
    })

    test('a lot Match has never seen is searched once a Part says what it is', async () => {
      const setup = world()
      const { relink, requested, searches, tables } = setup
      for (const table of ['processing_match_outcome', 'processing_match_search']) {
        tables[table] = tables[table]!.filter(({ lot_id }) => lot_id !== FIRST)
      }
      tables.processing_match = tables.processing_match!.filter(({ lot_id }) => lot_id !== FIRST)

      relink(FIRST, null)
      await edited(setup, { kind: 'lot', id: FIRST, part_subject_id: null })
      assert.strictEqual(searches(FIRST), 0, 'nothing to search it by yet')

      relink(FIRST, DRAFTED)
      await edited(setup, { kind: 'lot', id: FIRST, part_subject_id: DRAFTED })
      assert.deepInclude(requested(FIRST), {
        identity: { kind: 'operator', revision: '1' },
        keys: keysOf(MPN),
      })
    })

    test('a deployment that cannot read Match leaves it alone', async () => {
      const setup = world()
      setup.role.match = false
      setup.choose(DRAFTED, draftOf('RC0603FR-0722KL'))
      const from = setup.queries.length

      await edited(setup, { kind: 'part', id: DRAFTED })

      assert.strictEqual(setup.searches(FIRST), 1)
      const read = setup.queries.slice(from).map(({ text }) => text)
      assert.isFalse(read.some((text) => text.includes('public.processing_match')))
    })
  })
})
