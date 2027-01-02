import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, test, describe } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'

import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { transaction } from '#/db/database.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { catalogue } from '#test/support/field-figures.ts'
import { ledLot, type Led } from '#test/support/lead-facts.ts'
import { formedBatch, settleClear, settleMatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { reliedNow, researcher, staleReason } from '#test/support/relied-values.ts'
import { researchOutput, result, revisions, tools } from '#test/support/stage-outputs.ts'
import { inputOf, running } from '#test/support/stage-sessions.ts'
import { publishIdentity } from '#test/support/value-notices.ts'
import {
  revisionOf,
  records,
  pipelineFixture,
  readyToPrepare,
  publishBatchCode,
} from '#test/support/records-proposed.ts'
import {
  snapshotOf,
  matchOf,
  edit,
  openQuestion,
  approve,
  prepare,
  prepared,
} from '#test/support/batch-routes.ts'
import { REEL } from '#test/support/known-parts.ts'
import {
  acknowledgePage,
  amendment,
  fakeReader,
  propose,
  readGroupPage,
} from '#test/support/identify-lots.ts'
import { answer } from '#test/support/match-lots.ts'
import { applyPreviewed } from '#test/support/previewed-commands.ts'

useSystemClock()

describe('the operator correcting an identity in Records', () => {
  const UNKNOWN = 'Reel TK-0000'

  /** The Capture binding Match recorded for a lot, and whether Capture's now differs from it. */
  async function matchBinding(fixture: Fixture, lotId: string) {
    const rows = await fixture.db.pool.query<{
      binding: { part_subject_id: string | null; part_pk: string | null }
      drifted: boolean
    }>(
      `SELECT binding, processing_match_binding(lot_id) IS DISTINCT FROM binding AS drifted
     FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    return { ...rows.rows[0].binding, drifted: rows.rows[0].drifted }
  }

  /** What a lot's Match row and stage work are: confirming its own Part changes neither. */
  async function lotWork(fixture: Fixture, lotId: string) {
    const match = await fixture.db.pool.query(
      `SELECT search_generation::text, settled_generation::text, outcome_revision::text,
       identity_revision::text, state, binding FROM processing_match WHERE lot_id=$1`,
      [lotId],
    )
    const jobs = await fixture.db.pool.query(
      `SELECT j.stage, j.state, j.current_attempt_id,
       (SELECT count(*)::int FROM processing_attempt a WHERE a.job_id=j.id) AS attempts
     FROM processing_job j WHERE j.subject_id=$1 ORDER BY j.stage`,
      [lotId],
    )
    return { match: match.rows[0], jobs: jobs.rows }
  }

  /** Observations of a category and a manufacturer, as a Part spec needs. */
  async function observeCompany(fixture: Fixture, batchId: string) {
    const company = randomUUID()
    const category = randomUUID()
    const context = fixture.config.targetContextId
    for (const [id, model, pk, label, mapping] of [
      [category, 'category', '81', 'Diodes', { kind: 'category' }],
      [
        company,
        'company',
        '61',
        'Diodes Inc.',
        { kind: 'company', manufacturer: true, supplier: false },
      ],
    ] as const) {
      await fixture.db.pool.query(
        `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8)`,
        [id, batchId, fixture.config.targetId, context, model, pk, label, mapping],
      )
    }
    const ref = (id: string, model: 'category' | 'company', pk: string) => ({
      observation_id: id,
      target_context_id: context,
      model,
      pk,
    })
    return { category: ref(category, 'category', '81'), company: ref(company, 'company', '61') }
  }

  test('an MPN with a drafted manufacturer is the operator’s correction, searched with the drafted name', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({})
    const batch = await formedBatch(t, {
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const refs = await observeCompany(fixture, batchId)
    const maker = randomUUID()
    await edit(fixture, batchId, {
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: maker, kind: 'manufacturer', value: { name: 'Diodes Zetex' } }],
    })
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148WS-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: { draft_id: maker, kind: 'manufacturer' }, mpn: '1N4148WS-7-F' },
        supplier: null,
        tags: [],
      },
    })
    await settleMatch(fixture, manual.matchReader)
    const corrected = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(corrected.identity.kind, 'operator')
    assert.isTrue(
      corrected.keys.some(
        (key) =>
          key.kind === 'mpn' && key.mpn === '1N4148WS-7-F' && key.manufacturer === 'Diodes Zetex',
      ),
      JSON.stringify(corrected.keys),
    )
  })

  test('removing the last identifier an operator correction rests on lapses it and holds preparation for a fresh search', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({})
    const batch = await formedBatch(t, {
      identify: true,
      note: REEL,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reel = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const refs = await observeCompany(fixture, batchId)
    const spec = (manufacturer: unknown) => ({
      name: '1N4148WS-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer,
      supplier: null,
      tags: [],
    })
    // The operator's draft names another MPN: the identity becomes the operator's correction.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id],
      spec: spec({ company: refs.company, mpn: '1N4148WS-7-F' }),
    })
    await settleMatch(fixture, manual.matchReader)
    const corrected = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(corrected.identity.kind, 'operator')
    assert.strictEqual(corrected.state, 'clear')

    // Then removes the draft's manufacturer, the correction's last confirmed identifier.
    const draft = (await snapshotOf(fixture, batchId)).lots.find(
      (lot) => lot.id === reel.id,
    )!.part_subject_id!
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: { mode: 'create', spec: spec(null) },
    })
    // The correction lapses: the identity moves to a new revision that no longer searches the
    // corrected MPN (Examine's, or nothing while Examine has no current identity).
    const reverted = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(
      BigInt(reverted.identity_revision!) > BigInt(corrected.identity_revision!),
      true,
    )
    assert.strictEqual(
      reverted.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N4148WS-7-F'),
      false,
    )
    assert.strictEqual(reverted.state, 'searching')
    assert.strictEqual(reverted.target, undefined)
    // Review and approval can't use the corrected outcome: preparation waits for the new search.
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const blocked = await prepare(fixture, batchId, [reel.id])
    assert.strictEqual(blocked.status, 'blocked', JSON.stringify(blocked))
    assert.deepEqual(
      (blocked as { issues: { code: string }[] }).issues.map((issue) => issue.code),
      ['match_search_pending'],
    )
    await settleMatch(fixture, manual.matchReader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const choice = revisionOf(await matchOf(fixture, batchId), reel.id)
    await publishBatchCode(batch, reel.id)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, manual.matchReader)
    const noted = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.deepEqual(noted.outcome, choice.outcome)
    assert.strictEqual(noted.state, 'decided')
    assert.ok(noted.keys.some((key) => key.kind === 'batch_code'))
    await edit(fixture, batchId, { kind: 'lot', id: reel.id, label: 'Relabelled packet' })
    const unchanged = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(unchanged.identity_revision, noted.identity_revision)
    assert.strictEqual(unchanged.generation, noted.generation)
  })

  describe('once the operator has withdrawn a correction', () => {
    /** An Examine lot whose correction lapsed when its identifiers were cleared, and its name left. */
    async function lapsedLot(t: TestHooks) {
      const batch = await formedBatch(t)
      const { fixture, batchId } = batch
      const led = await ledLot(batch)
      const refs = await catalogue(batch)
      const reader = await fakeReader(t, fixture)
      await publishIdentity(batch, led, { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' })
      await settleMatch(fixture, reader)
      const spec = (name: string, mpn: string | null) => ({
        ...{ name, category: refs.category, parameters: [] },
        ...{ manufacturer: mpn && { company: refs.company, mpn }, supplier: null, tags: [] },
      })
      await edit(fixture, batchId, {
        kind: 'start_part',
        label: 'Green LED',
        lot_ids: [led.lot.id],
        spec: spec('Green LED', 'LTST-C191KGKT'),
      })
      await settleMatch(fixture, reader)
      const partOf = async () =>
        (await snapshotOf(fixture, batchId)).lots.find(({ id }) => id === led.lot.id)!
          .part_subject_id!
      await edit(fixture, batchId, {
        kind: 'part',
        id: await partOf(),
        choice: { mode: 'create', spec: spec('Green LED', null) },
      })
      const now = async () => revisionOf(await matchOf(fixture, batchId), led.lot.id)
      assert.deepEqual([(await now()).identity.kind, (await now()).keys], ['operator', []])
      await settleMatch(fixture, reader)
      const open = async () => openQuestion(await matchOf(fixture, batchId), led.lot.id)
      assert.strictEqual((await open())?.kind, 'unresolved')
      const answered = async (option: string) => {
        const question = (await open())!
        const path = `/batches/${batchId}/match/questions/${question.id}/answers`
        return fixture.http(path, answer(question, option))
      }
      return { batch, fixture, batchId, led, reader, spec, partOf, now, answered }
    }

    test('its lot moved to another named draft takes an answer or a check', async (t) => {
      const lot = await lapsedLot(t)
      const { fixture, batchId, led, reader } = lot
      await edit(fixture, batchId, { kind: 'add_part', label: 'Another' })
      const { id } = (await snapshotOf(fixture, batchId)).parts.find(
        ({ label }) => label === 'Another',
      )!
      const choice = { mode: 'create', spec: lot.spec('Another', null) }
      await edit(fixture, batchId, { kind: 'part', id, choice })
      await edit(fixture, batchId, { kind: 'lot', id: led.lot.id, part_subject_id: id })
      const { searched } = await requestDriftedSearches(fixture.api.pool, fixture.config)
      await settleMatch(fixture, reader)
      const check = await fixture.http(`/batches/${batchId}/match/checks`, {
        lot_ids: [led.lot.id],
      })
      if (check.status === 202) {
        await settleMatch(fixture, reader)
      }
      const taken = await lot.answered('new_part')
      assert.deepEqual(
        { searched, check: check.status, answer: taken.status },
        { searched: [led.lot.id], check: 202, answer: 200 },
        JSON.stringify([check.value, taken.value]),
      )
    })

    test('an unrelated edit leaves what Research has added', async (t) => {
      const lot = await lapsedLot(t)
      const { batch, fixture, batchId, led, reader } = lot
      assert.strictEqual((await lot.answered('new_part')).status, 200)
      const job = (await batch.successors(led.lot.id)).find(({ stage }) => stage === 'research')!
      const { manifest: input } = await inputOf(fixture, job.attempt_id)
      const token = await running(fixture, job.attempt_id)
      await acknowledgePage(fixture, token, await readGroupPage(fixture, token))
      const said = { resolution: 'resolved' as const, mpn: 'LTST-C190GKT', manufacturer: 'Lite-On' }
      const published = await propose(fixture, token, amendment(input, said))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
        'merged',
      ])
      await settleMatch(fixture, reader)
      const merged = await lot.now()
      assert.include(JSON.stringify(merged.keys), 'LTST-C190GKT')
      await edit(fixture, batchId, { kind: 'add_part', label: 'Unrelated' })
      const after = await lot.now()
      assert.deepEqual(after.identity, merged.identity)
      assert.deepEqual(after.keys, merged.keys)
    })
  })

  test('unsetting the whole draft withdraws its correction at once, with a question open', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const refs = await catalogue(batch)
    const maker = { manufacturer: 61, manufacturer_name: 'Lite-On' }
    const reader = await fakeReader(t, fixture, {
      parts: [{ pk: 3104, name: 'Green LED' }],
      manufacturerParts: [{ pk: 5104, part: 3104, ...maker, mpn: 'LTST-C191KGKT' }],
    })
    await publishIdentity(batch, led, { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' })
    await settleMatch(fixture, reader)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Green LED',
      lot_ids: [led.lot.id],
      spec: {
        name: 'Green LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KGKT' },
        supplier: null,
        tags: [],
      },
    })
    await settleMatch(fixture, reader)
    const question = openQuestion(await matchOf(fixture, batchId), led.lot.id)!
    const part = (await snapshotOf(fixture, batchId)).parts.find(
      ({ label }) => label === 'Green LED',
    )!

    await edit(fixture, batchId, { kind: 'part', id: part.id, choice: { mode: 'unset' } })
    const lapsed = revisionOf(await matchOf(fixture, batchId), led.lot.id)
    assert.notInclude(JSON.stringify(lapsed.keys), 'LTST-C191KGKT')
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      answer(question, 'add_stock_1'),
    )
    assert.strictEqual(answered.status, 409, JSON.stringify(answered.value))
    await settleMatch(fixture, reader)
    assert.notStrictEqual(
      openQuestion(await matchOf(fixture, batchId), led.lot.id)?.kind,
      'candidates',
    )
  })

  test('confirming a different MPN on a shared Part corrects each lot’s identity, searches again, and its approval adds stock to the Part it found', async (t) => {
    const { manual, fixture: pipeline } = await pipelineFixture({
      // InvenTree holds the confirmed part, with no image, so the new search finds it.
      categories: [{ pk: 90, name: 'Diodes' }],
      parts: [{ pk: 3104, name: '1N4148WS-7-F', category: 90 }],
      manufacturerParts: [
        {
          pk: 5104,
          part: 3104,
          manufacturer: 61,
          manufacturer_name: 'Diodes Inc.',
          mpn: '1N4148WS-7-F',
        },
      ],
      stock: [{ pk: 7001, part: 3104, quantity: '20', location: 44 }],
    })
    const batch = await formedBatch(t, {
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
      fixture: pipeline,
      store: manual.store,
    })
    const { fixture, batchId } = batch
    const reader = manual.matchReader
    const lots = (await snapshotOf(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const reel = lots.find((lot) => lot.label.includes('tk-1n4148'))!
    const other = lots.find((lot) => lot.id !== reel.id)!

    // Research identifies the reel; its amendment merges 1N4148W-7-F into the identity.
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      `SELECT j.current_attempt_id AS attempt_id FROM processing_job j
     WHERE j.subject_id=$1 AND j.stage='research'`,
      [reel.id],
    )
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal),
      'failed',
    )
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, reader)

    const refs = await observeCompany(fixture, batchId)

    // Review proposes a Part for the reel, its MPN the merged identity's, from Research via Match.
    const proposed = (await records(fixture, batchId)).records.find(
      (record) => record.key === `part:proposed:${reel.id}`,
    )!
    const mpn = proposed.proposed_values?.find((value) => value.field === 'mpn')
    assert.strictEqual(mpn?.value, '1N4148W-7-F')
    assert.strictEqual(mpn?.step, 'research')
    assert.strictEqual(mpn?.via, 'match')

    const before = await matchOf(fixture, batchId)
    const reelBefore = revisionOf(before, reel.id)

    // The operator confirms one Part for both lots, with another MPN than the merged identity's.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id, other.id],
      spec: {
        name: '1N4148WS-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148WS-7-F' },
        supplier: null,
        tags: [],
      },
    })
    const shared = (await snapshotOf(fixture, batchId)).lots.filter((lot) =>
      [reel.id, other.id].includes(lot.id),
    )
    assert.strictEqual(new Set(shared.map((lot) => lot.part_subject_id)).size, 1)
    // Another MPN than the one Match searched rebinds the lots to the new draft.
    for (const lot of [reel, other]) {
      assert.strictEqual(
        (await matchBinding(fixture, lot.id)).part_subject_id,
        shared[0].part_subject_id,
      )
    }
    const corrected = await matchOf(fixture, batchId)
    for (const lot of [reel, other]) {
      const now = revisionOf(corrected, lot.id)
      assert.strictEqual(now.identity.kind, 'operator', lot.label)
      assert.strictEqual(now.state, 'searching', lot.label)
      assert.deepEqual(
        now.keys.filter((key) => key.kind === 'mpn'),
        [{ kind: 'mpn', mpn: '1N4148WS-7-F', manufacturer: 'Diodes Inc.', manufacturer_pk: '61' }],
      )
      assert.deepEqual(
        now.merged?.map((field) => [field.field, field.value, field.stage]),
        [
          ['mpn', '1N4148WS-7-F', 'operator'],
          ['manufacturer', 'Diodes Inc.', 'operator'],
        ],
      )
    }
    const reelNow = revisionOf(corrected, reel.id)
    assert.strictEqual(
      BigInt(reelNow.identity_revision!) > BigInt(reelBefore.identity_revision!),
      true,
    )
    assert.strictEqual(BigInt(reelNow.generation) > BigInt(reelBefore.generation), true)

    // The search runs after commit and resolves the outcome from the confirmed value.
    await settleMatch(fixture, reader)
    const settled = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(settled.state, 'question')
    assert.deepEqual(
      settled.candidates.map((candidate) => (candidate.kind === 'part' ? candidate.part.pk : null)),
      ['3104'],
    )

    // Check again searches the confirmed value too, under the same identity revision.
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [reel.id] })
    assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    const rechecked = revisionOf(await matchOf(fixture, batchId), reel.id)
    assert.strictEqual(rechecked.identity.kind, 'operator')
    assert.strictEqual(rechecked.identity_revision, settled.identity_revision)
    assert.strictEqual(
      rechecked.keys.some((key) => key.kind === 'mpn' && key.mpn === '1N4148WS-7-F'),
      true,
    )
    // The search's candidate keeps where its stock is; adding stock to it proposes that location.
    await settleMatch(fixture, reader)
    const question = (await matchOf(fixture, batchId)).questions.find(
      (item) => item.lot_id === reel.id && item.state === 'open',
    )!
    const candidate = revisionOf(await matchOf(fixture, batchId), reel.id).candidates[0]
    assert.deepEqual(candidate.kind === 'part' ? candidate.stock_locations : null, [{ pk: '44' }])
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const read = await records(fixture, batchId)
    const location = read.records.find((record) => record.key === 'location:proposed:44')
    assert.deepEqual(location?.location_proposal?.reasons, [
      { lot_id: reel.id, reason: 'from 1N4148WS-7-F’s existing stock', part_pk: '3104' },
    ])
    assert.strictEqual(
      location?.location_proposal?.target_context_id,
      fixture.config.targetContextId,
    )
    const target = read.records.find((record) => record.type === 'part' && record.match_target)
    assert.deepEqual(target?.match_target, {
      decision: 'add_stock',
      part_pk: '3104',
      name: '1N4148WS-7-F',
      lot_ids: [reel.id],
    })
    // The corrected lot is prepared again through the real routes, with the photos it needs.
    await readyToPrepare(fixture, manual, batchId, reel.id)
    const preview = await prepared(fixture, batchId, [reel.id])
    assert.deepEqual(
      preview.effects.map((effect) => [effect.lot_id, effect.part_id]),
      [[reel.id, '3104']],
    )
    const approved = await approve(fixture, preview)
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    // The approved plan's stock goes to the Part the corrected MPN found, which gets its image.
    const sealed = await fixture.db.pool.query<{ plan_bytes: Buffer }>(
      `SELECT p.plan_bytes FROM manual_preparation p JOIN manual_approval a ON a.preparation_id=p.id
     WHERE p.id=$1`,
      [preview.id],
    )
    const plan = JSON.parse(sealed.rows[0].plan_bytes.toString('utf8')) as {
      operations: { contributionKey: string; part: string | null }[]
      partImages: { part: string | null }[]
    }
    assert.deepEqual(
      plan.operations.map((operation) => operation.part),
      ['3104'],
    )
    assert.deepEqual(
      plan.partImages.map((image) => image.part),
      ['3104'],
    )
  })

  test('a drafted maker replaced by the company of that name keeps the lot’s note and its own MPN', async (t) => {
    const batch = await formedBatch(t, { identify: true, note: REEL })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const reel = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const researchNow = async () =>
      (await batch.successors(reel.id)).find((row) => row.stage === 'research')!.attempt_id
    await runSessionTurn(batch.deps, await researchNow(), new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await observeCompany(fixture, batchId)
    const maker = randomUUID()
    await edit(fixture, batchId, {
      kind: 'catalogue_draft',
      op: 'create',
      drafts: [{ draft_id: maker, kind: 'manufacturer', value: { name: 'Diodes Inc.' } }],
    })
    const spec = (company: object) => ({
      name: '1N4148WS-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer: { company, mpn: '1N4148WS-7-F' },
      supplier: null,
      tags: [],
    })
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148WS-7-F diode',
      lot_ids: [reel.id],
      spec: spec({ draft_id: maker, kind: 'manufacturer' }),
    })
    await settleMatch(fixture, reader)
    const lotNow = async () =>
      (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    const mpns = async () =>
      (await lotNow()).keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : []))
    const note = async (value: string) => {
      const attempt = await researchNow()
      const { manifest } = await inputOf(fixture, attempt)
      const session = tools(batch)
      const token = await running(fixture, attempt)
      // The session takes up the mode Match last gave it before it publishes.
      const inbox = await result(session.read_inbox(token, { after_seq: '0' }))
      if (inbox.read_token) {
        await session.read_inbox(token, { after_seq: '0', read_token: inbox.read_token })
      }
      const published = await result(
        session.propose(token, {
          proposal: researchOutput(reel.id, manifest, {
            match_notes: [{ kind: 'alias', text: 'Cross-reference', key: { kind: 'mpn', value } }],
          }),
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
        'merged',
      ])
      await settleMatch(fixture, reader)
    }
    await note('1N4448')
    const before = await lotNow()

    // The same MPN and maker, now by the company's record: only the keys' form changes.
    const draft = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === reel.id)!
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft.part_subject_id!,
      choice: { mode: 'create', spec: spec(refs.company) },
    })
    await settleMatch(fixture, reader)
    assert.strictEqual((await lotNow()).identity_revision, before.identity_revision)
    assert.sameMembers(await mpns(), ['1N4148WS-7-F', '1N4448'])

    await note('1N914')
    assert.strictEqual((await lotNow()).identity_revision, before.identity_revision)
    assert.sameMembers(await mpns(), ['1N4148WS-7-F', '1N4448', '1N914'])
  })

  test('confirming the merged identity’s own MPN records no correction', async (t) => {
    const batch = await formedBatch(t, { identify: true, note: REEL })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const reel = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await observeCompany(fixture, batchId)
    const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: null,
        tags: [],
      },
    })
    // Confirming what the identity already says leaves Examine's identity current.
    const stale = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [before.identity.kind === 'examine' ? before.identity.proposal_id : null],
    )
    assert.strictEqual(stale.rowCount, 0)
    const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(after.identity.kind, 'examine')
    assert.strictEqual(after.identity_revision, before.identity_revision)
  })

  test('confirming a proposed Part with an identifier Match didn’t search corrects the identity and searches again', async (t) => {
    const batch = await formedBatch(t, { identify: true, note: REEL })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const reel = (await snapshotOf(fixture, batchId)).lots.find((item) => item.origin === 'agent')!
    const research = await fixture.db.pool.query<{ attempt_id: string }>(
      "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
      [reel.id],
    )
    await runSessionTurn(batch.deps, research.rows[0].attempt_id, new AbortController().signal)
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await observeCompany(fixture, batchId)
    const supplier = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
     VALUES ($1,$2,$3,$4,'company','62','Reel House',now(),$5)`,
      [
        supplier,
        batchId,
        fixture.config.targetId,
        fixture.config.targetContextId,
        { kind: 'company', manufacturer: false, supplier: true },
      ],
    )
    const before = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(before.state, 'clear')
    // The draft confirms the identity's own MPN and maker, and a supplier SKU Match never searched.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: {
          company: {
            observation_id: supplier,
            target_context_id: fixture.config.targetContextId,
            model: 'company',
            pk: '62',
          },
          sku: 'RH-1N4148W',
        },
        tags: [],
      },
    })
    // It changes the keys Match searches: the binding moves to the draft and the operator's
    // identity is searched with the SKU, so pass 3 reruns the new keys.
    const after = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(after.identity.kind, 'operator')
    assert.strictEqual(BigInt(after.identity_revision!) > BigInt(before.identity_revision!), true)
    assert.strictEqual(after.state, 'searching')
    assert.strictEqual(
      after.keys.some((key) => key.kind === 'sku' && key.sku === 'RH-1N4148W'),
      true,
    )
    assert.notStrictEqual((await matchBinding(fixture, reel.id)).part_subject_id, null)
  })

  test('confirming a lot’s own proposed Part keeps its Match binding; another MPN, another Part or someone else’s draft rebinds', async (t) => {
    const batch = await formedBatch(t, {
      identify: true,
      note: `${REEL}; ${UNKNOWN}`,
    })
    const { fixture, batchId } = batch
    const reader = await fakeReader(t, fixture)
    const lots = (await snapshotOf(fixture, batchId)).lots.filter((item) => item.origin === 'agent')
    const reel = lots.find((lot) => lot.label.includes('tk-1n4148'))!
    const other = lots.find((lot) => lot.id !== reel.id)!
    const researchAttempt = async () => {
      const rows = await fixture.db.pool.query<{ attempt_id: string }>(
        "SELECT current_attempt_id AS attempt_id FROM processing_job WHERE subject_id=$1 AND stage='research'",
        [reel.id],
      )
      return rows.rows[0].attempt_id
    }
    // Research identifies the reel; once its keys clear, it researches the reel in full.
    await runSessionTurn(batch.deps, await researchAttempt(), new AbortController().signal)
    assert.deepEqual(await applyPendingIdentityWork(fixture.writer.pool, fixture.config), [
      'merged',
    ])
    await settleMatch(fixture, reader)
    await wakePendingSessions(fixture.runner.pool, fixture.config, {
      getWorkflow: async () => ({ status: 'SUCCESS' }),
      enqueue: async () => undefined,
    } as never)
    assert.notStrictEqual(
      await runSessionTurn(batch.deps, await researchAttempt(), new AbortController().signal),
      'failed',
    )
    await settleMatch(fixture, reader)
    const published = await fixture.db.pool.query<{ proposal_id: string }>(
      'SELECT proposal_id FROM processing_proposal_match WHERE lot_id=$1',
      [reel.id],
    )
    assert.ok(published.rows.length > 0, 'Research published under the reel’s binding')
    const proposalIds = published.rows.map((row) => row.proposal_id)
    const stale = async () => {
      const facts = await transaction(fixture.db.pool, (client) =>
        proposalCurrentnessFacts(client, batchId, proposalIds),
      )
      return proposalIds.map((id) => facts.get(id)?.stale ?? null)
    }
    assert.deepEqual(
      await stale(),
      proposalIds.map(() => null),
    )

    // The operator confirms the reel's proposed Part with the identifiers Match searched.
    const refs = await observeCompany(fixture, batchId)
    const before = await lotWork(fixture, reel.id)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: '1N4148W-7-F diode',
      lot_ids: [reel.id],
      spec: {
        name: '1N4148W-7-F diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: '1N4148W-7-F' },
        supplier: null,
        tags: [],
      },
    })
    const draft = (await snapshotOf(fixture, batchId)).lots.find(
      (lot) => lot.id === reel.id,
    )!.part_subject_id!
    assert.ok(draft)
    // The binding counts as the same: nothing is searched or requeued, and Research's work stays
    // current.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, false)
    assert.deepEqual((await requestDriftedSearches(fixture.api.pool, fixture.config)).searched, [])
    assert.deepEqual(await lotWork(fixture, reel.id), before)
    assert.deepEqual(
      await stale(),
      proposalIds.map(() => null),
    )
    assert.notStrictEqual(
      (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!.state,
      'searching',
    )

    // Another lot moved onto that draft is bound to it, not as a lot with no Part: the draft's
    // identifiers, which its own search never used, correct its identity and it is searched again.
    assert.strictEqual((await matchBinding(fixture, other.id)).drifted, false)
    const otherBefore = await lotWork(fixture, other.id)
    await edit(fixture, batchId, { kind: 'lot', id: other.id, part_subject_id: draft })
    assert.strictEqual((await matchBinding(fixture, other.id)).part_subject_id, draft)
    const moved = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === other.id)!
    assert.strictEqual(moved.state, 'searching')
    assert.strictEqual(moved.identity.kind, 'operator')
    assert.strictEqual(BigInt(moved.generation) > BigInt(otherBefore.match.search_generation), true)
    await settleMatch(fixture, reader)
    // The reel's own binding still holds.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, false)
    assert.strictEqual(
      (await lotWork(fixture, reel.id)).match.search_generation,
      before.match.search_generation,
    )

    // Changing the draft's MPN changes its identifiers: the reel is rebound and searched again.
    const spec = (mpn: string) => ({
      name: '1N4148W-7-F diode',
      category: refs.category,
      parameters: [],
      manufacturer: { company: refs.company, mpn },
      supplier: null,
      tags: [],
    })
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: { mode: 'create', spec: spec('1N4148WS-7-F') },
    })
    const changed = await lotWork(fixture, reel.id)
    assert.strictEqual(
      BigInt(changed.match.search_generation) > BigInt(before.match.search_generation),
      true,
    )
    assert.strictEqual((await matchBinding(fixture, reel.id)).part_subject_id, draft)
    assert.ok((await stale()).every((reason) => reason !== null))
    await settleMatch(fixture, reader)

    // Choosing an existing Part for it is another Part: rebound and searched again.
    const part = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at)
     VALUES ($1,$2,$3,$4,'part','3104','1N4148WS-7-F',now())`,
      [part, batchId, fixture.config.targetId, fixture.config.targetContextId],
    )
    await edit(fixture, batchId, {
      kind: 'part',
      id: draft,
      choice: {
        mode: 'set',
        value: {
          observation_id: part,
          target_context_id: fixture.config.targetContextId,
          model: 'part',
          pk: '3104',
        },
      },
    })
    // Its stages wait for Match, which searches it for that Part by the identifiers the operator
    // confirmed.
    assert.strictEqual((await matchBinding(fixture, reel.id)).drifted, true)
    const corrected = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    const { searched } = await requestDriftedSearches(fixture.api.pool, fixture.config)
    // Both lots on that Part follow it.
    assert.sameMembers(searched, [reel.id, other.id])
    const rebound = (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === reel.id)!
    assert.strictEqual(rebound.state, 'searching')
    assert.deepEqual(rebound.identity, corrected.identity)
    assert.deepEqual(rebound.keys, corrected.keys)
    for (const stage of ['research', 'images'] as const) {
      assert.deepEqual(
        await transaction(fixture.db.pool, (client) => matchGate(client, reel.id, stage)),
        { allowed: false, reason: 'searching' },
      )
    }
  })

  test('another identity from Examine doesn’t replace what the lot’s draft already confirmed, until the lot is taken off it', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const refs = await catalogue(batch)
    const identified = (mpn: string) =>
      publishIdentity(batch, led, { mpn, manufacturer: 'Lite-On' })
    const lotOf = async () =>
      (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === led.lot.id)!
    const now = async () => revisionOf(await matchOf(fixture, batchId), led.lot.id)
    await identified('LTST-C191KGKT')
    await settleClear(fixture)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Green LED',
      lot_ids: [led.lot.id],
      spec: {
        ...{ name: 'Green LED', category: refs.category, parameters: [], tags: [] },
        ...{ manufacturer: { company: refs.company, mpn: 'LTST-C191KGKT' }, supplier: null },
      },
    })
    await settleClear(fixture)
    assert.strictEqual((await now()).identity.kind, 'examine')

    await identified('LTST-C190KRKT')
    await settleClear(fixture)
    const { identity, keys } = await now()
    assert.strictEqual(identity.kind, 'operator')
    assert.include(JSON.stringify(keys), 'LTST-C191KGKT')
    assert.notInclude(JSON.stringify(keys), 'LTST-C190KRKT')
    await edit(fixture, batchId, { kind: 'add_part', label: 'Unrelated' })
    assert.deepEqual((await now()).identity, identity)

    // Match bound the lot as on no Part, as that draft was its own, so nothing drifts when it
    // leaves that draft or comes back: the edit, or Review's move, ends or makes the correction.
    const draft = (await lotOf()).part_subject_id!
    const move = async (destination: object) => {
      const moved = await applyPreviewed(fixture.http, `/batches/${batchId}/restructures`, {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        change: { kind: 'move_lots', lot_ids: [led.lot.id], destination },
      })
      assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    }
    for (const takeOff of [
      () => edit(fixture, batchId, { kind: 'lot', id: led.lot.id, part_subject_id: null }),
      () => move({ kind: 'none' }),
    ]) {
      await takeOff()
      assert.isFalse((await matchBinding(fixture, led.lot.id)).drifted)
      assert.isEmpty((await now()).keys)
      await identified('LTST-C190KRKT')
      assert.strictEqual((await now()).identity.kind, 'examine')
      await move({ kind: 'existing', part_subject_id: draft })
      assert.isFalse((await matchBinding(fixture, led.lot.id)).drifted)
      assert.include(JSON.stringify((await now()).keys), 'LTST-C191KGKT')
      await settleClear(fixture)
    }
  })

  for (const where of ['Review', 'Capture']) {
    test(`a lot moved in ${where} onto another’s draft is corrected by it, and the lot already there is left alone`, async (t) => {
      const batch = await formedBatch(t)
      const { fixture, batchId } = batch
      const refs = await catalogue(batch)
      const led = await ledLot(batch)
      const other = await ledLot(batch, '16 mhz crystal')
      for (const [lot, mpn] of [
        [led, 'LTST-C191KRKT'],
        [other, 'LTST-C191KGKT'],
      ] as const) {
        await publishIdentity(batch, lot, { mpn, manufacturer: 'Lite-On' })
      }
      await settleClear(fixture)
      await edit(fixture, batchId, {
        kind: 'start_part',
        label: 'Red LED',
        lot_ids: [led.lot.id],
        spec: {
          ...{ name: 'Red LED', category: refs.category, parameters: [], tags: [] },
          ...{ manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' }, supplier: null },
        },
      })
      const before = await lotWork(fixture, led.lot.id)
      const snapshot = await snapshotOf(fixture, batchId)
      const draft = snapshot.lots.find((lot) => lot.id === led.lot.id)!.part_subject_id
      if (where === 'Capture') {
        await edit(fixture, batchId, { kind: 'lot', id: other.lot.id, part_subject_id: draft })
      } else {
        const moved = await applyPreviewed(fixture.http, `/batches/${batchId}/restructures`, {
          expected_revision: snapshot.revision,
          change: {
            kind: 'move_lots',
            lot_ids: [other.lot.id],
            destination: { kind: 'existing', part_subject_id: draft },
          },
        })
        assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
      }
      const { identity, keys } = revisionOf(await matchOf(fixture, batchId), other.lot.id)
      assert.strictEqual(identity.kind, 'operator')
      assert.include(JSON.stringify(keys), 'LTST-C191KRKT')
      assert.deepEqual(await lotWork(fixture, led.lot.id), before)
    })
  }

  test('a correction stands once its lot is on an existing Part, when checked again and when Examine republishes', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const lotId = led.lot.id
    const refs = await catalogue(batch)
    const reader = await fakeReader(t, fixture, {
      parts: [{ pk: 3104, name: 'LTST-C191KGKT' }],
      manufacturerParts: [
        {
          pk: 5104,
          part: 3104,
          manufacturer: Number(refs.company.pk),
          manufacturer_name: 'Lite-On',
          mpn: 'LTST-C191KGKT',
        },
      ],
    })
    let readings = 0
    const examined = () => {
      readings += 1
      return publishIdentity(
        batch,
        led,
        { mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' },
        { summary: `Reading ${readings}.` },
      )
    }
    const mpns = (lot: ReturnType<typeof revisionOf>) =>
      lot.keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : []))
    const openQuestions = async () =>
      (await matchOf(fixture, batchId)).questions.filter(
        (item) => item.lot_id === lotId && item.state === 'open',
      )

    // Examine reads one MPN, and the operator's draft corrects it to one InvenTree has.
    await examined()
    await settleMatch(fixture, reader)
    assert.deepEqual(mpns(revisionOf(await matchOf(fixture, batchId), lotId)), ['LTST-C191KRKT'])
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Green LED',
      lot_ids: [lotId],
      spec: {
        name: 'Green LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KGKT' },
        supplier: null,
        tags: [],
      },
    })
    await settleMatch(fixture, reader)
    const [question] = await openQuestions()
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const decided = revisionOf(await matchOf(fixture, batchId), lotId)
    assert.strictEqual(decided.state, 'decided')
    assert.strictEqual((await matchBinding(fixture, lotId)).part_pk, '3104')

    /** The lot is still the operator's correction, on the decision they made. */
    const stands = async () => {
      const now = revisionOf(await matchOf(fixture, batchId), lotId)
      assert.deepEqual(now.identity, decided.identity)
      assert.strictEqual(now.identity_revision, decided.identity_revision)
      assert.deepEqual(now.keys, decided.keys)
      assert.deepEqual(now.outcome, decided.outcome)
      assert.strictEqual(now.state, 'decided')
      assert.deepEqual(await openQuestions(), [])
      return BigInt(now.generation)
    }
    const checkAgain = async () => {
      const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lotId] })
      assert.strictEqual(check.status, 202, JSON.stringify(check.value))
    }
    // Each follows the other and itself, settled in between, then both land before one search.
    const orders = [[checkAgain], [examined], [examined], [checkAgain], [checkAgain]]
    let searched = BigInt(decided.generation)
    for (const events of [...orders, [examined, checkAgain], [checkAgain, examined]]) {
      for (const event of events) {
        await event()
      }
      await settleMatch(fixture, reader)
      const generation = await stands()
      assert.isTrue(generation > searched)
      searched = generation
    }

    // Decided again as New Part, it is still what the operator said it is.
    const asked = await fixture.http(`/batches/${batchId}/match/lots/${lotId}/question`, {})
    assert.strictEqual(asked.status, 200, JSON.stringify(asked.value))
    const again = openQuestion(await matchOf(fixture, batchId), lotId)!
    const moved = await fixture.http(
      `/batches/${batchId}/match/questions/${again.id}/answers`,
      answer(again, 'new_part'),
    )
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
    for (const event of [checkAgain, examined]) {
      await event()
      await settleMatch(fixture, reader)
      const now = revisionOf(await matchOf(fixture, batchId), lotId)
      assert.deepEqual(now.identity, decided.identity)
      assert.deepEqual(mpns(now), ['LTST-C191KGKT'])
      assert.deepEqual(now.outcome?.basis, { kind: 'decision', decision: 'new_part' })
    }
  })

  test('Examine republishing over a correction that stands leaves the work that rests on the correction alone', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const led = await ledLot(batch)
    const lotId = led.lot.id
    const refs = await catalogue(batch)
    const examined = (mpn: string) => publishIdentity(batch, led, { mpn, manufacturer: 'Lite-On' })
    const jobs = async () =>
      (await batch.successors(lotId)).map(({ stage, attempt_id, attempt_state }) => ({
        stage,
        attempt_id,
        attempt_state,
      }))

    // While the lot is Examine's, another identity stales what was published on the one before.
    const examine = await examined('LTST-C191KRKT')
    await settleClear(fixture)
    const first = await researcher(batch, undefined, [examine])
    const onExamine = await first.publish(undefined, ['identity'])
    await examined('LTST-C190KRKT')
    assert.strictEqual(await staleReason(batch, onExamine), 'source_superseded')

    // The operator says what the lot is, and Research starts from that, as the lot is on
    // another Part.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Green LED',
      lot_ids: [lotId],
      spec: {
        name: 'Green LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KGKT' },
        supplier: null,
        tags: [],
      },
    })
    await settleClear(fixture)
    const corrected = revisionOf(await matchOf(fixture, batchId), lotId)
    assert.strictEqual(corrected.identity.kind, 'operator')
    const research = await researcher(batch)
    assert.deepEqual(research.manifest.pinned_proposal_ids, [])
    const packaging = await reliedNow(batch, lotId, 'packaging')
    const output = await research.publish([packaging], ['identity'])
    const working = await jobs()
    const told = (await revisions(fixture, research.jobId)).length

    // Examine reads something else, which changes nothing the output rests on.
    await examined('LM358')

    const unchanged = async () => {
      const now = revisionOf(await matchOf(fixture, batchId), lotId)
      assert.deepEqual(now.identity, corrected.identity)
      assert.strictEqual(now.identity_revision, corrected.identity_revision)
      assert.deepEqual(now.outcome, corrected.outcome)
      assert.isNull(await staleReason(batch, output))
      assert.deepEqual(await jobs(), working)
      return now.state
    }
    assert.strictEqual(await unchanged(), 'searching')
    assert.lengthOf(await revisions(fixture, research.jobId), told)
    await settleClear(fixture)
    assert.strictEqual(await unchanged(), 'clear')
  })

  test('Examine republishing over a correction of a shared Part still stales work published on its own identity, whose session goes on', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const refs = await catalogue(batch)
    const maker = 'Lite-On'
    const led = await ledLot(batch)
    const other = await ledLot(batch, '16 mhz crystal')
    const identity = await publishIdentity(batch, led, {
      mpn: 'LTST-C191KRKT',
      manufacturer: maker,
    })
    await publishIdentity(batch, other, { mpn: 'LTST-C191KGKT', manufacturer: maker })
    await settleClear(fixture)
    const research = await researcher(batch, undefined, [identity])
    const output = await research.publish(undefined, ['identity'])

    // The Part has the first lot's own MPN, so nothing of its goes stale, but the other lot's
    // differs, which corrects both.
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [led.lot.id, other.lot.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: 'LTST-C191KRKT' },
        supplier: null,
        tags: [],
      },
    })
    assert.strictEqual(
      revisionOf(await matchOf(fixture, batchId), led.lot.id).identity.kind,
      'operator',
    )
    assert.isNull(await staleReason(batch, output))

    await publishIdentity(batch, led, { mpn: 'LTST-C190KRKT', manufacturer: maker })

    assert.strictEqual(await staleReason(batch, output), 'source_superseded')
    const attempts = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [research.attemptId],
    )
    assert.notStrictEqual(attempts.rows[0].state, 'superseded')
  })

  test('keys Examine gave before a lot lost its evidence are no correction once it has some again, nor kept as the operator’s on a new Part', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const first = await ledLot(batch)
    const refs = await catalogue(batch)
    const reader = await fakeReader(t, fixture)
    const observation = first.reading.evidence_observation_id
    const part = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at)
     VALUES ($1,$2,$3,$4,'part','3104','Red LED',now())`,
      [part, batchId, fixture.config.targetId, fixture.config.targetContextId],
    )
    await edit(fixture, batchId, {
      kind: 'add_lot',
      label: 'Red LEDs',
      note: '',
      part_subject_id: null,
    })
    const added = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.label === 'Red LEDs')!
    /** Moves the observation to a lot, and gives what an identity of the operator's lot rests on. */
    const moveTo = async (lotId: string) => {
      await edit(fixture, batchId, {
        kind: 'observation_move',
        observation_id: observation,
        lot_id: lotId,
      })
      const after = await snapshotOf(fixture, batchId)
      const lot = after.lots.find((item) => item.id === added.id)!
      const moved = after.evidence_observations.find((item) => item.id === observation)!
      return {
        ...first,
        lot,
        sources: [
          first.note,
          { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
          { ...first.reading, revision: moved.revision },
        ],
      } as Led
    }
    const settled = async () => {
      await requestDriftedSearches(fixture.api.pool, fixture.config)
      await settleMatch(fixture, reader)
      return revisionOf(await matchOf(fixture, batchId), added.id)
    }

    await publishIdentity(batch, await moveTo(added.id), {
      mpn: 'LTST-C191KRKT',
      manufacturer: 'Lite-On',
    })
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Red LED',
      lot_ids: [added.id],
      spec: {
        name: 'Red LED',
        category: refs.category,
        parameters: [],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    })
    const subject = (await snapshotOf(fixture, batchId)).lots.find(
      (lot) => lot.id === added.id,
    )!.part_subject_id
    await edit(fixture, batchId, {
      kind: 'part',
      id: subject,
      choice: {
        mode: 'set',
        value: {
          observation_id: part,
          target_context_id: fixture.config.targetContextId,
          model: 'part',
          pk: '3104',
        },
      },
    })
    assert.strictEqual((await settled()).identity.kind, 'examine')

    // Its last observation leaves: Match searches it as the operator's, with Examine's keys.
    await moveTo(first.lot.id)
    const alone = await settled()
    assert.strictEqual(alone.identity.kind, 'operator')
    assert.include(JSON.stringify(alone.keys), 'LTST-C191KRKT')
    assert.notProperty(alone, 'merged', 'Examine’s identifiers aren’t shown as the operator’s')

    // It comes back, and Examine now reads another MPN.
    await publishIdentity(batch, await moveTo(added.id), {
      mpn: 'LTST-C191KGKT',
      manufacturer: 'Lite-On',
    })
    const again = await settled()
    assert.strictEqual(again.identity.kind, 'examine')
    assert.include(JSON.stringify(again.keys), 'LTST-C191KGKT')
    assert.notInclude(JSON.stringify(again.keys), 'LTST-C191KRKT')

    // It leaves again. Decided again as New Part, the lot keeps none of Examine's keys.
    await moveTo(first.lot.id)
    assert.include(JSON.stringify((await settled()).keys), 'LTST-C191KGKT')
    const open = async () => openQuestion(await matchOf(fixture, batchId), added.id)
    if (!(await open())) {
      const asked = await fixture.http(`/batches/${batchId}/match/lots/${added.id}/question`, {})
      assert.strictEqual(asked.status, 200, JSON.stringify(asked.value))
    }
    const question = (await open())!
    const path = `/batches/${batchId}/match/questions/${question.id}/answers`
    const answered = await fixture.http(path, answer(question, 'new_part'))
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await edit(fixture, batchId, { kind: 'add_part', label: 'Unrelated' })
    assert.deepEqual((await settled()).keys, [])
  })
})
