import { settingsSave } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import { runs } from '@invimport/test-kit'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import type { BatchMatchDto, CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { replace } from '#test/support/continuation.ts'
import { formedBatch, settleClear, type Batch } from '#test/support/lot-pipeline.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { pick, seededRandom } from '#test/support/seeded-sequence.ts'
import { citations, result, tools } from '#test/support/stage-outputs.ts'
import { running, inputOf } from '#test/support/stage-sessions.ts'
import { readAgentSettings, saveAgentSettings } from '#/agents/settings.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { transaction } from '#/db/database.ts'
import { inboxProjection } from '#/inbox/projection.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { unreadableBatches } from '#/processing/unreadable-batches.ts'
import { waitingBatches } from '#/processing/match/work.service.ts'
import { processingHeaderWork } from './processing.service.ts'
import { snapshotOf, edit } from '#test/support/batch-routes.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'

useSystemClock()

describe('field questions in the header', () => {
  type Memory = ReturnType<typeof fieldQuestionMemory>

  const LED = 'led 0603 red'

  /** The header's Processing part from outside a batch, with no agent at work in the account. */
  function outside(batch: Batch, memory: Memory) {
    return transaction(batch.fixture.api.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      await prepareMediaTransaction(client)
      const { config } = batch.fixture
      const header = await processingHeaderWork(
        client,
        config,
        { jobs: [], truncated: false },
        undefined,
        [],
        memory,
      )
      const waiting = await waitingBatches(client, config, undefined, 10)
      return { ...header, otherwise: [...waiting.asking, ...waiting.queued] }
    })
  }

  /** What the batch's own page counts, from the read attention projects it from. */
  async function page(batch: Batch) {
    const { api, config } = batch.fixture
    const read = await recordsWithProcessing(api.pool, config, batch.batchId, {
      mediaEnabled: true,
    })
    return { asked: read.fieldQuestions.length, steps: read.stageWork!.steps }
  }

  /** The Batches page's rows, sharing the header's remembered counts. */
  async function inbox({ fixture: { config, db } }: Batch, memory: Memory) {
    const manual = { ...config, mediaEnabled: true }
    const { batches } = await inboxProjection(
      db.pool,
      manual,
      { archived: 'include' },
      config,
      memory,
    )
    return batches
  }

  /** What the Batches page counts for the batch. */
  async function listed(batch: Batch, memory: Memory) {
    const batches = await inbox(batch, memory)
    return batches.find(({ id }) => id === batch.batchId)!.workflow!.open_questions
  }

  /** The questions of the batch that its own reads list as open, apart from its fields'. */
  async function otherQuestions({ fixture, batchId }: Batch) {
    const processing = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    const match = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const open = (questions: readonly { state: string }[]) =>
      questions.filter(({ state }) => state === 'open').length
    return {
      agents: open(processing.jobs.flatMap((job) => job.questions)),
      match: open(match.questions),
    }
  }

  const lotOf = (snapshot: CaptureSnapshotDto, label = LED) =>
    snapshot.lots.find((lot) => lot.label === label)

  /** What the lead may cite for the lot now, or nothing once its photo or the lot is gone. */
  async function sourcesOf(batch: Batch) {
    const snapshot = await snapshotOf(batch.fixture, batch.batchId)
    const lot = lotOf(snapshot)
    const observation = snapshot.evidence_observations.find(
      (item) => item.id === lot?.evidence_observation_ids[0],
    )
    if (!lot || lot.retired || !observation) {
      return undefined
    }
    const { note } = citations((await inputOf(batch.fixture, batch.leadAttempt)).manifest)
    const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
    return {
      lot,
      note,
      reading,
      observation,
      sources: [
        note,
        { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
        { ...reading, revision: observation.revision },
      ],
    }
  }

  /** The lead publishes the lot's facts, or its identity, with each value as sure as `level`. */
  async function publish(batch: Batch, kind: 'facts' | 'identity', level: string, count = '50') {
    const led = await sourcesOf(batch)
    if (!led) {
      return false
    }
    const lead = await running(batch.fixture, batch.leadAttempt)
    const doubtful = level !== 'high'
    const question = { prompt: 'What does the reel say?', free_text: true }
    const said = (value: object) =>
      level === 'undetermined'
        ? { determined: false, why: 'The label is torn.' }
        : { ...value, confidence: level, sources: [led.reading] }
    const asked = (value: object) => ({ ...said(value), ...(doubtful ? { question } : {}) })
    const base = { subject_id: led.lot.id, summary: 'Red LEDs.', sources: [led.note] }
    const relies = (field: string) => ({ fields: [field], sources: led.sources })
    const proposal =
      kind === 'facts'
        ? {
            schema_version: 'examine-facts/1',
            ...base,
            relies_on: relies('quantity'),
            quantity: asked({ value: count, basis: 'Estimated from the reel.' }),
            date_code: asked({ value: '2318' }),
          }
        : {
            schema_version: 'examine-identity/2',
            ...base,
            relies_on: relies('identity'),
            markings: [{ observation_id: led.observation.id, text: ['LED 0603 red'] }],
            ...(level === 'undetermined'
              ? {
                  candidates: [],
                  undetermined: { mpn: { why: 'Torn.' }, manufacturer: { why: 'Torn.' } },
                }
              : { candidates: [said({ mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' })] }),
            ...(doubtful ? { questions: { mpn: question, manufacturer: question } } : {}),
          }
    const published = await result(tools(batch).propose(lead, { proposal }))
    return published.ok === true
  }

  const quiet = async (batch: Batch) => {
    // Every other claimed job has finished, so only a question or a waiting lot lists the batch.
    await batch.fixture.db.pool.query(
      `UPDATE processing_job SET state='ready'
       WHERE batch_id=$1 AND stage<>'examine' AND current_attempt_id IS NOT NULL`,
      [batch.batchId],
    )
  }

  async function twoBatches(t: TestContext) {
    const first = await formedBatch(t)
    const second = await formedBatch(t, { fixture: first.fixture })
    await quiet(first)
    await quiet(second)
    return [first, second] as const
  }

  test('a batch whose only work is a field question is counted from outside until it is answered', async (t) => {
    const batch = await formedBatch(t)
    await quiet(batch)
    const memory = fieldQuestionMemory()
    assert.deepEqual((await outside(batch, memory)).batchSteps, [])

    assert.isTrue(await publish(batch, 'facts', 'low'))

    const asking = await outside(batch, memory)
    assert.deepEqual(
      asking.batchSteps.map((entry) => [entry.batch_id, entry.steps.examine.questions]),
      [[batch.batchId, 2]],
    )
    assert.deepEqual(asking.batchSteps[0].steps, (await page(batch)).steps)
    assert.isFalse(asking.waitingTruncated)
    assert.strictEqual(await listed(batch, memory), 2)

    // A page open on the batch has it already, and an archived batch waits for nobody.
    await edit(batch.fixture, batch.batchId, { kind: 'batch', archived: true })
    assert.deepEqual((await outside(batch, memory)).batchSteps, [])
    await edit(batch.fixture, batch.batchId, { kind: 'batch', archived: false })
    assert.lengthOf((await outside(batch, memory)).batchSteps, 1)

    await edit(batch.fixture, batch.batchId, {
      kind: 'lot',
      id: lotOf(await snapshotOf(batch.fixture, batch.batchId))!.id,
      quantity: { mode: 'set', value: '58' },
      stock: { batch: { mode: 'set', value: '2319' }, base: { batch: { mode: 'inherit' } } },
    })
    assert.strictEqual((await page(batch)).asked, 0)
    assert.deepEqual((await outside(batch, memory)).batchSteps, [])
    assert.strictEqual(await listed(batch, memory), 0)
  })

  test('a batch whose records no longer decode doesn’t hide another’s question', async (t) => {
    const { records } = captureLogs(t, {
      keep: ({ event }) => event === 'batch_left_out_unreadable',
    })
    const [broken, healthy] = await twoBatches(t)
    for (const batch of [broken, healthy]) {
      assert.isTrue(await publish(batch, 'facts', 'low'))
    }
    // Retained records are immutable, so only a fault below the app changes one.
    await transaction(broken.fixture.db.pool, async (client) => {
      await client.query('SET LOCAL session_replication_role = replica')
      const changed = await client.query(
        `UPDATE processing_message SET envelope_bytes='\\x7b7d'
         WHERE attempt_id IN (SELECT id FROM processing_attempt WHERE batch_id=$1)`,
        [broken.batchId],
      )
      assert.isAbove(changed.rowCount!, 0)
    })
    const memory = fieldQuestionMemory()

    for (let read = 0; read < 2; read += 1) {
      const header = await outside(healthy, memory)
      assert.deepEqual(
        header.batchSteps.map(({ batch_id }) => batch_id),
        [healthy.batchId],
      )
      assert.isTrue(header.waitingTruncated)
    }
    assert.deepEqual(
      records.map(({ batch_id }) => batch_id),
      [broken.batchId],
    )

    // The Batches page still lists it, marked, and it can be archived.
    const questions = async () =>
      new Map(
        (await inbox(healthy, memory)).map(({ id, archived, workflow }) => [
          id,
          { archived, questions: workflow && workflow.open_questions },
        ]),
      )
    const seen = await questions()
    assert.deepEqual(seen.get(broken.batchId), { archived: false, questions: null })
    assert.deepEqual(seen.get(healthy.batchId), { archived: false, questions: 2 })
    await edit(broken.fixture, broken.batchId, { kind: 'batch', archived: true })
    assert.isTrue((await questions()).get(broken.batchId)!.archived)
  })

  test('a database error in one batch’s read fails the header’s', async (t) => {
    const { fixture, batchId } = await formedBatch(t)
    await expect(
      transaction(fixture.api.pool, (client) =>
        unreadableBatches().readable(batchId, 'counts', () => client.query('SELECT 1/0')),
      ),
    ).rejects.toMatchObject({ code: '22012' })
  })

  const SEEDS = runs('intake/header-questions')
  /** Set to replay the seed a failure names, first. */
  const FIRST_SEED = Number(process.env.HEADER_QUESTION_SEED ?? 1)
  const STEPS = 22

  type Next = () => number

  /**
   * Events that open or close a field question, and some that must not; false when refused. It
   * leaves out the operator's choice of match, Research's pick and a lot split.
   */
  const EVENTS: Record<string, (batch: Batch, next: Next) => Promise<boolean>> = {
    facts: (batch, next) =>
      publish(
        batch,
        'facts',
        pick(next, ['low', 'low', 'high', 'undetermined']),
        pick(next, ['50', '60']),
      ),
    identity: (batch, next) =>
      publish(batch, 'identity', pick(next, ['low', 'high', 'undetermined'])),
    quantity: (batch, next) =>
      editLot(batch, {
        quantity: pick(next, [
          { mode: 'set', value: '58' },
          { mode: 'inherit' },
          { mode: 'inherit' },
          { mode: 'unknown' },
        ]),
      }),
    date_code: async (batch, next) => {
      const { stock, lots } = await snapshotOf(batch.fixture, batch.batchId)
      const lot = lots.find((item) => item.label === LED)
      const base = stock?.lots.find((item) => item.lot_id === lot?.id)?.batch ?? { mode: 'inherit' }
      const value = pick(next, [{ mode: 'set', value: '2319' }, { mode: 'inherit' }])
      return editLot(batch, { stock: { batch: value, base: { batch: base } } })
    },
    default_date_code: async (batch, next) => {
      const read = await snapshotOf(batch.fixture, batch.batchId)
      const value = pick(next, [
        { mode: 'set' as const, value: '2320' },
        { mode: 'unset' as const },
      ])
      return change(batch, settingsSave(read, { stock: { batch: value } }))
    },
    answer: async (batch, next) => {
      const read = await batch.fixture.http(`/batches/${batch.batchId}/field-questions`)
      const { questions } = read.value as {
        questions: { lot_id: string; field: string; basis: string }[]
      }
      const asked = questions.filter(({ field }) => field === 'quantity' || field === 'date_code')
      if (!asked.length) {
        return false
      }
      const question = pick(next, asked)
      const answered = await batch.fixture.http(`/batches/${batch.batchId}/field-answers`, {
        lot_id: question.lot_id,
        field: question.field,
        basis: question.basis,
        expected_capture_revision: (await snapshotOf(batch.fixture, batch.batchId)).revision,
        answer: { kind: 'text', text: '2321' },
      })
      return answered.status === 200
    },
    exclusion: async (batch, next) => {
      const lot = lotOf(await snapshotOf(batch.fixture, batch.batchId))
      const reason = pick(next, ['Not this order.', null, null, null])
      return change(batch, { kind: 'lot_exclusion', lot_id: lot?.id, reason })
    },
    archive: (batch, next) =>
      change(batch, { kind: 'batch', archived: pick(next, [true, false, false, false]) }),
    start_part: async (batch) => {
      const lot = lotOf(await snapshotOf(batch.fixture, batch.batchId))
      const refs = await catalogue(batch)
      return change(batch, {
        kind: 'start_part',
        label: 'Red LED',
        lot_ids: [lot?.id],
        spec: {
          name: 'Red LED',
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
          supplier: null,
          tags: [],
        },
      })
    },
    unlink_part: (batch) => editLot(batch, { part_subject_id: null }),
    settings: async (batch, next) => {
      const { api, config } = batch.fixture
      const { revision } = await readAgentSettings(api.pool, config)
      await saveAgentSettings(api.pool, config, {
        ...singleProvider({
          expected_revision: revision,
          selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        }),
        low_confidence: pick(next, ['holding', 'provisional']),
        important_fields: pick(next, [[], ['quantity'], ['date_code']]),
      })
      return true
    },
    settle: async (batch) => {
      await settleClear(batch.fixture)
      return true
    },
    pause: async (batch, next) => {
      const { api, config } = batch.fixture
      await setBatchPause(api.pool, config, batch.batchId, next() < 0.5)
      return true
    },
    photo: async (batch, next) => {
      const { config, db } = batch.fixture
      const found = await db.pool.query<{ id: string }>(
        'SELECT id FROM media_evidence WHERE batch_id=$1 ORDER BY id LIMIT 1',
        [batch.batchId],
      )
      const edited = await mediaEditor(db.pool, config, batch.batchId).edit({
        kind: pick(next, ['remove', 'restore', 'restore'] as const),
        evidence_ids: [found.rows[0].id],
      })
      return !('refused' in edited)
    },
    restart: async (batch) => {
      const { fixture, batchId, leadAttempt } = batch
      const job = await fixture.db.pool.query<{ job_id: string }>(
        "UPDATE processing_attempt SET state='failed' WHERE id=$1 RETURNING job_id",
        [leadAttempt],
      )
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
        [leadAttempt],
      )
      return (await replace(fixture, batchId, job.rows[0].job_id, leadAttempt)) === 'accepted'
    },
    merge: async (batch) => {
      const { fixture, batchId } = batch
      const snapshot = await snapshotOf(fixture, batchId)
      const live = snapshot.lots.filter(
        (lot) => !lot.retired && lot.evidence_observation_ids.length,
      )
      if (live.length < 2) {
        return false
      }
      return operatorReviewService(fixture.db.pool, fixture.config)
        .restructure(batchId, randomUUID(), {
          expected_revision: snapshot.revision,
          preview: false,
          change: {
            kind: 'merge_lots',
            lot_ids: live.slice(0, 2).map((lot) => lot.id),
            label: 'All of it',
            quantity: '30',
            part_subject_id: null,
            confirm_same_physical_contribution: true,
          },
        })
        .then(
          () => true,
          () => false,
        )
    },
  }

  /** Each run ends with these, one for each batch: neither leaves the lead or the lot to go on. */
  const ENDINGS = ['restart', 'merge']

  /** A result and an answer come up more often than the edits around them. */
  const DRAWN = [
    ...Object.keys(EVENTS).filter((name) => !ENDINGS.includes(name)),
    ...['facts', 'facts', 'facts', 'facts', 'identity', 'answer', 'answer', 'quantity'],
  ]

  /** One seed's events so far, each noted before it is applied so that a failure names it. */
  interface Trace {
    events: string[]
    seen: Set<string>
  }

  /** Applies one event, often one not seen yet. A refused one changes nothing, so another is drawn. */
  async function applyNext(batches: readonly Batch[], next: Next, { events, seen }: Trace) {
    for (;;) {
      const unseen = DRAWN.filter((name) => !seen.has(name))
      const batch = pick(next, batches)
      const name = pick(next, unseen.length && next() < 0.5 ? unseen : DRAWN)
      events.push(`${batches.indexOf(batch)}:${name}`)
      if (await EVENTS[name](batch, next)) {
        return { batch, name }
      }
      events.pop()
    }
  }

  /** Opens a question whatever came before, then applies the batch's ending. */
  async function* endings(batches: readonly Batch[], { events }: Trace) {
    for (const [index, name] of ENDINGS.entries()) {
      const batch = batches[index]
      const { config, db } = batch.fixture
      events.push(`${index}:facts, to end`)
      await change(batch, { kind: 'batch', archived: false })
      const photos = await db.pool.query<{ id: string }>(
        'SELECT id FROM media_evidence WHERE batch_id=$1',
        [batch.batchId],
      )
      await mediaEditor(db.pool, config, batch.batchId).edit({
        kind: 'restore',
        evidence_ids: photos.rows.map((photo) => photo.id),
      })
      const lot = lotOf(await snapshotOf(batch.fixture, batch.batchId))
      await change(batch, { kind: 'lot_exclusion', lot_id: lot?.id, reason: null })
      await editLot(batch, { quantity: { mode: 'inherit' } })
      assert.isTrue(await publish(batch, 'facts', 'low'), 'a question before the ending')
      yield { batch, name: 'facts' }
      events.push(`${index}:${name}`)
      assert.isTrue(await EVENTS[name](batch, () => 0), name)
      yield { batch, name }
    }
  }

  async function* eventsOf(batches: readonly Batch[], next: Next, trace: Trace) {
    for (let step = 0; step < STEPS; step += 1) {
      yield await applyNext(batches, next, trace)
    }
    yield* endings(batches, trace)
  }

  async function change(batch: Batch, body: object) {
    const { revision } = await snapshotOf(batch.fixture, batch.batchId)
    const sent = await batch.fixture.http(`/batches/${batch.batchId}/edits`, {
      expected_revision: revision,
      change: body,
    })
    return sent.status === 200
  }

  async function editLot(batch: Batch, fields: object) {
    const lot = lotOf(await snapshotOf(batch.fixture, batch.batchId))
    return change(batch, { kind: 'lot', id: lot?.id, ...fields })
  }

  /** One seed's run, comparing the header with each batch's page after every event. */
  async function run(t: TestContext, seed: number, trace: Trace) {
    const moves = { opened: 0, closed: 0 }
    const batches = await twoBatches(t)
    // Kept for the whole run, as the server keeps it, so a count nothing moved on would show.
    const memory = fieldQuestionMemory()
    const pages = new Map<string, Awaited<ReturnType<typeof page>>>()
    for (const batch of batches) {
      pages.set(batch.batchId, await page(batch))
    }
    for await (const { batch, name } of eventsOf(batches, seededRandom(seed), trace)) {
      trace.seen.add(name)
      await quiet(batch)
      const header = await outside(batch, memory)
      // Settling searches reaches both batches; any other event only its own.
      for (const each of name === 'settle' ? batches : [batch]) {
        const { archived } = await snapshotOf(each.fixture, each.batchId)
        const own = await page(each)
        const now = { asked: archived ? 0 : own.asked, steps: own.steps }
        const was = pages.get(each.batchId)?.asked ?? 0
        moves.opened += Number(now.asked > was)
        moves.closed += Number(now.asked < was)
        pages.set(each.batchId, now)

        const { agents, match } = await otherQuestions(each)
        assert.strictEqual(
          await listed(each, memory),
          agents + (archived ? 0 : match) + now.asked,
          'the Batches page',
        )
      }

      for (const entry of header.batchSteps) {
        assert.deepEqual(entry.steps, pages.get(entry.batch_id)?.steps)
      }
      const asking = [...pages].filter(([, { asked }]) => asked > 0).map(([id]) => id)
      assert.deepEqual(
        header.batchSteps.map(({ batch_id }) => batch_id).sort(),
        [...new Set([...header.otherwise, ...asking])].sort(),
      )
      assert.isFalse(header.waitingTruncated)
    }
    return moves
  }

  test(
    'the header lists the batches whose own page asks, with its counts, after every event',
    { timeout: 180_000 * SEEDS },
    async (t) => {
      assert.isTrue(Number.isInteger(FIRST_SEED), 'HEADER_QUESTION_SEED is a whole number')
      const applied = new Set<string>()
      const total = { opened: 0, closed: 0 }
      for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed += 1) {
        // Kept for each seed, so a seed run alone draws the same events.
        const trace: Trace = { events: [], seen: new Set() }
        try {
          const moves = await run(t, seed, trace)
          total.opened += moves.opened
          total.closed += moves.closed
        } catch (cause) {
          throw new Error(`seed ${seed}: ${trace.events.join(', ')}`, { cause })
        }
        trace.seen.forEach((name) => applied.add(name))
      }
      // The committed seeds reach what the test is for; a replayed one need not.
      if (process.env.HEADER_QUESTION_SEED === undefined) {
        assert.isAbove(total.opened, 3, JSON.stringify(total))
        assert.isAbove(total.closed, 3, JSON.stringify(total))
        assert.sameMembers([...applied], Object.keys(EVENTS))
      }
    },
  )
})
