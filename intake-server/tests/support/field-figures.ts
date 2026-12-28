import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { formedBatch } from './lot-pipeline.ts'
import { running } from './stage-sessions.ts'
import { citations, inputOf, result, snapshotOf, tools } from './stage-outputs.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'

export type Batch = Awaited<ReturnType<typeof formedBatch>>

/** The LED lot the formed batch's lead counted, with what its facts may rely on and cite. */
export async function ledLot(batch: Batch, label = 'led 0603 red') {
  const lot = await batch.lot(label)
  const snapshot = await snapshotOf(batch.fixture, batch.batchId)
  const observation = snapshot.evidence_observations!.find(
    (item) => item.id === lot.evidence_observation_ids![0],
  )!
  const { note } = citations((await inputOf(batch.fixture, batch.leadAttempt)).manifest)
  const reading = { kind: 'evidence_observation', evidence_observation_id: observation.id }
  return {
    lot,
    note,
    reading,
    sources: [
      note,
      { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
      { ...reading, revision: observation.revision },
    ],
  }
}

export type Led = Awaited<ReturnType<typeof ledLot>>

export function facts(led: Led, quantity: object) {
  return {
    proposal: {
      schema_version: 'examine-facts/1',
      subject_id: led.lot.id,
      summary: 'Red LEDs on a reel.',
      sources: [led.note],
      relies_on: { fields: ['quantity'], sources: led.sources },
      quantity,
    },
  }
}

export const estimate = (led: Led, value: string, confidence: string, alternatives?: string[]) => ({
  value,
  basis: 'Estimated from the reel’s width.',
  confidence,
  sources: [led.reading],
  ...(alternatives
    ? {
        alternatives: alternatives.map((other) => ({
          value: other,
          confidence: 'medium',
          sources: [led.reading],
        })),
      }
    : {}),
  ...(confidence === 'low'
    ? { question: { prompt: 'How many LEDs are on the reel?', free_text: true } }
    : {}),
})

/**
 * A `/7` batch whose lead publishes LED facts, with a figure of the lot's photo to show in a
 * question. The lead was given the photo, so the figure is accepted as an ask's would be.
 */
export async function fieldFigureBatch(t: TestHooks) {
  const batch = await formedBatch(t, { stageInputs: true, images: true })
  const { fixture, batchId } = batch
  const session = tools(batch)
  const lead = await running(fixture, batch.leadAttempt)
  const led = await ledLot(batch)
  const version = (await snapshotOf(fixture, batchId)).evidence_observations![0]
  const evidence = await fixture.db.pool.query<{ evidence_id: string }>(
    'SELECT evidence_id FROM media_version WHERE id=$1',
    [version.evidence_version_id],
  )
  const reel = {
    source: {
      kind: 'evidence_page',
      evidence_id: evidence.rows[0].evidence_id,
      version_id: version.evidence_version_id,
      page: 1,
    },
    view: {
      region: { x: 0, y: 0, width: 384, height: 256 },
      quarter_turns: 0,
      straighten_millidegrees: 0,
    },
    caption: 'The reel',
    why: 'Count the turns left on it.',
  }
  /** Low-confidence quantity facts whose question shows `figures`. */
  const withFigure = (figures: object[]) =>
    facts(led, {
      ...estimate(led, '50', 'low'),
      question: { prompt: 'How many LEDs are on the reel?', free_text: true, figures },
    })
  return { batch, session, lead, led, reel, withFigure }
}

/** `fieldFigureBatch` with its record published: one quantity figure, its view queued. */
export async function publishedFieldFigure(t: TestHooks) {
  const setup = await fieldFigureBatch(t)
  const published = await result(setup.session.propose(setup.lead, setup.withFigure([setup.reel])))
  if (published.ok !== true) {
    throw new Error(`field_figure_not_published: ${JSON.stringify(published)}`)
  }
  return { ...setup, proposalId: published.id as string }
}

/** An empty blob store under a temporary directory removed when the test ends. */
export async function temporaryStore(
  t: TestHooks,
  pool: Parameters<typeof readMediaStoreIdentity>[0],
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'field-figures-')))
  testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
  return BlobStore.initialize(join(root, 'blobs'), await readMediaStoreIdentity(pool))
}

/** A manufacturer company the batch has observed in the catalogue. */
export async function observeMaker(batch: Batch, id: string, pk: string, label: string) {
  const { fixture, batchId } = batch
  const { targetId, targetContextId } = fixture.config
  await fixture.db.pool.query(
    `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
     VALUES ($1,$2,$3,$4,'company',$5,$6,now(),$7)`,
    [
      id,
      batchId,
      targetId,
      targetContextId,
      pk,
      label,
      { kind: 'company', manufacturer: true, supplier: false },
    ],
  )
}

/** A catalogue category and manufacturer, observed as Review's pickers record them. */
export async function catalogue(batch: Batch) {
  const { fixture, batchId } = batch
  const context = fixture.config.targetContextId
  const refs = { category: randomUUID(), company: randomUUID() }
  await fixture.db.pool.query(
    `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
     VALUES ($1,$2,$3,$4,'category','81','LEDs',now(),$5)`,
    [refs.category, batchId, fixture.config.targetId, context, { kind: 'category' }],
  )
  await observeMaker(batch, refs.company, '61', 'Lite-On')
  const ref = (id: string, model: 'category' | 'company', pk: string) => ({
    observation_id: id,
    target_context_id: context,
    model,
    pk,
  })
  return {
    category: ref(refs.category, 'category', '81'),
    company: ref(refs.company, 'company', '61'),
  }
}
