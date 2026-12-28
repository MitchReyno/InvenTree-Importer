import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { pageToken } from './brief-pages.service.ts'
import { withoutRemovedMedia } from './brief-removal.service.ts'
import { openingManifest } from '#/agents/session/turn/turn-opening.service.ts'
import { openingText } from '#/agents/session/session-runner.service.ts'
import {
  sealedInput,
  stageInput,
  inlineEntries,
  ofKind,
  currentBrief,
  running,
  call,
  withClients,
  successorOf,
  allPages,
} from '#test/support/stage-briefs.ts'

useSystemClock()

describe('a brief after evidence is removed', () => {
  test('evidence removed after sealing reaches neither the opening, a sealed page nor a kept view', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId } = batch
    const { lot, row } = await successorOf(batch, 'led 0603 red', 'research')
    const sealed = stageInput((await sealedInput(fixture, row.attempt_id)).manifest)
    const entries = inlineEntries(sealed)
    const shown = ofKind(entries, 'evidence')[0]
    assert.ok(shown, 'the sealed brief lists the lot’s evidence')
    // Every id of the item a session could see: the item, its versions, notes and observations.
    const versions = ofKind(entries, 'evidence')
      .filter((entry) => entry.evidence_id === shown.evidence_id)
      .map((entry) => entry.version_id)
    const observations = ofKind(entries, 'observation')
      .filter((entry) => versions.includes(entry.observation.evidence_version_id))
      .map((entry) => entry.observation.id)
    const notes = ofKind(entries, 'note')
      .filter((entry) => entry.evidence_id === shown.evidence_id)
      .map((entry) => entry.note_id)
    const ids = [shown.evidence_id, ...versions, ...observations, ...notes]
    assert.ok(observations.length > 0, 'the sealed brief has observations on it')
    const mentions = (value: unknown) => {
      const text = JSON.stringify(value)
      return ids.filter((id) => text.includes(id))
    }
    assert.deepEqual(mentions(entries).sort(), [...ids].sort())

    // A current view read before the removal, kept for the attempt.
    let kept = ''
    await withClients(async (open) => {
      const session = await open(deps.toolUrl, await running(fixture, row.attempt_id))
      const read = await call(session, 'read_lot', { lot_id: lot.id })
      assert.strictEqual(read.ok, true, JSON.stringify(read))
      kept = read.brief!.sha256
    })

    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [shown.evidence_id] },
    })

    // The opening a first turn is given leaves it out (a claim renders it from this input).
    const manifest = (await sealedInput(fixture, row.attempt_id)).manifest
    const opening = openingText(
      await transaction(fixture.runner.pool, (client) => openingManifest(client, manifest)),
      0,
      false,
      row.attempt_id,
    )
    assert.ok(opening.includes('"brief"'))
    assert.deepEqual(mentions(opening), [])

    // So do the sealed brief's pages, read by revision, and the view kept before the removal.
    const token = await running(fixture, row.attempt_id)
    await withClients(async (open) => {
      const session = await open(deps.toolUrl, token)
      const pages = await allPages(session, lot.id, { revision: sealed.brief.revision })
      assert.ok(pages.every((page) => page.view === 'sealed'))
      assert.deepEqual(mentions(pages.flatMap((page) => page.entries)), [])
      const again = await call(session, 'read_lot', {
        lot_id: lot.id,
        page_token: pageToken({
          attemptId: row.attempt_id,
          view: 'current',
          digest: kept,
          page: 1,
        }),
      })
      assert.strictEqual(again.ok, true, JSON.stringify(again))
      assert.strictEqual(again.brief!.sha256, kept)
      assert.deepEqual(mentions(again.brief!.entries), [])
    })
  })

  test('an Examine brief served after a removal keeps the lot and its other observations, without links to the removed one', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    // The lead's brief as a current view would be kept now, with the lots it formed.
    const { entries } = await currentBrief(
      fixture,
      batchId,
      (await sealedInput(fixture, leadAttempt)).manifest,
    )
    const lot = ofKind(entries, 'lot').find((entry) => entry.observation_ids.length > 0)
    assert.ok(lot, 'the Examine brief has a lot with observations')
    const gone = ofKind(entries, 'observation').find((entry) =>
      lot.observation_ids.includes(entry.observation.id),
    )!
    const evidence = ofKind(entries, 'evidence').find(
      (entry) => entry.version_id === gone.observation.evidence_version_id,
    )!
    // Another photo's observation of the same item, as an operator would mark it.
    const other = {
      kind: 'observation' as const,
      observation: {
        ...gone.observation,
        id: randomUUID(),
        evidence_version_id: randomUUID(),
        same_item_as: gone.observation.id,
      },
    }
    const lotEntry = { ...lot, observation_ids: [...lot.observation_ids, other.observation.id] }

    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [evidence.evidence_id] },
    })

    const served = await transaction(fixture.runner.pool, (client) =>
      withoutRemovedMedia(client, batchId, [lotEntry, gone, other, evidence]),
    )
    const servedLot = ofKind(served, 'lot')[0]
    assert.ok(servedLot, 'the lot is still served')
    assert.strictEqual(servedLot.observation_ids.includes(gone.observation.id), false)
    assert.ok(servedLot.observation_ids.includes(other.observation.id))
    const observations = ofKind(served, 'observation')
    assert.deepEqual(
      observations.map((entry) => entry.observation.id),
      [other.observation.id],
    )
    assert.strictEqual(observations[0].observation.same_item_as, undefined)
    assert.strictEqual(ofKind(served, 'evidence').length, 0)
    assert.strictEqual(JSON.stringify(served).includes(gone.observation.id), false)
  })
})
