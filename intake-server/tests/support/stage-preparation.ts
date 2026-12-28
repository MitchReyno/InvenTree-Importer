import { createHash, randomUUID } from 'node:crypto'
import { assert } from 'vitest'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import type {
  BatchMatchDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
  ManualIssueDto,
  ManualPreviewDto,
  MediaLitViewRecipeDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { requestDriftedSearches } from '#/processing/match/match.service.ts'
import { driftMemory } from '#/processing/match/drift-memory.ts'
import { systemClock } from '#/time/clock.ts'
import { matchSearch } from '#/processing/match/search.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { MatchFakeRecords } from '../fixtures/inventory-fake.ts'
import { manualFixture } from './manual.ts'
import { seedStoredPhoto } from './media-removal.ts'

export type StageFixture = Awaited<ReturnType<typeof manualFixture>>

export const MPN = 'RC0603FR-0710KL'
export const MAKER = '61'

/** RES-0144 under the lot's MPN and maker, with no image and no datasheet. */
export function res0144(image: string | null = null): MatchFakeRecords {
  return {
    categories: [{ pk: 90, name: 'Passives' }],
    parts: [{ pk: 144, name: '10k resistor 0603', ipn: 'RES-0144', category: 90, image }],
    manufacturerParts: [
      { pk: 501, part: 144, mpn: MPN, manufacturer: 61, manufacturer_name: 'Company 61' },
    ],
  }
}

/** Another Part under the same MPN and maker, for a lot whose own is deleted. */
export function besidePart(image: string | null): MatchFakeRecords {
  return {
    parts: [{ pk: 145, name: '10k resistor 0603, reel', ipn: 'RES-0145', category: 90, image }],
    manufacturerParts: [
      { pk: 502, part: 145, mpn: MPN, manufacturer: 61, manufacturer_name: 'Company 61' },
    ],
  }
}

export function processing(fixture: StageFixture) {
  return fixture.config as unknown as ProcessingConfig
}

export async function stageFixture(
  t: TestHooks,
  records: MatchFakeRecords = {},
  deployment: 'stage' | 'records' | 'fourth' | 'fifth' = 'stage',
  wrapMatchReader?: (reader: MatchReader) => MatchReader,
) {
  const fixture = await manualFixture({
    media: true,
    match: true,
    wrapMatchReader,
    [deployment]: true,
  })
  testCleanup(t).after(() => fixture.dispose())
  await fixture.fake.seedMatch(records)
  return fixture
}

export async function settle(fixture: StageFixture) {
  const looked = driftMemory(systemClock)
  for (;;) {
    const scan = await requestDriftedSearches(fixture.api.pool, processing(fixture), looked)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      processing(fixture),
      matchSearch(fixture.api.pool, processing(fixture), fixture.matchReader),
    )
    if (!settled.length && !scan.pageFilled) {
      return
    }
  }
}

export async function observe<
  M extends 'category' | 'company' | 'location' | 'parameter_template' | 'category_parameter',
