import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe, type TestContext } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { formedBatch, photoWithNote, type Fixture } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { stageJob, tools } from '#test/support/stage-outputs.ts'
import { processingFixture } from '#test/support/processing.ts'
import { seedPhoto } from '#test/support/sessions.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { transaction } from '#/db/database.ts'
import { grantMedia } from '#/media/grants.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { resolveMediaInputs } from '#/media/inputs.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { requireUploadCapacity } from '#/media/batches.service.ts'
import { mediaContent } from '#/media/content.service.ts'
import { CaptureError } from '#/capture/model.ts'
import { validate } from '@invimport/contracts'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
useSystemClock()

describe('media-removal-processing', () => {
  interface Job {
    id: string
    stage: string
    subject_id: string | null
    proposals: {
      id: string
      value: { subject_id: string; summary: string }
      currentness?: { state: string; reason?: string }
    }[]
  }

  async function inboxKeys(pool: import('pg').Pool, lineage: string) {
    const rows = await pool.query<{ kind: string; idempotency_key: string; payload: object }>(
      'SELECT kind,idempotency_key,payload FROM agent_session_inbox WHERE session_lineage_id=$1 ORDER BY seq',
      [lineage],
    )
    return rows.rows
  }

  test('removing a photo stales what relied on its observations, tells the sessions, and a restore is new evidence', async (t) => {
    const formed = await formedBatch(t)
    const { fixture, batchId } = formed
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const led = await formed.lot('led 0603 red')
    const [images, research] = await formed.successors(led.id)
    for (const row of [images, research]) {
      assert.ok(
        ['finished', 'waiting_input'].includes(
          await runSessionTurn(formed.deps, row.attempt_id, new AbortController().signal),
        ),
      )
    }
    const tray = (
      await fixture.db.pool.query<{ id: string; version: string }>(
        `SELECT e.id, v.id AS version FROM media_evidence e JOIN media_version v ON v.evidence_id=e.id
       WHERE e.batch_id=$1 AND e.label='Tray'`,
        [batchId],
      )
    ).rows[0]
    const frozen = (await formed.successors(led.id)).find((row) => row.stage === 'research')!
    const before = await formed.read()
    assert.ok(before.evidence_observations.length)

    const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
    const removed = await media.applied({ kind: 'remove', evidence_ids: [tray.id] })

    const jobs = ((await fixture.http(`/batches/${batchId}/processing`)).value as { jobs: Job[] })
      .jobs
    const lead = jobs.find((job) => job.stage === 'examine')!
    const identities = lead.proposals.filter((p) => p.value.summary.startsWith('Identity'))
    assert.ok(identities.length >= 2)
    for (const proposal of identities) {
      // Through the second join: they cite observations on the photo, not the photo itself.
      assert.deepEqual(proposal.currentness, { state: 'stale', reason: 'evidence_removed' })
    }
    const researchJob = jobs.find((job) => job.id === research.job_id)!
    assert.ok(researchJob.proposals.length)
    for (const proposal of researchJob.proposals) {
      // Downstream of the identity: stale through the cascade, for the same reason.
      assert.deepEqual(proposal.currentness, { state: 'stale', reason: 'evidence_removed' })
    }

    // The lead gets a batch notice; the lot's Research and Images a notice each.
    const noticeKey = (lineage: string) => `evidence_removed:${removed.revision}:${lineage}`
    for (const lineage of [formed.leadJob, research.job_id, images.job_id]) {
      const items = await inboxKeys(fixture.db.pool, lineage)
      assert.ok(
        items.some(
          (item) => item.kind === 'revision' && item.idempotency_key === noticeKey(lineage),
        ),
        lineage,
      )
    }

    // Review and new inputs leave it out; frozen inputs keep it.
    const after = await formed.read()
    assert.strictEqual(after.evidence_observations.length, 0)
    assert.ok(after.lots.every((lot) => !lot.evidence_observation_ids.length))
    const inputs = await transaction(fixture.api.pool, (client) =>
      resolveMediaInputs(client, fixture.config, batchId, [led.id]),
    )
    assert.deepEqual(inputs.versions, [])
    assert.deepEqual(
      inputs.context,
      { groups: [], evidenceNotes: [] },
      'its evidence note leaves new inputs too',
    )
    const unchanged = (await formed.successors(led.id)).find((row) => row.stage === 'research')!
    assert.ok(unchanged.input_bytes.equals(frozen.input_bytes))
    assert.ok(unchanged.input_bytes.toString('utf8').includes(tray.version))

    // An operator observation on the removed photo is refused.
    const observed = await fixture.http(`/batches/${batchId}/edits`, {
      expected_revision: after.revision,
      change: {
        kind: 'observation',
        evidence_version_id: tray.version,
        region: {
          kind: 'pixels',
          x: 0,
          y: 0,
          width: 8,
          height: 8,
          source_width: 768,
          source_height: 512,
        },
      },
    })
    assert.strictEqual(observed.status, 409, JSON.stringify(observed.value))
    assert.strictEqual(observed.value.code, 'media_evidence_removed')

    // A restore reaches the lead as new evidence; the stale proposals stay stale.
    const restored = await media.applied({ kind: 'restore', evidence_ids: [tray.id] })
    const leadItems = await inboxKeys(fixture.db.pool, formed.leadJob)
    assert.ok(
      leadItems.some(
        (item) =>
          item.kind === 'evidence' &&
          item.idempotency_key === `restored:${tray.id}:${restored.revision}` &&
          (item.payload as { version_id?: string }).version_id === tray.version,
      ),
    )
    const stillStale = (
      (await fixture.http(`/batches/${batchId}/processing`)).value as { jobs: Job[] }
    ).jobs.find((job) => job.id === research.job_id)!
    assert.ok(stillStale.proposals.every((p) => p.currentness?.state === 'stale'))
    assert.ok((await formed.read()).evidence_observations.length, 'observations come back')

    // A second removal is told again, under its own revision.
    const again = await media.applied({ kind: 'remove', evidence_ids: [tray.id] })
    const researchItems = await inboxKeys(fixture.db.pool, research.job_id)
    assert.deepEqual(
      researchItems
        .filter((item) => item.idempotency_key.startsWith('evidence_removed:'))
        .map((item) => item.idempotency_key),
      [noticeKey(research.job_id), `evidence_removed:${again.revision}:${research.job_id}`],
    )
  })

  async function observationCount(fixture: Fixture, versionId: string) {
    return fixture.db.pool.query(
      'SELECT 1 FROM capture_evidence_observation WHERE evidence_version_id=$1',
      [versionId],
    )
  }

  /**
   * A batch whose LED lot rests on two photos, a reel and a box, with its Research session
   * running and both photos' images released to it.
   */
  async function twoPhotoLot(t: TestContext) {
    let photos: Awaited<ReturnType<typeof photoWithNote>>[] = []
    const fixture = await processingFixture()
    const root = await realpath(await mkdtemp(join(tmpdir(), 'removal-sources-')))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const store = await BlobStore.initialize(
      join(root, 'blobs'),
      await readMediaStoreIdentity(fixture.db.pool),
    )
    const batch = await formedBatch(t, {
      fixture,
      store,
      note: '16 MHz crystal',
      beforeExamine: async (_fixture, batchId) => {
        photos = [
          await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red', store),
          await photoWithNote(fixture, batchId, 'Box', 'LED 0603 red', store),
        ]
      },
    })
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const [photo, other] = photos
    const { lot: led, attemptId } = await stageJob(batch, 'led 0603 red', 'research')
    const session = tools(batch)
    const token = await running(fixture, attemptId)
    for (const version of photos) {
      const fetched = await session.fetch_evidence(token, {
        evidence_id: version.evidence,
        version_id: version.version,
      })
      assert.ok(fetched.result.ok, JSON.stringify(fetched.result))
      const { view_seq } = fetched.result as { view_seq?: number }
      await recordPhotoRelease(fixture.runner.pool, attemptId, String(view_seq))
    }
    const sources = await fixture.db.pool.query<{
      evidence_id: string
      sha256: string
      note: string
    }>(
      `SELECT v.evidence_id, encode(v.blob_digest,'hex') AS sha256, n.id AS note
       FROM media_version v JOIN media_evidence_note n ON n.evidence_id=v.evidence_id
       WHERE v.batch_id=$1`,
      [batch.batchId],
    )
    const sourceOf = (version: { evidence: string; version: string }) => {
      const row = sources.rows.find((item) => item.evidence_id === version.evidence)!
      return {
        media: {
          kind: 'media_version' as const,
          evidence_id: version.evidence,
          version_id: version.version,
          sha256: row.sha256,
        },
        note: {
          kind: 'note' as const,
          note_id: row.note,
          text_sha256: sha256Hex('LED 0603 red'),
        },
      }
    }
    return { ...batch, root, store, led, photo, other, session, token, sourceOf }
  }

  test('each of the three joins stales a proposal, and publication refuses removed sources even after delivery', async (t) => {
    const batch = await twoPhotoLot(t)
    const { fixture, batchId, root, store, led, photo, other, session, token, sourceOf } = batch
    const leadToken = await running(fixture, batch.leadAttempt)
    const observation = (await batch.read()).evidence_observations.find(
      (item) => item.evidence_version_id === photo.version,
    )!
    const observationId = observation.id
    const mediaSource = sourceOf(photo).media
    const noteSource = sourceOf(photo).note
    const otherSource = sourceOf(other).media
    const observationSource = {
      kind: 'evidence_observation' as const,
      evidence_observation_id: observationId,
      revision: observation.revision,
    }
    const propose = async (summary: string, cited: object[], reliesOn: object[] = cited) =>
      session.propose(token, {
        proposal: {
          schema_version: 'research/1',
          subject_id: led.id,
          summary,
          sources: cited,
          relies_on: { fields: ['identity'], sources: reliesOn },
        },
      })
    const published: Record<string, string> = {}
    for (const [name, cited, reliesOn] of [
      ['version', [mediaSource], [mediaSource]],
      ['note', [noteSource], [noteSource]],
      ['observation', [otherSource], [observationSource]],
      ['unrelated', [otherSource], [otherSource]],
    ] as const) {
      const outcome = await propose(name, [...cited], [...reliesOn])
      assert.ok(outcome.result.ok, `${name}: ${JSON.stringify(outcome.result)}`)
      published[name] = (outcome.result as { id: string }).id
    }
    const downstream = await propose(
      'downstream',
      [otherSource],
      [otherSource, { kind: 'proposal', proposal_id: published.version }],
    )
    assert.ok(downstream.result.ok, JSON.stringify(downstream.result))
    published.downstream = (downstream.result as { id: string }).id
    const observed = (await observationCount(fixture, photo.version)).rowCount

    const media = mediaEditor(fixture.api.pool, fixture.config, batchId)
    await media.applied({ kind: 'remove', evidence_ids: [photo.evidence] })

    const stale = await fixture.db.pool.query<{ proposal_id: string; reason: string }>(
      'SELECT proposal_id,reason FROM processing_proposal_stale',
    )
    const reasons = new Map(stale.rows.map((row) => [row.proposal_id, row.reason]))
    for (const name of ['version', 'note', 'observation', 'downstream']) {
      assert.strictEqual(reasons.get(published[name]), 'evidence_removed', name)
    }
    assert.strictEqual(reasons.has(published.unrelated), false)

    // Delivered before the delete, but publication still refuses every removed source, here from
    // the lead, about a lot whose own photo stays.
    const crystal = await batch.lot('16 mhz crystal')
    for (const [name, cited] of [
      ['version', mediaSource],
      ['note', noteSource],
    ] as const) {
      const refused = await session.propose(leadToken, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: `again ${name}`,
          sources: [cited],
          relies_on: { fields: ['markings'], sources: [cited] },
          markings: [{ observation_id: crystal.evidence_observation_ids[0], text: ['16 MHz'] }],
          candidates: [],
        },
      })
      assert.deepEqual(
        [refused.result.ok, !refused.result.ok && refused.result.error],
        [false, 'media_evidence_removed'],
        name,
      )
    }
    // Research about the photo's own lot is refused too: the identity it works from went stale.
    const onLot = await propose('again observation', [otherSource], [observationSource])
    assert.deepEqual([onLot.result.ok, !onLot.result.ok && onLot.result.error], [false, 'stale'])
    // Agent reads refuse it as well: the lot's fetch, the lead's preview and an observation.
    const fetched = await session.fetch_evidence(token, {
      evidence_id: photo.evidence,
      version_id: photo.version,
    })
    assert.deepEqual(
      [fetched.result.ok, !fetched.result.ok && fetched.result.error, fetched.images],
      [false, 'media_evidence_removed', undefined],
    )
    const leadFetch = await session.fetch_evidence(leadToken, {
      evidence_id: photo.evidence,
      version_id: photo.version,
    })
    assert.deepEqual(
      [leadFetch.result.ok, !leadFetch.result.ok && leadFetch.result.error],
      [false, 'media_evidence_removed'],
    )
    const current = await batch.read()
    const recorded = await session.record_observation(leadToken, {
      base_revision: current.revision,
      evidence_version_id: photo.version,
      region: {
        kind: 'pixels',
        x: 0,
        y: 0,
        width: 8,
        height: 8,
        source_width: 32,
        source_height: 24,
      },
      readings: { markings: ['0603'], confidence: 'high' },
    })
    assert.deepEqual(
      [recorded.result.ok, !recorded.result.ok && recorded.result.error],
      [false, 'media_evidence_removed'],
    )
    // The operator's region crop of an observation on it is refused too.
    await expect(
      mediaContent(fixture.api.pool, fixture.config, store).observationCrop(
        batchId,
        observationId,
        join(root, 'operator-crops'),
      ),
    ).rejects.toSatisfy(
      (value) =>
        ((error: unknown) =>
          error instanceof CaptureError && error.code === 'media_evidence_removed')(value) === true,
    )
    const after = await observationCount(fixture, photo.version)
    assert.strictEqual(after.rowCount, observed, 'no observation was added on the removed photo')
  })

  test('the Examine trigger skips a removed photo, and a restored one wakes it', async (t) => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    testCleanup(t).after(() => fixture.dispose())
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const capture = await fixture.seedCapture()
    const photo = await seedPhoto(fixture, capture.batch.id, { width: 32, height: 24 }, 'Reel', 60)
    const media = mediaEditor(fixture.api.pool, fixture.config, capture.batch.id)
    await media.applied({ kind: 'remove', evidence_ids: [photo.evidence] })
    const swept = await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    assert.deepEqual(swept.created, [], 'removed evidence never wakes the lead')
    await media.applied({ kind: 'restore', evidence_ids: [photo.evidence] })
    const woken = await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    assert.strictEqual(woken.created.length, 1)
  })

  test('a full batch with removed items still validates, and removed items keep counting', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const capture = await fixture.seedCapture()
    const evidence: string[] = []
    await transaction(fixture.db.pool, async (client) => {
      await client.query('INSERT INTO media_batch(batch_id) VALUES($1)', [capture.batch.id])
      for (let index = 0; index < 200; index += 1) {
        const id = randomUUID()
        evidence.push(id)
        await client.query(
          'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
          [id, capture.batch.id, `Photo ${index}`, fixture.identity.actor],
        )
      }
    })
    const media = mediaEditor(fixture.api.pool, fixture.config, capture.batch.id)
    const removed = await media.applied({ kind: 'remove', evidence_ids: evidence.slice(0, 120) })
    validate('MediaSnapshot', removed)
    assert.strictEqual(removed.evidence.length, 80)
    assert.strictEqual(removed.removed?.length, 120)
    await expect(
      transaction(fixture.api.pool, (client) => requireUploadCapacity(client, capture.batch.id)),
    ).rejects.toSatisfy(
      (value) =>
        ((error: unknown) => error instanceof CaptureError && error.code === 'media_capacity')(
          value,
        ) === true,
    )
  })

  test('a proposal citing a removed photo only in one value’s sources goes stale', async (t) => {
    const { fixture, batchId, led, photo, other, session, token, sourceOf } = await twoPhotoLot(t)
    const box = sourceOf(other).media
    const publish = async (cited: object) => {
      const published = await session.propose(token, {
        proposal: {
          schema_version: 'research/1',
          subject_id: led.id,
          summary: 'Described from the photo.',
          sources: [box],
          relies_on: { fields: ['identity'], sources: [box] },
          description: { text: 'Red LED, 0603.', sources: [cited], confidence: 'high' },
        },
      })
      assert.ok(published.result.ok, JSON.stringify(published.result))
      return (published.result as { id: string }).id
    }
    const fromReel = await publish(sourceOf(photo).media)
    const fromBox = await publish(box)

    await mediaEditor(fixture.api.pool, fixture.config, batchId).applied({
      kind: 'remove',
      evidence_ids: [photo.evidence],
    })

    const stale = await fixture.db.pool.query<{ proposal_id: string; reason: string }>(
      'SELECT proposal_id,reason FROM processing_proposal_stale WHERE proposal_id = ANY($1::uuid[])',
      [[fromReel, fromBox]],
    )
    assert.deepEqual(stale.rows, [{ proposal_id: fromReel, reason: 'evidence_removed' }])
  })
})
