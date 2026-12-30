import {
  MEDIA_INPUT_MAX_VERSIONS,
  type SealedMatchDto,
  type ProcessingInputV7Dto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test, type TestContext } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeLotClaim } from '#test/support/fake-lot-claim.ts'
import { GROUP, LOTS } from '#test/support/fake-lot-group.ts'
import { outcomeRow } from '#test/support/fake-lot-work.ts'
import { photoIds } from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { partCandidate, UNBOUND } from '#test/support/match-results.ts'
import { MAX_PROCESSING_INPUT_BYTES } from './limits.ts'
import { decisionModes, outcomeRecord } from './match/outcome.ts'
import { RESTART_LOOK_MS } from './restart-looks.ts'

useSystemClock()

const [FIRST, SECOND, THIRD] = LOTS as [(typeof LOTS)[0], (typeof LOTS)[0], (typeof LOTS)[0]]
const PART = testId('8', 1)
const lots = (groups: ProcessingInputV7Dto[][]) =>
  groups.map((group) => group.map((input) => input.subject_id))

const modeOf = (input: ProcessingInputV7Dto) =>
  'match' in input ? (input.match as SealedMatchDto).mode : undefined

/** The claim's world, failing the test if a pass recorded a failure nobody expected. */
function world(t: TestContext, setup?: Parameters<typeof fakeLotClaim>[0]) {
  const logs = captureLogs(t)
  const fake = fakeLotClaim(setup)
  const claim = async (change?: Parameters<typeof fake.claim>[0]) => {
    const created = await fake.claim(change)
    assert.deepEqual(logs.records, [])
    return created
  }
  return { ...fake, claim }
}

