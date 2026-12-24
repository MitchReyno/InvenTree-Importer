import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
// What a Processing stage may publish, and the typed outputs it stores.
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { projectRecords, type SealedMatchDto } from '@invimport/contracts'
import { formedBatch, photoWithNote, type Fixture } from '#test/support/lot-pipeline.ts'
import { requeueLot, running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { pinnedIdentityCurrent } from '#/processing/stable-identity.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { lockBlob } from '#/media/blobs/blob-locks.service.ts'
import { currentBinding } from '#/processing/match/state.service.ts'
import type { PoolClient } from 'pg'
import { setTimeout as delay } from 'node:timers/promises'
import {
  Result,
  citations,
  edit,
  inputOf,
  researchOutput,
  result,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'

useSystemClock()

describe('stage-outputs-publication', () => {
  /** Waits until some other backend is blocked on a lock the holder's connection holds. */
  async function waitForBlocked(fixture: Fixture, holder: PoolClient) {
    const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid
    for (let tries = 0; tries < 200; tries += 1) {
      const blocked = await fixture.db.pool.query(
        'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
        [pid],
      )
      if (blocked.rowCount) {
        return
      }
      await delay(50)
    }
    assert.fail('the proposal never waited on the held media lock')
  }

  const CATEGORY_AND_DESCRIPTION = (note: object) => ({
    category: {
      choice: 'proposed_new',
      name: 'Crystals',
      reason: 'No observed category matches.',
      sources: [note],
      confidence: 'medium',
    },
    description: { text: '16 MHz crystal, HC-49 package.', sources: [note], confidence: 'high' },
  })

  test('a /7 stage publishes only its own kind, and Research only what its mode allows', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const { manifest } = await inputOf(fixture, research.attemptId)
    // Match found nothing, so the lot's stages run as after a clear search, sealed with the lot's
    // Capture binding and the identity revision its amendments would build on.
    assert.deepEqual(manifest.match, {
      outcome: { revision: '1', basis: { kind: 'clear' } },
      mode: { stage: 'research', mode: 'full' },
      binding: await transaction(fixture.db.pool, (client) =>
        currentBinding(client, research.lot.id),
      ),
      identity_revision: '1',
    })
    const { note, reliesOn } = citations(manifest)
    const full = researchOutput(research.lot.id, manifest, CATEGORY_AND_DESCRIPTION(note))
    const identity = {
      schema_version: 'examine-identity/2',
      subject_id: research.lot.id,
      summary: 'A crystal.',
      sources: [note],
      relies_on: reliesOn,
      markings: [{ observation_id: research.lot.evidence_observation_ids![0], text: ['16 MHz'] }],
      candidates: [],
    }
    const researcher = await running(fixture, research.attemptId)
    const imager = await running(fixture, images.attemptId)
    const lead = await running(fixture, batch.leadAttempt)
    const paths = (value: Result) => (value.issues ?? []).map((issue) => issue.path)

    const examineKind = await result(session.propose(researcher, { proposal: identity }))
    assert.strictEqual(examineKind.ok, false)
    assert.strictEqual(examineKind.error, 'validation_failed')
    assert.deepEqual(paths(examineKind), [
      '/proposal/schema_version',
      '/proposal/markings',
      '/proposal/candidates',
    ])
    // Images can't research: the refusal names the fields it may not propose.
    const imagesResearch = await result(session.propose(imager, { proposal: full }))
    assert.strictEqual(imagesResearch.ok, false)
    assert.deepEqual(paths(imagesResearch), [
      '/proposal/schema_version',
      '/proposal/category',
      '/proposal/description',
    ])
    assert.match(String(imagesResearch.message), /category, description/)
    const leadResearch = await result(session.propose(lead, { proposal: full }))
    assert.deepEqual(paths(leadResearch), [
      '/proposal/schema_version',
      '/proposal/category',
      '/proposal/description',
    ])
    // A `/7` session publishes typed outputs, not the earlier generic proposal.
    const generic = await result(
      session.propose(researcher, {
        proposal: {
          schema_version: 'bench-intake-proposal/5',
          subject_id: research.lot.id,
          summary: 'A crystal.',
          sources: [note],
          relies_on: reliesOn,
        },
      }),
    )
    assert.strictEqual(generic.error, 'validation_failed')
    const accepted = await result(session.propose(researcher, { proposal: full }))
    assert.strictEqual(accepted.ok, true, JSON.stringify(accepted))
    // Examine's markings name observations of the lot it is about.
    const led = await batch.lot('led 0603 red')
    const elsewhere = await result(
      session.propose(lead, {
        proposal: {
          ...identity,
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED'] }],
        },
      }),
    )
    assert.deepEqual(paths(elsewhere), ['/proposal/markings/0/observation_id'])

    // Identify mode: only the identity amendment.
    const identifyMatch: SealedMatchDto = {
      outcome: null,
      mode: { stage: 'research', mode: 'identify' },
    }
    const identifying = await running(
      fixture,
      await requeueLot(fixture, batchId, research.lot.id, 'research', identifyMatch, [
        ...manifest.pinned_proposal_ids,
      ]),
    )
    const early = await result(session.propose(identifying, { proposal: full }))
    assert.deepEqual(paths(early), ['/proposal/schema_version'])
    // Gaps mode: only the fields the outcome names.
    const gapsMatch: SealedMatchDto = {
      outcome: { revision: '9007199254740993', basis: { kind: 'decision', decision: 'fill_gaps' } },
      mode: { stage: 'research', mode: 'gaps', fields: ['datasheet'] },
    }
    const gapsAttempt = await requeueLot(fixture, batchId, research.lot.id, 'research', gapsMatch, [
      ...manifest.pinned_proposal_ids,
    ])
    assert.deepEqual((await inputOf(fixture, gapsAttempt)).manifest.match, gapsMatch)
    const filling = await running(fixture, gapsAttempt)
    const outside = await result(session.propose(filling, { proposal: full }))
    assert.deepEqual(paths(outside), ['/proposal/category', '/proposal/description'])
    const datasheet = await result(
      session.propose(filling, {
        proposal: researchOutput(research.lot.id, manifest, {
          datasheet: { url: 'https://example.com/crystal.pdf', pages: [1], sources: [note] },
          notes: [{ record: 'part', text: 'Datasheet only.' }],
        }),
      }),
    )
    assert.strictEqual(datasheet.ok, true, JSON.stringify(datasheet))
    // Last, since the amendment holds the lot until the writer loop applies it.
    const identifyingAgain = await running(
      fixture,
      await requeueLot(fixture, batchId, research.lot.id, 'research', identifyMatch, [
        ...manifest.pinned_proposal_ids,
      ]),
    )
    const amendment = await result(
      session.propose(identifyingAgain, {
        proposal: {
          schema_version: 'research-identity/1',
          subject_id: research.lot.id,
          summary: 'No part number found yet.',
          sources: [note],
          relies_on: reliesOn,
          resolution: 'unresolved',
          tried: ['Read the note.'],
        },
      }),
    )
    assert.strictEqual(amendment.ok, true, JSON.stringify(amendment))
  })

  test('a /7 lead forms a lot without a count, and its facts’ estimate reaches Review', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    // The synthetic lead formed the LED lot with no count and gave its estimate in its facts.
    const led = await batch.lot('led 0603 red')
    assert.strictEqual(led.estimated_quantity, '500')
    assert.strictEqual(led.quantity_basis, 'label · one photo')
    const commands = await fixture.db.pool.query<{ agent_session_id: string; command: string }>(
      `SELECT agent_session_id, convert_from(command_bytes,'UTF8') AS command FROM capture_revision
     WHERE batch_id=$1 AND agent_session_id IS NOT NULL ORDER BY revision`,
      [batchId],
    )
    const formed = commands.rows.map((row) => JSON.parse(row.command) as Record<string, unknown>)
    assert.ok(
      formed
        .filter((row) => row.tool === 'propose_lot')
        .every((row) => !('estimated_quantity' in row)),
    )
    const estimate = commands.rows.find((row) => {
      const command = JSON.parse(row.command) as { tool?: string; lot_id?: string }
      return command.tool === 'propose' && command.lot_id === led.id
    })!
    assert.strictEqual(estimate.agent_session_id, leadAttempt)

    const session = tools(batch)
    const lead = await running(fixture, leadAttempt)
    const snapshot = await snapshotOf(fixture, batchId)
    const observation = snapshot.evidence_observations![0]
    const recorded = await result(
      session.record_observation(lead, {
        base_revision: snapshot.revision,
        evidence_version_id: observation.evidence_version_id,
        page: 1,
        region: {
          kind: 'pixels',
          x: 0,
          y: 400,
          width: 200,
          height: 100,
          source_width: 768,
          source_height: 512,
        },
        readings: { markings: ['1N4148'], confidence: 'high' },
      }),
    )
    assert.strictEqual(recorded.ok, true, JSON.stringify(recorded))
    const counted = await result(
      session.propose_lot(lead, {
        base_revision: recorded.revision,
        label: 'reel 1n4148',
        observation_ids: [recorded.id],
        estimated_quantity: '50',
        quantity_basis: 'Printed on the reel.',
      }),
    )
    assert.strictEqual(counted.ok, false)
    assert.strictEqual(counted.error, 'validation_failed')
    assert.deepEqual(
      (counted.issues ?? []).map((issue) => issue.path),
      ['/estimated_quantity', '/quantity_basis'],
    )
    const formedLot = await result(
      session.propose_lot(lead, {
        base_revision: recorded.revision,
        label: 'reel 1n4148',
        observation_ids: [recorded.id],
      }),
    )
    assert.strictEqual(formedLot.ok, true, JSON.stringify(formedLot))
    const reel = String(formedLot.id)
    assert.strictEqual((await result(session.read_batch(lead, {}))).ok, true)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const reelLot = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === reel)!
    const reelSet = (version: string) => ({ kind: 'observation_set', lot_id: reel, version })
    const reelIdentity = {
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: reel,
        summary: 'A reel of 1N4148 diodes.',
        sources: [note],
        relies_on: {
          fields: ['markings', 'identity'],
          sources: [note, reelSet(reelLot.observation_set_version!)],
        },
        markings: [{ observation_id: String(recorded.id), text: ['1N4148'] }],
        candidates: [
          {
            mpn: '1N4148',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        ],
      },
    }
    const reelFacts = (quantity: string, reliedOn: object[]) => ({
      proposal: {
        schema_version: 'examine-facts/1',
        subject_id: reel,
        summary: `${quantity} on the reel.`,
        sources: [note],
        relies_on: { fields: ['quantity'], sources: [note, ...reliedOn] },
        quantity: {
          value: quantity,
          basis: 'Printed on the reel.',
          confidence: 'high',
          sources: [{ kind: 'note', note_id: note.note_id }],
        },
      },
    })
    // Facts relying on another observation set than the lot's are refused as stale, and their
    // estimate isn't kept; nor are facts relying on an observation at another revision.
    const otherSet = (BigInt(reelLot.observation_set_version!) + 5n).toString()
    const stale = await result(session.propose(lead, reelFacts('40', [reelSet(otherSet)])))
    assert.strictEqual(stale.error, 'stale', JSON.stringify(stale))
    const future = await result(
      session.propose(
        lead,
        reelFacts('40', [
          reelSet(reelLot.observation_set_version!),
          {
            kind: 'evidence_observation',
            evidence_observation_id: String(recorded.id),
            revision: (BigInt(String(recorded.revision)) + 1n).toString(),
          },
        ]),
      ),
    )
    assert.strictEqual(future.error, 'stale', JSON.stringify(future))
    assert.strictEqual(
      (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === reel)!
        .estimated_quantity,
      undefined,
    )

    // A stable identity queues its successors, which takes the photo's media lock, before it
    // publishes to the batch's stream: while another transaction holds that media lock, the
    // waiting proposal holds no stream head, so a decode settling meanwhile can't deadlock it.
    const photo = await fixture.db.pool.query<{ digest: string; stream_id: string }>(
      `SELECT encode(v.blob_digest,'hex') AS digest, b.stream_id FROM media_version v
     JOIN capture_batch b ON b.id=v.batch_id WHERE v.id=$1`,
      [observation.evidence_version_id],
    )
    const holder = await fixture.db.pool.connect()
    let pending: Promise<Result> | undefined
    try {
      await holder.query('BEGIN')
      await lockBlob(holder, photo.rows[0].digest)
      pending = result(session.propose(lead, reelIdentity))
      await waitForBlocked(fixture, holder)
      const probe = await fixture.db.pool.connect()
      try {
        await probe.query('BEGIN')
        await probe.query('SELECT 1 FROM ui_stream WHERE id=$1 FOR UPDATE NOWAIT', [
          photo.rows[0].stream_id,
        ])
        await probe.query('ROLLBACK')
      } finally {
        probe.release()
      }
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
    }
    const identified = await pending!
    assert.strictEqual(identified.ok, true, JSON.stringify(identified))
    // The identity carries no count; the facts record gives the estimate.
    const published = await result(
      session.propose(lead, reelFacts('50', [reelSet(reelLot.observation_set_version!)])),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const after = await snapshotOf(fixture, batchId)
    const lot = after.lots.find((item) => item.id === reel)!
    assert.strictEqual(lot.estimated_quantity, '50')
    assert.strictEqual(lot.quantity_basis, 'Printed on the reel.')
    const latest = await fixture.db.pool.query<{ agent_session_id: string }>(
      'SELECT agent_session_id FROM capture_revision WHERE batch_id=$1 AND revision=$2',
      [batchId, after.revision],
    )
    assert.strictEqual(latest.rows[0].agent_session_id, leadAttempt)
    // Review shows it as Examine's estimate, for the operator to accept or replace.
    const records = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: after,
      processing: undefined,
      lotGroups: null,
    })
    const stock = records.records.find((record) => record.key === `stock_item:${reel}`)!
    assert.deepEqual(stock.fields[0], {
      name: 'quantity',
      value: '50',
      origin: { kind: 'estimate', step: 'examine' },
    })
  })

  test('a /7 citation needs a released view on the current attempt, which a restart keeps', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, images: true })
    const { fixture, batchId, leadAttempt } = batch
    // Two more photos reach the lead as new evidence. It fetches both, and only the bag's image is
    // released; the lead's own turn already fetched and released the tray.
    await photoWithNote(fixture, batchId, 'Bag', '10k resistor', batch.store)
    await photoWithNote(fixture, batchId, 'Box', '1N4148 diode', batch.store)
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    const versions = await fixture.db.pool.query<{
      label: string
      evidence_id: string
      id: string
      sha256: string
    }>(
      `SELECT e.label, v.evidence_id, v.id, encode(v.blob_digest,'hex') AS sha256 FROM media_version v
     JOIN media_evidence e ON e.id=v.evidence_id WHERE v.batch_id=$1`,
      [batchId],
    )
    const byLabel = (label: string) => versions.rows.find((row) => row.label === label)!
    const [tray, bag, box] = [byLabel('Tray'), byLabel('Bag'), byLabel('Box')]
    const source = (row: typeof tray) => ({
      kind: 'media_version',
      evidence_id: row.evidence_id,
      version_id: row.id,
      sha256: row.sha256,
    })
    const crystal = await batch.lot('16 mhz crystal')
    const identity = (cited: ReturnType<typeof source>) => ({
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: crystal.id,
        summary: 'A crystal.',
        sources: [cited],
        relies_on: { fields: ['markings'], sources: [cited] },
        markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
        candidates: [],
      },
    })
    const cites = async (session: ReturnType<typeof tools>, row: typeof tray) =>
      (await result(session.propose(lead, identity(source(row))))).error ?? 'accepted'
    const lead = await running(fixture, leadAttempt)
    const worker = tools(batch)
    const shown = await result(
      worker.fetch_evidence(lead, { evidence_id: bag.evidence_id, version_id: bag.id }),
    )
    const withheld = await result(
      worker.fetch_evidence(lead, { evidence_id: box.evidence_id, version_id: box.id }),
    )
    assert.ok(shown.view_seq && withheld.view_seq, JSON.stringify([shown, withheld]))
    // A view recorded for a reply that wasn't handed over can't be cited.
    assert.strictEqual(await cites(worker, bag), 'source_not_delivered')
    // Two releases of one view at once both succeed and keep one record.
    await Promise.all([
      recordPhotoRelease(fixture.runner.pool, leadAttempt, String(shown.view_seq)),
      recordPhotoRelease(fixture.runner.pool, leadAttempt, String(shown.view_seq)),
    ])
    const releases = await fixture.db.pool.query(
      "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_release' AND payload->>'view_seq'=$2",
      [leadAttempt, String(shown.view_seq)],
    )
    assert.strictEqual(releases.rowCount, 1)
    assert.strictEqual(await cites(worker, bag), 'accepted')
    assert.strictEqual(await cites(worker, box), 'source_not_delivered')

    // After a restart the released views still count; the other must be fetched again.
    const restarted = tools(batch)
    assert.strictEqual(await cites(restarted, tray), 'accepted')
    assert.strictEqual(await cites(restarted, bag), 'accepted')
    assert.strictEqual(await cites(restarted, box), 'source_not_delivered')

    // A view released to an earlier attempt doesn't count for the next one.
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const researcher = await running(fixture, research.attemptId)
    const fetched = await result(
      restarted.fetch_evidence(researcher, { evidence_id: tray.evidence_id, version_id: tray.id }),
    )
    await recordPhotoRelease(fixture.runner.pool, research.attemptId, String(fetched.view_seq))
    const { manifest } = await inputOf(fixture, research.attemptId)
    const cite = () =>
      researchOutput(crystal.id, manifest, {
        sources: [source(tray)],
        description: { text: 'A crystal.', sources: [source(tray)], confidence: 'high' },
      })
    assert.strictEqual((await result(restarted.propose(researcher, { proposal: cite() }))).ok, true)
    const next = await requeueLot(
      fixture,
      batchId,
      crystal.id,
      'research',
      { outcome: null, mode: { stage: 'research', mode: 'full' } },
      [...manifest.pinned_proposal_ids],
    )
    const nextSession = await running(fixture, next)
    assert.strictEqual(
      (await result(restarted.propose(nextSession, { proposal: cite() }))).error,
      'source_not_delivered',
    )
  })

  test('the synthetic /7 drivers hand over, release and cite the photo, and publish typed outputs', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, images: true })
    const { fixture, deps, batchId } = batch
    const kinds = async (attemptId: string) =>
      (
        await fixture.db.pool.query<{ kind: string; sources: { kind: string }[] }>(
          `SELECT convert_from(value_bytes,'UTF8')::jsonb->>'schema_version' AS kind,
           convert_from(value_bytes,'UTF8')::jsonb->'sources' AS sources
         FROM processing_proposal WHERE attempt_id=$1`,
          [attemptId],
        )
      ).rows
    const lead = await kinds(batch.leadAttempt)
    // An identity for each lot, and facts for the LED lot, the one with a printed count.
    assert.deepEqual(lead.map((row) => row.kind).sort(), [
      'examine-facts/1',
      'examine-identity/2',
      'examine-identity/2',
    ])
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    assert.strictEqual(
      await runSessionTurn(deps, research.attemptId, new AbortController().signal),
      'waiting_input',
    )
    const [published] = await kinds(research.attemptId)
    assert.strictEqual(published.kind, 'research/1')
    assert.deepEqual(
      published.sources.map((item) => item.kind),
      ['note', 'media_version'],
    )
    const released = await fixture.db.pool.query(
      "SELECT 1 FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_release'",
      [research.attemptId],
    )
    assert.ok(released.rowCount)
    // The history shows the proposal and the photo view, not the release.
    const history = (await fixture.http(`/batches/${batchId}/processing/${research.jobId}/history`))
      .value as { entries: { details: { kind: string } }[] }
    const shown = history.entries.map((entry) => entry.details.kind)
    assert.ok(shown.includes('proposal') && shown.includes('photo_view'))
    assert.ok(!shown.includes('photo_release'))

    // Without the decoder Images publishes no recipes, and its repeated quantity question returns
    // Research's.
    assert.strictEqual(
      await runSessionTurn(deps, images.attemptId, new AbortController().signal),
      'finished',
    )
    assert.deepEqual(await kinds(images.attemptId), [])
    const questions = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_question WHERE batch_id=$1',
      [batchId],
    )
    assert.deepEqual(
      questions.rows.map((row) => row.job_id),
      [research.jobId],
    )
  })

  test('typed outputs read back, refuse unstorable text, and keep removed readings out of delivery', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const researcher = await running(fixture, research.attemptId)
    // A research/1 with numeric datasheet pages is accepted and reads back in both reads.
    const paged = await result(
      session.propose(researcher, {
        proposal: researchOutput(research.lot.id, manifest, {
          datasheet: { url: 'https://example.com/crystal.pdf', pages: [1, 3], sources: [note] },
        }),
      }),
    )
    assert.strictEqual(paged.ok, true, JSON.stringify(paged))
    const processing = await fixture.http(`/batches/${batchId}/processing`)
    assert.strictEqual(processing.status, 200, JSON.stringify(processing.value))
    const history = await fixture.http(`/batches/${batchId}/processing/${research.jobId}/history`)
    assert.strictEqual(history.status, 200, JSON.stringify(history.value))

    // Text PostgreSQL can't store is refused by its path, in an estimate and in a nested value.
    const nested = await result(
      session.propose(researcher, {
        proposal: researchOutput(research.lot.id, manifest, {
          description: { text: 'Crystal\u0000', sources: [note], confidence: 'high' },
        }),
      }),
    )
    assert.deepEqual(
      (nested.issues ?? []).map((issue) => issue.path),
      ['/proposal/description/text'],
    )
    const lead = await running(fixture, leadAttempt)
    const leadNote = citations((await inputOf(fixture, leadAttempt)).manifest).note
    const basis = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: research.lot.id,
          summary: 'Two crystals.',
          sources: [leadNote],
          relies_on: { fields: ['quantity'], sources: [leadNote] },
          quantity: {
            value: '2',
            basis: 'Printed \uD800 on the label',
            confidence: 'high',
            sources: [{ kind: 'note', note_id: leadNote.note_id }],
          },
        },
      }),
    )
    assert.deepEqual(
      (basis.issues ?? []).map((issue) => issue.path),
      ['/proposal/quantity/basis'],
    )

    // A correction not yet read when its photo is removed is given without the readings.
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === research.lot.evidence_observation_ids![0],
    )!
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      readings: { markings: ['16.000 MHz ECS'] },
    })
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
    const held = await result(session.read_inbox(researcher, { after_seq: '0' }))
    assert.deepEqual(held.items, [])
    const read = await result(
      session.read_inbox(await running(fixture, leadAttempt), { after_seq: '0' }),
    )
    const given = JSON.stringify(read.items)
    assert.ok(!given.includes('16.000 MHz ECS'), given)
    assert.ok(given.includes(`"evidence_id":"${media.rows[0].evidence_id}"`), given)
  })

  test('a /7 proposal can’t rely on a suggested observation, which may be dismissed', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const crystal = await batch.lot('16 mhz crystal')
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    // The operator edited the observation, so Examine's revision of it is only a suggestion.
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      readings: { markings: ['16.000 MHz ECS'] },
    })
    const lead = await running(fixture, leadAttempt)
    const suggested = await result(
      session.record_observation(lead, {
        base_revision: (await snapshotOf(fixture, batchId)).revision,
        observation_id: observation.id,
        evidence_version_id: observation.evidence_version_id,
        page: observation.page,
        region: observation.region,
        readings: { markings: ['16 MHz'], confidence: 'high' },
      }),
    )
    assert.ok(suggested.ok && suggested.suggested && suggested.id !== observation.id)
    // Cited at its own revision, so only its status refuses it.
    const row = await fixture.db.pool.query<{ revision: string; status: string }>(
      'SELECT revision::text, status FROM capture_evidence_observation WHERE id=$1',
      [suggested.id],
    )
    assert.strictEqual(row.rows[0].status, 'suggested')
    const leadNote = citations((await inputOf(fixture, leadAttempt)).manifest).note
    const lot = (await snapshotOf(fixture, batchId)).lots.find((item) => item.id === crystal.id)!
    const relying = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: crystal.id,
          summary: 'Two crystals.',
          sources: [leadNote],
          relies_on: {
            fields: ['quantity'],
            sources: [
              leadNote,
              { kind: 'observation_set', lot_id: crystal.id, version: lot.observation_set_version },
              {
                kind: 'evidence_observation',
                evidence_observation_id: String(suggested.id),
                revision: row.rows[0].revision,
              },
            ],
          },
          quantity: {
            value: '2',
            basis: 'Two on the tray.',
            confidence: 'medium',
            sources: [
              { kind: 'evidence_observation', evidence_observation_id: String(suggested.id) },
            ],
          },
        },
      }),
    )
    assert.strictEqual(relying.ok, false)
    assert.strictEqual(relying.error, 'stale', JSON.stringify(relying))
  })

  test('a worker without the writer can’t publish a stable /7 identity', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const pinned = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const runnerOnly = sessionTools({
      pool: fixture.runner.pool,
      config: fixture.config,
      store: batch.store,
      statusIntervalMs: 0,
      imageBudget: new Map(),
      deliveredMedia: new Map(),
      figurePreviewWaitMs: 0,
    })
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const republished = await result(
      runnerOnly.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, another candidate.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ],
          },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(republished.error, 'tool_not_allowed', JSON.stringify(republished))
    // Replacing the lot's facts, and with them its estimate, is the writer's too.
    const recounted = await result(
      runnerOnly.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, recounted.',
          sources: [note],
          relies_on: {
            fields: ['quantity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ],
          },
          quantity: {
            value: '400',
            basis: 'Recounted from the label.',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(recounted.error, 'tool_not_allowed', JSON.stringify(recounted))
    assert.strictEqual((await batch.lot('led 0603 red')).estimated_quantity, '500')
    // The identity Research is queued on stays the lot's, and nothing new was stored.
    assert.deepEqual(
      (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids,
      pinned,
    )
    assert.strictEqual(
      await transaction(fixture.runner.pool, (client) => pinnedIdentityCurrent(client, pinned)),
      true,
    )
  })

  test('a /7 identity saying what the item is must cite its lot’s set, whatever fields it names', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const pinned = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const corrected = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, another part.',
          sources: [note],
          relies_on: { fields: ['markings'], sources: [note] },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [
            {
              description: 'LED 0603 amber',
              confidence: 'low',
              reason: 'Read again.',
              sources: [{ kind: 'note', note_id: note.note_id }],
            },
          ],
        },
      }),
    )
    assert.strictEqual(corrected.error, 'validation_failed', JSON.stringify(corrected))
    assert.match(String(corrected.message), /observation set/)
    // An NSN says what the item is too, with no candidates.
    const byNsn = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, by their stock number.',
          sources: [note],
          relies_on: { fields: ['markings'], sources: [note] },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
          nsn: {
            value: '5961-01-234-5678',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(byNsn.error, 'validation_failed', JSON.stringify(byNsn))
    // So does a field it could not determine, which Match and the operator's question start from.
    const undetermined = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs, part number unread.',
          sources: [note],
          relies_on: { fields: ['markings'], sources: [note] },
          markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
          candidates: [],
          undetermined: { mpn: { why: 'The reel label is torn.' } },
          questions: { mpn: { prompt: 'Which part number is on the reel?', free_text: true } },
        },
      }),
    )
    assert.strictEqual(undetermined.error, 'validation_failed', JSON.stringify(undetermined))
    assert.match(String(undetermined.message), /observation set/)
    // Review and the queued Research keep the identity they had.
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, pinned),
    )
    assert.strictEqual(facts.get(pinned[0])?.stale, null)
    assert.deepEqual(
      (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids,
      pinned,
    )
  })

  test('a /7 lot session neither starts nor publishes for a lot retired in Review', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const ledResearch = await stageJob(batch, 'led 0603 red', 'research')
    const crystalResearch = await stageJob(batch, '16 mhz crystal', 'research')
    // A turn already running for the crystal when its lot is split.
    const running7 = await running(fixture, crystalResearch.attemptId)
    const split = async (lotId: string) => {
      const current = await snapshotOf(fixture, batchId)
      await operatorReviewService(fixture.db.pool, fixture.config).restructure(
        batchId,
        randomUUID(),
        {
          expected_revision: current.revision,
          preview: false,
          change: {
            kind: 'split_lot',
            lot_id: lotId,
            children: [
              { label: `${lotId} A`, quantity: '1' },
              { label: `${lotId} B`, quantity: '1' },
            ],
          },
        },
      )
    }
    await split(led.id)
    await split(crystal.id)
    assert.strictEqual(
      await runSessionTurn(batch.deps, ledResearch.attemptId, new AbortController().signal),
      'cancelled',
    )
    const manifest = (await inputOf(fixture, crystalResearch.attemptId)).manifest
    const refused = await result(
      session.propose(running7, { proposal: researchOutput(crystal.id, manifest) }),
    )
    assert.strictEqual(refused.error, 'stale', JSON.stringify(refused))
    // Nor can it ask about the retired lot: no question is stored.
    const asked = await result(
      session.ask(running7, {
        schema_version: 'bench-intake-question/2',
        subject_id: crystal.id,
        reason: 'The marking is partly worn.',
        fields: ['identity'],
        steps: [
          {
            id: 'freq',
            prompt: 'What frequency is printed?',
            assumption: 'Treating it as 16 MHz.',
            answer: { kind: 'text' },
          },
        ],
      }),
    )
    assert.strictEqual(asked.error, 'stale', JSON.stringify(asked))
    const stored = await fixture.db.pool.query(
      'SELECT 1 FROM processing_question WHERE attempt_id=$1',
      [crystalResearch.attemptId],
    )
    assert.strictEqual(stored.rowCount, 0)
  })
})
