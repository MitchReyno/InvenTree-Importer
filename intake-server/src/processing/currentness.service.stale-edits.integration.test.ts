import { useSystemClock } from '#test/support/clocks.ts'
import { receiptAttempts, requeueLot, running } from '#test/support/stage-sessions.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { BatchMatchDto, SealedMatchDto, SessionRevisionV2Dto } from '@invimport/contracts'
import { formedBatch, photoWithNote, settleClear } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { triggerExamine } from './examine-trigger.service.ts'
import { deliverablePayload } from '#/agents/tools/inbox.service.ts'
import { pinnedIdentityCurrent, stableIdentityOf } from './stable-identity.service.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import { currentBinding } from './match/state.service.ts'
import {
  citations,
  edit,
  inputOf,
  result,
  revisions,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import {
  ledLot,
  facts,
  counted,
  currentness,
  staleReason,
  matchGeneration,
  lotIdentity,
  lotFacts,
} from '#test/support/lead-facts.ts'

useSystemClock()

// Edits to observations in Capture and Review, and what they make stale.
describe('what an edit makes stale', () => {
  test('Examine revising its own observation stales what relied on the earlier revision', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const crystal = await batch.lot('16 mhz crystal')
    const [identityId] = (
      await inputOf(fixture, (await stageJob(batch, '16 mhz crystal', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    const long = {
      markings: Array.from({ length: 32 }, (_, index) => `${index % 10}${'𝄞'.repeat(255)}`),
      confidence: 'medium' as const,
    }
    const lead = await running(fixture, leadAttempt)
    const revised = await result(
      session.record_observation(lead, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        // Long enough that its revision leaves the readings to the brief.
        readings: long,
      }),
    )
    assert.strictEqual(revised.ok, true, JSON.stringify(revised))
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [identityId],
    )
    assert.strictEqual(stale.rows[0]?.reason, 'source_superseded')
    // Start finds no stable identity to seal into a successor.
    assert.deepEqual(
      await transaction(fixture.runner.pool, (client) =>
        stableIdentityOf(client, batchId, crystal.id),
      ),
      [],
    )
    // The brief keeps the reading before and after, as Examine's own correction.
    const brief = await result(session.read_batch(lead, {}))
    const entries = [...(brief.brief?.entries ?? [])]
    let token = brief.brief?.next_page_token
    while (token) {
      const page = await result(session.read_batch(lead, { page_token: token }))
      entries.push(...(page.brief?.entries ?? []))
      token = page.brief?.next_page_token
    }
    const kept = entries.find(
      (entry) => entry.kind === 'correction' && entry.observation_id === observation.id,
    )
    assert.ok(kept && kept.kind === 'correction')
    assert.strictEqual(kept.source, 'agent')
    assert.deepEqual(kept.before, observation.readings)
    assert.deepEqual(kept.after, long)
  })

  test('an operator moving a crop on its photo stales what relied on it, as a correction does', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    assert.strictEqual(observation.region.kind, 'pixels')
    // One pixel narrower, within the page.
    const moved = {
      ...observation.region,
      width: observation.region.kind === 'pixels' ? observation.region.width - 1 : 1,
    }
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: moved,
    })
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [identityId],
    )
    assert.strictEqual(stale.rows[0]?.reason, 'operator_correction')
    const toLead = (await revisions(fixture, leadJob)).at(-1)!
    assert.deepEqual(toLead.changes[0], {
      kind: 'region',
      observation_id: observation.id,
      region_from: observation.region,
      region_to: moved,
    })
    // Neither Start nor a queued successor's claim takes the stale identity.
    assert.deepEqual(
      await transaction(fixture.runner.pool, (client) =>
        stableIdentityOf(client, batchId, crystal.id),
      ),
      [],
    )
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) =>
        pinnedIdentityCurrent(client, [identityId]),
      ),
      false,
    )
    // Deleted before Research reads it, the crop's move is given as the evidence's removal.
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.id=$2`,
      [batchId, observation.evidence_version_id],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const read = await result(
      tools(batch).read_inbox(await running(fixture, research.attemptId), { after_seq: '0' }),
    )
    assert.ok(!JSON.stringify(read.items).includes('"kind":"region"'), JSON.stringify(read.items))
  })

  test('a count-only correction leaves the pinned identity current; Start fresh keeps a sealed mode', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const [identityId] = manifest.pinned_proposal_ids
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      visible_count: (observation.visible_count ?? 0) + 10,
    })
    const toLead = (await revisions(fixture, leadJob)).at(-1)!
    assert.deepEqual(toLead.changes[0], {
      kind: 'count',
      observation_id: observation.id,
      count_from: observation.visible_count,
      count_to: (observation.visible_count ?? 0) + 10,
    })
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) =>
        pinnedIdentityCurrent(client, [identityId]),
      ),
      true,
    )

    // Start fresh on a gaps-mode attempt keeps its sealed Match state, under the lot's outcome.
    const led = await batch.lot('led 0603 red')
    const outcome = (
      (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    ).lots.find((lot) => lot.lot_id === led.id)!.outcome!
    const gapsMatch: SealedMatchDto = {
      outcome: { revision: outcome.revision, basis: outcome.basis },
      mode: { stage: 'research', mode: 'gaps', fields: ['datasheet'] },
      binding: await transaction(fixture.db.pool, (client) => currentBinding(client, led.id)),
    }
    const ledResearch = await stageJob(batch, 'led 0603 red', 'research')
    const ledPins = (await inputOf(fixture, ledResearch.attemptId)).manifest.pinned_proposal_ids
    const gapsAttempt = await requeueLot(fixture, batchId, led.id, 'research', gapsMatch, [
      ...ledPins,
    ])
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      gapsAttempt,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [gapsAttempt],
    )
    const job = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [ledResearch.jobId],
    )
    const receipt = (await replaceSession(
      fixture.api.pool,
      fixture.config,
      batchId,
      ledResearch.jobId,
      randomUUID(),
      {
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        expected_revision: job.rows[0].revision,
        attempt_id: gapsAttempt,
      },
    )) as { attempt_ids: string[]; job_ids: string[] }
    receipt.attempt_ids = await receiptAttempts(fixture, receipt)
    // Start fresh keeps the sealed mode, with the lot's identity revision the restart starts from.
    assert.deepEqual((await inputOf(fixture, receipt.attempt_ids[0])).manifest.match, {
      ...gapsMatch,
      identity_revision: '1',
    })
    // A failed replacement gets one automatic retry under the same Match decision.
    const replacement = receipt.attempt_ids[0]
    await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
      replacement,
    ])
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
      [replacement],
    )
    const [retry] = await receiptAttempts(fixture, {
      job_ids: [ledResearch.jobId],
      attempt_ids: [],
    })
    assert.notStrictEqual(retry, replacement)
    assert.deepEqual((await inputOf(fixture, retry)).manifest.match?.mode, gapsMatch.mode)
  })

  test('marking observations as the same item stales the facts that relied on them, not the identity', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    // A later photo of the same reel joins the LED lot, so it has two observations.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    await settleClear(fixture)
    const led = await batch.lot('led 0603 red')
    const [first, second] = led.evidence_observation_ids!
    assert.ok(first && second)
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const pinned = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      true,
    )
    const session = tools(batch)
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const reading = { kind: 'evidence_observation', evidence_observation_id: second }
    const counted = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: led.id,
          summary: 'One reel of red LEDs, seen twice.',
          sources: [note],
          relies_on: {
            fields: ['quantity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
              {
                ...reading,
                revision: (await snapshotOf(fixture, batchId)).evidence_observations!.find(
                  (item) => item.id === second,
                )!.revision,
              },
            ],
          },
          quantity: { value: '500', basis: 'Printed.', confidence: 'high', sources: [reading] },
        },
      }),
    )
    assert.strictEqual(counted.ok, true, JSON.stringify(counted))
    const membership = async () =>
      (
        await fixture.db.pool.query(
          'SELECT attempt_id, state FROM processing_attempt_lot WHERE job_id=$1 ORDER BY attempt_id',
          [research.jobId],
        )
      ).rows
    const before = await membership()
    const staleReason = async (id: unknown) =>
      (
        await fixture.db.pool.query<{ reason: string }>(
          'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
          [id],
        )
      ).rows[0]?.reason
    await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: first,
    })
    // How many items the photos show says nothing of what the item is.
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      true,
    )
    assert.strictEqual(await staleReason(pinned[0]), undefined)
    assert.deepEqual(await membership(), before)
    assert.strictEqual(await staleReason(counted.id), 'operator_correction')
    const told = (await revisions(fixture, leadJob)).flatMap((item) => item.changes ?? [])
    // Told once, though the mark alters both observations.
    assert.strictEqual(
      told.filter(
        (change) =>
          change.kind === 'same_item' &&
          change.observation_id === second &&
          change.same_as_from === null &&
          change.same_as_to === first,
      ).length,
      1,
      JSON.stringify(told),
    )
    // An identity resting only on the group's root outlives the mark's clearing too.
    const rootRevision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [first],
    )
    const onRoot = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'One reel of red LEDs, seen twice.',
          sources: [note],
          relies_on: {
            fields: ['markings'],
            sources: [
              note,
              {
                kind: 'evidence_observation',
                evidence_observation_id: first,
                revision: rootRevision.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: first, text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onRoot.ok, true, JSON.stringify(onRoot))
    // Marked the other way and then the reel's photo removed, the mark isn't given with the
    // observation it points at; the removal is.
    await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: null,
    })
    assert.strictEqual(await staleReason(onRoot.id), undefined)
    await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: first,
      same_as: second,
    })
    const reelVersion = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === second,
    )!.evidence_version_id
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.id=$2`,
      [batchId, reelVersion],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const given = await transaction(fixture.runner.pool, async (client) =>
      Promise.all(
        (await revisions(fixture, leadJob)).map((item) =>
          deliverablePayload(client, 'revision', item),
        ),
      ),
    )
    const changes = (given as SessionRevisionV2Dto[]).flatMap((item) => item.changes)
    assert.ok(
      !changes.some((change) => change.kind === 'same_item' && change.same_as_to === second),
      JSON.stringify(changes),
    )
    assert.ok(
      changes.some(
        (change) => change.kind === 'evidence' && change.evidence_id === media.rows[0].evidence_id,
      ),
    )
  })

  test('a /7 Examine output can’t rely on an observation in no lot, whose correction still reaches the lead', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const sample = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === led.evidence_observation_ids![0],
    )!
    const lead = await running(fixture, leadAttempt)
    const loose = await result(
      tools(batch).record_observation(lead, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        evidence_version_id: sample.evidence_version_id,
        page: sample.page,
        region: sample.region,
        readings: { markings: ['LED 0603 red'], confidence: 'high' },
      }),
    )
    assert.strictEqual(loose.ok, true, JSON.stringify(loose))
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [loose.id],
    )
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const published = await result(
      tools(batch).propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, one more read loose.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
              {
                kind: 'evidence_observation',
                evidence_observation_id: String(loose.id),
                revision: revision.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(published.error, 'validation_failed', JSON.stringify(published))
    assert.deepEqual(
      (published.issues ?? []).map((issue) => issue.path),
      ['/proposal/relies_on/sources/2'],
    )
    // A correction and a first assignment in one save still reach the lead.
    const crystal = await batch.lot('16 mhz crystal')
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: String(loose.id),
      evidence_version_id: sample.evidence_version_id,
      page: sample.page,
      region: sample.region,
      readings: { markings: ['LED 0603 red, loose'] },
      lot_id: crystal.id,
    })
    const told = (await revisions(fixture, batch.leadJob)).flatMap((item) => item.changes ?? [])
    assert.ok(
      told.some((change) => change.kind === 'reading' && change.observation_id === loose.id),
      JSON.stringify(told),
    )
  })

  test('a Review bulk edit of a lot’s quantity leaves the lead’s facts current, and its preview sets nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt, leadJob } = batch
    const session = tools(batch)
    const crystal = await batch.lot('16 mhz crystal')
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const counted = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: crystal.id,
          summary: 'A crystal, counted from the label.',
          sources: [note],
          relies_on: {
            fields: ['quantity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
            ],
          },
          quantity: {
            value: '1',
            basis: 'One on the tray.',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(counted.ok, true, JSON.stringify(counted))
    const bulk = async (preview: boolean) => {
      const current = await snapshotOf(fixture, batchId)
      // This fixture's API role has no Review grants; the database owner stands in for it.
      await operatorReviewService(fixture.db.pool, fixture.config).bulkEdit(batchId, randomUUID(), {
        expected_revision: current.revision,
        preview,
        lot_ids: [crystal.id],
        change: { quantity: { mode: 'set', value: '12' } },
      })
    }
    const staleOf = async () =>
      (
        await fixture.db.pool.query<{ reason: string }>(
          'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
          [counted.id],
        )
      ).rows[0]?.reason
    await bulk(true)
    const quantityNow = async () =>
      (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === crystal.id)!.quantity
    assert.notDeepEqual(await quantityNow(), { mode: 'set', value: '12' })
    // The operator's quantity takes precedence over the lead's facts and leaves them current.
    await bulk(false)
    assert.deepInclude(await quantityNow(), { mode: 'set', value: '12' })
    assert.strictEqual(await staleOf(), undefined)
    // It hears only that its own quantity was replaced.
    assert.deepEqual(
      (await revisions(fixture, leadJob)).flatMap(({ changes }) =>
        (changes ?? []).map((change) =>
          change.kind === 'override' ? [change.agent_value, change.operator_value] : change,
        ),
      ),
      [['1', '12']],
    )
  })

  describe('what an edit does to a lot’s facts', () => {
    test('moving an observation out of the lot stales its facts and tells the lead', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const session = tools(batch)
      const lead = await running(batch.fixture, batch.leadAttempt)
      const led = await ledLot(batch)
      const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      const crystal = await batch.lot('16 mhz crystal')
      const told = (await revisions(batch.fixture, batch.leadJob)).length

      await edit(batch.fixture, batch.batchId, {
        kind: 'observation_move',
        observation_id: led.observation.id,
        lot_id: crystal.id,
      })

      assert.notStrictEqual(await staleReason(batch, String(published.id)), null)
      const changes = (await revisions(batch.fixture, batch.leadJob))
        .slice(told)
        .flatMap((item) => item.changes ?? [])
      assert.ok(changes.length > 0, 'the lead is told of the regroup')
      // Publishing again on the set the lead read is refused as stale.
      const again = await result(
        session.propose(lead, facts(led, { quantity: counted(led, '400') })),
      )
      assert.strictEqual(again.error, 'stale', JSON.stringify(again))
      assert.strictEqual(await lotFacts(batch, led.lot.id), undefined)
    })

    test('an observation moved into the lot stales its facts, and the lead is told to publish facts', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const session = tools(batch)
      const lead = await running(batch.fixture, batch.leadAttempt)
      const led = await ledLot(batch)
      const published = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
      const crystal = await batch.lot('16 mhz crystal')
      const told = (await revisions(batch.fixture, batch.leadJob)).length

      await edit(batch.fixture, batch.batchId, {
        kind: 'observation_move',
        observation_id: crystal.evidence_observation_ids![0],
        lot_id: led.lot.id,
      })

      assert.strictEqual(await staleReason(batch, String(published.id)), 'lot_regrouped')
      const notices = (await revisions(batch.fixture, batch.leadJob)).slice(told)
      const notice = notices.find((item) =>
        item.changes.some(
          (change) => change.kind === 'proposal' && change.proposal_id === published.id,
        ),
      )
      assert.ok(notice, JSON.stringify(notices))
      assert.deepEqual(notice.fields, ['quantity'])
      assert.match(notice.reason, /publish its facts again/u)
    })

    test('an operator’s quantity, by an edit or an answer, takes precedence over the facts and leaves them current', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const { fixture, batchId } = batch
      const session = tools(batch)
      const lead = await running(fixture, batch.leadAttempt)
      const led = await ledLot(batch)
      const identity = await lotIdentity(batch, led.lot.id)
      const generation = await matchGeneration(batch, led.lot.id)

      // The agent's own open question about the quantity leaves the facts current, as does its answer.
      const asked = await result(session.propose(lead, facts(led, { quantity: counted(led) })))
      assert.strictEqual(asked.ok, true, JSON.stringify(asked))
      const question = await result(session.ask(lead, syntheticQuestion(led.lot.id)))
      assert.strictEqual(question.ok, true, JSON.stringify(question))
      const open = (await currentness(batch, [String(asked.id), identity])).get(String(asked.id))!
      assert.deepEqual(open.provisionalQuestionIds, [])
      assert.deepEqual(
        (await currentness(batch, [identity])).get(identity)!.provisionalQuestionIds,
        [],
      )
      const { digest } = await inputOf(fixture, batch.leadAttempt)
      const answered = await fixture.http(`/batches/${batchId}/questions/${question.id}/answers`, {
        schema_version: 'bench-intake-answer/2',
        expected_question_revision: '1',
        expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
        attempt_id: batch.leadAttempt,
        input_sha256: digest,
        steps: [
          { step_id: 'left', value: { kind: 'number', value: '480', basis: 'counted' } },
          { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
        ],
      })
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      assert.strictEqual(await staleReason(batch, String(asked.id)), null)
      assert.strictEqual(await staleReason(batch, identity), null)

      // The operator setting the quantity leaves the next record current too.
      assert.strictEqual((await result(session.read_batch(lead, {}))).ok, true)
      const recounted = await result(
        session.propose(lead, facts(await ledLot(batch), { quantity: counted(led, '480') })),
      )
      assert.strictEqual(recounted.ok, true, JSON.stringify(recounted))
      await edit(fixture, batchId, {
        kind: 'lot',
        id: led.lot.id,
        quantity: { mode: 'set', value: '470' },
      })
      assert.strictEqual(await staleReason(batch, String(recounted.id)), null)
      assert.strictEqual(await staleReason(batch, identity), null)
      assert.strictEqual(await matchGeneration(batch, led.lot.id), generation)
    })
  })
})
