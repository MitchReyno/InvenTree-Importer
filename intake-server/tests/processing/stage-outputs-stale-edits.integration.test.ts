import { useSystemClock } from '#test/support/clocks.ts'
// Edits to observations in Capture and Review, and what they make stale.
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  type BatchMatchDto,
  type SealedMatchDto,
  type SessionRevisionV2Dto,
} from '@invimport/contracts'
import { formedBatch, photoWithNote, settleClear } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { deliverablePayload } from '#/agents/tools/inbox.service.ts'
import { pinnedIdentityCurrent, stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { currentBinding } from '#/processing/match/state.service.ts'
import type { PoolClient } from 'pg'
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

useSystemClock()

describe('stage-outputs-stale-edits', () => {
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

  test('a count-only correction stales what relied on the observation; Start fresh keeps a sealed mode', async (t) => {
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
      false,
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

  test('marking observations as the same item stales what relied on them', async (t) => {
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
    const pinned = (
      await inputOf(fixture, (await stageJob(batch, 'led 0603 red', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      true,
    )
    await edit(fixture, batchId, {
      kind: 'observation_same_item',
      observation_id: second,
      same_as: first,
    })
    // The identity relied on both observations as separate items, so its successors can't start.
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      false,
    )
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
    // An identity resting on the group's root counts its items once; clearing the mark makes it
    // count them twice, so it is stale too.
    const session = tools(batch)
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const rootRevision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [first],
    )
    const onRoot = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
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
    const rootStale = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [onRoot.id],
    )
    assert.strictEqual(rootStale.rowCount, 1)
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

  test('an unassigned observation joining a lot stales what relied on it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const known = new Set(
      (await snapshotOf(fixture, batchId)).evidence_observations!.map((o) => o.id),
    )
    const sample = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === led.evidence_observation_ids![0],
    )!
    // The operator records an observation of the photo that belongs to no lot.
    await edit(fixture, batchId, {
      kind: 'observation',
      evidence_version_id: sample.evidence_version_id,
      page: sample.page,
      region: sample.region,
      readings: { markings: ['LED 0603 red'] },
    })
    const loose = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => !known.has(item.id),
    )!
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [loose.id],
    )
    const current = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === led.id)!
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const published = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, one more read loose.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: current.observation_set_version },
              {
                kind: 'evidence_observation',
                evidence_observation_id: loose.id,
                revision: revision.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    await settleClear(fixture)
    const pinned = (
      await inputOf(fixture, (await stageJob(batch, 'led 0603 red', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    assert.deepEqual(pinned, [published.id])
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      true,
    )
    await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: loose.id,
      lot_id: crystal.id,
    })
    // The LED's queued successors can't start on an identity resting on the observation as it was.
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      false,
    )
    // A correction and a first assignment in one save hold together.
    const knownNow = new Set(
      (await snapshotOf(fixture, batchId)).evidence_observations!.map((o) => o.id),
    )
    await edit(fixture, batchId, {
      kind: 'observation',
      evidence_version_id: sample.evidence_version_id,
      page: sample.page,
      region: sample.region,
      readings: { markings: ['LED'] },
    })
    const another = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => !knownNow.has(item.id),
    )!
    // The lead relies on it while it belongs to no lot.
    const anotherRevision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [another.id],
    )
    const onAnother = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, and one read loose.',
          sources: [note],
          relies_on: {
            fields: ['markings'],
            sources: [
              note,
              {
                kind: 'evidence_observation',
                evidence_observation_id: another.id,
                revision: anotherRevision.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onAnother.ok, true, JSON.stringify(onAnother))
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: another.id,
      evidence_version_id: sample.evidence_version_id,
      page: sample.page,
      region: sample.region,
      readings: { markings: ['LED 0603 red'] },
      lot_id: crystal.id,
    })
    // The correction stales what relied on it, so the join has nothing more to tell.
    const told = (await revisions(fixture, batch.leadJob)).flatMap((item) => item.changes ?? [])
    assert.ok(
      told.some((change) => change.kind === 'reading' && change.observation_id === another.id),
      JSON.stringify(told),
    )
    assert.ok(
      told.some((change) => change.kind === 'proposal' && change.proposal_id === onAnother.id),
    )

    // The lead session forming a lot from an observation it read loose stales what relied on it.
    const agentRead = await result(
      session.record_observation(lead, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        evidence_version_id: sample.evidence_version_id,
        page: sample.page,
        region: sample.region,
        readings: { markings: ['LED 0603 red, loose'] },
      }),
    )
    assert.strictEqual(agentRead.ok, true, JSON.stringify(agentRead))
    const agentRevision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [agentRead.id],
    )
    const ledNow = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === led.id)!
    const onLoose = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, with the loose one.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: ledNow.observation_set_version },
              {
                kind: 'evidence_observation',
                evidence_observation_id: String(agentRead.id),
                revision: agentRevision.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(onLoose.ok, true, JSON.stringify(onLoose))
    const formed = await result(
      session.propose_lot(lead, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        label: 'loose led',
        observation_ids: [String(agentRead.id)],
      }),
    )
    assert.strictEqual(formed.ok, true, JSON.stringify(formed))
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) =>
        pinnedIdentityCurrent(client, [String(onLoose.id)]),
      ),
      false,
    )
  })

  test('an edit no stale write covers is caught when Review is read and when a successor is claimed', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const pinned = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const [identityId] = pinned
    // Both are reads only, as the read-only Processing read and Start fresh preflight need.
    const readOnly = <T>(read: (client: PoolClient) => Promise<T>) =>
      transaction(fixture.runner.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        return read(client)
      })
    const currentness = () =>
      readOnly((client) => proposalCurrentnessFacts(client, batchId, [identityId]))
    assert.strictEqual((await currentness()).get(identityId)?.stale, null)
    // A count changed by a path that writes no stale row: here, straight in the database.
    await fixture.db.pool.query(
      `UPDATE capture_evidence_observation SET visible_count=7, revision=revision+1 WHERE id=$1`,
      [crystal.evidence_observation_ids![0]],
    )
    // Review reads the identity as stale before anything writes it so.
    assert.strictEqual((await currentness()).get(identityId)?.stale, 'source_superseded')
    const rowsBefore = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id=$1',
      [identityId],
    )
    assert.strictEqual(rowsBefore.rowCount, 0)
    assert.strictEqual(await readOnly((client) => pinnedIdentityCurrent(client, pinned)), false)
    // The claim doesn't start Research from it; the identity is stale and the lead is told.
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [identityId],
    )
    assert.strictEqual(stale.rows[0]?.reason, 'source_superseded')
    const told = (await revisions(fixture, leadJob)).flatMap((item) => item.changes ?? [])
    assert.ok(
      told.some((change) => change.kind === 'proposal' && change.proposal_id === identityId),
      JSON.stringify(told),
    )
    // Images, claimed after, doesn't start either, and the lead is told once.
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    assert.strictEqual(
      await runSessionTurn(batch.deps, images.attemptId, new AbortController().signal),
      'cancelled',
    )
    const notices = await fixture.db.pool.query<{ payload: SessionRevisionV2Dto }>(
      'SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND idempotency_key=$2',
      [leadJob, `basis:${identityId}`],
    )
    assert.strictEqual(notices.rowCount, 1)
    // Who made the change isn't known, so the app is named as finding it.
    assert.deepEqual(notices.rows[0].payload.source, { kind: 'app' })
  })

  test('a Review bulk edit of a lot’s quantity tells what relied on it, and its preview doesn’t', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt, leadJob } = batch
    const session = tools(batch)
    const crystal = await batch.lot('16 mhz crystal')
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const counted = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: crystal.id,
          summary: 'A crystal, counted from the label.',
          sources: [note],
          relies_on: { fields: ['quantity'], sources: [note] },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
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
    assert.strictEqual(await staleOf(), undefined)
    await bulk(false)
    assert.strictEqual(await staleOf(), 'operator_correction')
    const told = (await revisions(fixture, leadJob)).flatMap((item) => item.changes ?? [])
    assert.ok(
      told.some(
        (change) =>
          change.kind === 'field' &&
          change.subject_id === crystal.id &&
          change.field === 'quantity' &&
          change.to === '12',
      ),
      JSON.stringify(told),
    )
  })
})