>(fixture: StageFixture, batchId: string, model: M, pk: string) {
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

/** The fixture's lots, and `extra` more, on one draft Part the operator confirms with MPN and maker. */
export async function draftLots(fixture: StageFixture, extra = 0) {
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const category = await observe(fixture, batchId, 'category', '81')
  const company = await observe(fixture, batchId, 'company', MAKER)
  await capture.edit({
    kind: 'part',
    id: capture.partId,
    choice: {
      mode: 'create',
      spec: {
        name: MPN,
        category,
        parameters: [],
        manufacturer: { company, mpn: MPN },
        supplier: null,
        tags: [],
      },
    },
  })
  const lots = [capture.a.id, capture.b.id]
  for (let index = 0; index < extra; index += 1) {
    const label = `Packet ${String.fromCharCode(67 + index)}`
    await capture.edit({
      kind: 'add_lot',
      label,
      note: '3 counted.',
      part_subject_id: capture.partId,
    })
    const lot = capture.batch.lots.find((item) => item.label === label)!
    await capture.edit({ kind: 'lot', id: lot.id, quantity: { mode: 'set', value: '3' } })
    lots.push(lot.id)
  }
  return { capture, batchId, lots }
}

export async function snapshot(fixture: StageFixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
}

export async function matchOf(fixture: StageFixture, batchId: string) {
  return (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
}

export async function answer(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  option: string,
) {
  const question = (await matchOf(fixture, batchId)).questions.find(
    (item) => item.lot_id === lotId && item.state === 'open',
  )!
  const answered = await fixture.http(
    `/batches/${batchId}/match/questions/${question.id}/answers`,
    {
      expected_question_revision: question.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
    },
  )
  assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
}

export async function prepare(fixture: StageFixture, batchId: string, lotIds: string[]) {
  const scope = {
    expected_batch_revision: (await snapshot(fixture, batchId)).revision,
    selected_lot_ids: lotIds,
  }
  const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
  assert.strictEqual(reviewed.status, 200, JSON.stringify(reviewed.value))
  const prepared = await fixture.http(`/batches/${batchId}/preparations`, scope)
  assert.strictEqual(prepared.status, 200, JSON.stringify(prepared.value))
  return prepared.value as
    | { status: 'prepared'; preparation: ManualPreviewDto }
    | { status: 'blocked'; issues: ManualIssueDto[] }
}

export async function prepared(fixture: StageFixture, batchId: string, lotIds: string[]) {
  const result = await prepare(fixture, batchId, lotIds)
  assert.strictEqual(result.status, 'prepared', JSON.stringify(result))
  return (result as { preparation: ManualPreviewDto }).preparation
}

export async function blockedCodes(fixture: StageFixture, batchId: string, lotIds: string[]) {
  const result = await prepare(fixture, batchId, lotIds)
  assert.strictEqual(result.status, 'blocked', JSON.stringify(result))
  return [
    ...new Set((result as { issues: ManualIssueDto[] }).issues.map((value) => value.code)),
  ].sort()
}

export async function plan(fixture: StageFixture, preview: ManualPreviewDto) {
  const row = (
    await fixture.db.pool.query('SELECT plan_bytes FROM manual_preparation WHERE id=$1', [
      preview.id,
    ])
  ).rows[0]
  return JSON.parse(row.plan_bytes.toString('utf8')) as {
    version: string
    effects: { kind: string; input: Record<string, string> }[]
    attachments: { stockOperationKey: string; versionId: string }[]
    manufacturerDatasheets?: { version: { versionId: string } }[]
    partAttachments: {
      comment?: string | null
      version: { versionId: string }
      prior: { artifactKey: string; runId: string; operationKey: string; pk: string } | null
    }[]
    partImages: { part: string | null; version: { versionId: string } }[]
    gapsFills: { kind: string; part: string; version?: { versionId: string } }[]
    evidence: unknown[]
  }
}

/** Lots decided as add stock to RES-0144 (or fill what's missing), Match settled. */
export async function decided(fixture: StageFixture, option: 'add_stock_1' | 'fill_gaps_1') {
  const batch = await draftLots(fixture)
  await settle(fixture)
  for (const lotId of batch.lots) {
    await answer(fixture, batch.batchId, lotId, option)
  }
  return batch
}

/** A media command through the public route, at the batch's current media revision. */
export async function mediaCommand(
  fixture: StageFixture,
  batchId: string,
  change: Record<string, unknown>,
) {
  const media = await fixture.http(`/batches/${batchId}/media`)
  assert.strictEqual(media.status, 200, JSON.stringify(media.value))
  return fixture.http(`/batches/${batchId}/media/commands`, {
    expected_revision: (media.value as { revision: string }).revision,
    change,
  })
}

/** A decoded photo of the batch, linked to the lot through the public media command. */
export async function lotPhoto(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  seed: number,
) {
  const photo = await seedStoredPhoto(fixture.db.pool, fixture.store!, {
    batchId,
    actorId: fixture.identity.actor,
    label: `Photo of lot ${seed}`,
    seed,
  })
  const linked = await mediaCommand(fixture, batchId, {
    kind: 'link',
    evidence_id: photo.evidence,
    subject_id: lotId,
    linked: true,
  })
  assert.strictEqual(linked.status, 200, JSON.stringify(linked.value))
  return {
    evidence: photo.evidence,
    version: photo.version,
    digest: createHash('sha256').update(photo.original).digest('hex'),
  }
}

export async function selectImages(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  partImage: MediaLitViewRecipeDto | null,
  stockImages: MediaLitViewRecipeDto[],
) {
  return mediaCommand(fixture, batchId, {
    kind: 'select_images',
    subject_id: lotId,
    part_image: partImage,
    stock_images: stockImages,
  })
}

/** The PDF the operator selects as the Part attachment of the lot's Part: its datasheet. */
export async function selectDatasheet(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  choice: { version: string } | 'declined' | 'unset',
) {
  const [mode, version] = typeof choice === 'string' ? [choice, null] : ['selected', choice.version]
  const partSubjectId = (await snapshot(fixture, batchId)).lots.find(
    (lot) => lot.id === lotId,
  )!.part_subject_id!
  await fixture.db.pool.query(
    `INSERT INTO media_attachment_selection(id,batch_id,subject_id,subject_kind,mode,version_id,destination,revision,actor_id)
   VALUES($1,$2,$3,'part',$6,$4,'part_attachment',
     (SELECT coalesce(max(revision),0)+1 FROM media_attachment_selection WHERE subject_id=$3),$5)`,
    [randomUUID(), batchId, partSubjectId, version, fixture.identity.actor, mode],
  )
}