// How a failed claim is retried and recorded is in `sweep-failures.test.ts`.
describe('lot-claim.service', () => {
  test('waiting lots share one new session, each with its own sealed input', async (t) => {
    const { claim, find, groups, states, tables } = world(t)

    assert.strictEqual(await claim(), 1)

    const [group] = groups()
    assert.deepEqual(lots([group!]), [[FIRST.lot, SECOND.lot, THIRD.lot]])
    for (const input of group!) {
      assert.deepInclude(input, {
        group: { lot_ids: [FIRST.lot, SECOND.lot, THIRD.lot], lots_per_session: 5 },
      })
    }
    assert.deepEqual(states(), ['queued', 'queued', 'queued'])
    const attempt = tables.processing_job![0]!.current_attempt_id
    assert.lengthOf(find('agent_session', { attempt_id: attempt }), 1)
    assert.lengthOf(tables.outbox!, 1)
    assert.lengthOf(tables.ui_event!, 1)
    assert.strictEqual(await claim(), 0, 'nothing is left to claim')
  })

  test('a session takes no more lots than the stage allows, oldest first', async (t) => {
    const { claim, groups, state } = world(t, { cap: 2 })
    state.waited.set(THIRD.job, 2000).set(SECOND.job, 1000)

    assert.strictEqual(await claim(), 2)
    assert.deepEqual(lots(groups()), [[THIRD.lot, SECOND.lot], [FIRST.lot]])
  })

  describe('while lots are still arriving', () => {
    test('only a full group goes', async (t) => {
      const { claim, groups, state } = world(t, { cap: 2 })
      state.recent = true

      assert.strictEqual(await claim(), 1)
      assert.deepEqual(lots(groups()), [[FIRST.lot, SECOND.lot]])
    })

    test('a lot that has waited long enough goes in what group there is', async (t) => {
      const { claim, state, states } = world(t)
      state.recent = true
      state.waited.set(FIRST.job, 59_999)
      assert.strictEqual(await claim(), 0)

      state.waited.set(FIRST.job, 60_000)
      assert.strictEqual(await claim(), 1)
      assert.deepEqual(states(), ['queued', 'queued', 'queued'])
    })

    test('a lot held back does not end the wait for the others', async (t) => {
      const { claim, find, state } = world(t)
      state.recent = true
      state.waited.set(FIRST.job, 60_000)
      find('processing_match', { lot_id: FIRST.lot })[0]!.state = 'question'

      assert.strictEqual(await claim(), 0)
    })
  })

  test('nothing is claimed with no slot, no provider or another pass at work', async (t) => {
    for (const change of [{ slots: 0 }, { provider: false }, { taken: true }]) {
      const { claim, state, states } = world(t)
      Object.assign(state, change)

      assert.strictEqual(await claim(), 0, JSON.stringify(change))
      assert.deepEqual(states(), ['unclaimed', 'unclaimed', 'unclaimed'])
    }
  })

  describe('a lot that cannot start yet waits, and the others go', () => {
    test('when Match holds it or has never seen it', async (t) => {
      const { claim, find, groups, tables } = world(t)
      find('processing_match', { lot_id: FIRST.lot })[0]!.state = 'question'
      tables.processing_match = tables.processing_match!.filter(
        ({ lot_id }) => lot_id !== SECOND.lot,
      )

      await claim()
      assert.deepEqual(lots(groups()), [[THIRD.lot]])
    })

    test('when the identity it would start from is stale', async (t) => {
      const { claim, examine, groups, state, states } = world(t)
      const [current, stale] = [testId('7', 1), testId('7', 2)]
      examine(FIRST.lot, current)
      examine(SECOND.lot, stale)
      state.stale = [stale]

      await claim()

      assert.deepEqual(states(), ['queued', 'unclaimed', 'queued'])
      assert.include(JSON.stringify(groups()[0]![0]), current)
    })

    test('when it has nothing to read, or a Part attachment', async (t) => {
      const { claim, groups, states } = world(t, {
        batch: {
          photos: [
            { n: 1, lots: [THIRD.lot] },
            { n: 2, lots: [SECOND.lot] },
          ],
          parts: [PART],
          lotParts: { [SECOND.lot]: PART },
          attachments: [
            { subject: PART, version: photoIds(2).original, destination: 'part_attachment' },
          ],
        },
      })

      await claim()
      assert.deepEqual(lots(groups()), [[THIRD.lot]])
      assert.deepEqual(states(), ['unclaimed', 'unclaimed', 'queued'])
    })

    test('when its photo is still being decoded', async (t) => {
      const { claim, groups, states } = world(t, {
        batch: {
          photos: [
            { n: 1, lots: [FIRST.lot], state: null },
            { n: 2, lots: [SECOND.lot] },
            { n: 3, lots: [THIRD.lot] },
          ],
        },
      })

      await claim()
      assert.deepEqual(lots(groups()), [[SECOND.lot, THIRD.lot]])
      assert.deepEqual(states(), ['unclaimed', 'queued', 'queued'])
    })
  })

  test('a lot with more photos than one session can read fails, and leaves room for the rest', async (t) => {
    const many = Array.from({ length: MEDIA_INPUT_MAX_VERSIONS + 1 }, (_, index) => index + 3)
    const { claim, groups, states } = world(t, {
      batch: {
        photos: [
          ...many.map((n) => ({ n, lots: [FIRST.lot] })),
          { n: 1, lots: [SECOND.lot] },
          { n: 2, lots: [THIRD.lot] },
        ],
      },
    })

    await claim()

    assert.deepEqual(states(), ['failed', 'queued', 'queued'])
    assert.deepEqual(lots(groups()), [[SECOND.lot, THIRD.lot]])
  })

  test('lots whose photos do not fit one session together go in two', async (t) => {
    const photos = (from: number, count: number, lot: string) =>
      Array.from({ length: count }, (_, index) => ({ n: from + index, lots: [lot] }))
    const { claim, groups } = world(t, {
      batch: {
        photos: [
          ...photos(1, MEDIA_INPUT_MAX_VERSIONS - 1, FIRST.lot),
          ...photos(100, 2, SECOND.lot),
          ...photos(200, 1, THIRD.lot),
        ],
      },
    })

    assert.strictEqual(await claim(), 2)
    assert.deepEqual(lots(groups()), [[FIRST.lot, THIRD.lot], [SECOND.lot]])
  })

  /** 15 noted photos of the lot from the `from`th, the first's note `last` characters long. */
  const notedPhotos = (lot: string, from: number, last: number) =>
    Array.from({ length: 15 }, (_, index) => ({
      n: from + index,
      lots: [lot],
      note: 'n'.repeat(index ? 8000 : last),
    }))

  /** The longest `last` with which those photos' lot still fits a session alone. */
  async function longestAlone(t: TestContext) {
    const alone = world(t, { cap: 1, batch: { photos: notedPhotos(FIRST.lot, 10, 1) } })
    await alone.claim()
    const sizes = alone.tables.processing_input!.map((row) => (row.manifest_bytes as Buffer).length)
    // The input holds a note twice.
    return 1 + Math.floor((MAX_PROCESSING_INPUT_BYTES - Math.max(...sizes)) / 2)
  }

  test('the oldest lot goes in every group, however many lots too large for one join after it', async (t) => {
    const longest = await longestAlone(t)
    const { claim, groups, job, leave, state } = world(t, {
      batch: {
        photos: [
          { n: 1, lots: [FIRST.lot] },
          ...notedPhotos(SECOND.lot, 10, longest),
          ...notedPhotos(THIRD.lot, 30, longest),
        ],
      },
    })
    state.perPass = 1
    let now = 0
    const queued = new Map(LOTS.map(({ job: id }) => [id, (now += 1)]))
    for (let turn = 0; turn < 9; turn += 1) {
      for (const [id, at] of queued) {
        state.waited.set(id, 100_000 - at)
      }

      const [oldest] = LOTS.toSorted((a, b) => queued.get(a.job)! - queued.get(b.job)!)
      assert.strictEqual(await claim(), 1)
      const [served] = lots(groups()).slice(-1)
      assert.include(served, oldest!.lot, `turn ${turn}`)
      // What was served is queued again at once, behind the rest.
      for (const { job: id } of LOTS.filter(({ lot }) => served!.includes(lot))) {
        leave(id, 'released')
        Object.assign(job(id)!, {
          state: 'unclaimed',
          current_attempt_id: null,
          unclaimed_since: 'now',
        })
        queued.set(id, (now += 1))
      }
    }
  })

  test('a lot whose input fits alone but not with its group’s lot IDs goes alone', async (t) => {
    const noted = (last: number) => ({
      photos: [
        ...notedPhotos(FIRST.lot, 3, last),
        { n: 1, lots: [SECOND.lot] },
        { n: 2, lots: [THIRD.lot] },
      ],
    })
    const longest = await longestAlone(t)

    const exact = world(t, { cap: 3, batch: noted(longest) })
    exact.state.recent = true
    assert.strictEqual(await exact.claim(), 0, 'alone it is no full group')
    exact.state.recent = false
    assert.strictEqual(await exact.claim(), 2)
    assert.deepEqual(lots(exact.groups()), [[FIRST.lot], [SECOND.lot, THIRD.lot]])
    assert.deepEqual(exact.states(), ['queued', 'queued', 'queued'])

    // One more character and it fits no session: it fails, and the others go.
    const over = world(t, { batch: noted(longest + 1) })
    await over.claim()
    assert.deepEqual(over.states(), ['failed', 'queued', 'queued'])
    assert.deepEqual(lots(over.groups()), [[SECOND.lot, THIRD.lot]])
  })

  test('a lot retired, or whose stage Match skips, ends instead', async (t) => {
    const { claim, find, groups, states } = world(t, {
      batch: {
        photos: [{ n: 1, lots: LOTS.map(({ lot }) => lot) }],
        retiredLots: [FIRST.lot],
      },
    })
    const added = outcomeRecord(
      SECOND.lot,
      1n,
      { kind: 'decision', decision: 'add_stock' },
      decisionModes('add_stock', partCandidate()),
    )
    Object.assign(find('processing_match_outcome', { lot_id: SECOND.lot })[0]!, outcomeRow(added))

    assert.strictEqual(await claim(), 1)
    assert.deepEqual(states(), ['superseded', 'superseded', 'queued'])
    assert.deepEqual(lots(groups()), [[THIRD.lot]])
  })

  describe('lots queued on different terms do not share a session', () => {
    test('each keeps the step instructions it was queued with', async (t) => {
      const { claim, groups, job } = world(t)
      job(SECOND.job)!.step_instructions = 'Prefer the datasheet.'

      assert.strictEqual(await claim(), 2)

      const [plain, instructed] = groups()
      assert.deepEqual(lots([plain!, instructed!]), [[FIRST.lot, THIRD.lot], [SECOND.lot]])
      assert.notInclude(JSON.stringify(plain), 'Prefer the datasheet.')
      assert.include(JSON.stringify(instructed), 'Prefer the datasheet.')
    })

    test('a retry keeps the mode it was working in while its decision stands', async (t) => {
      const mode = { stage: 'research', mode: 'identify' }
      const retry = {
        outcome: { revision: '1', basis: { kind: 'clear' } },
        binding: UNBOUND,
        identity_revision: '1',
        mode,
      }
      const cleared = outcomeRecord(
        SECOND.lot,
        2n,
        { kind: 'clear' },
        decisionModes('new_part', undefined),
      )
      // The second lot was searched again since it failed: for new keys, then a new identity
      for (const change of [{ keys: sha256('new keys') }, { identity_revision: '2' }]) {
        const { claim, conclude, groups, job, searchAgain } = world(t)
        job(FIRST.job)!.retry_match = retry
        job(SECOND.job)!.retry_match = retry
        searchAgain(SECOND.lot, change)
        conclude(cleared)

        assert.strictEqual(await claim(), 2)

        const [kept, fresh] = groups()
        assert.deepEqual(lots([kept!, fresh!]), [[FIRST.lot], [SECOND.lot, THIRD.lot]])
        assert.deepEqual(modeOf(kept![0]!), mode)
        assert.deepEqual(modeOf(fresh![0]!), { stage: 'research', mode: 'full' })
      }
    })
  })

  /** The lots' group failed, having finished these. */
  function failedGroup(
    t: TestContext,
    done: readonly (typeof LOTS)[0][],
    batch?: NonNullable<Parameters<typeof fakeLotClaim>[0]>['batch'],
  ) {
    const fake = world(t, { batch })
    for (const [index, { job: id }] of LOTS.entries()) {
      Object.assign(fake.job(id)!, { current_attempt_id: GROUP.attempt, unclaimed_since: null })
      Object.assign(fake.tables.processing_attempt_lot![index]!, {
        state: 'active',
        ended_at: null,
      })
    }
    fake.fail()
    for (const { lot } of done) {
      fake.finished.add(lot)
    }
    return fake
  }

  test('a failed group’s unfinished lots go straight into a new one', async (t) => {
    const { claim, groups, members, states, tables } = failedGroup(t, [SECOND])

    assert.strictEqual(await claim(), 1)

    assert.deepEqual(states(), ['queued', 'ready', 'queued'])
    assert.deepEqual(members().slice(0, 3), ['failed', 'finished', 'failed'])
    assert.deepEqual(lots(groups()), [[FIRST.lot, THIRD.lot]])
    // Each new input follows the lot's last
    assert.deepEqual(
      tables.processing_input!.slice(LOTS.length).map(({ parent_id }) => parent_id),
      [FIRST.input, THIRD.input],
    )
  })
  test('a lot a failed group had finished starts again for a notice once its output is out of force', async (t) => {
    const { claim, finished, groups, state, states } = failedGroup(t, LOTS)
    assert.strictEqual(await claim(), 0)
    assert.deepEqual(states(), ['ready', 'ready', 'ready'])

    state.noticed.add(SECOND.job)
    assert.strictEqual(await claim(), 0)
    assert.deepEqual(states(), ['ready', 'ready', 'ready'])
    finished.delete(SECOND.lot)

    assert.strictEqual(await claim(), 1)
    assert.deepEqual(states(), ['ready', 'queued', 'ready'])
    assert.deepEqual(lots(groups()), [[SECOND.lot]])
  })

  test('a noticed lot stays Done while Match would not let it start', async (t) => {
    const { claim, find, finished, state, states, tables, time } = failedGroup(t, LOTS)
    assert.strictEqual(await claim(), 0)
    finished.delete(FIRST.lot)
    const [match] = find('processing_match', { lot_id: FIRST.lot })
    const before = match!.state
    match!.state = 'question'
    state.noticed.add(FIRST.job)
    assert.strictEqual(await claim(), 0)
    assert.deepEqual(states(), ['ready', 'ready', 'ready'])

    match!.state = before
    tables.ui_stream![0]!.head = '8'
    time.advance(RESTART_LOOK_MS)

    assert.strictEqual(await claim(), 1)
    assert.deepEqual(states(), ['queued', 'ready', 'ready'])
  })

  test('a noticed lot Match has since given another outcome starts whatever failed before, once it fits', async (t) => {
    const photos = Array.from({ length: MEDIA_INPUT_MAX_VERSIONS + 1 }, (_, index) => ({
      n: index + 1,
      lots: [FIRST.lot],
    }))
    const { claim, failedBefore, finished, sealUnder, state, states, tables, time } = failedGroup(
      t,
      LOTS,
      { photos },
    )
    await claim()
    finished.delete(FIRST.lot)
    failedBefore.add(FIRST.job)
    state.noticed.add(FIRST.job)
    sealUnder(FIRST.lot, { ...UNBOUND, part_subject_id: PART })

    assert.strictEqual(await claim(), 0)
    assert.deepEqual(states(), ['ready', 'ready', 'ready'])

    photos.pop()
    tables.ui_stream![0]!.head = '8'
    time.advance(RESTART_LOOK_MS)
    assert.strictEqual(await claim(), 1)
    assert.deepEqual(states(), ['queued', 'ready', 'ready'])
  })

  test('a noticed lot that can’t be sealed keeps its attempt, and is looked at again only once something changes', async (t) => {
    const attachments = [
      { subject: PART, version: photoIds(1).original, destination: 'part_attachment' as const },
    ]
    const many = Array.from({ length: MEDIA_INPUT_MAX_VERSIONS + 1 }, (_, index) => index + 1)
    const { claim, finished, job, queries, state, states, tables, time } = failedGroup(t, LOTS, {
      photos: many.map((n) => ({ n, lots: [FIRST.lot] })),
      parts: [PART],
      lotParts: { [FIRST.lot]: PART },
      attachments,
    })
    await claim()
    finished.delete(FIRST.lot)
    state.noticed.add(FIRST.job)
    /** How many lots a pass took the batch's lock for. */
    const looked = async () => {
      const from = queries.length
      assert.strictEqual(await claim(), 0)
      return queries.slice(from).filter(({ text }) => text === 'BEGIN').length
    }

    state.provider = false
    assert.strictEqual(await looked(), 0, 'no provider is on')
    state.provider = true
    assert.strictEqual(await looked(), 1)
    time.advance(RESTART_LOOK_MS)
    assert.strictEqual(await looked(), 0, 'nothing changed')
    tables.ui_stream![0]!.head = '8'
    assert.strictEqual(await looked(), 1)
    tables.ui_stream![0]!.head = '9'
    assert.strictEqual(await looked(), 0, 'it was looked at just now')
    assert.deepEqual(states(), ['ready', 'ready', 'ready'])
    assert.strictEqual(job(FIRST.job)!.current_attempt_id, GROUP.attempt)

    // Without the attachment its own photos are what is too much.
    attachments.pop()
    time.advance(RESTART_LOOK_MS)
    assert.strictEqual(await looked(), 1)
    assert.deepEqual(states(), ['failed', 'ready', 'ready'])
    assert.strictEqual(job(FIRST.job)!.current_attempt_id, GROUP.attempt)
  })
})
