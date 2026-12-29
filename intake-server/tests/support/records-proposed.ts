import { reliedNow } from './relied-values.ts'
import { assert } from 'vitest'
import type {
  BatchMatchDto,
  BatchRecordsDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ProcessingInputV7Dto,
} from '@invimport/contracts'
import { recordsReader } from '#/records/reader.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { running } from './stage-sessions.ts'
import type { MatchFakeRecords } from '#test/fixtures/inventory-fake.ts'
import { formedBatch, settleMatch, type Fixture } from './lot-pipeline.ts'
import { manualFixture } from './manual.ts'
import { confirmImages, crops } from './stage-images.ts'
import { edit } from './batch-routes.ts'

/** InvenTree's 1N4148W-7-F, with no image and stock in location 44. */
export const DIODE_3104: MatchFakeRecords = {
  categories: [{ pk: 90, name: 'Diodes' }],
  parts: [{ pk: 3104, name: '1N4148W-7-F', category: 90 }],
  manufacturerParts: [
    {
      pk: 5104,
      part: 3104,
      manufacturer: 61,
      manufacturer_name: 'Diodes Inc.',
      mpn: '1N4148W-7-F',
    },
  ],
  stock: [{ pk: 7201, part: 3104, quantity: '20', location: 44 }],
}

export const revisionOf = (match: BatchMatchDto, lotId: string) =>
  match.lots.find((lot) => lot.lot_id === lotId)!

export async function records(fixture: Fixture, batchId: string): Promise<BatchRecordsDto> {
  const read = recordsReader(
    fixture.api.pool,
    {
      actorId: fixture.config.actorId,
      targetId: fixture.config.targetId,
      targetContextId: fixture.config.targetContextId,
    },
    fixture.config,
    false,
  )
  return read(batchId)
}

/**
 * A `/3` manual fixture, with media and Match, shaped as the lot pipeline's fixture so the Examine
 * lead can form agent-made lots on it; Review, Prepare and Approve are its real routes.
 */
export async function pipelineFixture(records: MatchFakeRecords) {
  const manual = await manualFixture({ media: true, stage: true, sessions: true })
  await manual.fake.seedMatch(records)
  const fixture = {
    db: manual.db,
    identity: manual.identity,
    api: manual.api,
    runner: manual.processingRunner!,
    writer: manual.writer!,
    config: manual.config,
    http: manual.http,
    async seedCapture() {
      const created = await manual.http('/batches', { title: 'Reels', note: 'Two reels.' })
      assert.strictEqual(created.status, 201, JSON.stringify(created.value))
      return { batch: created.value as CaptureSnapshotDto }
    },
    dispose: () => manual.dispose(),
  } as unknown as Fixture
  return { manual, fixture }
}

/**
 * Gives a lot adding stock to an image-less Part what preparation needs: an exact quantity,
 * location 44 and a confirmed Part photo and stock photo.
 */
export async function readyToPrepare(
  fixture: Fixture,
  manual: Awaited<ReturnType<typeof manualFixture>>,
  batchId: string,
  lotId: string,
) {
  const located = await fixture.http(`/batches/${batchId}/observations`, {
    model: 'location',
    pk: '44',
  })
  assert.strictEqual(located.status, 201, JSON.stringify(located.value))
  const observed = located.value as CaptureObservationDto
  await edit(fixture, batchId, {
    kind: 'lot',
    id: lotId,
    quantity: { mode: 'set', value: '20' },
    location: {
      mode: 'set',
      value: {
        observation_id: observed.id,
        target_context_id: observed.target_context_id,
        model: 'location',
        pk: '44',
      },
    },
  })
  const [partImage, stockImage] = await crops(manual, batchId, lotId, 2)
  await confirmImages(manual, batchId, lotId, partImage, [stockImage])
}

/** Publish a weak identifier through the lot's active Research session and its normal note writer. */
export async function publishBatchCode(
  batch: Pick<Awaited<ReturnType<typeof formedBatch>>, 'fixture' | 'successors'>,
  lotId: string,
  {
    fields = ['identity'],
    values = () => ({}),
  }: { fields?: string[]; values?: (source: object) => object } = {},
) {
  const { fixture } = batch
  const research = (await batch.successors(lotId)).find((job) => job.stage === 'research')
  assert.ok(research, 'expected the worker to claim the lot for Research')
  const input = decodeSessionInput(
    research.input_bytes,
    research.input_digest,
  ) as ProcessingInputV7Dto
  const note = evidenceNotes(input.notes, input.batch_id)[0]
  const source = {
    kind: 'note',
    note_id: note.id,
    text_sha256: sha256(Buffer.from(note.text)).toString('hex'),
  }
  const token = await running(fixture, research.attempt_id)
  const tools = sessionTools({
    pool: fixture.runner.pool,
    writerPool: fixture.writer.pool,
    config: fixture.config,
    statusIntervalMs: 0,
    imageBudget: new Map(),
    figurePreviewWaitMs: 0,
  })
  const inbox = (await tools.read_inbox(token, { after_seq: '0' })) as {
    result: { read_token?: string }
  }
  // A session started afresh under the decision has nothing to acknowledge.
  if (inbox.result.read_token) {
    await tools.read_inbox(token, { after_seq: '0', read_token: inbox.result.read_token })
  }
  const relied = fields.includes('quantity')
    ? { values: [await reliedNow({ fixture, batchId: input.batch_id }, lotId, 'quantity')] }
    : {}
  const proposed = (await tools.propose(token, {
    proposal: {
      schema_version: 'research/1',
      subject_id: lotId,
      summary: 'Packet batch code.',
      sources: [source],
      relies_on: {
        fields,
        ...relied,
        sources: [
          source,
          ...input.pinned_proposal_ids.map((id) => ({ kind: 'proposal', proposal_id: id })),
        ],
      },
      match_notes: [
        {
          kind: 'alias',
          text: 'Packet batch code',
          key: { kind: 'batch_code', value: 'LOT-A17' },
        },
      ],
      ...values(source),
    },
  })) as { result: { ok: boolean; id: string } }
  assert.strictEqual(proposed.result.ok, true, JSON.stringify(proposed.result))
  return proposed.result.id
}

/** A batch with no photos, so no Examine lead: Match cleared a lot the operator identified. */
export async function leadlessLot() {
  const { manual, fixture } = await pipelineFixture({})
  const capture = await manual.seedCapture()
  const batchId = capture.batch.id
  const observe = async <M extends 'category' | 'company'>(model: M, pk: string) => {
    const observed = await fixture.http(`/batches/${batchId}/observations`, { model, pk })
    assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
    const { id, target_context_id } = observed.value as CaptureObservationDto
    return { observation_id: id, target_context_id, model, pk }
  }
  const spec = {
    name: 'RC0603FR-0710KL',
    category: await observe('category', '81'),
    parameters: [],
    manufacturer: { company: await observe('company', '61'), mpn: 'RC0603FR-0710KL' },
    supplier: null,
    tags: [],
  }
  await capture.edit({ kind: 'part', id: capture.partId, choice: { mode: 'create', spec } })
  await settleMatch(fixture, manual.matchReader)
  const [partImage, stockImage] = await crops(manual, batchId, capture.a.id, 2)
  await confirmImages(manual, batchId, capture.a.id, partImage, [stockImage])
  return { manual, fixture, batchId, lotId: capture.a.id }
}
