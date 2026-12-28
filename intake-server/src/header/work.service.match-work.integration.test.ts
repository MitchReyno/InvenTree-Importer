import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  type BatchAttentionDto,
  type BatchMatchDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type MatchWorkDto,
  MAX_HEADER_BATCH_STEPS,
  READ_LEVEL_HEADER,
} from '@invimport/contracts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { forReadLevel } from '#/api/read-level.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { manualFixture } from '#test/support/manual.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { olderBuildIssues } from '#test/support/read-level-zero.ts'

useSystemClock()

describe('Match work in the header and attention reads', () => {
  type Fixture = Awaited<ReturnType<typeof manualFixture>>

  const MPN = 'RC0603FR-0710KL'

  const OTHER_MPN = '1N4148W-7-F'

  const MAKER = '61'

  /** RES-0144 under packet A's MPN, so packet A's search asks and packet B's comes back clear. */
  const RES_0144: MatchFakeRecords = {
    categories: [{ pk: 90, name: 'Passives' }],
    parts: [
      { pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 90, image: '/m/r.png' },
    ],
    manufacturerParts: [
      { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Company 61' },
    ],
    categoryParameters: [{ pk: 311, category: 90, template: 201 }],
  }

  const zero = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }

  function processing(fixture: Fixture) {
    return fixture.config as unknown as ProcessingConfig
  }

  async function observe<M extends 'category' | 'company'>(
    fixture: Fixture,
    batchId: string,
    model: M,
    pk: string,
  ) {
    const response = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
    assert.strictEqual(response.status, 201, JSON.stringify(response.value))
    const observed = response.value as CaptureObservationDto
    return {
      observation_id: observed.id,
      target_context_id: observed.target_context_id,
      model,
      pk: observed.pk,
    }
  }

  /** The fixture's two operator lots, each on its own draft Part confirmed with an MPN and maker. */
  async function operatorLots(fixture: Fixture) {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const category = await observe(fixture, batchId, 'category', '81')
    const company = await observe(fixture, batchId, 'company', MAKER)
    const spec = (mpn: string) => ({
      mode: 'create' as const,
      spec: {
        name: mpn,
        category,
        parameters: [],
        manufacturer: { company, mpn },
        supplier: null,
        tags: [],
      },
    })
    await capture.edit({ kind: 'part', id: capture.partId, choice: spec(MPN) })
    await capture.edit({ kind: 'add_part', label: 'Second draft' })
    const second = capture.batch.parts.find((part) => part.label === 'Second draft')!
    await capture.edit({ kind: 'part', id: second.id, choice: spec(OTHER_MPN) })
    await capture.edit({ kind: 'lot', id: capture.b.id, part_subject_id: second.id })
    return capture
  }

  /** Settles every committed search as the API's sweep would. */
  async function settle(fixture: Fixture) {
    for (;;) {
      const settled = await settlePendingSearches(
        fixture.api.pool,
        processing(fixture),
        matchSearch(fixture.api.pool, processing(fixture), fixture.matchReader),
      )
      if (!settled.length) {
        return
      }
    }
  }

  async function headerEntry(fixture: Fixture, batchId: string) {
    const header: HeaderWorkDto = await headerWork(
      fixture.api.pool,
      fixture.config as unknown as HeaderReadConfig,
      batchId,
    )
    const entry = header.batch_steps?.find((candidate) => candidate.batch_id === batchId)
    assert.ok(entry, 'the open batch is always counted')
    return entry
  }

  /** The header as another page reads it, with no batch open unless one is given. */
  function outside(fixture: Fixture, batchId?: string) {
    return headerWork(fixture.api.pool, fixture.config as unknown as HeaderReadConfig, batchId)
  }

  async function archive(fixture: Fixture, batchId: string) {
    const current = (await fixture.http(`/batches/${batchId}`)).value as { revision: string }
    const archived = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'batch', archived: true },
    })
    assert.strictEqual(archived.status, 200, JSON.stringify(archived.value))
  }

  async function attentionOf(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/attention`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchAttentionDto
  }

  async function matchOf(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}/match`)
    assert.strictEqual(read.status, 200, JSON.stringify(read.value))
    return read.value as BatchMatchDto
  }

  /** Both reads count the same Match work, and the expected one. */
  async function assertMatchWork(
    fixture: Fixture,
    batchId: string,
    expected: MatchWorkDto,
    step: string,
  ) {
    assert.deepEqual((await headerEntry(fixture, batchId)).match_work, expected, `header: ${step}`)
    assert.deepEqual(
      (await attentionOf(fixture, batchId)).processing.match_work,
      expected,
      `attention: ${step}`,
    )
  }

  async function matchFixture(t: TestContext) {
    const fixture = await manualFixture({ effects: true, match: true, sessions: true })
    testCleanup(t).after(() => fixture.dispose())
    await fixture.fake.seedMatch(RES_0144)
    return fixture
  }

  test('a Match batch’s searches, questions and holds count within Examine until Research has run', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await operatorLots(fixture)
    const batchId = capture.batch.id

    // Both lots are being searched, and their Research and Images wait on it.
    await assertMatchWork(
      fixture,
      batchId,
      {
        examine: { ...zero, searching: 2, unsettled: 2 },
        research: zero,
        open_questions: 0,
        held: { research: { choice: 0, other: 2 }, images: { choice: 0, other: 2 } },
      },
      'searching',
    )

    // Packet A matched RES-0144 and asks; packet B came back clear and queued its stages.
    await settle(fixture)
    const settled = await matchOf(fixture, batchId)
    assert.deepEqual(
      settled.lots.map((lot) => [lot.lot_id, lot.state]),
      [
        [capture.a.id, 'question'],
        [capture.b.id, 'clear'],
      ].sort((left, right) => left[0].localeCompare(right[0])),
    )
    await assertMatchWork(
      fixture,
      batchId,
      {
        examine: { ...zero, questions: 1, unsettled: 1 },
        research: zero,
        open_questions: 1,
        held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 0 } },
      },
      'packet A asks, packet B is clear',
    )
    // Before a group claims them, the jobs Match queued count as queued in both reads alike.
    const header = await headerEntry(fixture, batchId)
    const attention = (await attentionOf(fixture, batchId)).processing
    assert.deepEqual(header.steps, attention.steps, 'both reads count unclaimed jobs alike')
    assert.ok(header.steps.research.queued >= 1, JSON.stringify(header.steps.research))

    // Once packet B's Research has run, a new search for it is Research's, and one InvenTree
    // couldn't answer stays Research's. Its finished Research isn't held; its Images still is.
    // The session worker's claim gives the queued job its attempt, which then finishes.
    await claimLotGroups(fixture.writer!.pool, processing(fixture), lotClaimRuns(), UNPACED)
    const ran = await fixture.api.pool.query<{ id: string; current_attempt_id: string }>(
      "SELECT id,current_attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [capture.b.id],
    )
    assert.strictEqual(ran.rows.length, 1)
    await fixture.api.pool.query("UPDATE processing_attempt SET state='ready' WHERE id=$1", [
      ran.rows[0].current_attempt_id,
    ])
    await fixture.api.pool.query("UPDATE processing_job SET state='ready' WHERE id=$1", [
      ran.rows[0].id,
    ])
    await fixture.fake.fault('read_unavailable')
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [capture.b.id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    await assertMatchWork(
      fixture,
      batchId,
      {
        examine: { ...zero, questions: 1, unsettled: 1 },
        research: { ...zero, searching: 1, unsettled: 1 },
        open_questions: 1,
        held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 1 } },
      },
      'packet B searched again after its Research',
    )
    await settle(fixture)
    await assertMatchWork(
      fixture,
      batchId,
      {
        examine: { ...zero, questions: 1, unsettled: 1 },
        research: { ...zero, unavailable: 1, unsettled: 1 },
        open_questions: 1,
        held: { research: { choice: 1, other: 0 }, images: { choice: 1, other: 1 } },
      },
      'packet B’s search couldn’t reach InvenTree',
    )

    // A failed group puts packet B's Research back to unclaimed; it has still run, so its Match
    // stays Research's, and its Research is held again until it finishes.
    await fixture.api.pool.query("UPDATE processing_attempt SET state='superseded' WHERE id=$1", [
      ran.rows[0].current_attempt_id,
    ])
    await fixture.api.pool.query(
      `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
       queue_generation=queue_generation+1, revision=revision+1 WHERE id=$1`,
      [ran.rows[0].id],
    )
    await assertMatchWork(
      fixture,
      batchId,
      {
        examine: { ...zero, questions: 1, unsettled: 1 },
        research: { ...zero, unavailable: 1, unsettled: 1 },
        open_questions: 1,
        held: { research: { choice: 1, other: 1 }, images: { choice: 1, other: 1 } },
      },
      'packet B’s Research requeued after it ran',
    )
  })

  test('an earlier batch has no Match work in either read', async (t) => {
    const fixture = await manualFixture({ processing: true })
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    assert.strictEqual((await headerEntry(fixture, capture.batch.id)).match_work, undefined)
    assert.strictEqual(
      (await attentionOf(fixture, capture.batch.id)).processing.match_work,
      undefined,
    )
  })

  test('a paused, archived batch of an earlier pipeline says it is archived in both reads', async (t) => {
    const fixture = await manualFixture({ processing: true })
    testCleanup(t).after(() => fixture.dispose())
    const batchId = (await fixture.seedCapture()).batch.id
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)

    const said = async () => {
      const header = await headerEntry(fixture, batchId)
      const attention = (await attentionOf(fixture, batchId)).processing
      return [header, attention].map((read) => [read.paused, read.batch_archived])
    }
    assert.deepEqual(await said(), [
      [true, undefined],
      [true, undefined],
    ])
    await archive(fixture, batchId)
    assert.deepEqual(await said(), [
      [true, true],
      [true, true],
    ])

    const header = await outside(fixture, batchId)
    const levelSix = forReadLevel({ [READ_LEVEL_HEADER]: '6' }, header)
    assert.deepEqual(olderBuildIssues('HeaderWork', levelSix, 6), [])
    assert.notDeepEqual(olderBuildIssues('HeaderWork', header, 6), [], 'it needs level 7')
  })

  test('outside its batch, a paused Match batch is counted and listed as going through Match', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await operatorLots(fixture)
    const batchId = capture.batch.id
    await settle(fixture)
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)

    const header = await headerWork(fixture.api.pool, fixture.config as unknown as HeaderReadConfig)
    assert.ok(header.paused_batches.some((entry) => entry.batch_id === batchId))
    assert.deepEqual(header.match_batches, [batchId])
    const entry = header.batch_steps?.find((candidate) => candidate.batch_id === batchId)
    assert.ok(entry, 'a paused batch the popover lists is counted')
    assert.strictEqual(entry.paused, true)
    assert.strictEqual(entry.match_work?.open_questions, 1)
  })

  test('outside its batch, a batch whose only work is Match is counted until it is archived', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await operatorLots(fixture)
    const batchId = capture.batch.id

    // Both lots are being searched; none of the batch's jobs has an attempt.
    const searching = await outside(fixture)
    assert.deepEqual([searching.work, searching.active_sessions], [[], []])
    assert.deepEqual(
      searching.batch_steps?.map((entry) => [entry.batch_id, entry.match_work?.examine.searching]),
      [[batchId, 2]],
    )
    assert.deepEqual(searching.match_batches, [batchId])

    await settle(fixture)
    const asked = await outside(fixture)
    assert.strictEqual(asked.batch_steps?.[0]?.match_work?.open_questions, 1)

    // From another batch it is counted beside the open one.
    const other = await fixture.http('/batches', { title: 'Another', note: 'Nothing yet.' })
    const otherId = (other.value as CaptureSnapshotDto).id
    assert.deepEqual(
      (await outside(fixture, otherId)).batch_steps?.map((entry) => entry.batch_id),
      [otherId, batchId],
    )

    await archive(fixture, batchId)
    assert.deepEqual((await outside(fixture)).batch_steps, [])
  })

  test('outside its batch, cleared lots waiting for a group claim are counted until they finish', async (t) => {
    // No Part in InvenTree matches either lot, so both come back clear and queue their stages.
    const fixture = await manualFixture({ effects: true, match: true, sessions: true })
    testCleanup(t).after(() => fixture.dispose())
    const batchId = (await operatorLots(fixture)).batch.id
    await settle(fixture)

    const [entry] = (await outside(fixture)).batch_steps ?? []
    assert.strictEqual(entry?.batch_id, batchId)
    assert.strictEqual(entry.match_work?.examine.unsettled, 0)
    assert.strictEqual(entry.steps.research.queued, 2)

    await claimLotGroups(fixture.writer!.pool, processing(fixture), lotClaimRuns(), UNPACED)
    await fixture.api.pool.query("UPDATE processing_attempt SET state='ready'")
    await fixture.api.pool.query("UPDATE processing_job SET state='ready'")
    assert.deepEqual((await outside(fixture)).batch_steps, [])
  })

  test('batches asking the operator are counted first, and the read says when more wait', async (t) => {
    const fixture = await matchFixture(t)
    const asking = (await operatorLots(fixture)).batch.id
    await settle(fixture)
    const searching: string[] = []
    for (let n = 0; n < MAX_HEADER_BATCH_STEPS; n += 1) {
      searching.push((await operatorLots(fixture)).batch.id)
    }

    const header = await outside(fixture)
    assert.deepEqual(
      header.batch_steps?.map((entry) => entry.batch_id),
      [asking, ...searching.sort().slice(0, MAX_HEADER_BATCH_STEPS - 1)],
    )
    assert.strictEqual(header.waiting_truncated, true)

    // Paused batches are listed whether or not they are counted.
    await setBatchPause(fixture.api.pool, fixture.config, searching.at(-1)!, true)
    assert.strictEqual((await outside(fixture)).waiting_truncated, undefined)
  })

  test('a batch with an agent job is counted before those only being searched', async (t) => {
    const fixture = await manualFixture({ effects: true, match: true, sessions: true })
    testCleanup(t).after(() => fixture.dispose())
    const busy = (await operatorLots(fixture)).batch.id
    await settle(fixture)
    await claimLotGroups(fixture.writer!.pool, processing(fixture), lotClaimRuns(), UNPACED)
    for (let n = 0; n < MAX_HEADER_BATCH_STEPS; n += 1) {
      await operatorLots(fixture)
    }

    const header = await outside(fixture)
    assert.ok(header.work.every((item) => item.batch_id === busy))
    assert.strictEqual(header.batch_steps?.length, MAX_HEADER_BATCH_STEPS)
    assert.strictEqual(header.batch_steps?.[0]?.batch_id, busy)
    assert.strictEqual(header.waiting_truncated, true)
  })

  test('an archived Match batch’s questions say so in both reads', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await operatorLots(fixture)
    const batchId = capture.batch.id
    await settle(fixture)
    assert.strictEqual((await headerEntry(fixture, batchId)).match_work?.archived_batch, undefined)
    await archive(fixture, batchId)

    // The answer command refuses in an archived batch, so both reads mark its Match work.
    const header = (await headerEntry(fixture, batchId)).match_work
    assert.strictEqual(header?.archived_batch, true)
    assert.strictEqual(header?.open_questions, 1)
    assert.strictEqual(
      (await attentionOf(fixture, batchId)).processing.match_work?.archived_batch,
      true,
    )
  })

  test('a build from before Match work reads the header, attention, Processing and activity reads without it', async (t) => {
    const fixture = await matchFixture(t)
    const capture = await operatorLots(fixture)
    const batchId = capture.batch.id
    await settle(fixture)
    const levelOne = { ...clientLevel, [READ_LEVEL_HEADER]: '1' }
    const added = new Set(['match_work', 'match_batches', 'parked'])
    const without = (value: unknown) =>
      JSON.parse(JSON.stringify(value, (field, item) => (added.has(field) ? undefined : item)))

    // The header route's gate is covered in src/header/routes.integration.test.ts; here, its read's shape.
    const header = await headerWork(
      fixture.api.pool,
      fixture.config as unknown as HeaderReadConfig,
      batchId,
    )
    const oldHeader = forReadLevel({ [READ_LEVEL_HEADER]: '1' }, header)
    assert.deepEqual(
      olderBuildIssues('HeaderWork', oldHeader, 1),
      [],
      'HeaderWork: level 1 takes it',
    )
    assert.deepEqual(oldHeader, without(header), 'HeaderWork: nothing else differs')
    assert.notDeepEqual(olderBuildIssues('HeaderWork', header, 1), [], 'HeaderWork needs level 2')

    const reads = [
      ['BatchAttention', `/batches/${batchId}/attention`],
      ['ProcessingSnapshot', `/batches/${batchId}/processing`],
      ['ProcessingActivity', '/processing-activity'],
    ] as const
    for (const [name, path] of reads) {
      const current = await fixture.http(path)
      const old = await fixture.http(path, undefined, undefined, levelOne)
      assert.strictEqual(current.status, 200, `${name}: ${JSON.stringify(current.value)}`)
      assert.strictEqual(old.status, 200, name)
      assert.deepEqual(
        olderBuildIssues(name, old.value, 1),
        [],
        `${name}: a level 1 build takes it`,
      )
      assert.deepEqual(old.value, without(current.value), `${name}: nothing else differs`)
    }
    const attention = (await fixture.http(`/batches/${batchId}/attention`)).value
    assert.notDeepEqual(olderBuildIssues('BatchAttention', attention, 1), [], 'attention needs 2')
  })
})
